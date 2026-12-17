/**
 * Cross-reference: multi-signal pairwise link detection.
 *
 * Signals (0..1 each, aggregated with weights):
 *   - Explicit refs (Jira key regex / URL mention)  — caps at 1.0, short-circuit
 *   - Structural (PR↔commit same branch+sha prefix)   — caps at 1.0, short-circuit
 *   - Chunk-level embedding cosine (max across pairs)
 *   - Shared entities (rarity-weighted)
 *   - Shared author
 *   - Shared context (repo / project / channel)
 *   - Temporal proximity (used as a multiplier, not a base signal)
 *
 * Blocking (candidate reduction):
 *   - Items within ±90 days
 *   - Items sharing any entity tag
 *   - Items sharing the same author
 *   - Items whose chunks are vec0-near any chunk of the source item
 */
import { ensureSchemaAsync } from './db/init-schema-async';
import { getLibsqlDb } from './db/libsql';
import { v4 as uuid } from 'uuid';
import { getWorkspaceConfigCached } from './workspace-config';

const JIRA_KEY_REGEX = /[A-Z][A-Z0-9]+-\d+/g;
const MENTION_REGEX  = /@[\w.-]+/g;
const CHANNEL_REGEX  = /#[\w-]+/g;

export const LINK_THRESHOLD = 0.6;
// Communication-source pairs (gmail/slack/teams/meeting) lack the structural
// backbone (project keys, repos, channel ids) that ticket-shaped sources use
// to clear the 0.6 threshold. They cap naturally lower even with strong
// content overlap — semantic/topic/entity signals alone rarely sum past 0.4.
// A lower threshold for these pairs lets meaningful clusters (e.g. credit-card
// emails from different banks) actually materialize as edges.
export const LINK_THRESHOLD_SUPPORT_PAIR = 0.3;
export const WINDOW_DAYS = 90;
const CHUNK_TOP_K = 8;

const WEIGHTS = {
  embedding: 0.40,
  entities:  0.25,
  author:    0.15,
  context:   0.10,
  topics:    0.10,
};

let _initPromise: Promise<void> | null = null;
async function ensureInit(): Promise<void> {
  if (!_initPromise) _initPromise = ensureSchemaAsync();
  return _initPromise;
}

function isSupporting(source: string): boolean {
  const config = getWorkspaceConfigCached();
  const sourceKind = config.sources[source]?.kind ?? source;
  return config.linking.supportingSourceKinds.includes(sourceKind);
}

function sourceKind(source: string): string {
  return getWorkspaceConfigCached().sources[source]?.kind ?? source;
}

export function extractEntities(text: string) {
  return {
    jiraKeys: [...new Set(text.match(JIRA_KEY_REGEX) || [])],
    mentions: [...new Set(text.match(MENTION_REGEX) || [])],
    channels: [...new Set(text.match(CHANNEL_REGEX) || [])],
  };
}

interface WorkItemRow {
  workspace_id: string;
  id: string;
  source: string;
  source_id: string;
  item_type: string;
  title: string;
  body: string | null;
  author: string | null;
  created_at: string;
  metadata: string | null;
}

// ──────────── link type + persistence (unchanged public behavior) ────────────

function determineLinkType(
  sourceItem: { source: string; item_type: string },
  targetSource: string,
): string {
  const sourceK = sourceKind(sourceItem.source);
  const targetK = sourceKind(targetSource);

  if (sourceK === 'code' && targetK === 'tracker') return 'executes';
  if (sourceK === 'tracker' && targetK === 'code') return 'executed_by';
  if (sourceK === 'document' || targetK === 'document') return 'references';
  if (
    sourceK === 'communication' ||
    targetK === 'communication' ||
    sourceK === 'meeting' ||
    targetK === 'meeting' ||
    sourceItem.item_type === 'message' ||
    sourceItem.item_type === 'meeting'
  ) return 'discusses';
  if (sourceK === targetK) return `related_${sourceK}`;
  return 'related';
}

