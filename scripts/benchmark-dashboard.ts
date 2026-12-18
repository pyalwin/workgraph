// Always use a disposable local database, even if a deployment URL is present.
import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {prepareSchemaAsync} from '../src/lib/db/init-schema-async';
import {dashboardSnapshot} from '../src/lib/dashboard';

async function benchmark() {
  process.env.DATABASE_URL = 'file::memory:';
  const db = getLibsqlDb();
  await prepareSchemaAsync();
  const startWrite = performance.now();
  await db.exec(`
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50000)
    INSERT INTO work_items(id,workspace_id,source,source_id,item_type,title,status,created_at,updated_at,metadata)
    SELECT 'id'||i, CASE WHEN i<=10000 THEN 'pilot' ELSE 'other' END,
      CASE WHEN i%5=0 THEN 'jira' ELSE 'gmail' END, i,'task','Example','open',
      datetime(1700000000+i,'unixepoch'),CASE WHEN i%3=0 THEN datetime(1700100000+i,'unixepoch') END,
      CASE WHEN i%25=0 THEN '{"is_mine":1}' ELSE '{}' END FROM n;
    INSERT INTO action_items(id,source_item_id,text,assignee)
    SELECT id,id,'Review',CASE WHEN rowid%100=0 THEN 'Ada' ELSE 'Bob' END FROM work_items WHERE rowid%5=0;
    INSERT INTO decisions(id,item_id,title,decided_at)
    SELECT id,id,'Approved',created_at FROM work_items WHERE rowid%50=0;
  `);
  const loadMs = performance.now() - startWrite;
  const pages = await db.raw.execute('PRAGMA page_count');
  const size = await db.raw.execute('PRAGMA page_size');
  console.log({loadMs, databaseBytes:Number(pages.rows[0][0])*Number(size.rows[0][0])});
  const run = () => dashboardSnapshot('pilot',{id:'user',firstName:'Ada'});
  const capture = mock.method(db.raw,'batch');
  const view = await run();
  const statements = capture.mock.calls[0].arguments[0];
  capture.mock.restore();
  assert.equal(view.snapshot.totalItems, 10000);
  assert.equal(view.snapshot.openActionItems, 2000);
  assert.equal(view.snapshot.totalDecisions, 200);
  assert.equal(view.activity.length, 10);
  assert.equal(view.tracker.myItems.length, 8);
  assert.equal(view.tracker.myActions.length, 20);
  console.log(view.snapshot);
  for (const [i,stmt] of statements.entries()) {
    if (typeof stmt === 'string' || Array.isArray(stmt)) throw new Error('Missing query parameters');
    const plan = await db.raw.execute({...stmt,sql:'EXPLAIN QUERY PLAN '+stmt.sql});
    console.log(i,plan.rows.map(r=>r.detail).join(' / '));
  }
  const elapsed = [];
  for (let i=0;i<30;i++) {
    const start = performance.now();
    await run();
    elapsed.push(performance.now()-start);
  }
  elapsed.sort((a,b)=>a-b);
  console.log('30 reads (ms)', {median:elapsed[15], p95:elapsed[28]});
  db.raw.close();
}
benchmark().catch(error=>{console.error(error);process.exitCode=1;});
