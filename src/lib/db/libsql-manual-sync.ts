import {getLibsqlDb} from './libsql';
import {SYNC_LIMIT,SYNC_LEASE_MS,type ManualSyncStore,type RunStatus} from './manual-sync-store';

export const libsqlManualSync:ManualSyncStore = {
  async claim(workspace,run) {
    const now = Date.now();
    const cutoff = now-SYNC_LEASE_MS;
    const [insert, active] = await getLibsqlDb().raw.batch([
      {sql:`INSERT INTO workspace_sync_runs(workspace_id,run_id,started_at,state,item_ids)
        SELECT ?,?,?,'pending',json_group_array(id) FROM (
          SELECT id FROM work_items WHERE workspace_id=? AND enriched_at IS NULL AND source<>'pipeline'
            AND EXISTS (SELECT 1 FROM workspace_config WHERE id=? AND enabled=1 AND auth_user_id IS NOT NULL)
          ORDER BY created_at DESC LIMIT ?
        ) HAVING COUNT(*)>0
        ON CONFLICT(workspace_id) DO UPDATE SET
          run_id=excluded.run_id,started_at=excluded.started_at,state='pending',
          item_ids=excluded.item_ids,enriched=0,failed=0
        WHERE state<>'pending' OR started_at<=?`,
       args:[workspace,run,now,workspace,workspace,SYNC_LIMIT,cutoff]},
      {sql:"SELECT 1 FROM workspace_sync_runs WHERE workspace_id=? AND state='pending' AND started_at>?",
       args:[workspace,cutoff]},
    ],'write');
    return insert.rowsAffected ? 'claimed' : active.rows.length ? 'busy' : 'empty';
  },
  async pending(workspace,run) {
    const row=await getLibsqlDb().prepare(`SELECT item_ids FROM workspace_sync_runs r
      JOIN workspace_config c ON r.workspace_id=c.id
      WHERE r.workspace_id=? AND run_id=? AND state='pending' AND started_at>?
        AND c.enabled=1 AND c.auth_user_id IS NOT NULL`)
      .get<{item_ids:string}>(workspace,run,Date.now()-SYNC_LEASE_MS);
    return row ? JSON.parse(row.item_ids) : [];
  },
  async finish(workspace,run,state,enriched,failed) {
    const result=await getLibsqlDb().prepare(`UPDATE workspace_sync_runs SET state=?,enriched=?,failed=?
      WHERE workspace_id=? AND run_id=? AND state='pending'`).run(state,enriched,failed,workspace,run);
    return result.changes===1;
  },
  async status(workspace) {
    const [items,synced,counts,job]=await getLibsqlDb().raw.batch([
      {sql:`SELECT source,COUNT(*) AS n,SUM(enriched_at IS NULL AND source<>'pipeline') AS pending
         FROM work_items WHERE workspace_id=? GROUP BY source`,args:[workspace]},
      {sql:`SELECT source,MAX(last_sync_completed_at) AS lastSync FROM workspace_connector_configs
         WHERE workspace_id=? GROUP BY source`,args:[workspace]},
      {sql:`SELECT
        (SELECT COUNT(*) FROM work_items w JOIN work_item_versions v ON w.id=v.item_id WHERE w.workspace_id=?) versions,
        (SELECT COUNT(*) FROM work_items a JOIN links l ON l.source_item_id=a.id
           JOIN work_items b ON b.id=l.target_item_id WHERE a.workspace_id=? AND b.workspace_id=?) links`,
       args:[workspace,workspace,workspace]},
      {sql:`SELECT CASE WHEN state='pending' AND started_at<=? THEN 'expired' ELSE state END state,
              json_array_length(item_ids) requested,enriched,failed FROM workspace_sync_runs WHERE workspace_id=?`,
       args:[Date.now()-SYNC_LEASE_MS,workspace]},
    ],'read');
    const bySource=new Map(items.rows.map(row=>[row.source,Number(row.n)]));
    const sources=Object.fromEntries(synced.rows.map(row=>[String(row.source),{
      lastSync:row.lastSync===null?null:String(row.lastSync),count:bySource.get(row.source)??0,
    }]));
    return {
      sources,totalItems:items.rows.reduce((sum,row)=>sum+Number(row.n),0),
      pending:items.rows.reduce((sum,row)=>sum+Number(row.pending),0),
      totalVersions:Number(counts.rows[0].versions),totalLinks:Number(counts.rows[0].links),
      run:(job.rows[0] as unknown as RunStatus)??null,
    };
  },
};
