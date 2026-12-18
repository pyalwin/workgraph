import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('offline upgrade preserves existing data, custom schema and unverified ownership', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wg-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (from, to) =>
    spawnSync(process.execPath, ['scripts/upgrade-items.mjs', join(dir, from), join(dir, to)], {
      encoding: 'utf8',
    });
  const src = new DatabaseSync(join(dir, 'old'));
  src.exec(`CREATE TABLE work_items(id TEXT PRIMARY KEY, source TEXT, source_id TEXT, title TEXT, UNIQUE(source, source_id));
    CREATE TABLE tags(id TEXT PRIMARY KEY,name TEXT NOT NULL,category TEXT,workspace_id TEXT,UNIQUE(name,category));
    CREATE INDEX idx_tags_workspace ON tags(workspace_id);
    CREATE INDEX custom_tag ON tags(category);
    CREATE TABLE entities(id TEXT PRIMARY KEY,canonical_form TEXT NOT NULL,entity_type TEXT NOT NULL,UNIQUE(canonical_form,entity_type));
    INSERT INTO tags VALUES ('tag','Review','topic','a');
    INSERT INTO entities VALUES ('entity','Review','theme');
    CREATE TABLE associations(tag TEXT REFERENCES tags(id), entity TEXT REFERENCES entities(id));
    INSERT INTO associations VALUES ('tag','entity');
    CREATE TRIGGER keep_name BEFORE UPDATE OF name ON tags BEGIN SELECT RAISE(ABORT,'immutable'); END;
    CREATE TABLE child(id TEXT REFERENCES work_items(id) ON DELETE CASCADE);
    CREATE INDEX old_title ON work_items(title);
    INSERT INTO work_items VALUES ('old','gmail','1','original');
    INSERT INTO child VALUES ('old');
    CREATE TRIGGER keep_title BEFORE UPDATE OF title ON work_items BEGIN SELECT RAISE(ABORT,'immutable'); END;`);
  src.close();
  const result = run('old', 'new');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { items: 1, unassigned: 1 });
  const db = new DatabaseSync(join(dir, 'new'));
  assert.equal(db.prepare('SELECT id FROM child').get().id, 'old');
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='old_title'").get().name, 'old_title');
  assert.throws(() => db.exec("UPDATE work_items SET title='x'"), /immutable/);
  db.exec("INSERT INTO work_items VALUES ('a','gmail','1','one','a'), ('b','gmail','1','two','b')");
  assert.throws(() => db.exec("INSERT INTO work_items VALUES ('c','gmail','1','three','b')"), /UNIQUE/);
  assert.equal(db.prepare('SELECT workspace_id FROM entities').get().workspace_id, null);
  assert.equal(
    db
      .prepare(
        'SELECT count(*) n FROM associations JOIN tags ON tags.id=tag JOIN entities ON entities.id=entity',
      )
      .get().n,
    1,
  );
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='custom_tag'").get().name, 'custom_tag');
  assert.throws(() => db.exec("UPDATE tags SET name='x'"), /immutable/);
  db.exec(
    "INSERT INTO tags VALUES ('tag2','Review','topic','b'); INSERT INTO entities VALUES ('ea','Review','theme','a'),('eb','Review','theme','b')",
  );
  assert.throws(() => db.exec("INSERT INTO tags VALUES ('tag3','Review','topic','b')"), /UNIQUE/);
  assert.throws(() => db.exec("INSERT INTO entities VALUES ('ec','Review','theme','b')"), /UNIQUE/);
  db.close();
  assert.equal(run('new', 'again').status, 0);
  assert.notEqual(run('old', 'new').status, 0);
  const original = new DatabaseSync(join(dir, 'old'));
  assert.equal(original.prepare('SELECT * FROM work_items').get().workspace_id, undefined);
  original.exec('PRAGMA foreign_keys=OFF; INSERT INTO child VALUES (123)');
  original.close();
  assert.notEqual(run('old', 'invalid').status, 0);
  assert.equal(existsSync(join(dir, 'invalid')), false);
});
