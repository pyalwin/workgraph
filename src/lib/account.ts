import { decrypt } from './crypto';
import { itemDeletes } from './sync/cleanup';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';
import { revokeOauthToken } from '@/lib/oauth/refresh';
import { deleteWorkosUser } from '@/lib/workos-admin';

export interface AccountDeletionResult {
  ok: boolean;
  workosUserDeleted: boolean;
  workspaceDeleted: boolean;
  workItemsDeleted: number;
  warnings: string[];
}

export async function deleteUserAccount(authUserId: string): Promise<AccountDeletionResult> {
  if (!authUserId) {
    throw new Error('deleteUserAccount: authUserId is required');
  }

  const warnings: string[] = [];
  await ensureSchemaAsync();
  const db = getLibsqlDb();

  // Resolve ownership inside the write transaction. Never use configuration
  // values as table names or infer ownership of unassigned legacy records.
  const scope = 'workspace_id IN (SELECT id FROM workspace_config WHERE auth_user_id=?)';
  const items = itemDeletes('account');
  const statements = [
    `SELECT source, access_token_enc AS token FROM oauth_tokens WHERE ${scope}
     UNION ALL SELECT 'google', refresh_enc FROM google_briefings WHERE ${scope}`,
    ...Object.values(items),
    `DELETE FROM item_tags WHERE tag_id IN (SELECT id FROM tags WHERE ${scope})`,
    `DELETE FROM entity_mentions WHERE entity_id IN (SELECT id FROM entities WHERE ${scope})`,
    `DELETE FROM metrics_snapshots WHERE goal_id IN (SELECT id FROM goals WHERE ${scope})`,
    `DELETE FROM projects WHERE goal_id IN (SELECT id FROM goals WHERE ${scope})`,
    `DELETE FROM chat_messages WHERE thread_id IN (SELECT id FROM chat_threads WHERE ${scope})`,
    `DELETE FROM almanac_doc_sections WHERE doc_id IN (SELECT id FROM almanac_docs WHERE ${scope})`,
    `DELETE FROM job_events WHERE job_id IN (SELECT id FROM agent_jobs WHERE ${scope})`,
    ...[
      'google_briefings', 'briefing_budget', 'oauth_state', 'oauth_tokens',
      'workspace_projects', 'workspace_sync_runs', 'workspace_connector_configs', 'workspace_agents', 'anomalies', 'pipeline_links', 'scoped_pipeline_links', 'custom_rows',
      'project_backlog_items', 'goals', 'chat_threads', 'tags', 'entities',
      'workspace_user_aliases', 'workspace_ai_usage', 'workspace_events', 'agent_pairing',
      'agent_jobs', 'agents', 'almanac_docs', 'project_github_configs', 'project_connectors',
    ].map(table => `DELETE FROM ${table} WHERE ${scope}`),
    'DELETE FROM sync_config WHERE id IN (SELECT id FROM workspace_config WHERE auth_user_id=?)',
    'DELETE FROM user_dismissals WHERE user_id=?',
    'DELETE FROM workspace_config WHERE auth_user_id=?',
  ];
  const results = await db.raw.batch(statements.map(sql => ({
    sql, args: Array(sql.split('?').length - 1).fill(authUserId),
  })), 'write');

  // No external side effects if the local transaction rolls back.
  await Promise.all(results[0].rows.map(async row => {
    try {
      await revokeOauthToken(String(row.source), decrypt(String(row.token)));
    } catch {
      warnings.push('Could not revoke a connection. Check access at the provider.');
    }
  }));
  const workosUserDeleted = await deleteWorkosUser(authUserId);
  return {
    ok: workosUserDeleted,
    workosUserDeleted,
    workspaceDeleted: results[results.length - 1].rowsAffected > 0,
    workItemsDeleted: results[statements.indexOf(items.itemsDeleted)].rowsAffected,
    warnings,
  };
}
