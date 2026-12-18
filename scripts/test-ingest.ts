import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jiraEnrichmentStore } from '../src/lib/db/stores';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { existingItemsSql, linkSql } from '../src/lib/db/libsql-ingest';
import { ingestItems, ingestLinks } from '../src/lib/sync/ingest';
import { enrichItemFully } from '../src/lib/sync/enrich-rich';
import type { WorkItemInput } from '../src/lib/sync/types';

test('Jira replays preserve derived flags, paid work is bounded and only committed changes create history', async (t) => {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec(`
    INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob');
    INSERT INTO workspace_user_aliases(id,workspace_id,auth_user_id,source,alias)
      VALUES ('a','a','alice','*','alice'),('b','b','bob','*','bob'),('old','b','former','*','alice');
  `);
  const ticket: WorkItemInput = {
    source: 'jira',
    source_id: 'OPS-1',
    title: 'Launch',
    item_type: 'issue',
    body: 'Original',
    status: 'open',
    author: ' Alice ',
    priority: null,
    url: null,
    created_at: '2025-12-01',
    updated_at: '2025-12-02',
    metadata: { project: 'OPS', assignees_raw: ['Alice', null, 10], is_mine: true, assigned_to_me: true },
  };
  const item = async (owner: string) =>
    db
      .prepare(
        "SELECT id,body,metadata,enriched_at FROM work_items WHERE workspace_id=? AND source='jira' AND source_id='OPS-1'",
      )
      .get<{ id: string; body: string; metadata: string; enriched_at: string | null }>(owner);
  const count = async () => Number((await db.raw.execute('SELECT total_changes()')).rows[0][0]);
  const versions = async () =>
    Number((await db.raw.execute('SELECT count(*) FROM work_item_versions')).rows[0][0]);
  const created = await ingestItems([ticket, ticket], 'a');
  assert.equal(created.itemsSynced, 1);
  assert.equal(created.itemsSkipped, 1);
  const a = (await item('a'))!;
  assert.deepEqual(created.changedJiraIds, [a.id]);
  await ingestItems([ticket], 'b');
  assert.equal(JSON.parse(a.metadata).is_mine, true);
  const b = (await item('b'))!;
  assert.equal(JSON.parse(b.metadata).assigned_to_me, false);
  assert.equal(JSON.parse(b.metadata).is_mine, false);
  const replay = { ...ticket, metadata: { assignees_raw: ['Alice', null, 10], project: 'OPS' } };
  const before = await count();
  const changes = new Map<string, WorkItemInput>();
  const repeated = await ingestItems([replay], 'a', changes);
  assert.equal(repeated.itemsSkipped, 1);
  assert.equal(changes.size, 0);
  assert.equal(repeated.changedJiraRefs, undefined);
  assert.equal(repeated.changedJiraIds, undefined);
  assert.equal(await count(), before);
  const placeholder = { ...ticket, metadata: { placeholder: true }, body: null, updated_at: null };
  assert.equal((await ingestItems([placeholder], 'a')).itemsSkipped, 1);
  assert.equal((await item('a'))?.body, 'Original');
  assert.equal(await versions(), 0);

  await db.exec(
    "UPDATE work_items SET enriched_at='2025-12-03';DELETE FROM workspace_user_aliases WHERE id='a'",
  );
  const reassigned = await ingestItems([ticket], 'a');
  assert.equal(reassigned.changedJiraIds, undefined);
  assert.equal(reassigned.itemsUpdated, 0);
  assert.equal(JSON.parse((await item('a'))!.metadata).is_mine, false);
  assert.equal(await versions(), 0);
  const moved = { ...ticket, metadata: { project: 'NEW' }, updated_at: '2025-12-04' };
  const move = await ingestItems([moved], 'a');
  assert.deepEqual(move.changedJiraRefs, ['NEW', 'OPS']);
  assert.equal(move.changedJiraIds, undefined);
  assert.equal((await item('a'))?.enriched_at, '2025-12-03');
  assert.equal((await enrichItemFully(a.id, 'a')).ok, false);
  assert.equal((await ingestItems([ticket], 'a')).itemsSkipped, 1);
  assert.equal(await versions(), 1);

  const updated = { ...moved, body: 'Updated body', updated_at: '2025-12-05' };
  const deliveries = await Promise.all(Array.from({ length: 8 }, () => ingestItems([updated], 'a')));
  assert.equal(
    deliveries.reduce((sum, r) => sum + r.itemsUpdated, 0),
    1,
  );
  assert.equal(deliveries.flatMap((r) => r.errors).length, 0);
  assert.deepEqual(
    deliveries.flatMap((r) => r.changedJiraIds ?? []),
    [a.id],
  );
  assert.equal(await versions(), 2);
  assert.equal((await item('a'))?.enriched_at, null);
  assert.equal((await item('b'))?.body, 'Original');
  assert.equal((await enrichItemFully(a.id, 'b')).ok, false);
  await db.raw.execute(
    "CREATE TRIGGER fail_version BEFORE INSERT ON work_item_versions BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  const failed = await ingestItems([{ ...updated, body: 'uncommitted' }], 'a', changes);
  assert.equal(failed.errors.length, 1);
  assert.equal(changes.size, 0);
  assert.equal(failed.itemsUpdated, 0);
  assert.equal((await item('a'))?.body, 'Updated body');
  assert.equal(await versions(), 2);
  await db.raw.execute('DROP TRIGGER fail_version');

  await db.exec(`INSERT INTO tags(id,workspace_id,name,category) VALUES ('foreign','b','shared','topic');
    INSERT INTO entities(id,workspace_id,canonical_form,entity_type) VALUES ('eb','b','Shared','theme');
    INSERT INTO goals(id,workspace_id,name) VALUES ('ga','a','Launch'),('gb','b','Do not share');`);
  const candidate = await jiraEnrichmentStore.pending('a', a.id);
  assert.ok(candidate);
  const enrichment = {
    summary: 'New',
    trace_role: null,
    substance: null,
    topics: ['shared', 'unique'],
    goals: ['ga', 'gb'],
    entities: [
      { type: 'theme', canonical_form: 'Shared', surface_form: 'Shared' },
      { type: 'system', canonical_form: 'Local', surface_form: 'Local' },
    ],
    anomaly_signals: [],
  };
  assert.equal(await jiraEnrichmentStore.save('b', candidate, enrichment), false);
  assert.equal(
    await jiraEnrichmentStore.save('a', { ...candidate, title: 'older title' }, enrichment),
    false,
  );
  await db.raw.execute(
    "CREATE TRIGGER block_summary BEFORE UPDATE OF summary ON work_items BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  await assert.rejects(jiraEnrichmentStore.save('a', candidate, enrichment), /fixture/);
  await db.raw.execute('DROP TRIGGER block_summary');
  assert.equal((await db.raw.execute('SELECT count(*) n FROM item_tags')).rows[0].n, 0);
  assert.equal((await db.raw.execute('SELECT count(*) n FROM entity_mentions')).rows[0].n, 0);
  assert.equal((await item('a'))?.enriched_at, null);
  const calls = t.mock.method(db.raw, 'batch');
  assert.equal(await jiraEnrichmentStore.save('a', candidate, enrichment), true);
  assert.equal(calls.mock.callCount(), 1);
  calls.mock.restore();
  assert.deepEqual(
    (await db.raw.execute('SELECT tag_id FROM item_tags ORDER BY tag_id')).rows.map((r) => r.tag_id),
    ['a:topic:shared', 'a:topic:unique', 'ga'],
  );
  assert.deepEqual(
    (await db.raw.execute('SELECT surface_form FROM entity_mentions ORDER BY surface_form')).rows.map(
      (r) => r.surface_form,
    ),
    ['Local', 'Shared'],
  );
  assert.equal(
    (
      await db.raw.execute(
        `SELECT count(*) n FROM entity_mentions em JOIN entities e ON e.id=em.entity_id WHERE e.workspace_id='b'`,
      )
    ).rows[0].n,
    0,
  );
  assert.equal(await jiraEnrichmentStore.pending('a', a.id), undefined);
  const saved = await count();
  assert.equal(await jiraEnrichmentStore.save('a', candidate, enrichment), false);
  assert.equal(await count(), saved);

  const many = Array.from({ length: 65 }, (_, i) => ({ ...ticket, source_id: 'OPS-' + (i + 2) }));
  const hub = { ...ticket, item_type: 'project', source_id: 'project:OPS', metadata: { project_key: 'OPS' } };
  const batch = await ingestItems([hub, ...many, { ...placeholder, source_id: 'stub' }], 'a');
  assert.equal(batch.itemsSynced, 67);
  assert.equal(batch.changedJiraIds?.length, 25);
  assert.equal(
    (
      await db.raw.execute({
        sql: "SELECT count(*) n FROM work_items WHERE id IN (SELECT value FROM json_each(?)) AND source_id IN ('project:OPS','stub')",
        args: [JSON.stringify(batch.changedJiraIds)],
      })
    ).rows[0].n,
    0,
  );
  const links = many.map((from) => ({ from, to: hub, link_type: 'in_project' }));
  assert.deepEqual(await ingestLinks(links, 'b'), { inserted: 0, skipped: 65 });
  assert.deepEqual(await ingestLinks(links, 'a'), { inserted: 65, skipped: 0 });
  const baseline = await count();
  const executes = t.mock.method(db.raw, 'execute');
  const batches = t.mock.method(db.raw, 'batch');
  assert.equal((await ingestItems(many, 'a')).itemsSkipped, 65);
  assert.deepEqual(await ingestLinks(links, 'a'), { inserted: 0, skipped: 65 });
  assert.equal(executes.mock.callCount(), 5);
  assert.equal(batches.mock.callCount(), 0);
  executes.mock.restore();
  batches.mock.restore();
  assert.equal(await count(), baseline);
  for (const sql of [
    existingItemsSql,
    linkSql.slice(linkSql.indexOf('SELECT a.id'), linkSql.indexOf('ON CONFLICT')),
  ]) {
    const plan = await db.prepare('EXPLAIN QUERY PLAN ' + sql).all<{ detail: string }>('[]', 'a');
    assert.equal(
      plan.filter(
        (p) =>
          p.detail.includes('idx_items_workspace_source') &&
          p.detail.includes('workspace_id=? AND source=? AND source_id=?'),
      ).length,
      sql === existingItemsSql ? 1 : 2,
      JSON.stringify(plan),
    );
  }
});
