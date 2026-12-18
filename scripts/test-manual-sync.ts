import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {prepareSchemaAsync} from '../src/lib/db/init-schema-async';
import {manualSyncStore as store} from '../src/lib/db/stores';
import {requestManualSync,processManualItem,finishManualSync,type ManualRun} from '../src/lib/sync/manual';
import {enrichPendingItem} from '../src/lib/sync/enrich';

test('project reads and the Settings request cannot run model jobs inline',()=>{
  const project=readFileSync('src/app/api/projects/[key]/route.ts','utf8');
  assert.doesNotMatch(project,/inngest|generateAndStore|getOrGenerateSummary|runPrompt/);
  const sync=readFileSync('src/app/api/sync/route.ts','utf8');
  assert.doesNotMatch(sync,/createLinksForAll|generateAllRecaps|enrichAll|computeAllMetrics/);
});

test('manual run deduplicates clicks, rejects stale events, retries failures and skips completed items',async t=>{
  process.env.DATABASE_URL='file::memory:';
  await prepareSchemaAsync();
  const db=getLibsqlDb();
  t.after(()=>db.raw.close());
  await db.exec(`INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob');
    INSERT INTO goals(id,name,workspace_id) VALUES ('ga','Goal A','a'),('gb','Goal B','b');
    INSERT INTO tags(id,workspace_id,name,category) VALUES ('tb','b','foreign','topic');
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<15)
    INSERT INTO work_items(id,workspace_id,source,source_id,title,item_type,created_at)
    SELECT 'm'||i,CASE WHEN i=15 THEN 'b' ELSE 'a' END,CASE WHEN i=14 THEN 'pipeline' ELSE 'jira' END,
      i,'Example','issue',datetime(1710000000+i,'unixepoch') FROM n;`);
  const calls:ManualRun[]=[];
  const send=async (run:ManualRun)=>{calls.push(run);};
  const clicks=await Promise.all(Array.from({length:12},()=>requestManualSync('a',send)));
  assert.equal(clicks.filter(c=>c==='busy').length,11);
  assert.equal(calls.length,1);
  const first=calls[0];
  assert.deepEqual(Object.keys(first).sort(),['runId','workspaceId']);
  assert.equal((await store.status('a')).run?.requested,10);
  assert.equal((await store.status('a')).pending,13);
  assert.equal((await store.status('b')).run,null);
  assert.deepEqual(await store.pending('b',first.runId),[]);
  const model=t.mock.fn(async()=>({summary:'Ready',topics:['foreign','local'],goals:['ga','gb'],
    trace_role:null,substance:null,entities:['vendor']}));
  const classify=(owner:string,id:string)=>enrichPendingItem(owner,id,model);
  const link=t.mock.fn(async()=>0);
  const metrics=t.mock.fn(async()=>{});
  assert.equal(await processManualItem(first,0,classify,link),'enriched');
  assert.equal(await processManualItem(first,0,classify,link),'skipped');
  assert.equal(model.mock.callCount(),1);
  assert.equal(link.mock.callCount(),1);
  assert.deepEqual(await db.prepare('SELECT tag_id FROM item_tags ORDER BY tag_id').all(),
    [{tag_id:'a:entity:vendor'},{tag_id:'a:topic:foreign'},{tag_id:'a:topic:local'},{tag_id:'ga'}]);
  assert.deepEqual(await db.prepare("SELECT id,workspace_id FROM tags WHERE name='foreign' ORDER BY workspace_id").all(),
    [{id:'a:topic:foreign',workspace_id:'a'},{id:'tb',workspace_id:'b'}]);
  assert.equal(await processManualItem(first,1,async()=>{throw new Error('fixture');},link),'failed');
  await finishManualSync(first,1,1,metrics);
  assert.equal(metrics.mock.callCount(),1);
  assert.equal((await store.status('a')).run?.failed,1);
  assert.equal(await finishManualSync(first,1,1,metrics),false);
  assert.equal(metrics.mock.callCount(),1);
  await assert.rejects(requestManualSync('a',async()=>{throw new Error('offline');}),/enqueue/);
  assert.equal((await store.status('a')).run?.state,'failed');
  assert.equal(await requestManualSync('a',send),'claimed');
  await db.exec("UPDATE workspace_sync_runs SET started_at=0 WHERE workspace_id='a'");
  assert.equal((await store.status('a')).run?.state,'expired');
  assert.equal(await requestManualSync('a',send),'claimed');
  assert.equal(await processManualItem(calls[1],0,classify,link),'skipped');
  assert.equal(await store.finish('a',calls[1].runId,'failed',0,0),false);
  assert.equal((await store.status('a')).run?.state,'pending');
  await db.exec("UPDATE workspace_config SET enabled=0 WHERE id='a'");
  assert.equal(await processManualItem(calls[2],0,classify,link),'skipped');
  assert.equal(model.mock.callCount(),1);
  await db.exec("UPDATE workspace_config SET enabled=1 WHERE id='a'");
  await finishManualSync(calls[2],0,0,metrics);
  await db.exec("UPDATE work_items SET enriched_at=datetime('now') WHERE workspace_id='a'");
  const total=()=>db.prepare('SELECT total_changes() n').get();
  const before=await total();
  assert.equal(await requestManualSync('a',send),'empty');
  assert.equal(calls.length,3);
  assert.deepEqual(await total(),before);
  assert.equal(metrics.mock.callCount(),1);
  assert.equal((await store.status('b')).pending,1);
  assert.equal(await enrichPendingItem('b','m15',async()=>{
    await db.exec("UPDATE work_items SET title='Changed while classifying' WHERE id='m15'");
    return model();
  }),'skipped');
  assert.equal((await store.status('b')).pending,1);
});
