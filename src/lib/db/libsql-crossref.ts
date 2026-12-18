import type {CrossrefStore, GraphItem} from './crossref-store';
import {getLibsqlDb} from './libsql';

export const libsqlCrossref: CrossrefStore = {
  async candidates(item,days,reverse,references) {
    const owner = item.workspace_id;
    // Resolve ids once, including distant references. Compute rarity once per
    // source entity, even when it appears on many of the candidate items.
    const [window, refs, entities, tags, vectors] = await getLibsqlDb().raw.batch([
      {sql:`SELECT id FROM work_items WHERE workspace_id=? AND id<>? AND (
         datetime(created_at) BETWEEN datetime(?,?) AND datetime(?,?)
         OR (? AND datetime(created_at) BETWEEN datetime(?,?) AND datetime(?,?)
           AND (title LIKE '%' || ? || '%' OR body LIKE '%' || ? || '%'))
         OR (? IS NOT NULL AND lower(author)=lower(?)))`,
       args:[owner,item.id,item.created_at,'-'+days+' days',item.created_at,'+'+days+' days',
         Number(reverse),item.created_at,'-'+(2*days)+' days',item.created_at,'+'+days+' days',
         item.source_id,item.source_id,item.author?.trim()||null,item.author]},
      {sql:`SELECT wi.id FROM json_each(?) ref CROSS JOIN work_items wi
          WHERE wi.workspace_id=? AND wi.source=json_extract(ref.value,'$[0]')
            AND wi.source_id=json_extract(ref.value,'$[1]') AND wi.id<>?`,
       args:[JSON.stringify(references),owner,item.id]},
      {sql:`WITH counts AS MATERIALIZED (
          SELECT m.entity_id,COUNT(DISTINCT m.item_id) AS frequency
          FROM entity_mentions m JOIN work_items w ON w.id=m.item_id
          WHERE m.entity_id IN (SELECT entity_id FROM entity_mentions WHERE item_id=?)
            AND w.workspace_id=? GROUP BY m.entity_id
        )
        SELECT DISTINCT m.item_id,e.id,e.entity_type,c.frequency FROM counts c
          JOIN entities e ON e.id=c.entity_id
          JOIN entity_mentions m ON m.entity_id=c.entity_id JOIN work_items wi ON wi.id=m.item_id
          WHERE wi.workspace_id=? AND m.item_id<>? AND (e.workspace_id=? OR e.workspace_id IS NULL)`,
       args:[item.id,owner,owner,item.id,owner]},
      {sql:`SELECT b.item_id,t.category,COUNT(*) AS matches
          FROM item_tags a JOIN tags t ON t.id=a.tag_id
          JOIN item_tags b ON b.tag_id=t.id AND b.item_id<>a.item_id
          JOIN work_items wi ON wi.id=b.item_id
          WHERE a.item_id=? AND wi.workspace_id=? AND (t.workspace_id=? OR t.workspace_id IS NULL)
            AND t.category IN ('entity','topic','gmail_category')
          GROUP BY b.item_id,t.category`,args:[item.id,owner,owner]},
      "SELECT 1 FROM sqlite_master WHERE name='vec_chunks_text' AND type='table'",
    ],'read');
    const ids = new Set<string>();
    for (const result of [window,refs]) for (const row of result.rows) ids.add(String(row.id));
    const shared = new Map<string,{kind:string;frequency:number}[]>();
    for (const row of entities.rows) {
      const id = String(row.item_id);
      ids.add(id);
      const list = shared.get(id) ?? [];
      list.push({kind:String(row.entity_type),frequency:Number(row.frequency)});
      shared.set(id,list);
    }
    const topics = new Map<string,number>();
    for (const row of tags.rows) {
      const id = String(row.item_id);
      if (row.category==='entity') ids.add(id);
      else topics.set(id,Math.min(1,(topics.get(id)??0)+Number(row.matches)*(row.category==='topic'?0.5:0.25)));
    }
    return {ids,shared,topics,localVectors:vectors.rows.length>0};
  },
  async items(owner,ids) {
    const db = getLibsqlDb();
    return db.prepare(`SELECT id,workspace_id,source,source_id,item_type,title,body,author,created_at,metadata
      FROM work_items WHERE workspace_id=? AND id IN (SELECT value FROM json_each(?))`)
      .all<GraphItem>(owner,JSON.stringify(ids));
  },
};
