import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { scanInputs } from '../src/lib/db/libsql-anomalies';
import { anomalyStore as store } from '../src/lib/db/stores';
import {
  loadAnomaly,
  loadAnomalyEvidence,
  resolveProjectHubId,
  resolveProjectKeyForAnomaly,
} from '../src/lib/anomaly-actions';
import { jiraEnrichmentStore } from '../src/lib/db/stores';

test('one indexed scan isolates overlapping projects, skips replay writes and preserves independent findings', async (t) => {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec(`
    INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob');
    INSERT INTO project_connectors(id,workspace_id,project_key,kind,ref)
      VALUES ('ca','a','OPS','jira','EXT'),('cb','b','OPS','jira','EXT');
    INSERT INTO work_items(workspace_id,id,source,source_id,title,item_type,status,created_at,updated_at,metadata)
    VALUES ('a','ha','jira','project:OPS','A','project_hub','active',datetime('now'),NULL,NULL),
           ('b','hb','jira','project:OPS','B','project_hub','active',datetime('now'),NULL,NULL),
           ('a','bad','jira','bad','Broken','issue','active',datetime('now'),NULL,'{'),
           ('b','secret','jira','EXT-0','Private','issue','active',datetime('now','-31 days'),NULL,'{"project":"EXT"}');
    WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<39)
    INSERT INTO work_items(workspace_id,id,source,source_id,title,item_type,status,created_at,updated_at,metadata)
    SELECT 'a','i'||i,'jira','EXT-'||i,'Title','issue',CASE WHEN i<30 THEN 'active' ELSE 'done' END,
      datetime('now','-30 days'),datetime('now','-20 days'),json_object('entity_key','EXT','comment_count',CASE WHEN i=0 THEN 10 ELSE 0 END)
    FROM n;
    INSERT INTO goals(workspace_id,id,name,target_at) VALUES ('a','goal','Launch',datetime('now','+7 days'));
    INSERT INTO tags(workspace_id,id,name,category) VALUES ('a','goal','Launch','goal');
    INSERT INTO item_tags(item_id,tag_id) VALUES ('i0','goal'),('secret','goal');
    INSERT INTO anomalies(id,workspace_id,scope,kind,severity,evidence_item_ids)
    VALUES ('outside','b','project:OPS','stale',1,'[]'),('pr','a','item:i0','impl_drift',1,'[]'),
           ('foreign','a','item:secret','deadline_risk',0.8,'["secret","i0"]');`);
  const plan = (
    await db
      .prepare('EXPLAIN QUERY PLAN ' + scanInputs + ' SELECT * FROM changes')
      .all<{ detail: string }>('a')
  )
    .map((r) => r.detail)
    .join('\n');
  for (const needle of [
    'idx_items_workspace_source',
    'idx_project_connectors_ref',
    'idx_issue_trails_issue',
    'idx_anomalies_open',
    'idx_item_tags_tag',
  ]) {
    assert.ok(plan.includes(needle), plan);
  }
  assert.doesNotMatch(plan, /SCAN l LEFT-JOIN/);
  const calls = t.mock.method(db.raw, 'execute');
  assert.equal(await store.scan(''), 0);
  assert.equal(await store.scan('a'), 23);
  assert.equal(calls.mock.callCount(), 1);
  calls.mock.restore();
  const find = async (kind: string) =>
    db
      .prepare('SELECT * FROM anomalies WHERE workspace_id=? AND kind=? AND resolved_at IS NULL')
      .all<{ id: string; scope: string; evidence_item_ids: string; explanation: string }>('a', kind);
  const stale = (await find('stale'))[0];
  assert.equal(stale.scope, 'project:OPS');
  assert.equal(JSON.parse(stale.evidence_item_ids).length, 10);
  assert.equal((await find('owner_gap')).length, 20);
  assert.match((await find('goal_drift'))[0].explanation, /0 of 1/);
  assert.equal((await find('ticket_no_pr')).length, 0);
  assert.equal(await store.scan('a'), 0);
  assert.equal(await loadAnomaly('b', stale.id), null);
  assert.equal(await resolveProjectHubId('a', 'OPS'), 'ha');
  assert.equal(await resolveProjectHubId('b', 'OPS'), 'hb');
  const foreign = (await loadAnomaly('a', 'foreign'))!;
  assert.equal(await resolveProjectKeyForAnomaly(foreign), null);
  assert.deepEqual(
    (await loadAnomalyEvidence(foreign)).map((i) => i.id),
    ['i0'],
  );
  const candidate = await jiraEnrichmentStore.pending('a', 'i0');
  assert.ok(candidate);
  assert.equal(
    await jiraEnrichmentStore.save('a', candidate, {
      summary: 'Test',
      trace_role: null,
      substance: null,
      topics: [],
      goals: ['goal'],
      entities: [],
      anomaly_signals: [{ kind: 'deadline_risk', severity: 0.5, evidence: 'Check deadline' }],
    }),
    true,
  );
  assert.equal((await find('churning')).length, 1);
  const churning = (await find('churning'))[0].id;
  assert.equal(await resolveProjectKeyForAnomaly((await loadAnomaly('a', churning))!), 'OPS');
  assert.equal((await find('impl_drift')).length, 1);
  assert.equal(await store.scan('a'), 0);
  assert.equal((await find('deadline_risk')).length, 2);
  await db.exec(
    "INSERT INTO project_connectors(id,workspace_id,project_key,kind,ref) VALUES ('repo','a','OPS','github','org/repo')",
  );
  assert.equal(await store.scan('a'), 1);
  assert.equal((await find('ticket_no_pr')).length, 1);
  assert.equal(await store.claim('b', stale.id, null, true), false);
  assert.equal(await store.claim('a', stale.id, null, true), true);
  assert.equal(await store.scan('a'), 0);
  assert.equal((await loadAnomaly('a', stale.id))?.dismissed_by_user, 1);

  const alert = (await find('churning'))[0].id;
  const action = {
    id: 'new',
    hubId: 'ha',
    text: 'Follow up',
    assignee: null,
    dueAt: null,
    priority: null,
    note: null,
    dismiss: true,
  };
  assert.equal(await store.createAction('a', alert, { ...action, hubId: 'hb' }), false);
  await db.raw.execute(
    "CREATE TRIGGER block_action BEFORE INSERT ON action_items BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  await assert.rejects(store.createAction('a', alert, action), /fixture/);
  await db.exec('DROP TRIGGER block_action');
  assert.equal((await loadAnomaly('a', alert))?.handled_at, null);
  const clicks = await Promise.all(
    Array.from({ length: 8 }, (_, i) => store.createAction('a', alert, { ...action, id: 'ac' + i })),
  );
  assert.equal(clicks.filter(Boolean).length, 1);
  assert.equal((await db.raw.execute('SELECT * FROM action_items')).rows.length, 1);
  const issue = (await find('ticket_no_pr'))[0].id;
  const attempts = await Promise.all(Array.from({ length: 8 }, () => store.claim('a', issue, null, false)));
  assert.equal(attempts.filter(Boolean).length, 1);
  await assert.rejects(store.completeJira('b', issue, 'EXT-5', true));
  await store.completeJira('a', issue, 'EXT-5', true);
  assert.equal((await loadAnomaly('a', issue))?.jira_issue_key, 'EXT-5');

  await db.exec(
    "UPDATE work_items SET updated_at=datetime('now') WHERE workspace_id='a'; UPDATE workspace_config SET enabled=0 WHERE id='a'",
  );
  assert.equal(await store.scan('a'), 0);
  assert.equal((await find('stale')).length, 1);
  await db.exec("UPDATE workspace_config SET enabled=1 WHERE id='a'");
  assert.equal(await store.scan('a'), 23);
  assert.equal((await find('stale')).length, 0);
  assert.equal((await find('impl_drift')).length, 1);
  assert.equal((await loadAnomaly('b', 'outside'))?.resolved_at, null);
  assert.equal(await store.scan('a'), 0);
});

test('signed-out requests cannot dismiss alerts, create actions or submit Jira issues', async () => {
  const handlers = await Promise.all([
    import('../src/app/api/anomalies/[id]/action-item/route'),
    import('../src/app/api/anomalies/[id]/dismiss/route'),
    import('../src/app/api/anomalies/[id]/jira-ticket/route'),
  ]);
  for (const { POST } of handlers) {
    const request = new Request('https://example.org', { method: 'POST', body: '{}' });
    const result = await POST(request, { params: Promise.resolve({ id: 'outside' }) });
    assert.equal(result.status, 403);
    assert.equal(request.bodyUsed, false);
  }
});
