// Disposable file only. No remote credentials or provider calls.
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {prepareSchemaAsync} from '../src/lib/db/init-schema-async';
import {dashboardSnapshot} from '../src/lib/dashboard';
import {ownedWorkspaceId} from '../src/lib/active-workspace';

async function run() {
  const dir = await mkdtemp(join(tmpdir(),'wg-tenants-'));
  process.env.DATABASE_URL = 'file:' + join(dir,'test.db');
  const db = getLibsqlDb();
  try {
    await prepareSchemaAsync();
    const start = performance.now();
    await db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100000)
      INSERT INTO workspace_config(id,auth_user_id) SELECT 'w'||i,'u'||i FROM n`);
    for (let batch = 0; batch < 10; batch++) {
      await db.prepare(`INSERT INTO work_items(id,workspace_id,source,source_id,item_type,title,status,created_at)
        SELECT id||'-'||?,id,'gmail',?,'email','Example','open',datetime('now')
        FROM workspace_config WHERE auth_user_id IS NOT NULL`).run(batch,batch);
    }
    const seedSeconds = (performance.now()-start)/1000;
    async function sample(count: number, expected: number) {
      const samples: number[] = [];
      for (let i=0; i<count; i++) {
        const n = expected === 10 ? 101+(i*7919)%99900 : i+1;
        const user = {id:'u'+n,firstName:'Example'};
        const begin = performance.now();
        const workspace = await ownedWorkspaceId(user.id);
        assert.equal(workspace,'w'+n);
        const view = await dashboardSnapshot(workspace,user);
        samples.push(performance.now()-begin);
        assert.equal(view.snapshot.totalItems,expected);
      }
      samples.sort((a,b)=>a-b);
      const pages = await db.raw.execute('PRAGMA page_count');
      const size = await db.raw.execute('PRAGMA page_size');
      const percentile = (p:number) => samples[Math.ceil(count*p)-1];
      console.log({count,expected,seedSeconds,databaseBytes:Number(pages.rows[0][0])*Number(size.rows[0][0]),
        p50Ms:percentile(.50),p95Ms:percentile(.95),p99Ms:percentile(.99)});
    }
    await sample(500,10);
    // Give the first hundred tenants 10,000 items each. Recheck both groups.
    for (let i=1; i<=100; i++) {
      await db.prepare(`WITH RECURSIVE n(j) AS (VALUES(10) UNION ALL SELECT j+1 FROM n WHERE j<9999)
        INSERT INTO work_items(id,workspace_id,source,source_id,item_type,title,status,created_at)
        SELECT ?||'-'||j,?,'gmail',j,'email','Example','open',datetime('now') FROM n`).run('w'+i,'w'+i);
    }
    await sample(100,10000);
    await sample(500,10);
  } finally {
    db.raw.close();
    await rm(dir,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