async function upsertLink(
  sourceItemId: string,
  targetItemId: string,
  linkType: string,
  confidence: number,
): Promise<string | null> {
  const db = getLibsqlDb();
  // Look up BOTH orientations. createLinksForItem runs per-item, so the same
  // logical edge gets visited as (A,B) on one pass and (B,A) on another;
  // without checking the reverse we end up with two rows for one edge. The
  // links graph is undirected at the storage layer — the source/target
  // ordering is just whichever item triggered the write. Asymmetric inverse
  // pairs (executes/executed_by) are still the same edge and collapse here.
  const existing = await db
    .prepare(
      `SELECT id, source_item_id, target_item_id, link_type, confidence
       FROM links
       WHERE (source_item_id = ? AND target_item_id = ?)
          OR (source_item_id = ? AND target_item_id = ?)
       ORDER BY confidence DESC LIMIT 1`,
    )
    .get<{ id: string; source_item_id: string; target_item_id: string; link_type: string; confidence: number }>(
      sourceItemId,
      targetItemId,
      targetItemId,
      sourceItemId,
    );

  if (!existing) {
    const id = uuid();
    await db
      .prepare(
        'INSERT INTO links (id, source_item_id, target_item_id, link_type, confidence) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, sourceItemId, targetItemId, linkType, confidence);
    return id;
  }

  let newType = existing.link_type;
  let newConfidence = existing.confidence;
  if (existing.link_type === 'mentions' && linkType !== 'mentions') newType = linkType;
  if (confidence > existing.confidence) newConfidence = confidence;
  if (newType !== existing.link_type || newConfidence !== existing.confidence) {
    await db
      .prepare('UPDATE links SET link_type = ?, confidence = ? WHERE id = ?')
      .run(newType, newConfidence, existing.id);
  }
  return existing.id;
}

async function recordChunkEvidence(linkId: string, signals: ChunkEvidence[]): Promise<void> {
  if (!linkId || signals.length === 0) return;
  const db = getLibsqlDb();
  // Sequential async — original wrapped these in db.transaction(); libsql
  // doesn't translate that pattern, but each row is an independent INSERT OR
  // REPLACE so atomicity-across-the-loop wasn't required here.
  for (const s of signals) {
    await db
      .prepare(
        `INSERT OR REPLACE INTO item_links_chunks (link_id, source_chunk_id, target_chunk_id, signal, score)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        linkId,
        s.sourceChunkId === null ? null : s.sourceChunkId,
        s.targetChunkId === null ? null : s.targetChunkId,
        s.signal,
        s.score,
      );
  }
}

interface ChunkEvidence {
  sourceChunkId: number | null;
  targetChunkId: number | null;
  signal: string;
  score: number;
}

// ──────────── candidate finding ────────────

async function getItem(itemId: string): Promise<WorkItemRow | null> {
  const db = getLibsqlDb();
  const row = await db
    .prepare(
      `SELECT id, workspace_id, source, source_id, item_type, title, body, author, created_at, metadata
       FROM work_items WHERE id = ?`,
    )
    .get<WorkItemRow>(itemId);
  return row ?? null;
}

async function findCandidates(item: WorkItemRow): Promise<string[]> {
  const db = getLibsqlDb();
  const ids = new Set<string>();
  const itemText = `${item.title || ''}\n${item.body || ''}`;

  // Forward — per-connector reference detection. Each adapter declares how to
  // parse references to its own items out of free text (Jira keys, GitHub
  // owner/repo#N URLs, Notion page URLs, etc.). The DB lookup filters out
  // false positives by requiring the candidate to match an actual source_id.
  // This makes cross-ref org/system-agnostic — adding a new source plus its
  // idDetection handler means PRs can reference its items without changing
  // crossref itself.
  const { listConnectors } = require('./connectors/registry') as typeof import('./connectors/registry');
  for (const connector of listConnectors()) {
    if (!connector.idDetection) continue;
    const refs = connector.idDetection.findReferences(itemText);
    if (refs.length === 0) continue;
    const placeholders = refs.map(() => '?').join(',');
    const rows = await db
      .prepare(
        `SELECT id FROM work_items WHERE id != ? AND source = ? AND source_id IN (${placeholders})`,
      )
      .all<{ id: string }>(item.id, connector.source, ...refs);
    for (const r of rows) ids.add(r.id);
  }

  // Reverse — if this item's own source has idDetection AND its source_id
  // looks like an ID (not a derived bucket key), find items whose text
  // contains it. LIKE scan capped at 2× the time window.
  const selfConnector = listConnectors().find((c) => c.source === item.source);
  if (selfConnector?.idDetection && !item.source_id.startsWith('project:') && !item.source_id.startsWith('repo:') && !item.source_id.startsWith('release:')) {
    const reverseRows = await db
      .prepare(
        `SELECT id FROM work_items
         WHERE id != ?
           AND (title LIKE '%' || ? || '%' OR body LIKE '%' || ? || '%')
           AND datetime(created_at) BETWEEN datetime(?, '-${WINDOW_DAYS * 2} days') AND datetime(?, '+${WINDOW_DAYS} days')`,
      )
      .all<{ id: string }>(item.id, item.source_id, item.source_id, item.created_at, item.created_at);
    for (const r of reverseRows) ids.add(r.id);
  }

  // Time window
  const created = item.created_at;
  const timeRows = await db
    .prepare(
      `SELECT id FROM work_items
       WHERE id != ?
         AND datetime(created_at) BETWEEN datetime(?, '-${WINDOW_DAYS} days') AND datetime(?, '+${WINDOW_DAYS} days')`,
    )
    .all<{ id: string }>(item.id, created, created);
  for (const r of timeRows) ids.add(r.id);

  // Shared typed entities from the configurable ontology.
  const entityRows = await db
    .prepare(
      `SELECT DISTINCT emb.item_id AS id
       FROM entity_mentions ema
       JOIN entity_mentions emb ON emb.entity_id = ema.entity_id AND emb.item_id != ema.item_id
       WHERE ema.item_id = ?`,
    )
    .all<{ id: string }>(item.id);
  for (const r of entityRows) ids.add(r.id);

  // Legacy fallback while old rows and enrichment tags still exist.
  const legacyEntityRows = await db
    .prepare(
      `SELECT DISTINCT wb.id
       FROM item_tags ita
       JOIN item_tags itb ON itb.tag_id = ita.tag_id AND itb.item_id != ita.item_id
       JOIN tags t ON t.id = ita.tag_id AND t.category = 'entity'
       JOIN work_items wb ON wb.id = itb.item_id
       WHERE ita.item_id = ?`,
    )
    .all<{ id: string }>(item.id);
  for (const r of legacyEntityRows) ids.add(r.id);

  // Shared author (normalized)
  if (item.author && item.author.trim()) {
    const authRows = await db
      .prepare(
        `SELECT id FROM work_items WHERE id != ? AND LOWER(author) = LOWER(?)`,
      )
      .all<{ id: string }>(item.id, item.author);
    for (const r of authRows) ids.add(r.id);
  }

  // Embedding neighbors: for each chunk of this item, fetch its vector and find top-K nearest.
  // sqlite-vec's MATCH syntax is local-only — Wave 7 swaps this to libSQL native
  // vector_distance_cos. Until then it fails silently on Turso (try/catch below)
  // and on libsql even in dev (extension not loaded), reducing candidate quality.
  const chunkRows = await db
    .prepare('SELECT id FROM item_chunks WHERE item_id = ?')
    .all<{ id: number }>(item.id);
  for (const chunk of chunkRows) {
    const vec = await loadEmbeddingVector(chunk.id);
    if (!vec) continue;
    try {
      const rows = await db
        .prepare(
          `SELECT ic.item_id
           FROM vec_chunks_text v
           JOIN item_chunks ic ON ic.id = v.chunk_id
           WHERE v.embedding MATCH ?
             AND v.k = ?
             AND ic.item_id != ?`,
        )
        .all<{ item_id: string }>(JSON.stringify(Array.from(vec)), CHUNK_TOP_K + 1, item.id);
      for (const r of rows) ids.add(r.item_id);
    } catch {
      // fall back silently — other candidate paths will still contribute
    }
  }

  return [...ids];
}

// ──────────── pairwise signals ────────────

async function loadItemChunks(itemId: string): Promise<Array<{ id: number; chunk_type: string; chunk_text: string }>> {
  const db = getLibsqlDb();
  return db
    .prepare(
      `SELECT id, chunk_type, chunk_text FROM item_chunks WHERE item_id = ? ORDER BY position ASC`,
    )
    .all<{ id: number; chunk_type: string; chunk_text: string }>(itemId);
}

async function loadEmbeddingVector(chunkId: number): Promise<Float32Array | null> {
  const db = getLibsqlDb();
  try {
    const row = await db
      .prepare(`SELECT embedding FROM vec_chunks_text WHERE chunk_id = ?`)
      .get<{ embedding?: ArrayBuffer | Uint8Array }>(chunkId);
    if (!row?.embedding) return null;
    const buf = row.embedding instanceof Uint8Array
      ? row.embedding
      : new Uint8Array(row.embedding as ArrayBuffer);
    return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  } catch {
    // vec_chunks_text doesn't exist on Turso — Wave 7 migrates this layer.
    return null;
  }
}

function cosineBuf(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

/** Build a regex that matches a literal source_id as a whole token, not as a
 *  prefix of a longer one. Without this, ALPHA-94 falsely matches inside ALPHA-948. */
function escapeForRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function mentionsId(haystack: string, id: string): boolean {
  // \b before, then the literal id, then a non-{letter,digit,-} (or end-of-string)
  // boundary so ALPHA-948 doesn't match "ALPHA-94".
  const re = new RegExp(`(^|[^A-Za-z0-9-])${escapeForRegex(id)}(?![A-Za-z0-9-])`);
  return re.test(haystack);
}

function scoreExplicit(a: WorkItemRow, b: WorkItemRow): { score: number; note?: string } {
  const aText = `${a.title}\n${a.body || ''}`;
  const bText = `${b.title}\n${b.body || ''}`;

  // Does A mention B's tracker/source ID? Use whole-token match so ALPHA-94
  // doesn't false-positive against ALPHA-948.
  if (sourceKind(b.source) === 'tracker' && mentionsId(aText, b.source_id)) return { score: 1.0, note: `mentions ${b.source_id}` };
  if (sourceKind(a.source) === 'tracker' && mentionsId(bText, a.source_id)) return { score: 1.0, note: `mentions ${a.source_id}` };

  // Jira keys in both texts that match
  const keysA = new Set(aText.match(JIRA_KEY_REGEX) || []);
  const keysB = new Set(bText.match(JIRA_KEY_REGEX) || []);
  for (const k of keysA) if (keysB.has(k)) return { score: 0.8, note: `shared key ${k}` };

  // URL references
  if (['document', 'communication'].includes(sourceKind(a.source))) {
    if (sourceKind(b.source) === 'code' && b.metadata) {
      try {
        const m = JSON.parse(b.metadata);
        const urlHits = [m.url, `#${m.pr_number}`, m.sha?.slice?.(0, 7)].filter(Boolean);
        for (const u of urlHits) if (u && aText.includes(u)) return { score: 0.9, note: `url ref ${u}` };
      } catch {}
    }
  }

  return { score: 0 };
}

