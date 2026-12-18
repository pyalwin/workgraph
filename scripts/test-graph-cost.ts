import {mailStore} from '../src/lib/db/stores';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareSchemaAsync} from '../src/lib/db/init-schema-async';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {createLinksForItem} from '../src/lib/crossref';
import {ingestItems} from '../src/lib/sync/ingest';
import type {WorkItemInput} from '../src/lib/sync/types';
import {refreshGmailGraph} from '../src/lib/enrichment/gmail-graph';
import {persistGmailClassification} from '../src/lib/enrichment/gmail';

test('bounded graph reads, scoped signals, normalized replay and Gmail completion', async t=>{
  process.env.DATABASE_URL='file::memory:';
  await prepareSchemaAsync();
  const db=getLibsqlDb();
  t.after(()=>db.raw.close());
  await db.exec(`INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob');
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<520)
    INSERT INTO work_items(id,workspace_id,source,source_id,item_type,title,created_at)
      SELECT 'm'||i,CASE WHEN i<=120 THEN 'a' ELSE 'b' END,'gmail',i,'email',
      CASE WHEN i IN (1,520) THEN 'Discuss OPS-123' ELSE 'Unrelated' END,datetime('now') FROM n;`);
  const input:WorkItemInput={source:'gmail',source_id:'0',item_type:'email',title:'Discuss OPS-123',
    author:'Alex <A@example.org>',body:null,status:null,priority:null,url:null,metadata:null,
    created_at:new Date().toISOString(),updated_at:null};
  const changes = new Map<string,WorkItemInput>();
  await ingestItems([input,input],'a',changes);
  assert.equal(changes.size,1);
  const [id]=changes.keys();
  assert.equal(changes.get(id)?.author,'a@example.org');
  changes.clear();
  await ingestItems([input],'a',changes);
  assert.equal(changes.size,0);
  const execute=t.mock.method(db.raw,'execute');
  const batch=t.mock.method(db.raw,'batch');
  assert.equal(await createLinksForItem(id,'a'),1);
  assert.ok(execute.mock.callCount()+batch.mock.callCount()<=9);
  const total=()=>db.prepare('SELECT total_changes() AS n').get();
  const before=await total();
  await createLinksForItem(id,'a');
  assert.deepEqual(await total(),before);
  const edges=()=>db.prepare('SELECT target_item_id AS id FROM links ORDER BY id').all();
  assert.deepEqual(await edges(),[{id:'m1'}]);
  const classification={category:'other' as const,topics:['travel'],summary:'Example',entities:[]};
  assert.equal(await persistGmailClassification('a','m520',classification),false);
  for (const item of [id,'m2']) assert.ok(await persistGmailClassification('a',item,classification));
  assert.deepEqual(await refreshGmailGraph('a',undefined),{items:0,links:0});
  assert.deepEqual(await refreshGmailGraph('a',Array(21).fill(id)),{items:0,links:0});
  const wave=await refreshGmailGraph('a',[id,id,'m520','missing','m3']);
  assert.equal(wave.items,1);
  assert.deepEqual(await edges(),[{id:'m1'},{id:'m2'}]);
  const replay=await total();
  await refreshGmailGraph('a',[id]);
  assert.deepEqual(await total(),replay);
  batch.mock.resetCalls();
  assert.deepEqual(await mailStore.stats('a'),{
    totalGmail:121,enriched:2,chunked:0,embedded:0,entityMentions:0,topicTags:1,
    gmailCategoryTags:1,withSummary:2,gmailLinks:2,
  });
  assert.equal(batch.mock.callCount(),1);
  assert.equal((await mailStore.stats('b')).gmailLinks,0);
  assert.equal((await mailStore.stats('empty')).chunked,0);

  // An entity can link distant items, but its popularity in another tenant
  // must never alter the score or reveal that tenant's documents.
  await db.exec(`UPDATE work_items SET created_at='2010-01-01' WHERE id='m3';
    INSERT INTO entities (id,canonical_form,entity_type,workspace_id) VALUES ('system','Workgraph','system','a');
    INSERT INTO entity_mentions(item_id,entity_id,surface_form)
      SELECT id,'system','Workgraph' FROM work_items WHERE source_id='0' OR id='m3' OR workspace_id='b';
    INSERT INTO item_chunks(item_id,chunk_type,chunk_text) VALUES ('m1','title','one'),('m1','body','two'),('m520','title','foreign');
    INSERT INTO chunk_embeddings_meta(chunk_id,model,dim) SELECT id,'fixture',8 FROM item_chunks;`);
  await refreshGmailGraph('a',[id]);
  assert.deepEqual(await edges(),[{id:'m1'},{id:'m2'},{id:'m3'}]);
  const evidence=await db.prepare("SELECT score FROM item_links_chunks WHERE signal='entities'").all();
  assert.deepEqual(evidence,[{score:0.7}]);
  const stats=await mailStore.stats('a');
  assert.equal(stats.chunked,1);
  assert.equal(stats.embedded,1);
  assert.equal(stats.entityMentions,2);
  await db.exec("UPDATE entities SET entity_type='artifact' WHERE id='system'");
  await refreshGmailGraph('a',[id]);
  assert.deepEqual(await db.prepare("SELECT score FROM item_links_chunks WHERE signal='entities'").all(),[{score:0.55}]);
});
