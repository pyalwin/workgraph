import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {prepareSchemaAsync} from '../src/lib/db/init-schema-async';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {createLinksForItem} from '../src/lib/crossref';

async function run(){
  process.env.DATABASE_URL='file::memory:';
  await prepareSchemaAsync();
  const db=getLibsqlDb();
  try {
    await db.exec(`INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob');
      WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<520)
      INSERT INTO work_items(id,workspace_id,source,source_id,item_type,title,created_at)
        SELECT 'm'||i,CASE WHEN i<=120 THEN 'a' ELSE 'b' END,'gmail',i,'email',
        CASE WHEN i IN (0,1,520) THEN 'Discuss OPS-123' ELSE 'Unrelated' END,datetime('now') FROM n;`);
    const exec=mock.method(db.raw,'execute');
    const batch=mock.method(db.raw,'batch');
    for(const phase of ['cold','replay']){
      const before=await db.prepare('SELECT total_changes() AS n').get<{n:number}>();
      exec.mock.resetCalls();batch.mock.resetCalls();
      const start=performance.now();
      await createLinksForItem('m0');
      const elapsedMs=performance.now()-start;
      const calls=exec.mock.callCount()+batch.mock.callCount();
      const after=await db.prepare('SELECT total_changes() AS n').get<{n:number}>();
      const edges=await db.prepare('SELECT source_item_id,target_item_id FROM links').all();
      assert.deepEqual(edges,[{source_item_id:'m0',target_item_id:'m1'}]);
      console.log({phase,elapsedMs,calls,writes:after!.n-before!.n});
    }
  }finally{db.raw.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