function scoreStructural(a: WorkItemRow, b: WorkItemRow): { score: number; note?: string } {
  const mA = a.metadata ? safeParse(a.metadata) : {};
  const mB = b.metadata ? safeParse(b.metadata) : {};

  // Code review artifact ↔ commit in same system + branch.
  if (sourceKind(a.source) === 'code' && sourceKind(b.source) === 'code') {
    if (a.item_type === 'pull_request' && b.item_type === 'commit' && mA.repo && mA.repo === mB.repo && mA.branch && mB.sha) {
      return { score: 1.0, note: 'PR↔commit same repo+branch' };
    }
    if (b.item_type === 'pull_request' && a.item_type === 'commit' && mB.repo === mA.repo && mB.branch && mA.sha) {
      return { score: 1.0, note: 'commit↔PR same repo+branch' };
    }
  }

  // Code branch metadata → tracker item key.
  if (sourceKind(a.source) === 'code' && sourceKind(b.source) === 'tracker' && mA.jira_key && mA.jira_key === b.source_id) {
    return { score: 1.0, note: `PR branch → ${b.source_id}` };
  }
  if (sourceKind(b.source) === 'code' && sourceKind(a.source) === 'tracker' && mB.jira_key && mB.jira_key === a.source_id) {
    return { score: 1.0, note: `PR branch → ${a.source_id}` };
  }

  // Slack thread parent ↔ reply (requires thread_ts stored in metadata)
  if (a.source === 'slack' && b.source === 'slack') {
    if (mA.thread_ts && mA.channel_id && mA.channel_id === mB.channel_id) {
      // a is a reply if thread_ts != its own ts; parent has thread_ts matching its own source_id
      const aTs = a.source_id.split(':')[1];
      const bTs = b.source_id.split(':')[1];
      if (mA.thread_ts === bTs || mB.thread_ts === aTs) {
        return { score: 1.0, note: 'slack thread parent↔reply' };
      }
    }
  }

  return { score: 0 };
}

