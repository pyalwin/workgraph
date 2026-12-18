import {createClient} from '@libsql/client';
import {readFileSync} from 'node:fs';
import {matchSql} from '../src/lib/db/libsql-custom';
import assert from 'node:assert/strict';

const {schema}=JSON.parse(readFileSync('docs/schema-contract.json','utf8'));
const indexes=['idx_custom_match','idx_scoped_pipeline_item'];
async function measure(enabled:string[]){
  const db=createClient({url:'file::memory:'});
  try {
    await db.batch(['CREATE TABLE workspace_config(id TEXT PRIMARY KEY)',"INSERT INTO workspace_config VALUES ('w')",
      schema['table custom_rows'],schema['table scoped_pipeline_links'],...enabled.map(i=>schema['index '+i])],'write');
    const start=performance.now();
    await db.batch([`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30000)
      INSERT INTO custom_rows(workspace_id,table_id,row_id,data)
      SELECT 'w','deals',i,json_object('domain',i||'.org') FROM n`,
      `INSERT INTO scoped_pipeline_links(id,workspace_id,pipeline_table,pipeline_row_id,item_source,item_source_id,match_reason)
      SELECT row_id,'w','deals',row_id,CASE WHEN row_id='100' THEN 'gcal' ELSE 'gmail' END,row_id,'manual' FROM custom_rows`],'write');
    const write=performance.now()-start;
    const bytes=Number((await db.execute('PRAGMA page_count')).rows[0][0])*Number((await db.execute('PRAGMA page_size')).rows[0][0]);
    const times=[];
    for(const query of [
      {sql:enabled.includes(indexes[0])?matchSql:matchSql.replace(' INDEXED BY idx_custom_match',''),args:['["100.org"]','w','deals']},
      {sql:'SELECT id FROM scoped_pipeline_links WHERE workspace_id=? AND item_source=?',args:['w','gcal']},
    ]){
      const begin=performance.now();
      for(let i=0;i<20;i++) assert.equal((await db.execute(query)).rows.length,1);
      times.push((performance.now()-begin)/20);
    }
    return [bytes,write,...times];
  }finally{db.close();}
}
async function run(){
  for(const enabled of [[],[indexes[0]],[indexes[1]],indexes]){
    const runs:number[][]=[];
    for(let i=0;i<5;i++) runs.push(await measure(enabled));
    console.log(enabled,runs[0].map((_,i)=>runs.map(row=>row[i]).sort((a,b)=>a-b)[2]));
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
