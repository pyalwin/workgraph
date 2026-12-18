import { randomUUID } from 'node:crypto';
import type { EntityInput, EntityStore } from './entity-store';
import { getLibsqlDb } from './libsql';

// Recheck ownership and the input used by the model inside the transaction.
const current = `EXISTS (SELECT 1 FROM work_items WHERE workspace_id=?1 AND id=?2
  AND source=?3 AND title=?4 AND substr(body,1,8000) IS ?5 AND author IS ?6 AND metadata IS ?7)`;

export const libsqlEntities: EntityStore = {
  async candidates(owner, limit, force) {
    const pending = force ? '' : 'AND NOT EXISTS (SELECT 1 FROM entity_mentions m WHERE m.item_id=w.id)';
    return getLibsqlDb()
      .prepare(
        `SELECT w.id FROM work_items w
      WHERE workspace_id=? AND length(body)>0 ${pending} ORDER BY created_at DESC LIMIT ?`,
      )
      .all<{ id: string }>(owner, limit);
  },
  async input(owner, id) {
    return getLibsqlDb()
      .prepare(
        `SELECT id,source,title,substr(body,1,8000) AS body,author,metadata FROM work_items
      WHERE workspace_id=? AND id=?`,
      )
      .get<EntityInput>(owner, id);
  },
  async save(owner, item, mentions) {
    if (!mentions.length) return 0;
    const data = JSON.stringify(mentions.map((m) => ({ ...m, entityId: randomUUID(), tagId: randomUUID() })));
    const args = [owner, item.id, item.source, item.title, item.body, item.author, item.metadata, data];
    // Allow different sources to supply opaque IDs for the same name. Always
    // resolve the winner through the owning workspace's composite key.
    const results = await getLibsqlDb().raw.batch(
      [
        `INSERT INTO entities(id,canonical_form,entity_type,aliases,workspace_id)
        SELECT json_extract(value,'$.entityId'),json_extract(value,'$.canonical'),json_extract(value,'$.type'),
          json_array(json_extract(value,'$.surface')),?1 FROM json_each(?8) WHERE ${current}
        ON CONFLICT(workspace_id,canonical_form,entity_type) DO UPDATE SET
          aliases=json_insert(entities.aliases,'$[#]',json_extract(excluded.aliases,'$[0]')),updated_at=datetime('now')
        WHERE CASE WHEN json_valid(entities.aliases) THEN json_type(entities.aliases)='array' AND NOT EXISTS (
          SELECT 1 FROM json_each(entities.aliases) WHERE value=json_extract(excluded.aliases,'$[0]')) ELSE 0 END`,
        `INSERT INTO tags(id,name,category,workspace_id)
        SELECT json_extract(value,'$.tagId'),json_extract(value,'$.tag'),'entity',?1
        FROM json_each(?8) WHERE ${current} ON CONFLICT(workspace_id,name,category) DO NOTHING`,
        `INSERT OR IGNORE INTO item_tags(item_id,tag_id,confidence)
        SELECT ?2,t.id,1.0 FROM json_each(?8) j CROSS JOIN tags t WHERE ${current}
        AND t.workspace_id=?1 AND t.name=json_extract(j.value,'$.tag') AND t.category='entity'`,
        // SQLite treats NULL offsets as distinct. Check those explicitly and
        // group duplicate mentions in the same response before inserting.
        `INSERT INTO entity_mentions(item_id,entity_id,surface_form,start_offset,end_offset,confidence)
        SELECT ?2,e.id,json_extract(j.value,'$.surface'),json_extract(j.value,'$.start'),
          max(json_extract(j.value,'$.end')),max(json_extract(j.value,'$.confidence'))
        FROM json_each(?8) j CROSS JOIN entities e
        WHERE ${current} AND e.workspace_id=?1 AND e.canonical_form=json_extract(j.value,'$.canonical')
          AND e.entity_type=json_extract(j.value,'$.type') AND NOT EXISTS (
            SELECT 1 FROM entity_mentions m WHERE m.item_id=?2 AND m.entity_id=e.id
              AND m.start_offset IS json_extract(j.value,'$.start') AND m.surface_form=json_extract(j.value,'$.surface'))
        GROUP BY e.id,json_extract(j.value,'$.surface'),json_extract(j.value,'$.start')`,
      ].map((sql) => ({ sql, args })),
      'write',
    );
    return results[3].rowsAffected;
  },
};