async function scoreEntities(aId: string, bId: string): Promise<{ score: number; shared: string[] }> {
  const config = getWorkspaceConfigCached();
  const db = getLibsqlDb();
  const rows = await db
    .prepare(
      `SELECT e.canonical_form, e.entity_type, COUNT(DISTINCT emg.item_id) AS global_count
       FROM entity_mentions ema
       JOIN entity_mentions emb ON emb.entity_id = ema.entity_id AND emb.item_id = ?
       JOIN entities e ON e.id = ema.entity_id
       LEFT JOIN entity_mentions emg ON emg.entity_id = e.id
       WHERE ema.item_id = ?
       GROUP BY e.id`,
    )
    .all<{ canonical_form: string; entity_type: string; global_count: number }>(bId, aId);
  if (rows.length === 0) return { score: 0, shared: [] };

  // Type + rarity weighted: configured high-signal entity classes (for example
  // capability/system/artifact) score higher than weak context (actor/channel).
  let score = 0;
  for (const r of rows) {
    const rarity = Math.min(1, 5 / Math.max(1, r.global_count));
    const typeWeight = config.linking.entityWeights[r.entity_type] ?? config.linking.defaultEntityWeight;
    score += typeWeight * (0.5 + 0.5 * rarity);
  }
  return { score: Math.min(1, score), shared: rows.map(r => `${r.entity_type}:${r.canonical_form}`) };
}

