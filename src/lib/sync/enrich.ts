import { ensureSchemaAsync } from '../db/init-schema-async';
import { getLibsqlDb } from '../db/libsql';
import { runPrompt } from '../ai/runner';
import { getWorkspaceConfig, getWorkspaceConfigCached } from '../workspace-config';

export type TraceRole = string | null;

export type Substance =
  | 'bug'
  | 'feature'
  | 'refactor'
  | 'docs'
  | 'infra'
  | 'process'
  | 'research'
  | null;

const SUBSTANCES: ReadonlyArray<Exclude<Substance, null>> = [
  'bug', 'feature', 'refactor', 'docs', 'infra', 'process', 'research',
];

interface EnrichmentResult {
  summary: string;
  trace_role: TraceRole;
  substance: Substance;
  topics: string[];
  entities: string[];
  goals: string[];
}

let _initPromise: Promise<void> | null = null;
async function ensureInit(): Promise<void> {
  if (!_initPromise) _initPromise = ensureSchemaAsync();
  return _initPromise;
}

async function buildSystemPrompt(workspaceId: string): Promise<string> {
  const db = getLibsqlDb();
  const config = await getWorkspaceConfig(workspaceId);
  const goals = await db
    .prepare(
      "SELECT id, name, description FROM goals WHERE workspace_id = ? AND status = 'active' ORDER BY sort_order",
    )
    .all<{ id: string; name: string; description: string }>(workspaceId);

  const goalList = goals.map((g) => `- "${g.id}": ${g.name} — ${g.description}`).join('\n');
  const stages = config.lifecycle.stages
    .map((stage) => {
      const legacy = stage.legacyIds?.length ? ` Legacy equivalents: ${stage.legacyIds.join(', ')}.` : '';
      return `   - "${stage.id}": ${stage.label} — ${stage.description}${legacy}`;
    })
    .join('\n');
  const sourceKinds = Object.entries(config.sources)
    .map(([id, source]) => `- ${id}: ${source.label} (${source.kind})`)
    .join('\n');

  return `You are classifying a work item in a configurable organizational work-trace system. A work item may come from a tracker, communication tool, document system, meeting transcript, code host, approval system, case tool, CRM, or another configured source.

Configured source registry:
${sourceKinds}

Return a single JSON object (no markdown fences, no commentary) with these fields:

1. "summary": concise 1-2 sentence summary of what this item is about.

2. "trace_role": where does this item sit in the configured lifecycle? Pick exactly ONE of:
${stages}
   - "null": noise, small talk, pure status updates — doesn't fit any lifecycle stage

3. "substance": what is this item ABOUT? Pick exactly ONE of:
   - "bug": fixing broken behavior
   - "feature": adding new capability
   - "refactor": restructuring without behavior change
   - "docs": documentation
   - "infra": CI/CD, deploy, platform, tooling
   - "process": team process, ceremonies, planning
   - "research": investigation, prototyping, exploration
   - "null": doesn't fit any category

4. "topics": 2-5 topic tags (lowercase, hyphenated). Examples: auth, pipeline, vendor-pay, api-gateway, deployment, testing.

5. "entities": important mentioned entities in plain text. Array of strings. Use generic named concepts rather than source-specific assumptions.

6. "goals": zero or more strategic goal IDs this item genuinely fits. Use IDs from this list only:
${goalList}

Return ONLY valid JSON, no markdown fences, no explanation.`;
}

