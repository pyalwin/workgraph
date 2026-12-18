import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareSchemaAsync} from '../src/lib/db/init-schema-async';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {ingestItems} from '../src/lib/sync/ingest';
import {deleteUserAccount} from '../src/lib/account';

test('account deletion rolls back, isolates owners and retries WorkOS', async t => {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec("INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob')");
  const item = {source:'gmail', source_id:'1', item_type:'email', title:'original', body:'Example content '.repeat(30),
    status:null, author:null, priority:null, url:null, metadata:null, created_at:new Date().toISOString(), updated_at:null};
  process.env.WORKOS_API_KEY = 'fixture';
  let status = 503;
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null,{status}));
  for (const id of ['a','b']) {
    await ingestItems([item],id,new Set<string>());
    await db.prepare('INSERT INTO goals(id,name,workspace_id) VALUES (?,?,?)').run(id,id,id);
    await db.prepare("INSERT INTO metrics_snapshots(id,goal_id,snapshot_date) VALUES (?,?,'2026-01-01')").run(id,id);
  }
  await db.exec('CREATE TABLE legacy_rows (id TEXT)');
  await db.exec("INSERT INTO legacy_rows VALUES ('unverified')");
  await db.prepare("UPDATE workspace_config SET config=? WHERE id='a'").run(JSON.stringify({
    customTables:[{id:'legacy_rows'},{id:'work_items'}],
  }));
  await db.raw.execute("CREATE TRIGGER block_delete BEFORE DELETE ON workspace_config BEGIN SELECT RAISE(ABORT,'fixture'); END");
  await assert.rejects(deleteUserAccount('alice'),/fixture/);
  assert.equal(request.mock.callCount(),0);
  const owners = () => db.prepare('SELECT workspace_id FROM work_items ORDER BY workspace_id').all();
  assert.deepEqual(await owners(),[{workspace_id:'a'},{workspace_id:'b'}]);
  await db.exec('DROP TRIGGER block_delete');
  const result = await deleteUserAccount('alice');
  assert.equal(result.ok,false);
  assert.equal(result.workItemsDeleted,1);
  assert.deepEqual(await owners(),[{workspace_id:'b'}]);
  assert.deepEqual(await db.prepare('SELECT id FROM metrics_snapshots').all(),[{id:'b'}]);
  assert.deepEqual(await db.prepare('SELECT id FROM legacy_rows').all(),[{id:'unverified'}]);
  status = 404;
  const retry = await deleteUserAccount('alice');
  assert.equal(retry.ok,true);
  assert.equal(retry.workspaceDeleted,false);
  assert.equal(request.mock.callCount(),2);
});