async function scoreTopics(aId: string, bId: string): Promise<{ score: number; count: number }> {
  const db = getLibsqlDb();
  // Count shared 'topic' tags AND 'gmail_category' tags — the LLM enrichment
  // emits both, and a shared category (finance, fundraising) is a meaningful
  // similarity signal even when topic tags don't overlap exactly.
  const row = await db
    .prepare(
      `SELECT
        SUM(CASE WHEN t.category = 'topic' THEN 1 ELSE 0 END) AS topics,
        SUM(CASE WHEN t.category = 'gmail_category' THEN 1 ELSE 0 END) AS categories
       FROM item_tags ia
       JOIN item_tags ib ON ib.tag_id = ia.tag_id AND ib.item_id = ?
       JOIN tags t ON t.id = ia.tag_id
       WHERE ia.item_id = ? AND t.category IN ('topic', 'gmail_category')`,
    )
    .get<{ topics: number; categories: number }>(bId, aId);
  const topics = row?.topics ?? 0;
  const categories = row?.categories ?? 0;
  if (!topics && !categories) return { score: 0, count: 0 };
  // 1 shared topic → 0.5 (was 0.3); 2 → 1.0. Category contributes half as
  // much per share since it's a coarser signal.
  const score = Math.min(1, topics * 0.5 + categories * 0.25);
  return { score, count: topics + categories };
}

async function scoreEmbedding(aId: string, bId: string): Promise<{ score: number; bestChunks?: [number, number] }> {
  const db = getLibsqlDb();
  const aChunks = await db
    .prepare('SELECT id FROM item_chunks WHERE item_id = ?')
    .all<{ id: number }>(aId);
  const bChunks = await db
    .prepare('SELECT id FROM item_chunks WHERE item_id = ?')
    .all<{ id: number }>(bId);
  if (aChunks.length === 0 || bChunks.length === 0) return { score: 0 };

  let best = 0;
  let bestPair: [number, number] | undefined;
  for (const ac of aChunks) {
    const va = await loadEmbeddingVector(ac.id);
    if (!va) continue;
    for (const bc of bChunks) {
      const vb = await loadEmbeddingVector(bc.id);
      if (!vb) continue;
      const s = cosineBuf(va, vb);
      if (s > best) { best = s; bestPair = [ac.id, bc.id]; }
    }
  }
  return { score: best, bestChunks: bestPair };
}

function scoreAuthor(a: WorkItemRow, b: WorkItemRow): number {
  if (!a.author || !b.author) return 0;
  return a.author.toLowerCase().trim() === b.author.toLowerCase().trim() ? 1 : 0;
}

