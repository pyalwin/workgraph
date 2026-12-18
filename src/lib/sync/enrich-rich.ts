// One structured model call per pending Jira ticket. The summary, labels,
// goals, entity mentions and item signals commit in a single transaction.
import { generateObject } from 'ai';
import { jiraEnrichmentStore } from '../db/stores';
import { z } from 'zod';
import { ensureSchemaAsync } from '../db/init-schema-async';
import { getLibsqlDb } from '../db/libsql';
import { getModel } from '../ai';
import { getWorkspaceConfig } from '../workspace-config';

let _initPromise: Promise<void> | null = null;
async function ensureInit(): Promise<void> {
  if (!_initPromise) _initPromise = ensureSchemaAsync();
  return _initPromise;
}

// ─── Schema returned by the AI ────────────────────────────────────────────

const EnrichmentSchema = z.object({
  summary: z.string().describe('1–2 sentence neutral summary of what this item is about'),
  trace_role: z.string().nullable().describe('Lifecycle stage id from the workspace config, or null'),
  substance: z.enum(['bug', 'feature', 'refactor', 'docs', 'infra', 'process', 'research']).nullable(),
  topics: z.array(z.string()).describe('2–5 lowercase hyphenated topic tags'),
  entities: z
    .array(
      z.object({
        type: z.enum(['theme', 'capability', 'system', 'decision', 'risk', 'effort_signal']),
        canonical_form: z.string().describe('Stable normalized name'),
        surface_form: z.string().describe('How it appears in the source text'),
      }),
    )
    .describe('Characteristic entities that turn this into a graph-quality node'),
  anomaly_signals: z
    .array(
      z.object({
        kind: z.enum([
          'stale',
          'churning',
          'scope_creep',
          'priority_inversion',
          'deadline_risk',
          'owner_gap',
        ]),
        severity: z.number().min(0).max(1),
        evidence: z.string().describe('1-line explanation of why this fired'),
      }),
    )
    .describe('Per-item anomaly flags. Empty if nothing is wrong.'),
  goals: z.array(z.string()).describe('Strategic goal IDs from the configured list'),
});

type Enrichment = z.infer<typeof EnrichmentSchema>;

// ─── Prompt ───────────────────────────────────────────────────────────────

async function buildSystemPrompt(workspaceId: string): Promise<string> {
  const db = getLibsqlDb();
  const config = await getWorkspaceConfig(workspaceId);
  const goals = await db
    .prepare(
      "SELECT id, name, description FROM goals WHERE workspace_id = ? AND status = 'active' ORDER BY sort_order",
    )
    .all<{ id: string; name: string; description: string }>(workspaceId);

  const goalList = goals.map((g) => `- "${g.id}": ${g.name} — ${g.description}`).join('\n') || '(none)';
  const stages = config.lifecycle.stages
    .map((s) => `   - "${s.id}": ${s.label} — ${s.description}`)
    .join('\n');
  const sourceKinds = Object.entries(config.sources)
    .map(([id, s]) => `- ${id}: ${s.label} (${s.kind})`)
    .join('\n');

  return `You enrich a single work item — a Jira ticket, Slack thread, Notion page, GitHub PR, meeting note, etc. — into a graph-quality node.

Configured sources:
${sourceKinds}

Configured strategic goals (use IDs only):
${goalList}

Lifecycle stages for trace_role:
${stages}
   - null: noise / status updates / doesn't fit any stage

Substance options: bug | feature | refactor | docs | infra | process | research | null

Entity types to extract (only when genuinely present — skip if uncertain):
   - theme:          high-level topic ("billing rewrite", "v2 schema")
   - capability:     product capability touched ("invoice approval", "sso")
   - system:         technical surface ("api-gateway", "ingest-worker")
   - decision:       a decision made or asked about
   - risk:           blocker / dependency / regulatory concern
   - effort_signal:  explicit estimate or implicit "this will take a while" cue

Anomaly signals (only flag what's evident from THIS item alone — workspace-wide
scans run separately):
   - stale: status active but no progress signal in body for 14+ days
   - churning: many comments, no resolution
   - scope_creep: body has grown materially while still active
   - priority_inversion: low-priority blocking high-priority
   - deadline_risk: explicit deadline at risk per the text
   - owner_gap: no owner / contradictory ownership

Be conservative — empty arrays when nothing genuine. Don't fabricate entities,
action items, or anomalies to fill quota.`;
}

/** Share only this owner's prompt for the lifetime of one worker step. */
export async function enrichJiraGroup(ids: string[], workspaceId: string) {
  let prompt: Promise<string> | undefined;
  const system = () => (prompt ??= buildSystemPrompt(workspaceId));
  const results = await Promise.all(ids.map((id) => enrichItemFully(id, workspaceId, system)));
  return results.filter((r) => r.ok).length;
}

export async function enrichItemFully(
  itemId: string,
  workspaceId: string,
  system = () => buildSystemPrompt(workspaceId),
): Promise<{ ok: true; enrichment: Enrichment } | { ok: false; error: string }> {
  await ensureInit();
  const item = await jiraEnrichmentStore.pending(workspaceId, itemId);
  if (!item) return { ok: false, error: 'item not pending' };

  const content = [
    'Source: jira',
    `ContentType: ${item.item_type}`,
    `Title: ${item.title}`,
    item.body ? `Body: ${item.body.slice(0, 8000)}` : null,
  ]
    .filter(Boolean)
    .join('\n\n');

  let result: Enrichment;
  try {
    const { object } = await generateObject({
      model: getModel('enrich', workspaceId),
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(45_000),
      maxOutputTokens: 2000,
      system: await system(),
      schema: EnrichmentSchema,
      prompt: content,
    });
    result = object;
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'AI call failed' };
  }

  const saved = await jiraEnrichmentStore.save(workspaceId, item, result);
  if (!saved) return { ok: false, error: 'item superseded' };
  return { ok: true, enrichment: result };
}
