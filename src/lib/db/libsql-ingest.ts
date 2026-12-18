import type { InStatement } from '@libsql/client';
import { v4 as uuid } from 'uuid';
import { getLibsqlDb } from './libsql';
import type { IngestStore } from './ingest-store';
import type { ExistingItem } from '../sync/versioning';

export const existingItemsSql = `
  SELECT w.id,w.source,w.source_id,w.item_type,w.updated_at,w.title,w.body,w.status,w.priority,w.author,w.url,w.metadata
  FROM json_each(?) k CROSS JOIN work_items w
  WHERE w.workspace_id=? AND w.source=json_extract(k.value,'$[0]') AND w.source_id=json_extract(k.value,'$[1]')`;

// Use the existing owner/source/external ID index for both endpoints. Never
// store an unresolved, cross-owner or self reference.
export const linkSql = `
  INSERT INTO links(id,source_item_id,target_item_id,link_type,confidence)
  SELECT a.id||'::'||json_extract(e.value,'$[4]')||'::'||b.id,a.id,b.id,
         json_extract(e.value,'$[4]'),json_extract(e.value,'$[5]')
  FROM json_each(?) e CROSS JOIN work_items a CROSS JOIN work_items b
  WHERE a.workspace_id=? AND b.workspace_id=a.workspace_id AND a.id<>b.id
    AND a.source=json_extract(e.value,'$[0]') AND a.source_id=json_extract(e.value,'$[1]')
    AND b.source=json_extract(e.value,'$[2]') AND b.source_id=json_extract(e.value,'$[3]')
  ON CONFLICT(id) DO NOTHING`;

export const libsqlIngest: IngestStore = {
  async aliases(owner) {
    const rows = await getLibsqlDb()
      .prepare(
        `SELECT a.alias FROM workspace_config w
      JOIN workspace_user_aliases a ON a.workspace_id=w.id AND a.auth_user_id=w.auth_user_id
      WHERE w.id=? AND w.enabled=1`,
      )
      .all<{ alias: string }>(owner);
    return rows.map((r) => r.alias);
  },
  async existing(owner, keys) {
    return getLibsqlDb()
      .prepare(existingItemsSql)
      .all<ExistingItem>(JSON.stringify(keys.map((k) => [k.source, k.source_id])), owner);
  },
  async link(owner, links) {
    const rows = links.map((l) => [
      l.from.source,
      l.from.source_id,
      l.to.source,
      l.to.source_id,
      l.link_type,
      l.confidence ?? 1,
    ]);
    return (await getLibsqlDb().prepare(linkSql).run(JSON.stringify(rows), owner)).changes;
  },
  async commit(owner, writes) {
    const statements: InStatement[] = [];
    const positions: number[] = [];
    for (const { id, item, metadata, previous, changes, reclassify } of writes) {
      positions.push(statements.length);
      const fields = [item.title, item.body, item.author, item.status, item.priority, item.url, metadata];
      if (!previous) {
        statements.push({
          sql: `INSERT INTO work_items(id,workspace_id,source,source_id,item_type,title,body,author,status,priority,url,metadata,created_at,updated_at,synced_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(workspace_id,source,source_id) DO NOTHING`,
          args: [
            id,
            owner,
            item.source,
            item.source_id,
            item.item_type,
            ...fields,
            item.created_at,
            item.updated_at,
          ],
        });
        continue;
      }
      if (!changes) {
        // A local assignment refresh alone does not create a source version.
        statements.push({
          sql: 'UPDATE work_items SET metadata=? WHERE id=? AND workspace_id=? AND metadata IS ? AND author IS ?',
          args: [metadata, id, owner, previous.metadata, previous.author],
        });
        continue;
      }
      // A stale read must not overwrite a concurrent import or add a false version.
      // changes() is connection-local and follows this update in the same batch.
      statements.push(
        {
          sql: `UPDATE work_items SET title=?,body=?,author=?,status=?,priority=?,url=?,metadata=?,item_type=?,
            updated_at=?,synced_at=datetime('now'),enriched_at=CASE WHEN ? THEN NULL ELSE enriched_at END
          WHERE id=? AND workspace_id=? AND updated_at IS ? AND item_type IS ? AND title IS ? AND body IS ?
            AND author IS ? AND status IS ? AND priority IS ? AND url IS ? AND metadata IS ?`,
          args: [
            ...fields,
            item.item_type,
            item.updated_at,
            Number(reclassify),
            id,
            owner,
            previous.updated_at,
            previous.item_type,
            previous.title,
            previous.body,
            previous.author,
            previous.status,
            previous.priority,
            previous.url,
            previous.metadata,
          ],
        },
        {
          sql: `INSERT INTO work_item_versions(id,item_id,changed_fields,snapshot,changed_at)
          SELECT ?,?,?,?,datetime('now') WHERE changes()=1`,
          args: [uuid(), id, JSON.stringify(changes), JSON.stringify(previous)],
        },
      );
    }
    const results = await getLibsqlDb().raw.batch(statements, 'write');
    return positions.map((i) => results[i].rowsAffected === 1);
  },
};
