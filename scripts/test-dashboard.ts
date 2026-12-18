import {prepareSchemaAsync} from '../src/lib/db/init-schema-async';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspaceConfig} from '../src/lib/workspace-config';
import {authAliases} from '../src/lib/sync/identity';
import {dashboardSnapshot} from '../src/lib/dashboard';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {coalesce} from '../src/lib/events/coalesce';

test('dashboard reads one workspace in one read-only batch without alias writes', async t => {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(()=>db.raw.close());
  const user = {id:'a',firstName:'Ada',lastName:'Lovelace',email:'ada@example.com'};
  const aliases = authAliases(user);
  assert.deepEqual(aliases,['ada lovelace','ada','ada@example.com']);
  const {id} = await createWorkspaceConfig({name:'A', authUserId:user.id, aliases});
  const other = await createWorkspaceConfig({name:'B', authUserId:'b'});
  for (const workspace of [id,other.id]) {
    await db.prepare(`INSERT INTO work_items (id, workspace_id, source, source_id, item_type, title, status, created_at, metadata)
        VALUES (?, ?, 'jira','same','task',?,'open',datetime('now'),'{"is_mine":1}')`).run(workspace,workspace,workspace);
    await db.prepare("INSERT INTO action_items(id, source_item_id, text, assignee) VALUES (?,?,?, 'ADA')")
      .run(workspace,workspace,workspace);
    await db.prepare("INSERT INTO decisions(id,item_id,title,decided_at) VALUES(?,?,?,datetime('now'))")
      .run(workspace,workspace,workspace);
  }
  assert.equal((await db.prepare('SELECT count(*) n FROM workspace_user_aliases').get<{n:number}>())?.n,3);
  const before = await db.prepare('SELECT total_changes() n').get();
  const batch = t.mock.method(db.raw, 'batch');
  const execute = t.mock.method(db.raw, 'execute');
  for (let i=0;i<100;i++) {
    const view = await dashboardSnapshot(id,user);
    assert.equal(view.snapshot.totalItems,1);
    assert.equal(view.snapshot.totalDecisions,1);
    assert.equal(view.snapshot.openActionItems,1);
    assert.deepEqual(view.activity.map(r=>r.title),[id]);
    assert.deepEqual(view.tracker.myItems.map(r=>r.id),[id]);
    assert.deepEqual(view.tracker.myActions.map(r=>r.id),[id]);
  }
  assert.equal(batch.mock.callCount(),100);
  assert.ok(batch.mock.calls.every(call=>call.arguments[1]==='read'));
  assert.equal(execute.mock.callCount(),0);
  assert.deepEqual(await db.prepare('SELECT total_changes() n').get(),before);
  // A status-only lookup here used to scan every open action per Jira row.
  const plans = await Promise.all(batch.mock.calls[0].arguments[0].map(async statement => {
    if (typeof statement === 'string' || Array.isArray(statement)) throw new Error('Expected bound dashboard query');
    const response = await db.raw.execute({...statement, sql: 'EXPLAIN QUERY PLAN '+statement.sql});
    return response.rows.map(row=>row.detail).join(' ');
  }));
  const activity = plans.find(plan => plan.includes('idx_dashboard_activity') && !plan.includes('COVERING'));
  assert.ok(activity);
  assert.doesNotMatch(activity, /TEMP B-TREE/);
  const jira = plans.find(plan => plan.includes('idx_dashboard_jira'));
  assert.ok(jira);
  assert.match(jira, /idx_dashboard_priority/);
  assert.doesNotMatch(jira, /TEMP B-TREE/);
  assert.ok(plans.some(plan=>plan.includes('idx_dashboard_assignee')));
  await db.exec('DELETE FROM workspace_user_aliases');
  assert.equal((await dashboardSnapshot(id,user)).tracker.myActions.length,1);
});

test('reconnect bursts need one in-flight read and one trailing read', async () => {
  let reads = 0;
  const refresh = coalesce(async () => { reads++; });
  assert.equal(reads,0);
  await Promise.all(Array.from({length:100},()=>refresh()));
  assert.equal(reads,2);
  await refresh();
  assert.equal(reads,3);
});
