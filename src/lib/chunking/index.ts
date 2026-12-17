import { ensureSchemaAsync } from '../db/init-schema-async';
import { getLibsqlDb } from '../db/libsql';
import type { ChunkInput, WorkItemForChunking } from './util';
import { approxTokens, passesMinimum } from './util';
import { chunkNotion } from './notion';
import { chunkJira } from './jira';
import { chunkSlack } from './slack';
import { chunkGithub } from './github';
import { chunkMeeting } from './meeting';

export type { ChunkInput, ChunkType, WorkItemForChunking } from './util';
export { passesMinimum, approxTokens } from './util';

let _initPromise: Promise<void> | null = null;
async function ensureInit(): Promise<void> {
  if (!_initPromise) _initPromise = ensureSchemaAsync();
  return _initPromise;
}

export function chunkItem(item: WorkItemForChunking): ChunkInput[] {
  switch (item.source) {
    case 'notion':  return chunkNotion(item);
    case 'jira':    return chunkJira(item);
    case 'slack':   return chunkSlack(item);
    case 'github':  return chunkGithub(item);
    case 'meeting': return chunkMeeting(item);
    default:        return chunkGeneric(item);
  }
}

function chunkGeneric(item: WorkItemForChunking): ChunkInput[] {
  const text = [item.title, item.body].filter(Boolean).join('\n\n');
  if (!passesMinimum(text)) return [];
  return [{
    chunk_type: 'generic',
    chunk_text: text,
    position: 0,
    token_count: approxTokens(text),
  }];
}

/**
 * Delete existing chunks for an item and insert fresh ones.
 * Embeddings for old chunks become orphaned and are cleaned up in a separate pass.
 * Returns the inserted chunk IDs.
 */
export async function persistChunks(itemId: string, chunks: ChunkInput[]): Promise<number[]> {
  await ensureInit();
  const db = getLibsqlDb();
  const ids: number[] = [];

  // Sequential async — original was wrapped in db.transaction(). The cleanup
  // is idempotent on retry (DELETE WHERE item_id = ? + INSERTs); losing
  // atomicity here means a retry might leave duplicate chunks if the run
  // dies mid-INSERT, but the chunk-embed cron's "rechunk on replay" path
  // would just re-replace them.
  const stale = await db
    .prepare('SELECT id FROM item_chunks WHERE item_id = ?')
    .all<{ id: number }>(itemId);
  if (stale.length > 0) {
    const placeholders = stale.map(() => '?').join(',');
    const staleIds = stale.map(s => s.id);
    await db.prepare(`DELETE FROM chunk_vectors WHERE chunk_id IN (${placeholders})`).run(...staleIds);
    await db.prepare(`DELETE FROM chunk_embeddings_meta WHERE chunk_id IN (${placeholders})`).run(...staleIds);
    await db.prepare('DELETE FROM item_chunks WHERE item_id = ?').run(itemId);
  }

  const insertSql = `INSERT INTO item_chunks (item_id, chunk_type, chunk_text, position, token_count, metadata) VALUES (?, ?, ?, ?, ?, ?)`;
  for (const c of chunks) {
    const res = await db.prepare(insertSql).run(
      itemId,
      c.chunk_type,
      c.chunk_text,
      c.position,
      c.token_count ?? null,
      c.metadata ? JSON.stringify(c.metadata) : null,
    );
    ids.push(Number(res.lastInsertRowid));
  }

  return ids;
}

/**
 * Chunk every work_item that doesn't already have chunks (or force-rechunk if requested).
 * Returns aggregate counts.
 */
export async function chunkAllPending(opts: { workspaceId?: string; force?: boolean; limit?: number } = {}): Promise<{ items: number; chunks: number }> {
  await ensureInit();
  const db = getLibsqlDb();
  const limit = opts.limit ?? 100000;
  const force = opts.force ?? false;

  // Paginated load — pulling all candidate work_items (each up to 32KB
  // body + metadata) in one query overflows libSQL's response cap.
  // Step 1: collect candidate ids. Step 2: fetch full rows in batches.
  const idRows = await db
    .prepare(
      `SELECT wi.id FROM work_items wi
       WHERE ${opts.workspaceId ? 'wi.workspace_id=?' : '1=1'}
       ${force ? '' : 'AND NOT EXISTS (SELECT 1 FROM item_chunks ic WHERE ic.item_id=wi.id) AND NOT EXISTS (SELECT 1 FROM empty_chunk_items e WHERE e.item_id=wi.id)'}
       ORDER BY wi.created_at DESC
       LIMIT ?`,
    )
    .all<{ id: string }>(...(opts.workspaceId ? [opts.workspaceId, limit] : [limit]));

  const BATCH = 50;
  let processed = 0;
  let chunks = 0;
  for (let i = 0; i < idRows.length; i += BATCH) {
    const batchIds = idRows.slice(i, i + BATCH).map((r) => r.id);
    const placeholders = batchIds.map(() => '?').join(',');
    const rows = await db
      .prepare(
        `SELECT wi.id, wi.source, wi.source_id, wi.item_type, wi.title, wi.body, wi.author, wi.url, wi.metadata, wi.created_at
         FROM work_items wi
         WHERE wi.id IN (${placeholders})`,
      )
      .all<WorkItemForChunking>(...batchIds);
    for (const item of rows) {
      const c = chunkItem(item);
      processed += 1;
      if (c.length === 0) {
        // Avoid repeatedly scanning short items and starving the next batch.
        // Check for concurrent edits before caching the empty result.
        await db.prepare(`INSERT OR IGNORE INTO empty_chunk_items(item_id)
          SELECT id FROM work_items WHERE id=? AND source=? AND source_id=? AND item_type=?
          AND title=? AND body IS ? AND author IS ? AND url IS ? AND metadata IS ? AND created_at=?`)
          .run(item.id, item.source, item.source_id, item.item_type, item.title, item.body,
            item.author, item.url, item.metadata, item.created_at);
        continue;
      }
      await persistChunks(item.id, c);
      chunks += c.length;
    }
  }
  return { items: processed, chunks };
}