function scoreContext(a: WorkItemRow, b: WorkItemRow): { score: number; note?: string } {
  const mA = a.metadata ? safeParse(a.metadata) : {};
  const mB = b.metadata ? safeParse(b.metadata) : {};
  if (mA.repo && mA.repo === mB.repo) return { score: 1, note: 'same repo' };
  if (mA.channel_id && mA.channel_id === mB.channel_id) return { score: 1, note: 'same channel' };
  if (mA.project && mA.project === mB.project) return { score: 1, note: 'same project' };
  if (a.source === 'jira' && b.source === 'jira') {
    const pA = a.source_id.split('-')[0];
    const pB = b.source_id.split('-')[0];
    if (pA === pB) return { score: 1, note: `same jira project ${pA}` };
  }

  // GSuite shared-participant context: two Gmail threads / Calendar events /
  // Drive docs share signal when their participant/attendee/owner sets
  // overlap. This is what gives email-to-email pairs a context anchor —
  // without it, the only signal is body similarity which often won't clear
  // the threshold by itself.
  const peopleA = readPeople(a.source, mA);
  const peopleB = readPeople(b.source, mB);
  if (peopleA.size > 0 && peopleB.size > 0) {
    let shared = 0;
    for (const p of peopleA) if (peopleB.has(p)) shared++;
    // 1 shared participant ≈ just the inbox owner appearing in both
    // (every email the user receives has them in the participants list) — not
    // informative. Require 2+ for any signal. Then 2 → 0.5, 3 → 0.8, 4+ → 1.0.
    if (shared >= 2) {
      const score = shared >= 4 ? 1 : shared >= 3 ? 0.8 : 0.5;
      return { score, note: `${shared} shared participants` };
    }
  }
  return { score: 0 };
}

function readPeople(source: string, meta: any): Set<string> {
  const out = new Set<string>();
  const addEmails = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const raw of arr) {
      const s = String(raw ?? '').toLowerCase();
      const m = s.match(/[^\s<>"]+@[^\s<>"]+/);
      if (m) out.add(m[0]);
    }
  };
  if (source === 'gmail') addEmails(meta?.participants);
  else if (source === 'gcal') addEmails(meta?.attendees);
  else if (source === 'gdrive') addEmails(meta?.owners);
  return out;
}

function temporalMultiplier(a: WorkItemRow, b: WorkItemRow): number {
  const aT = new Date(a.created_at).getTime();
  const bT = new Date(b.created_at).getTime();
  if (isNaN(aT) || isNaN(bT)) return 1;
  const daysApart = Math.abs(aT - bT) / (1000 * 60 * 60 * 24);
  if (daysApart <= 7) return 1.0;
  if (daysApart <= 30) return 0.9;
  if (daysApart <= 90) return 0.75;
  return 0.5;
}

function safeParse(s: string | null): any {
  if (!s) return {};
  try { return JSON.parse(s); } catch { return {}; }
}

// ──────────── driver ────────────

