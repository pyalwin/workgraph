// Node 24, disposable local databases. Compare the old global deadline
// index with renewal by the connection's existing unique generation key.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const { schema } = JSON.parse(readFileSync('docs/schema-contract.json', 'utf8'));
function measure(indexed) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(schema['table workspace_config']);
    db.exec(schema['table google_briefings']);
    if (indexed) db.exec('CREATE INDEX idx_briefing_renew ON google_briefings(renew_at)');
    db.exec(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<100000)
      INSERT INTO workspace_config(id,auth_user_id) SELECT 'w'||i,'u'||i FROM seq`);
    const bytes = () =>
      db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size;
    const base = bytes();
    const start = performance.now();
    db.exec(`INSERT INTO google_briefings(workspace_id,owner,generation,mailbox_hash,refresh_enc,access_enc,access_expiry,renew_at)
      SELECT id,auth_user_id,'g'||id,'m'||id,zeroblob(96),zeroblob(128),0,
        1800000000000+CASE WHEN rowid<=50000 THEN 0 ELSE rowid*1000 END FROM workspace_config`);
    const insertMs = performance.now() - start;
    const allocated = bytes() - base;
    const lookup = db.prepare(`SELECT b.workspace_id FROM google_briefings b
      WHERE b.generation=? AND b.renew_at=? AND EXISTS (SELECT 1 FROM workspace_config w
      WHERE w.id=b.workspace_id AND w.auth_user_id=b.owner AND w.enabled=1)`);
    const update = db.prepare('UPDATE google_briefings SET renew_at=? WHERE generation=? AND renew_at=?');
    const probes = performance.now();
    for (let i = 1; i <= 10000; i++) assert.equal(lookup.get('gw' + i, 1800000000000).workspace_id, 'w' + i);
    const lookupMs = performance.now() - probes;
    const writes = performance.now();
    db.exec('BEGIN');
    for (let i = 1; i <= 10000; i++)
      assert.equal(update.run(1800082800000 + i, 'gw' + i, 1800000000000).changes, 1);
    db.exec('COMMIT');
    return { allocated, insertMs, lookupMs, updateMs: performance.now() - writes };
  } finally {
    db.close();
  }
}
const results = { withIndex: [], withoutIndex: [] };
for (let i = 0; i < 5; i++) {
  for (const key of i % 2 ? ['withIndex', 'withoutIndex'] : ['withoutIndex', 'withIndex'])
    results[key].push(measure(key === 'withIndex'));
}
for (const [name, rows] of Object.entries(results)) {
  const median = (key) => Math.round(rows.map((r) => r[key]).sort((a, b) => a - b)[2]);
  console.log(name, Object.fromEntries(Object.keys(rows[0]).map((k) => [k, median(k)])));
}
