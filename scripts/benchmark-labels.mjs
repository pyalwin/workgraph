// Node 24. Disposable local benchmark with identical data for both layouts.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const { schema } = JSON.parse(readFileSync('docs/schema-contract.json', 'utf8'));
const tables = ['table tags', 'table entities', 'index idx_entities_type', 'index idx_entities_canonical'];
const owner = (n) => (n <= 20000 ? 'hot' : 'w' + (n % 1000));
function measure(scoped) {
  const db = new DatabaseSync(':memory:');
  try {
    for (const key of tables) db.exec(schema[key]);
    if (scoped) {
      db.exec(schema['index uniq_tags_workspace_name_category']);
      db.exec(schema['index uniq_entities_workspace_canonical_type']);
    } else {
      db.exec(`CREATE UNIQUE INDEX old_tag ON tags(name,category);
        CREATE UNIQUE INDEX old_entity ON entities(canonical_form,entity_type);
        CREATE INDEX idx_tags_workspace ON tags(workspace_id);
        CREATE INDEX idx_entities_workspace ON entities(workspace_id)`);
    }
    const fixture = `WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<40000)
      SELECT 'id-'||n,'label-'||n,'topic',CASE WHEN n<=20000 THEN 'hot' ELSE 'w'||(n%1000) END FROM rows`;
    const start = performance.now();
    db.exec(`BEGIN;
      INSERT INTO tags(id,name,category,workspace_id) ${fixture};
      INSERT INTO entities(id,canonical_form,entity_type,workspace_id) ${fixture}; COMMIT`);
    const bulkMs = performance.now() - start;
    const bytes =
      db.prepare('PRAGMA page_size').get().page_size * db.prepare('PRAGMA page_count').get().page_count;
    const tag = db.prepare("SELECT id FROM tags WHERE workspace_id=? AND name=? AND category='topic'");
    const entity = db.prepare(
      "SELECT id FROM entities WHERE workspace_id=? AND canonical_form=? AND entity_type='topic'",
    );
    const probes = performance.now();
    for (let i = 1; i <= 10000; i++) {
      const n = 1 + ((i * 7919) % 40000);
      const key = 'label-' + n,
        workspace = owner(n);
      assert.equal(tag.get(workspace, key).id, 'id-' + n);
      assert.equal(entity.get(workspace, key).id, 'id-' + n);
    }
    const lookupMs = performance.now() - probes;
    const list = db.prepare('SELECT id FROM tags WHERE workspace_id=?');
    const lists = performance.now();
    for (let i = 0; i < 1000; i++) assert.equal(list.all('w' + i).length, 20);
    assert.equal(list.all('hot').length, 20000);
    return { bytes, bulkMs, lookupMs, listMs: performance.now() - lists };
  } finally {
    db.close();
  }
}
const runs = { legacy: [], scoped: [] };
for (let i = 0; i < 5; i++) {
  for (const name of i % 2 ? ['legacy', 'scoped'] : ['scoped', 'legacy'])
    runs[name].push(measure(name === 'scoped'));
}
for (const [name, rows] of Object.entries(runs)) {
  const median = (key) => Math.round(rows.map((row) => row[key]).sort((a, b) => a - b)[2]);
  console.log(name, Object.fromEntries(Object.keys(rows[0]).map((k) => [k, median(k)])));
}
