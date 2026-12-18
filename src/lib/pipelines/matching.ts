/**
 * Pipeline-link matching — Phase D of founder-workspace spec (section 4.2).
 *
 * Given a freshly-ingested work_item from gmail/gcal/gdrive, return candidate
 * (pipeline_table, pipeline_row_id) matches. Domain/email/title heuristics
 * only — no vector similarity in v1.
 *
 * The caller (sync persistence hook) is responsible for INSERT OR IGNORE'ing
 * the returned matches into pipeline_links and recomputing last_touch.
 */

import {customStore} from '../db/stores';

export type PipelineTable = 'deals' | 'investors' | 'people';
export type PipelineMatchReason = 'domain_match' | 'email_match' | 'title_match' | 'manual';

export interface PipelineMatch {
  table: PipelineTable;
  rowId: string;
  reason: PipelineMatchReason;
  confidence: number;
}

interface MatchItem {
  source: string;
  source_id: string;
  title: string;
  metadata: Record<string, unknown>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function extractEmails(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim().toLowerCase();
    if (EMAIL_RE.test(trimmed)) out.push(trimmed);
  }
  return out;
}

function emailsToDomains(emails: string[]): string[] {
  const set = new Set<string>();
  for (const e of emails) {
    const at = e.lastIndexOf('@');
    if (at < 0) continue;
    const dom = e.slice(at + 1);
    if (dom) set.add(dom);
  }
  return Array.from(set);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Upsert a match into the accumulator, taking the max confidence per
 * (table, rowId) and preferring the more specific reason if confidence ties.
 */
function addMatch(
  acc: Map<string, PipelineMatch>,
  table: PipelineTable,
  rowId: string,
  reason: PipelineMatchReason,
  confidence: number,
): void {
  const key = `${table}::${rowId}`;
  const next: PipelineMatch = { table, rowId, reason, confidence: clamp01(confidence) };
  const prev = acc.get(key);
  if (!prev) {
    acc.set(key, next);
    return;
  }
  if (next.confidence > prev.confidence) {
    acc.set(key, next);
  }
}

function boostMatch(
  acc: Map<string, PipelineMatch>,
  table: PipelineTable,
  rowId: string,
  delta: number,
): void {
  const key = `${table}::${rowId}`;
  const prev = acc.get(key);
  if (!prev) return;
  prev.confidence = clamp01(prev.confidence + delta);
}

/**
 * Query each pipeline table for rows whose indexed lookup column matches one
 * of the candidate domains/emails. Wrapped in try/catch so missing tables
 * (workspace doesn't have the founder preset) are non-fatal.
 */
async function queryMatches(owner: string, domains: string[], emails: string[]) {
  const rows = await customStore.matches(owner,domains,emails);
  return {
    deals: rows.filter(r => r.table_id === 'deals'),
    investors: rows.filter(r => r.table_id === 'investors'),
    candidates: rows.filter(r => r.table_id === 'people'),
  };
}

async function matchGmail(workspaceId: string, item: MatchItem, acc: Map<string, PipelineMatch>): Promise<void> {
  const participants = extractEmails(item.metadata.participants);
  if (participants.length === 0) return;

  const domains = emailsToDomains(participants);
  const { deals, investors, candidates } = await queryMatches(workspaceId, domains, participants);

  for (const d of deals) addMatch(acc, 'deals', d.id, 'domain_match', 0.8);
  for (const i of investors) addMatch(acc, 'investors', i.id, 'email_match', 0.9);
  for (const c of candidates) addMatch(acc, 'people', c.id, 'email_match', 0.9);
}

async function matchGcal(workspaceId: string, item: MatchItem, acc: Map<string, PipelineMatch>): Promise<void> {
  const attendees = extractEmails(item.metadata.attendees);
  if (attendees.length === 0) return;

  const domains = emailsToDomains(attendees);
  const { deals, investors, candidates } = await queryMatches(workspaceId, domains, attendees);

  const dealRe = /intro|demo|sync|kickoff/i;
  const candRe = /interview|onsite|screen/i;
  const invRe = /diligence|partner meeting|term sheet/i;
  const titleHint = {
    deal: dealRe.test(item.title),
    candidate: candRe.test(item.title),
    investor: invRe.test(item.title),
  };

  for (const d of deals) {
    addMatch(acc, 'deals', d.id, 'domain_match', 0.7);
    if (titleHint.deal) boostMatch(acc, 'deals', d.id, 0.1);
  }
  for (const i of investors) {
    addMatch(acc, 'investors', i.id, 'email_match', 0.85);
    if (titleHint.investor) boostMatch(acc, 'investors', i.id, 0.1);
  }
  for (const c of candidates) {
    addMatch(acc, 'people', c.id, 'email_match', 0.85);
    if (titleHint.candidate) boostMatch(acc, 'people', c.id, 0.1);
  }
}

async function matchGdrive(workspaceId: string, item: MatchItem, acc: Map<string, PipelineMatch>): Promise<void> {
  const owners = extractEmails(item.metadata.owners);
  const domains = emailsToDomains(owners);

  if (owners.length > 0 || domains.length > 0) {
    const { deals, investors, candidates } = await queryMatches(workspaceId, domains, owners);
    for (const d of deals) addMatch(acc, 'deals', d.id, 'domain_match', 0.6);
    for (const i of investors) addMatch(acc, 'investors', i.id, 'email_match', 0.6);
    for (const c of candidates) addMatch(acc, 'people', c.id, 'email_match', 0.6);
  }

  // Title-name match against deals.name. We need a per-row regex test, so
  // fetching name+id once for the workspace's deals is unavoidable. Cap at
  // a sane limit to keep the query bounded; founders won't have thousands.
  if (item.title) {
    try {
      const rows = await customStore.dealNames(workspaceId);
      for (const r of rows ?? []) {
        const re = new RegExp(`\\b${escapeRegex(r.name)}\\b`, 'i');
        if (re.test(item.title)) {
          addMatch(acc, 'deals', r.id, 'title_match', 0.7);
        }
      }
    } catch {
      // table missing
    }
  }
}

/**
 * Match a freshly-ingested item to pipeline rows.
 *
 * @param item         the source-mapped work item to match against pipelines.
 *
 * Returns an empty array for any source that isn't gmail/gcal/gdrive.
 * Multiple matches are allowed (a thread can match both a deal and an investor).
 */
export async function matchItemToPipelineRows(
  workspaceId: string,
  item: MatchItem,
): Promise<PipelineMatch[]> {
  const acc = new Map<string, PipelineMatch>();

  switch (item.source) {
    case 'gmail':
      await matchGmail(workspaceId, item, acc);
      break;
    case 'gcal':
      await matchGcal(workspaceId, item, acc);
      break;
    case 'gdrive':
      await matchGdrive(workspaceId, item, acc);
      break;
    default:
      return [];
  }

  return Array.from(acc.values());
}
