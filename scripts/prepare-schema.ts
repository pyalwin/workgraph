// Explicit release step for a new deployment. Never print database credentials.
import {ensureSchemaAsync} from '../src/lib/db/init-schema-async';
import {getLibsqlDb} from '../src/lib/db/libsql';

async function prepare() {
  if (!process.env.DATABASE_URL?.trim()) throw new Error('Set DATABASE_URL to the intended database');
  const db = getLibsqlDb();
  try {
    await ensureSchemaAsync();
    const version = await db.prepare(
      "SELECT version FROM workgraph_migrations WHERE version='005-dashboard-indexes'",
    ).get();
    if (!version) throw new Error('Schema initialization incomplete. Check the migration logs.');
    console.log('Dashboard indexes ready');
  } finally {
    db.raw.close();
  }
}
prepare().catch(error => {
  console.error(error instanceof Error ? error.message : 'Schema preparation failed');
  process.exitCode = 1;
});
