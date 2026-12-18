import type {CustomStore, CustomRow, PipelineTable} from './custom-store';
import {getLibsqlDb} from './libsql';

const key = 'workspace_id=? AND table_id=? AND row_id=?';
export const matchSql = `SELECT table_id,row_id AS id FROM json_each(?) keys CROSS JOIN custom_rows INDEXED BY idx_custom_match
  WHERE workspace_id=? AND table_id=? AND match_key IS NOT NULL AND match_key=CAST(keys.value AS TEXT)`;

export const libsqlCustom: CustomStore = {
  async list(owner,table,order) {
    const rows = await getLibsqlDb().prepare(`SELECT data FROM custom_rows
      WHERE workspace_id=? AND table_id=? ORDER BY json_extract(data,?) DESC, row_id`)
      .all<{data:string}>(owner,table,'$.'+order);
    return rows.map(row => JSON.parse(row.data));
  },
  async ids(owner,table) {
    return getLibsqlDb().prepare('SELECT row_id AS id FROM custom_rows WHERE workspace_id=? AND table_id=?')
      .all<{id:string}>(owner,table);
  },
  async get(owner,table,id) {
    const row = await getLibsqlDb().prepare(`SELECT data FROM custom_rows WHERE ${key}`)
      .get<{data:string}>(owner,table,id);
    return row && JSON.parse(row.data);
  },
  async insert(owner,table,id,row) {
    await getLibsqlDb().prepare('INSERT INTO custom_rows(workspace_id,table_id,row_id,data) VALUES (?,?,?,?)')
      .run(owner,table,id,JSON.stringify(row));
  },
  async patch(owner,table,id,changes: CustomRow) {
    const args = Object.entries(changes).flatMap(([name,value])=>['$.'+name,typeof value==='boolean'?Number(value):value]);
    if (!args.length) return libsqlCustom.get(owner,table,id);
    const row = await getLibsqlDb().prepare(`UPDATE custom_rows SET data=json_set(data,${args.map(()=>'?').join(',')})
      WHERE ${key} RETURNING data`).get<{data:string}>(...args,owner,table,id);
    return row && JSON.parse(row.data);
  },
  async remove(owner,table,id) {
    const result = await getLibsqlDb().prepare(`DELETE FROM custom_rows WHERE ${key}`).run(owner,table,id);
    return result.changes > 0;
  },
  async matches(owner,domains,emails) {
    const queries = [['deals',domains],['investors',emails],['people',emails]] as const;
    const active = queries.filter(([,values])=>values.length);
    if (!active.length) return [];
    return getLibsqlDb().prepare(active.map(()=>matchSql).join(' UNION ALL '))
      .all<{table_id:PipelineTable;id:string}>(...active.flatMap(([table,values])=>[JSON.stringify([...new Set(values)]),owner,table]));
  },
  async dealNames(owner) {
    return getLibsqlDb().prepare(`SELECT row_id AS id,json_extract(data,'$.name') AS name FROM custom_rows
      WHERE workspace_id=? AND table_id='deals' AND length(json_extract(data,'$.name'))>1`)
      .all<{id:string; name:string}>(owner);
  },
  async reconcile(owner,table,id) {
    await getLibsqlDb().prepare(`WITH touch AS MATERIALIZED (
      SELECT MAX(wi.created_at) AS date FROM scoped_pipeline_links pl JOIN work_items wi
      ON wi.workspace_id=pl.workspace_id AND wi.source=pl.item_source AND wi.source_id=pl.item_source_id
      WHERE pl.workspace_id=? AND pl.pipeline_table=? AND pl.pipeline_row_id=?
    ) UPDATE custom_rows SET data=json_set(data,'$.last_touch',(SELECT date FROM touch))
      WHERE ${key} AND json_type(data,'$.last_touch') IS NOT NULL
        AND json_extract(data,'$.last_touch') IS NOT (SELECT date FROM touch)`).run(owner,table,id,owner,table,id);
  },
};
