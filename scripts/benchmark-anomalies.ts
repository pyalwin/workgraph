import { anomalyStore } from '../src/lib/db/stores';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { mock } from 'node:test';
import assert from 'node:assert/strict';

async function benchmark() {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  try {
    await db.exec(`INSERT INTO workspace_config(id,auth_user_id) VALUES ('w','owner');
      WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
      INSERT INTO work_items(workspace_id,id,source,source_id,title,item_type,status,created_at,metadata)
      SELECT 'w','id'||i,'jira','key'||i,'Title','issue','active',datetime('now','-22 days'),
        json_object('project','P'||(i%100),'entity_key','P'||(i%100)) FROM n;`);
    for (const phase of ['initial', 'replay']) {
      const calls = mock.method(db.raw, 'execute');
      const started = performance.now();
      await anomalyStore.scan('w');
      const ms = performance.now() - started;
      const count = calls.mock.callCount();
      const writes = (await Promise.all(calls.mock.calls.map((c) => c.result))).reduce(
        (sum, r) => sum + (r?.rowsAffected ?? 0),
        0,
      );
      calls.mock.restore();
      const rows = (await db.raw.execute('SELECT count(*) FROM anomalies')).rows[0][0];
      assert.equal(rows, 2100);
      console.log({ phase, calls: count, writes, ms: ms.toFixed(2) });
    }
  } finally {
    db.raw.close();
  }
}
benchmark().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