export async function createLinksForItem(itemId: string): Promise<number> {
  await ensureInit();
  const item = await getItem(itemId);
  if (!item?.workspace_id) return 0;

  const candidateIds = await findCandidates(item);
  const db = getLibsqlDb();

  let created = 0;
  for (const cid of candidateIds) {
    const other = await db
      .prepare(
        `SELECT id, workspace_id, source, source_id, item_type, title, body, author, created_at, metadata
         FROM work_items WHERE id = ? AND workspace_id = ?`,
      )
      .get<WorkItemRow>(cid, item.workspace_id);
    if (!other) continue;

    // Explicit or structural → short-circuit
    const exp = scoreExplicit(item, other);
    const str = scoreStructural(item, other);
    const hardScore = Math.max(exp.score, str.score);

    let finalScore: number;
    const signals: Record<string, number> = {};
    let bestChunks: [number, number] | undefined;

    if (hardScore >= 1.0) {
      finalScore = 1.0;
      if (exp.score > 0) signals.explicit = exp.score;
      if (str.score > 0) signals.structural = str.score;
    } else {
      const emb = await scoreEmbedding(item.id, other.id);
      const ent = await scoreEntities(item.id, other.id);
      const top = await scoreTopics(item.id, other.id);
      const auth = scoreAuthor(item, other);
      const ctx = scoreContext(item, other);
      const tmul = temporalMultiplier(item, other);

      const weighted =
        WEIGHTS.embedding * emb.score +
        WEIGHTS.entities  * ent.score +
        WEIGHTS.topics    * top.score +
        WEIGHTS.author    * auth +
        WEIGHTS.context   * ctx.score;

      // Corroboration penalty — single weak signal shouldn't create a link.
      // Count how many signals cross a 0.2 noise threshold.
      const strongSignalCount = [emb.score, ent.score, top.score, auth, ctx.score].filter(s => s > 0.2).length;
      const corroboration = strongSignalCount >= 2 ? 1 : 0.75;

      // Supportive-source downweight — Notion/Meeting/Gmail connections to
      // ticket-shaped sources are treated as supporting context. But when
      // BOTH items are supportive-kind (e.g. two Gmail threads), they form
      // a peer relationship — penalizing them is incorrect and prevents the
      // graph from ever linking emails-to-emails. So apply the multiplier
      // only on mixed pairs.
      const bothSupporting = isSupporting(item.source) && isSupporting(other.source);
      const mixedSupport =
        !bothSupporting && (isSupporting(item.source) || isSupporting(other.source));
      const supportMul = mixedSupport ? 0.8 : 1;

      let composite = weighted * tmul * corroboration * supportMul;

      // Content-similarity floor: when both items are supportive-kind
      // (no structural anchors available), a single strong content signal
      // — shared topic, shared entity cluster, or multiple shared
      // participants — is enough to link. The default weighted formula
      // distributes weight across 5 signals and can't reach the threshold
      // from any single signal, even maxed out. The floor sidesteps that
      // by short-circuiting on the strongest single content signal.
      if (bothSupporting) {
        const strongestContent = Math.max(top.score, ent.score, ctx.score);
        if (strongestContent >= 0.5) {
          // Floor at 0.32 — just over the comm-pair threshold (0.30) so
          // any single strong signal links the pair. final score still
          // reflects the underlying signal for ranking.
          const floor = 0.32 + (strongestContent - 0.5) * 0.4;
          composite = Math.max(composite, floor);
          signals.content_floor = floor;
        }
      }

      finalScore = Math.min(1, Math.max(hardScore, composite));
      signals.embedding = emb.score;
      signals.entities = ent.score;
      signals.topics = top.score;
      signals.author = auth;
      signals.context = ctx.score;
      signals.temporal_mul = tmul;
      signals.corroboration = corroboration;
      signals.support_mul = supportMul;
      bestChunks = emb.bestChunks;
    }

    // Threshold tier — communication-pair vs default. When both items are
    // supportive-kind (gmail/slack/meeting/notion), they can never reach
    // 0.6 without structural anchors. The lower tier acknowledges that.
    const bothSupportingForThreshold =
      isSupporting(item.source) && isSupporting(other.source);
    const threshold = bothSupportingForThreshold ? LINK_THRESHOLD_SUPPORT_PAIR : LINK_THRESHOLD;
    if (finalScore < threshold) continue;

    const linkType = determineLinkType(item, other.source);
    const linkId = await upsertLink(item.id, other.id, linkType, finalScore);

    if (linkId) {
      const evidence: ChunkEvidence[] = [];
      for (const [k, v] of Object.entries(signals)) {
        if (v > 0 && k !== 'temporal_mul') {
          evidence.push({
            sourceChunkId: k === 'embedding' ? (bestChunks?.[0] ?? null) : null,
            targetChunkId: k === 'embedding' ? (bestChunks?.[1] ?? null) : null,
            signal: k,
            score: v,
          });
        }
      }
      await recordChunkEvidence(linkId, evidence);
      created++;
    }
  }
  return created;
}

export async function createLinksForAll(
  opts: { workspaceId?: string; limit?: number; verbose?: boolean } = {},
): Promise<{ items: number; links: number; failed: number }> {
  await ensureInit();
  const db = getLibsqlDb();
  const rows = await db
    .prepare(
      `SELECT id FROM work_items WHERE workspace_id = ? ORDER BY created_at DESC ${opts.limit ? 'LIMIT ?' : ''}`,
    )
    .all<{ id: string }>(opts.workspaceId ?? 'default', ...(opts.limit ? [opts.limit] : []));

  // Per-item try/catch with brief yield every batch — a single libSQL
  // ECONNRESET shouldn't kill the whole rebuild. setImmediate yield gives
  // the event loop a chance to recover from transient socket pressure.
  let totalLinks = 0;
  let failed = 0;
  let i = 0;
  for (const row of rows) {
    i++;
    try {
      totalLinks += await createLinksForItem(row.id);
    } catch (err) {
      failed += 1;
      if (opts.verbose) {
        console.warn(`[crossref] item ${row.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (i % 25 === 0) {
      if (opts.verbose) {
        process.stdout.write(`  [${i}/${rows.length}] links=${totalLinks} failed=${failed}\r`);
      }
      // Yield to the event loop so socket buffers can flush.
      await new Promise<void>((res) => setImmediate(res));
    }
  }
  if (opts.verbose) process.stdout.write('\n');
  return { items: rows.length, links: totalLinks, failed };
}
