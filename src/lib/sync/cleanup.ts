import { ensureSchemaAsync } from '../db/init-schema-async';
import { getLibsqlDb } from '../db/libsql';

export interface CleanupResult {
  source: string;
  itemsDeleted: number;
  versionsDeleted: number;
  tagsDeleted: number;
  linksDeleted: number;
  chunksDeleted: number;
  workstreamItemsDeleted: number;
  decisionItemsDeleted: number;
  entityMentionsDeleted: number;
}

export interface SourceDataStats {
  source: string;
  itemCount: number;
  oldestSyncedAt: string | null;
  newestSyncedAt: string | null;
  sharedWith: string[];
}

export async function getSourceDataStats(source: string, workspaceId: string): Promise<SourceDataStats> {
  await ensureSchemaAsync();
  const stats = await getLibsqlDb().prepare(
    'SELECT COUNT(*) itemCount, MIN(synced_at) oldestSyncedAt, MAX(synced_at) newestSyncedAt FROM work_items WHERE source=? AND workspace_id=?',
  ).get<Omit<SourceDataStats, 'source' | 'sharedWith'>>(source, workspaceId);
  return { source, sharedWith: [], ...stats! };
}

export function itemDeletes(scope: 'source' | 'account') {
  const filter = scope === 'source' ? 'source=? AND workspace_id=?'
    : 'workspace_id IN (SELECT id FROM workspace_config WHERE auth_user_id=?)';
  const items = `(SELECT id FROM work_items WHERE ${filter})`;
  const chunks = '(SELECT id FROM item_chunks WHERE item_id IN ' + items + ')';
  const links = 'source_item_id IN ' + items + ' OR target_item_id IN ' + items;
  return {
    evidence: `DELETE FROM item_links_chunks WHERE link_id IN (SELECT id FROM links WHERE ${links})
      OR source_chunk_id IN ${chunks} OR target_chunk_id IN ${chunks}`,
    meta: `DELETE FROM chunk_embeddings_meta WHERE chunk_id IN ${chunks}`,
    vectors: `DELETE FROM chunk_vectors WHERE chunk_id IN ${chunks}`,
    linksDeleted: `DELETE FROM links WHERE ${links}`,
    decisionItemsDeleted: `DELETE FROM decision_items WHERE item_id IN ${items} OR decision_id IN (SELECT id FROM decisions WHERE item_id IN ${items})`,
    decisions: `DELETE FROM decisions WHERE item_id IN ${items}`,
    issueDecisions: `DELETE FROM issue_decisions WHERE issue_item_id IN ${items} OR trail_id IN (SELECT id FROM issue_trails WHERE issue_item_id IN ${items})`,
    trails: `DELETE FROM issue_trails WHERE issue_item_id IN ${items}`,
    candidates: `DELETE FROM orphan_pr_candidates WHERE candidate_item_id IN ${items}`,
    actions: `DELETE FROM action_items WHERE source_item_id IN ${items}`,
    versionsDeleted: `DELETE FROM work_item_versions WHERE item_id IN ${items}`,
    tagsDeleted: `DELETE FROM item_tags WHERE item_id IN ${items}`,
    workstreamItemsDeleted: `DELETE FROM workstream_items WHERE item_id IN ${items}`,
    entityMentionsDeleted: `DELETE FROM entity_mentions WHERE item_id IN ${items}`,
    empty: `DELETE FROM empty_chunk_items WHERE item_id IN ${items}`,
    chunksDeleted: `DELETE FROM item_chunks WHERE item_id IN ${items}`,
    itemsDeleted: `DELETE FROM work_items WHERE ${filter}`,
  };
}

export async function cleanupSourceData(source: string, workspaceId: string): Promise<CleanupResult> {
  await ensureSchemaAsync();
  const statements = {
    ...itemDeletes('source'),
    scopedPipeline: 'DELETE FROM scoped_pipeline_links WHERE item_source=? AND workspace_id=?',
    pipeline: 'DELETE FROM pipeline_links WHERE item_source=? AND workspace_id=?',
    reset: `UPDATE workspace_connector_configs SET last_sync_items=0, last_sync_completed_at=NULL,
      last_sync_started_at=NULL, last_sync_status=NULL, last_sync_error=NULL, last_sync_log=NULL,
      sync_marker=NULL, updated_at=datetime('now') WHERE source=? AND workspace_id=?`,
  };
  const results = await getLibsqlDb().raw.batch(Object.values(statements).map(sql => ({
    sql, args: Array.from({length: (sql.split('?').length - 1) / 2}, () => [source, workspaceId]).flat(),
  })), 'write');
  const count = (key: keyof typeof statements) => results[Object.keys(statements).indexOf(key)].rowsAffected;
  return { source, itemsDeleted: count('itemsDeleted'), versionsDeleted: count('versionsDeleted'),
    tagsDeleted: count('tagsDeleted'), linksDeleted: count('linksDeleted'), chunksDeleted: count('chunksDeleted'),
    workstreamItemsDeleted: count('workstreamItemsDeleted'), decisionItemsDeleted: count('decisionItemsDeleted'),
    entityMentionsDeleted: count('entityMentionsDeleted') };
}
