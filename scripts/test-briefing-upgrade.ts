import assert from 'node:assert/strict';
import {test} from 'node:test';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {prepareSchemaAsync, ensureSchemaAsync, _resetSchemaInitForTests} from '../src/lib/db/init-schema-async';

test('upgrade preserves only verified check times and leaves cold starts read-only', async t => {
  process.env.DATABASE_URL = 'file::memory:';
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec(`
    CREATE TABLE workgraph_migrations(version TEXT PRIMARY KEY);
    INSERT INTO workgraph_migrations VALUES ('003-item-ownership');
    CREATE TABLE work_items(id TEXT, workspace_id TEXT, updated_at TEXT, created_at TEXT, source TEXT, status TEXT, metadata TEXT);
    CREATE TABLE action_items(source_item_id TEXT, ai_priority TEXT, state TEXT, assignee TEXT);
    CREATE TABLE tags(workspace_id TEXT, name TEXT, category TEXT);
    CREATE TABLE entities(workspace_id TEXT, canonical_form TEXT, entity_type TEXT);
    CREATE TABLE google_briefings(status TEXT, checked_at INTEGER);
    INSERT INTO google_briefings VALUES ('ready',10),('budget',11),('error',12),('pending',NULL);
  `);
  await prepareSchemaAsync();
  const rows = await db.prepare('SELECT last_success_at,manual_at FROM google_briefings ORDER BY rowid')
    .all<{last_success_at:number|null; manual_at:number|null}>();
  assert.deepEqual(rows.map(r => r.last_success_at), [10,null,null,null]);
  assert.ok(rows.every(r => r.manual_at === null));
  _resetSchemaInitForTests();
  const execute = t.mock.method(db.raw, 'execute');
  await Promise.all([ensureSchemaAsync(), ensureSchemaAsync()]);
  assert.equal(execute.mock.callCount(), 1);
});
