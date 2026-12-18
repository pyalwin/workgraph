import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { projectStore } from '../src/lib/db/stores';
import {
  createProject,
  deleteProject,
  projectAvailable,
  ProjectKeyExistsError,
} from '../src/lib/project-crud';
import { getProjectSummaryCards, getProjectDetail } from '../src/lib/project-queries';
import { getProjectOKRs } from '../src/lib/sync/project-okrs';
import { getProjectReadme } from '../src/lib/sync/project-readme';
import { ingestItems } from '../src/lib/sync/ingest';
import { projectRefreshEvents } from '../src/lib/project-events';
import {
  attachProjectConnector,
  ConnectorRefConflictError,
  listProjectConnectors,
} from '../src/lib/project-connectors';
import {
  createBacklogItem,
  ingestBacklogItem,
  listBacklog,
  updateBacklogItem,
} from '../src/lib/project-backlog';

test('project keys, imports, reads, jobs and atomic cleanup stay within the owner', async (t) => {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec(`INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob');
    INSERT INTO goals(id,name,workspace_id,project_key,kind,derived_from)
      VALUES ('ga','Goal A','a','DEMO','objective','ai_okr'),('gb','Goal B','b','DEMO','objective','ai_okr');
    INSERT INTO metrics_snapshots(id,goal_id,snapshot_date) VALUES ('ma','ga','2026-01-01'),('mb','gb','2026-01-01');`);
  const now = new Date().toISOString();
  for (const owner of ['a', 'b']) {
    const input = { key: 'DEMO', name: owner, createdVia: 'manual' as const };
    await createProject(owner, input);
    await assert.rejects(createProject(owner, input), ProjectKeyExistsError);
    await projectStore.save(owner, 'DEMO', owner, 'recap', 'summary ' + owner);
    await projectStore.save(owner, 'DEMO', owner, 'readme', 'readme ' + owner);
    const binding = { workspaceId: owner, projectKey: 'DEMO', kind: 'jira' as const, ref: 'EXT' };
    assert.equal((await attachProjectConnector(binding)).changed, true);
    assert.equal((await attachProjectConnector(binding)).changed, false);
    await assert.rejects(
      attachProjectConnector({ ...binding, projectKey: 'OTHER' }),
      ConnectorRefConflictError,
    );
    const ticket = {
      source: 'jira',
      source_id: 'EXT-1',
      item_type: 'issue',
      title: owner,
      body: null,
      author: null,
      status: owner === 'a' ? 'done' : 'open',
      priority: null,
      url: null,
      metadata: { project: 'EXT', entity_key: 'EXT' },
      created_at: now,
      updated_at: now,
    };
    const sync = await ingestItems([ticket], owner);
    assert.deepEqual(sync.changedJiraRefs, ['EXT']);
    assert.equal((await ingestItems([ticket], owner)).changedJiraRefs, undefined);
    assert.deepEqual(await projectStore.changedProjects(owner, ['EXT', 'EXT']), [
      { projectKey: 'DEMO', hasReadme: 1, hasOkrs: 1 },
    ]);
    assert.deepEqual(await projectStore.changedProjects(owner, []), []);
    const item = {
      workspaceId: owner,
      projectKey: 'DEMO',
      kind: 'todo' as const,
      title: 'Shared title',
      description: owner,
    };
    assert.equal(await ingestBacklogItem(item), 'inserted');
    assert.equal(await ingestBacklogItem(item), 'skipped');
    await assert.rejects(createBacklogItem(item), /already exists/);
    const tasks = await listBacklog(owner, 'DEMO');
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].description, owner);
    assert.equal(await updateBacklogItem(owner, 'OTHER', tasks[0].id, { title: 'incorrect' }), null);
    const events = projectRefreshEvents(owner, 'DEMO');
    assert.ok(events.every((e) => e.data.workspaceId === owner && e.data.projectKey === 'DEMO'));
  }
  const legacyId = createHash('sha1').update('DEMO|todo|historical').digest('hex');
  await db
    .prepare(
      `INSERT INTO project_backlog_items(id,workspace_id,project_key,kind,title,state)
    VALUES (?,'b','DEMO','todo','Historical','done')`,
    )
    .run(legacyId);
  const historical = {
    projectKey: 'DEMO',
    kind: 'todo' as const,
    title: 'Historical',
    description: 'update',
  };
  assert.equal(await ingestBacklogItem({ ...historical, workspaceId: 'a' }), 'inserted');
  assert.equal(await ingestBacklogItem({ ...historical, workspaceId: 'b' }), 'updated');
  assert.equal((await listBacklog('b', 'DEMO')).find((i) => i.id === legacyId)?.state, 'done');
  assert.equal((await listBacklog('a', 'DEMO')).find((i) => i.title === 'Shared title')?.description, 'a');
  await db.exec(`INSERT INTO work_items(id,workspace_id,source,source_id,item_type,title,metadata,created_at)
    VALUES ('broken','a','jira','invalid','issue','broken','{',datetime('now'))`);
  assert.equal(await projectAvailable('a', 'DEMO'), true);
  assert.equal(await projectAvailable('a', 'EXT'), false);
  assert.equal(await projectAvailable('', 'DEMO'), false);
  await createProject('a', { key: 'OTHER', name: 'Other', createdVia: 'manual' });
  const calls = t.mock.method(db.raw, 'execute');
  const cards = await getProjectSummaryCards('a', '30d');
  assert.equal(calls.mock.callCount(), 1);
  const query = calls.mock.calls[0].arguments[0] as unknown as { sql: string; args: string[] };
  calls.mock.restore();
  const plan = (await db.raw.execute({ ...query, sql: 'EXPLAIN QUERY PLAN ' + query.sql })).rows
    .map((r) => r.detail)
    .join('\n');
  assert.match(plan, /SEARCH work_items .*workspace_id=/);
  assert.match(plan, /SEARCH c .*idx_project_connectors_ref/);
  assert.match(plan, /SEARCH t .*idx_issue_trails_issue/);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].name, 'a');
  assert.equal(cards[0].health_status, 'healthy');
  assert.equal(cards[0].completion_total, 1);
  assert.equal(cards[0].completion_done, 1);
  assert.equal((await getProjectSummaryCards('b', '30d'))[0].completion_done, 0);
  const detail = await getProjectDetail('a', 'DEMO', '30d');
  assert.equal(detail.health.summary, 'summary a');
  assert.equal(detail.project.total_tickets, 1);
  assert.equal((await getProjectReadme('b', 'DEMO')).readme, 'readme b');
  assert.equal((await getProjectOKRs('a', 'DEMO'))[0].id, 'ga');
  await db.raw.execute(
    "CREATE TRIGGER block_project BEFORE DELETE ON workspace_projects BEGIN SELECT RAISE(ABORT,'fixture'); END;",
  );
  await assert.rejects(deleteProject('a', 'DEMO'), /fixture/);
  await db.exec('DROP TRIGGER block_project');
  assert.equal((await listProjectConnectors('a', 'DEMO')).length, 1);
  assert.equal((await getProjectOKRs('a', 'DEMO')).length, 1);
  assert.equal(await deleteProject('a', 'DEMO'), true);
  assert.equal(await deleteProject('a', 'DEMO'), false);
  assert.equal(await projectAvailable('a', 'DEMO'), false);
  assert.equal((await listBacklog('a', 'DEMO')).length, 0);
  assert.equal((await listBacklog('b', 'DEMO')).length, 2);
  assert.equal((await listProjectConnectors('b', 'DEMO')).length, 1);
  assert.equal((await getProjectOKRs('b', 'DEMO'))[0].id, 'gb');
  assert.equal((await getProjectReadme('b', 'DEMO')).readme, 'readme b');
  assert.deepEqual(
    (await db.raw.execute('SELECT id FROM metrics_snapshots')).rows.map((r) => r.id),
    ['mb'],
  );
  assert.equal((await db.raw.execute('SELECT count(*) n FROM work_items')).rows[0].n, 3);
});

test('backlog ingest rejects an unverified bearer before reading the request body', async () => {
  const { NextRequest } = await import('next/server');
  const { POST } = await import('../src/app/api/projects/[key]/backlog/ingest/route');
  const request = new NextRequest('https://example.org/api/projects/DEMO/backlog/ingest', {
    method: 'POST',
    headers: { authorization: 'Bearer forged' },
    body: 'invalid',
  });
  const response = await POST(request, { params: Promise.resolve({ key: 'DEMO' }) });
  assert.equal(response.status, 401);
  assert.equal(request.bodyUsed, false);
});
