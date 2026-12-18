import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareSchemaAsync} from '../src/lib/db/init-schema-async';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {allowLocalRanking, searchChunks} from '../src/lib/embeddings/embed';
import {searchItems} from '../src/lib/embeddings/search-items';

test('100 search candidates use one metadata query, isolate tenants and keep the best chunk', async t => {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(()=>db.raw.close());
  await db.exec(`
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100)
    INSERT INTO work_items(id,workspace_id,source,source_id,item_type,title,created_at)
    SELECT 'id'||i, CASE WHEN i=100 THEN 'b' ELSE 'a' END,'jira',i,'task','Item',datetime('now') FROM n;
    INSERT INTO workstreams(id) VALUES ('w1'),('w2');
    INSERT INTO workstream_items(workstream_id,item_id) VALUES ('w1','id1'),('w2','id1');
  `);
  const hits = Array.from({length:100},(_,i)=>({
    item_id:'id'+(i+1), chunk_id:i+1, distance:1-i/100, chunk_text:'other', chunk_type:'text',
  }));
  hits.push({...hits[0],chunk_id:101,distance:0,chunk_text:'best'});
  const execute = t.mock.method(db.raw,'execute');
  assert.deepEqual(await searchItems('a',[],true),[]);
  assert.equal(execute.mock.callCount(),0);
  const rows = await searchItems('a',hits,true);
  assert.equal(execute.mock.callCount(),1);
  assert.equal(rows.length,99);
  assert.equal(rows[0].hit.chunk_text,'best');
  assert.deepEqual(rows[0].workstreamIds.sort(),['w1','w2']);
  assert.ok(!rows.some(row=>row.item.id==='id100'));
  assert.equal((await searchItems('b',hits)).length,1);
  assert.equal(execute.mock.callCount(),2);
  await assert.rejects(searchChunks('demo',-1),/Search limit/);
});

test('remote search failures never trigger an in-process vector scan',()=>{
  const unsupported = new Error('no such function: vector_distance_cos');
  process.env.DATABASE_URL = 'libsql://example.invalid';
  assert.equal(allowLocalRanking(unsupported),false);
  process.env.DATABASE_URL = 'file::memory:';
  assert.equal(allowLocalRanking(new Error('timeout')),false);
  process.env.VERCEL = '1';
  assert.equal(allowLocalRanking(unsupported),false);
});