async function classifyItem(
  workspaceId: string,
  systemPrompt: string,
  title: string,
  source: string,
  itemType: string,
  body: string | null,
): Promise<EnrichmentResult | null> {
  const content = [
    `Source: ${source}`,
    `ContentType: ${itemType}`,
    `Title: ${title}`,
    body ? `Body: ${body.slice(0, 3000)}` : null,
  ].filter(Boolean).join('\n\n');

  try {
    const { text: rawText } = await runPrompt({
      task: 'enrich',
      workspaceId,
      maxOutputTokens: 600,
      system: systemPrompt,
      prompt: content,
    });
    const text = rawText.trim();
    if (!text) return null;

    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;

    const parsed = JSON.parse(jsonMatch[0]);
    const allowedTraceRoles = getWorkspaceConfigCached(workspaceId).lifecycle.stages.map((s) => s.id);

    const traceRole = normalizeEnum<string>(parsed.trace_role, allowedTraceRoles);
    const substance = normalizeEnum<Exclude<Substance, null>>(parsed.substance, SUBSTANCES);

    return {
      summary: String(parsed.summary || '').trim(),
      trace_role: traceRole,
      substance: substance,
      topics: Array.isArray(parsed.topics)
        ? parsed.topics.map((t: unknown) => String(t).toLowerCase().trim()).filter(Boolean)
        : [],
      entities: Array.isArray(parsed.entities)
        ? parsed.entities.map((e: unknown) => String(e).trim()).filter(Boolean)
        : [],
      goals: Array.isArray(parsed.goals) ? parsed.goals.map((g: unknown) => String(g)) : [],
    };
  } catch (err: any) {
    // Includes the routed backend in the message so the operator can tell
    // whether SDK quota or CLI failure caused it.
    console.error(`  enrich error: ${err.message}`);
    return null;
  }
}

function normalizeEnum<T extends string>(value: unknown, allowed: ReadonlyArray<T>): T | null {
  if (typeof value !== 'string') return null;
  const v = value.toLowerCase().trim();
  if (v === '' || v === 'null' || v === 'none') return null;
  const hit = allowed.find((a) => a === v);
  return hit ?? null;
}

// Legacy tags have global name uniqueness. Never attach another owner's tag
// if an insert collides. Goal references must also belong to this workspace.
async function storeTags(workspaceId:string,itemId:string,result:EnrichmentResult) {
  const db=getLibsqlDb();
  const tags = [
    ...result.topics.slice(0,12).map(name=>({name,category:'topic'})),
    ...result.entities.slice(0,12).map(name=>({name,category:'entity'})),
  ].map(t=>({...t,name:t.name.toLowerCase().trim()})).filter(t=>t.name.length>=2);
  const values=JSON.stringify(tags);
  const goals=JSON.stringify(result.goals.slice(0,12));
  await db.raw.batch([
    {sql:`INSERT OR IGNORE INTO tags(id,name,category,workspace_id)
        SELECT ?||':'||json_extract(value,'$.category')||':'||json_extract(value,'$.name'),
          json_extract(value,'$.name'),json_extract(value,'$.category'),? FROM json_each(?)`,
     args:[workspaceId,workspaceId,values]},
    {sql:`INSERT OR IGNORE INTO item_tags(item_id,tag_id,confidence)
        SELECT ?,t.id,1.0 FROM json_each(?) j JOIN tags t ON t.workspace_id=?
          AND t.name=json_extract(j.value,'$.name') AND t.category=json_extract(j.value,'$.category')`,
     args:[itemId,values,workspaceId]},
    {sql:`DELETE FROM item_tags WHERE item_id=? AND tag_id IN
        (SELECT id FROM tags WHERE workspace_id=? AND category='goal')`,args:[itemId,workspaceId]},
    {sql:`INSERT OR IGNORE INTO tags(id,name,category,workspace_id)
        SELECT id,name,'goal',workspace_id FROM goals WHERE workspace_id=? AND status='active'
          AND id IN (SELECT value FROM json_each(?))`,args:[workspaceId,goals]},
    {sql:`INSERT OR IGNORE INTO item_tags(item_id,tag_id,confidence)
        SELECT ?,g.id,1.0 FROM goals g JOIN tags t ON g.id=t.id AND g.workspace_id=t.workspace_id
        WHERE g.workspace_id=? AND g.status='active' AND t.category='goal'
          AND g.id IN (SELECT value FROM json_each(?))`,args:[itemId,workspaceId,goals]},
  ],'write');
}

