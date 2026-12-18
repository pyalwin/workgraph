import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { backlogStore } from '../src/lib/db/stores';
import { createBacklogItem, updateBacklogItem, deleteBacklogItem } from '../src/lib/project-backlog';
import { backlogNotice, shouldReadBacklog } from '../src/lib/events/backlog';
import { backlogRefreshEvents } from '../src/lib/project-events';
import { ProjectBacklogBlock } from '../src/app/(app)/projects/[key]/project-backlog-block';
const { JSDOM } = require('jsdom');

test('backlog updates preserve completion time on replay and queue each active binding once', async (t) => {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec(`INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob');
 INSERT INTO project_connectors(id,workspace_id,project_key,kind,ref) VALUES
 ('x','a','OPS','github','org/one'),('y','a','OPS','github','org/two'),('z','b','OPS','github','private/repo');`);
  const data = { projectKey: 'ops', kind: 'todo' as const, title: 'Follow up' };
  const row = await createBacklogItem({ ...data, workspaceId: 'a' });
  const other = await createBacklogItem({ ...data, workspaceId: 'b' });
  assert.notEqual(row.id, other.id);
  await assert.rejects(
    createBacklogItem({ ...data, workspaceId: 'a', title: '  FOLLOW  UP ' }),
    /already exists/,
  );
  assert.equal(await updateBacklogItem('b', 'OPS', row.id, { state: 'done' }), null);
  assert.equal(await deleteBacklogItem('a', 'OPS', other.id), false);
  const complete = await updateBacklogItem('a', 'ops', row.id, { state: 'done' });
  assert.ok(complete?.changed && complete.item.doneAt);
  await db.prepare("UPDATE project_backlog_items SET done_at='2020-01-01' WHERE id=?").run(row.id);
  const total = () => db.prepare('SELECT total_changes() n').get();
  const before = await total();
  const replay = await updateBacklogItem('a', 'ops', row.id, {
    state: 'done',
    description: null,
    title: ' Follow up ',
  });
  assert.equal(replay?.changed, false);
  assert.deepEqual(await total(), before);
  const edit = await updateBacklogItem('a', 'ops', row.id, {
    state: 'done',
    title: 'Call back',
    kind: 'feature',
    description: 'now',
  });
  assert.equal(edit?.item.doneAt, '2020-01-01');
  assert.equal(edit?.item.description, 'now');
  const dismissed = await updateBacklogItem('a', 'OPS', row.id, { state: 'dismissed', description: null });
  assert.ok(dismissed?.item.dismissedAt);
  assert.equal(dismissed?.item.doneAt, null);
  assert.equal(dismissed?.item.description, null);
  assert.equal((await updateBacklogItem('a', 'OPS', row.id, { state: 'open' }))?.item.dismissedAt, null);
  const jobs = ['org/one', 'org/two', 'private/repo'].map((repoKey) => ({
    id: randomUUID(),
    repoKey,
    ref: 'main',
  }));
  const calls = t.mock.method(db.raw, 'execute');
  assert.deepEqual(
    (await backlogStore.queue('a', 'OPS', jobs)).sort(),
    jobs
      .slice(0, 2)
      .map((j) => j.id)
      .sort(),
  );
  assert.equal(calls.mock.callCount(), 1);
  const statement = calls.mock.calls[0].arguments[0] as import('@libsql/client').InStatement;
  assert.ok(typeof statement === 'object' && Array.isArray(statement.args));
  calls.mock.restore();
  const after = await total();
  assert.deepEqual(await backlogStore.queue('a', 'OPS', jobs), []);
  assert.deepEqual(await total(), after);
  const stored = await db.prepare('SELECT params FROM agent_jobs').all<{ params: string }>();
  assert.deepEqual(stored.map((r) => JSON.parse(r.params).repoKey).sort(), ['org/one', 'org/two']);
  await db.exec("UPDATE workspace_config SET enabled=0 WHERE id='a'");
  assert.deepEqual(await backlogStore.queue('a', 'OPS', [{ ...jobs[0], id: randomUUID() }]), []);
  const plan = await db
    .prepare('EXPLAIN QUERY PLAN ' + statement.sql)
    .all<{ detail: string }>(...statement.args);
  assert.match(
    plan.map((p) => p.detail).join('\n'),
    /SEARCH c USING (?:COVERING )?INDEX uniq_project_connectors/,
  );
});

test('only other views of the affected project reload after an edit', () => {
  const id = randomUUID();
  const notice = backlogNotice('ops', id);
  assert.equal(shouldReadBacklog('OPS', id, notice), false);
  assert.equal(shouldReadBacklog('ops', randomUUID(), notice), true);
  assert.equal(shouldReadBacklog('OTHER', randomUUID(), notice), false);
  assert.equal(shouldReadBacklog('OPS', id, 'OPS'), true);
  assert.equal(shouldReadBacklog('OPS', id), true);
  assert.equal(backlogNotice('ops', 'non-uuid'), 'OPS');
});

test('hosted backlog renders no scan, applies a completion without a list read, and stays idle', async (t) => {
  assert.deepEqual(backlogRefreshEvents('a', 'OPS'), []);
  const { window } = new JSDOM('<div id="root"></div>', { url: 'https://example.invalid/projects/OPS' });
  Object.assign(globalThis, {
    window,
    self: window,
    document: window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(window.document.querySelector('#root'));
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
  });
  const requests: string[] = [];
  const item = {
    id: 'one',
    kind: 'todo',
    state: 'open',
    title: 'Follow up',
    updatedAt: '2026-01-01',
    source: 'manual',
  };
  let sender = '';
  t.mock.method(globalThis, 'fetch', async (url: string, opts?: RequestInit) => {
    requests.push((opts?.method ?? 'GET') + ' ' + url);
    if (url === '/api/events') return new Response(null, { status: 403 });
    if (url === '/api/projects/OPS/backlog') return Response.json({ items: [item] });
    if (url === '/api/projects/OPS/backlog/one' && opts?.method === 'PATCH') {
      sender = new Headers(opts.headers).get('x-backlog-view') ?? '';
      return Response.json({ item: { ...item, state: 'done' } });
    }
    throw Error('Unexpected request');
  });
  await act(async () => root.render(<ProjectBacklogBlock projectKey="OPS" />));
  const body = window.document.body;
  assert.doesNotMatch(body.textContent, /Regenerate|Scan repositories/);
  assert.match(body.textContent, /Follow up/);
  await act(async () => body.querySelector('input[type=checkbox]').click());
  assert.equal(sender.length, 36);
  assert.doesNotMatch(body.textContent, /Follow up/);
  await act(async () => {
    const done = Array.from<HTMLButtonElement>(body.querySelectorAll('button')).find(
      (b) => b.textContent === 'Done',
    );
    assert.ok(done);
    done.click();
  });
  assert.match(body.textContent, /Follow up/);
  assert.deepEqual(requests, [
    'GET /api/projects/OPS/backlog',
    'POST /api/events',
    'PATCH /api/projects/OPS/backlog/one',
  ]);
});
