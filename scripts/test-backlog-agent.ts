import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

test('self-hosted scan only schedules the backlog and accepts a replay from the active owner without republishing', async (t) => {
  Object.assign(process.env, {
    DATABASE_URL: 'file::memory:',
    NEXT_PUBLIC_LEGACY_REPO_AGENT: 'true',
    INNGEST_SIGNING_KEY: 'fixture',
  });
  const { backlogRefreshEvents } = await import('../src/lib/project-events');
  assert.deepEqual(backlogRefreshEvents('a', 'OPS'), [
    { name: 'workgraph/project.backlog.refresh', data: { workspaceId: 'a', projectKey: 'OPS' } },
  ]);
  const { hashToken } = await import('../src/lib/agent-auth');
  const { getLibsqlDb } = await import('../src/lib/db/libsql');
  const { prepareSchemaAsync } = await import('../src/lib/db/init-schema-async');
  const { POST } = await import('../src/app/api/projects/[key]/backlog/ingest/route');
  const { inngest } = await import('../src/inngest/client');
  const publish = t.mock.method(inngest.realtime, 'publish', async () => {});
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec(`INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob');
    INSERT INTO workspace_projects(workspace_id,project_key,name) VALUES ('a','OPS','Operations'),('b','OPS','Other');
    INSERT INTO agents(id,workspace_id,user_id,token_hash) VALUES ('one','a','alice','${hashToken('fixture')}');`);
  async function send() {
    return POST(
      new NextRequest('https://example.org/api/projects/OPS/backlog/ingest', {
        method: 'POST',
        headers: { authorization: 'Bearer fixture' },
        body: JSON.stringify({ workspaceId: 'b', items: [{ kind: 'todo', title: 'Read proposal' }] }),
      }),
      { params: Promise.resolve({ key: 'ops' }) },
    );
  }
  assert.equal((await (await send()).json()).inserted, 1);
  assert.equal((await (await send()).json()).skipped, 1);
  assert.equal(publish.mock.callCount(), 1);
  assert.deepEqual(publish.mock.calls[0].arguments[1], { kind: 'backlog.changed', id: 'OPS' });
  assert.deepEqual(
    (await db.raw.execute('SELECT workspace_id FROM project_backlog_items')).rows.map((r) => r.workspace_id),
    ['a'],
  );
  await db.exec("UPDATE workspace_config SET auth_user_id='someone-else' WHERE id='a'");
  assert.equal((await send()).status, 401);
});