function computeTraceEventAt(item: {
  source: string;
  status: string | null;
  metadata: string | null;
  created_at: string;
  updated_at: string | null;
}): string {
  if (item.source === 'github' && item.status === 'merged') {
    if (item.metadata) {
      try {
        const m = JSON.parse(item.metadata);
        if (m.merged_at) return String(m.merged_at);
      } catch {}
    }
    if (item.updated_at) return item.updated_at;
  }
  return item.created_at;
}

export async function enrichItem(workspaceId:string,itemId:string,systemPrompt:string):Promise<boolean> {
  return (await classifyStoredItem(workspaceId,itemId,systemPrompt,classifyItem))==='enriched';
}

export async function enrichPendingItem(workspaceId:string,itemId:string,classify=classifyItem) {
  return classifyStoredItem(workspaceId,itemId,undefined,classify);
}

async function classifyStoredItem(workspaceId:string,itemId:string,systemPrompt:string|undefined,classify:typeof classifyItem):
  Promise<'enriched'|'skipped'|'failed'> {
  const pending=systemPrompt===undefined;

  const db = getLibsqlDb();
  const item = (await db
    .prepare(
      `SELECT id, title, body, source, item_type, status, metadata, created_at, updated_at
       FROM work_items WHERE id = ? AND workspace_id = ? ${pending?'AND enriched_at IS NULL':''}`,
    )
    .get(itemId, workspaceId)) as any;
  if (!item) return 'skipped';

  const result = await classify(workspaceId, systemPrompt ?? await buildSystemPrompt(workspaceId), item.title, item.source, item.item_type, item.body);
  if (!result) return 'failed';

  const traceEventAt = computeTraceEventAt(item);

  const written = await db.prepare(`UPDATE work_items
    SET summary=?, trace_role=?, substance=?, trace_event_at=?, enriched_at=datetime('now')
    WHERE id=? AND workspace_id=? AND title IS ? AND body IS ? AND metadata IS ? AND status IS ?
      ${pending?'AND enriched_at IS NULL':''}`)
    .run(result.summary,result.trace_role,result.substance,traceEventAt,itemId,workspaceId,
      item.title,item.body,item.metadata,item.status);
  if (!written.changes) return 'skipped';
  await storeTags(workspaceId,itemId,result);
  return 'enriched';
}

export async function enrichAll(
  options: { workspaceId?: string; limit?: number; force?: boolean; concurrency?: number } = {},
): Promise<{ enriched: number; failed: number; total: number }> {
  await ensureInit();
  const db = getLibsqlDb();

  // Default to 'default' workspace when not provided — preserves the prior
  // behavior of CLI scripts (process.ts, enrich.ts) that don't carry
  // workspace context. Inngest sync paths that DO know the workspace pass
  // it through enrichItemFully (the rich variant) instead.
  const workspaceId = options.workspaceId ?? 'default';
  const limit = options.limit ?? 1000;
  const concurrency = options.concurrency ?? 5;
  const whereClause = options.force ? '' : 'AND enriched_at IS NULL';

  const items = await db
    .prepare(`SELECT id, title FROM work_items WHERE workspace_id=? ${whereClause} ORDER BY created_at DESC LIMIT ?`)
    .all<{ id: string; title: string }>(workspaceId, limit);

  console.log(`  ${items.length} items to enrich (concurrency: ${concurrency})`);
  if (items.length === 0) {
    console.log('  All items already enriched. Use --force to re-enrich.');
    return { enriched: 0, failed: 0, total: 0 };
  }

  const systemPrompt = await buildSystemPrompt(workspaceId);
  const result = { enriched: 0, failed: 0, total: items.length };

  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    const promises = batch.map(async (item, j) => {
      const idx = i + j + 1;
      process.stdout.write(`  [${idx}/${items.length}] ${item.title.slice(0, 55)}...`);
      const success = await enrichItem(workspaceId, item.id, systemPrompt);
      console.log(success ? ' OK' : ' FAIL');
      return success;
    });
    const results = await Promise.all(promises);
    for (const success of results) success ? result.enriched++ : result.failed++;
  }

  return result;
}
