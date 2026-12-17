import { getLibsqlDb } from './db/libsql';
import { authAliases, type AuthIdentity } from './sync/identity';

interface Snapshot {
  totalItems: number;
  totalDecisions: number;
  lastSyncedAt: string | null;
  openActionItems: number;
  openAnomalies: number;
}

interface ActivityRow {
  id: string;
  source_id: string;
  title: string;
  source: string;
  status: string | null;
  url: string | null;
  updated_at: string | null;
}

const PRIORITY_ORDER: Record<string, number> = { p0: 0, p1: 1, p2: 2, p3: 3 };

interface OpenItem {
  id: string;
  source_id: string;
  title: string;
  status: string | null;
  url: string | null;
  ai_priority: string | null;
}

interface OpenActionItem {
  id: string;
  text: string;
  ai_priority: string | null;
  user_priority: string | null;
  due_at: string | null;
  source_item_id: string;
  source_title: string;
}

interface OwnedGoal {
  id: string;
  name: string;
  target_metric: string | null;
  target_value: number | null;
  target_at: string | null;
  ai_confidence: number | null;
  derived_from: string;
  done_count: number;
  total_count: number;
}

interface OpenAnomaly {
  id: string;
  scope: string;
  kind: string;
  severity: number;
  explanation: string | null;
}

// Only called with the authenticated user's resolved workspace. Read a consistent
// snapshot in one libSQL request, including aliases for pre-onboarding accounts.
export async function dashboardSnapshot(workspaceId: string, user: AuthIdentity) {
  // SQLite CROSS JOIN fixes loop order. Start with this workspace for action
  // counts and each goal's tags for progress, avoiding global scans.
  const [items, decisions, sync, actions, anomalies, recent, assigned, personal, goals, alerts] =
    await getLibsqlDb().raw.batch([
    {sql: `SELECT COUNT(*) AS c FROM work_items wi WHERE wi.workspace_id = ?`, args: [workspaceId]},
    {sql: `SELECT COUNT(*) AS c FROM decisions d
         JOIN work_items wi ON wi.id = d.item_id
         WHERE wi.workspace_id = ?`, args: [workspaceId]},
    {sql: `SELECT MAX(last_sync_completed_at) AS at
         FROM workspace_connector_configs
         WHERE workspace_id = ? AND last_sync_status = 'success'`, args: [workspaceId]},
    {sql: `SELECT COUNT(*) AS c FROM work_items wi
         CROSS JOIN action_items ai ON wi.id = ai.source_item_id
         WHERE ai.state = 'open' AND wi.workspace_id = ?`, args: [workspaceId]},
    {sql: `SELECT COUNT(*) AS c FROM anomalies
         WHERE workspace_id = ? AND resolved_at IS NULL AND dismissed_by_user = 0`, args: [workspaceId]},
    {sql: `SELECT wi.id, wi.source_id, wi.title, wi.source, wi.status, wi.url, wi.updated_at
         FROM work_items wi
         WHERE wi.workspace_id = ?
         ORDER BY COALESCE(wi.updated_at, wi.created_at) DESC, wi.id
         LIMIT 10`, args: [workspaceId]},
    {sql: `SELECT wi.id, wi.source_id, wi.title, wi.status, wi.url,
              (SELECT ai_priority FROM action_items
               WHERE source_item_id = wi.id AND state = 'open'
               ORDER BY ai_priority ASC LIMIT 1) AS ai_priority
       FROM work_items wi
       WHERE wi.source = 'jira'
         AND wi.status IN ('active','open')
         AND CASE WHEN json_valid(wi.metadata) THEN json_extract(wi.metadata, '$.is_mine') END = 1
         AND wi.workspace_id = ?
       ORDER BY COALESCE(wi.updated_at, wi.created_at) DESC, wi.id
       LIMIT 50`, args: [workspaceId]},
    {sql: `SELECT ai.id, ai.text, ai.ai_priority, ai.user_priority, ai.due_at,
                ai.source_item_id, wi.title AS source_title
         FROM action_items ai
         JOIN work_items wi ON wi.id = ai.source_item_id
         WHERE ai.state = 'open'
           AND LOWER(COALESCE(ai.assignee, '')) IN (SELECT LOWER(TRIM(alias)) FROM workspace_user_aliases
             WHERE workspace_id = ? AND auth_user_id = ?
             UNION ALL SELECT value FROM json_each(?))
           AND wi.workspace_id = ?
         ORDER BY COALESCE(ai.user_priority, ai.ai_priority, 'p9') ASC,
                  ai.due_at ASC NULLS LAST
         LIMIT 20`, args: [workspaceId, user.id, JSON.stringify(authAliases(user)), workspaceId]},
    {sql: `SELECT g.id, g.name, g.target_metric, g.target_value, g.target_at,
              g.ai_confidence, g.derived_from,
              (SELECT COUNT(*) FROM item_tags it CROSS JOIN work_items wi ON wi.id = it.item_id
                 WHERE it.tag_id = g.id AND wi.status IN ('done','closed','resolved')
                   AND wi.workspace_id = ?) AS done_count,
              (SELECT COUNT(*) FROM item_tags it CROSS JOIN work_items wi ON wi.id = it.item_id
                 WHERE it.tag_id = g.id AND wi.workspace_id = ?) AS total_count
       FROM goals g
       WHERE g.workspace_id = ?
         AND g.owner_user_id = ?
         AND g.status = 'active'
       ORDER BY g.target_at ASC NULLS LAST`, args: [workspaceId, workspaceId, workspaceId, user.id]},
    {sql: `SELECT id, scope, kind, severity, explanation
       FROM anomalies
       WHERE workspace_id = ?
         AND resolved_at IS NULL
         AND dismissed_by_user = 0
       ORDER BY severity DESC
       LIMIT 5`, args: [workspaceId]},
    ], 'read');
  const myItems = assigned.rows as unknown as OpenItem[];
  myItems.sort((a, b) => {
    const pa = PRIORITY_ORDER[a.ai_priority ?? 'p3'] ?? 3;
    const pb = PRIORITY_ORDER[b.ai_priority ?? 'p3'] ?? 3;
    return pa - pb;
  });

  const snapshot: Snapshot = {
    totalItems: Number(items.rows[0].c),
    totalDecisions: Number(decisions.rows[0].c),
    lastSyncedAt: sync.rows[0].at as string | null,
    openActionItems: Number(actions.rows[0].c),
    openAnomalies: Number(anomalies.rows[0].c),
  };
  return {
    snapshot,
    activity: recent.rows as unknown as ActivityRow[],
    tracker: {
      myItems: myItems.slice(0, 8),
      myActions: personal.rows as unknown as OpenActionItem[],
      ownedGoals: goals.rows as unknown as OwnedGoal[],
      openAnomalies: alerts.rows as unknown as OpenAnomaly[],
    },
  };
}

export type TrackerData = Awaited<ReturnType<typeof dashboardSnapshot>>['tracker'];
