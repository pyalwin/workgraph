import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

test('release check is read-only and catches drift even when the version is current', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wg-release-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'fixture.db');
  function run(...args) {
    return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/prepare-schema.ts', ...args], {
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: 'file:' + path },
    });
  }
  function check() {
    const before = readFileSync(path);
    const result = run('--check-only');
    assert.deepEqual(readFileSync(path), before);
    return result;
  }
  function apply(sql) {
    const db = new DatabaseSync(path);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }
  assert.equal(run('--check-only').status, 1);
  assert.equal(run('--check-onyl').status, 1);
  assert.ok(!existsSync(path));
  apply('CREATE TABLE customer_table(id TEXT PRIMARY KEY);');
  assert.match(check().stderr, /unprepared/);
  const ready = run();
  assert.equal(ready.status, 0, ready.stderr);
  apply(`CREATE INDEX customer_index ON tags(category);
   ALTER TABLE google_briefings DROP COLUMN manual_at;
   ALTER TABLE google_briefings ADD COLUMN manual_at INTEGER;`);
  const current = check();
  assert.equal(current.status, 0, current.stderr);
  apply('CREATE UNIQUE INDEX custom_names ON tags(category,name)');
  assert.match(check().stderr, /global uniqueness on tags/);
  apply(`DROP INDEX custom_names;
   DROP TRIGGER reset_empty_chunk_item;
   ALTER TABLE google_briefings DROP COLUMN manual_at;`);
  for (const result of [check(), run()]) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /table google_briefings/);
    assert.match(result.stderr, /trigger reset_empty_chunk_item/);
  }
});
