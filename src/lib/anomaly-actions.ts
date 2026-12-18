/**
 * Server-side helpers for "act on an anomaly" — turn an open anomaly into
 * either a tracked action item or a real Jira ticket, after the user has
 * verified the auto-flagged content.
 */
import { getLibsqlDb } from './db/libsql';

export interface AnomalyRow {
  id: string;
  workspace_id: string;
  scope: string;
  kind: string;
  severity: number;
  evidence_item_ids: string;
  explanation: string | null;
  detected_at: string;
  resolved_at: string | null;
  dismissed_by_user: number;
  action_item_id: string | null;
  jira_issue_key: string | null;
  handled_at: string | null;
  handled_note: string | null;
}

export async function loadAnomaly(workspaceId: string, anomalyId: string): Promise<AnomalyRow | null> {
  const db = getLibsqlDb();
  const row = await db
    .prepare(
      `SELECT id, workspace_id, scope, kind, severity, evidence_item_ids,
              explanation, detected_at, resolved_at, dismissed_by_user,
              action_item_id, jira_issue_key, handled_at, handled_note
       FROM anomalies WHERE workspace_id=? AND id=?`,
    )
    .get<AnomalyRow>(workspaceId, anomalyId);
  return row ?? null;
}

export async function resolveProjectKeyForAnomaly(anomaly: AnomalyRow): Promise<string | null> {
  if (anomaly.scope.startsWith('project:')) {
    const key = anomaly.scope.slice('project:'.length).trim();
    return key || null;
  }
  if (anomaly.scope.startsWith('item:')) {
    const itemId = anomaly.scope.slice('item:'.length);
    const db = getLibsqlDb();
    const row = await db
      .prepare(
        `WITH item AS (
           SELECT workspace_id,source, CASE WHEN json_valid(metadata) THEN
             coalesce(json_extract(metadata,'$.project'),json_extract(metadata,'$.entity_key')) END ref
           FROM work_items WHERE workspace_id=? AND id=?
         )
         SELECT coalesce(c.project_key,i.ref) AS project_key FROM item i
         LEFT JOIN project_connectors c ON c.workspace_id=i.workspace_id AND c.kind=i.source AND c.ref=i.ref`,
      )
      .get<{ project_key: string | null }>(anomaly.workspace_id, itemId);
    return row?.project_key ?? null;
  }
  return null;
}

export async function resolveProjectHubId(workspaceId: string, projectKey: string): Promise<string | null> {
  const db = getLibsqlDb();
  const row = await db
    .prepare(
      `SELECT id FROM work_items WHERE workspace_id=? AND source IN ('jira','manual') AND source_id=? ORDER BY source LIMIT 1`,
    )
    .get<{ id: string }>(workspaceId, `project:${projectKey}`);
  return row?.id ?? null;
}

export interface AnomalyEvidenceRow {
  id: string;
  source_id: string;
  title: string;
  url: string | null;
}

export async function loadAnomalyEvidence(anomaly: AnomalyRow): Promise<AnomalyEvidenceRow[]> {
  let ids: string[] = [];
  try {
    const parsed = JSON.parse(anomaly.evidence_item_ids ?? '[]');
    if (Array.isArray(parsed)) ids = parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    // ignore malformed evidence
  }
  if (anomaly.scope.startsWith('item:')) ids.unshift(anomaly.scope.slice('item:'.length));
  if (ids.length === 0) return [];
  const db = getLibsqlDb();
  const placeholders = ids.map(() => '?').join(',');
  const rows = await db
    .prepare(
      `SELECT id, source_id, title, url FROM work_items WHERE workspace_id=? AND id IN (${placeholders})`,
    )
    .all<AnomalyEvidenceRow>(anomaly.workspace_id, ...ids);
  const map = new Map(rows.map((r) => [r.id, r]));
  const ordered: AnomalyEvidenceRow[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const hit = map.get(id);
    if (hit) ordered.push(hit);
  }
  return ordered;
}
