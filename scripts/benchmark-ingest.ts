import { ingestItems, ingestLinks } from '../src/lib/sync/ingest';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { mock } from 'node:test';
async function run() {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  await db.exec(
    "INSERT INTO workspace_config(id,auth_user_id) VALUES ('w','u'); INSERT INTO workspace_user_aliases(id,workspace_id,auth_user_id,source,alias) VALUES ('alias','w','u','auth','member')",
  );
  try {
    const items = Array.from({ length: 1000 }, (_, i) => ({
      source: 'jira',
      source_id: 'P-' + i,
      title: 'Issue ' + i,
      item_type: 'issue',
      body: 'Body',
      author: 'Member',
      status: 'open',
      priority: null,
      url: null,
      created_at: '2025-09-15',
      updated_at: '2025-09-17',
      metadata: { project: 'P' },
    }));
    const links = items.slice(1).map((i) => ({ from: i, to: items[0], link_type: 'parent' }));
    for (const phase of ['initial', 'replay']) {
      const before = (await db.raw.execute('SELECT total_changes()')).rows[0][0];
      const exec = mock.method(db.raw, 'execute');
      const batch = mock.method(db.raw, 'batch');
      const start = performance.now();
      const result = await ingestItems(items, 'w');
      const edges = await ingestLinks(links, 'w');
      const ms = performance.now() - start;
      const calls = exec.mock.callCount() + batch.mock.callCount();
      exec.mock.restore();
      batch.mock.restore();
      const delta = Number((await db.raw.execute('SELECT total_changes()')).rows[0][0]) - Number(before);
      console.log({
        phase,
        calls,
        ms: Math.round(ms),
        delta,
        changed: result.itemsSynced + result.itemsUpdated,
        errors: result.errors.length,
        edges,
      });
    }
  } finally {
    db.raw.close();
  }
}
run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
