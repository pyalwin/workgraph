import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {prepareSchemaAsync} from '../src/lib/db/init-schema-async';
import {customStore} from '../src/lib/db/stores';
import {insertCustomRow, updateCustomRow, deleteCustomRow, listCustomRows} from '../src/lib/custom-tables';
import {syncPipelineRowToGraph, rebuildPipelineMatchesAndGraph} from '../src/lib/pipelines/graph-sync';
import {matchItemToPipelineRows} from '../src/lib/pipelines/matching';
import type {CustomTableConfig} from '../src/lib/workspace-config';

test('custom rows, matching, rebuild, replay and removal stay inside the owner',async t=>{
  process.env.DATABASE_URL='file::memory:';
  await prepareSchemaAsync();
  const db=getLibsqlDb();
  t.after(()=>db.raw.close());
  const schema:CustomTableConfig={id:'deals',label:'Deals',columns:[
    {name:'id',type:'text',primaryKey:true},{name:'name',type:'text',required:true},
    {name:'domain',type:'text'},{name:'last_touch',type:'datetime'},
  ]};
  const a={...schema,workspaceId:'a'};
  const b={...schema,workspaceId:'b'};
  for(const table of [a,b]){
    const owner=table.workspaceId;
    await db.prepare('INSERT INTO workspace_config(id,auth_user_id,config) VALUES (?,?,?)')
      .run(owner,owner,JSON.stringify({customTables:[schema]}));
    await insertCustomRow(table,{id:'same',name:owner,domain:owner+'.org'});
    await db.prepare(`INSERT INTO work_items(id,workspace_id,source,source_id,item_type,title,metadata,created_at)
      VALUES (?,?,'gmail','shared','email','Example',?,datetime('now'))`).run(owner,owner,JSON.stringify({participants:['x@'+owner+'.org']}));
  }
  await assert.rejects(insertCustomRow(a,{id:'same',name:'duplicate'}));
  await updateCustomRow(a,'same',{name:'Updated'});
  assert.equal((await listCustomRows(b))[0].name,'b');
  assert.equal((await customStore.get('a','deals','same'))?.name,'Updated');
  const event={source:'gmail',source_id:'shared',title:'Example',metadata:{participants:['x@a.org']}};
  assert.equal((await matchItemToPipelineRows('a',event)).length,1);
  assert.equal((await matchItemToPipelineRows('b',event)).length,0);
  for(const owner of ['a','b','a']) await rebuildPipelineMatchesAndGraph(owner);
  const edges=()=>db.prepare(`SELECT i.workspace_id AS owner,o.workspace_id AS target FROM links l
    JOIN work_items i ON i.id=l.source_item_id JOIN work_items o ON o.id=l.target_item_id ORDER BY owner`).all();
  assert.deepEqual(await edges(),[{owner:'a',target:'a'},{owner:'b',target:'b'}]);
  await deleteCustomRow(a,'same');
  await syncPipelineRowToGraph('deals','same',{workspaceId:'a'});
  assert.deepEqual(await edges(),[{owner:'b',target:'b'}]);
  assert.deepEqual(await db.prepare('SELECT workspace_id FROM scoped_pipeline_links').all(),[{workspace_id:'b'}]);
  assert.ok(await customStore.get('b','deals','same'));
});
