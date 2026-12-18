// Explicit release step for a new deployment. Never print database credentials.
import { prepareSchemaAsync, SCHEMA_VERSION } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import contract from '../docs/schema-contract.json';
import { verifyIndexes } from './verify-indexes';

async function prepare() {
  if (!process.env.DATABASE_URL?.trim()) throw new Error('Set DATABASE_URL to the intended database');
  if (SCHEMA_VERSION !== contract.version) throw new Error('Review the schema contract before release.');
  const db = getLibsqlDb();
  try {
    await prepareSchemaAsync();
    const version = await db
      .prepare('SELECT version FROM workgraph_migrations ORDER BY version DESC LIMIT 1')
      .get<{ version: string }>();
    if (version?.version !== SCHEMA_VERSION)
      throw new Error('Schema initialization incomplete. Check the migration logs.');
    const count = await verifyIndexes(db);
    console.log(`Workgraph schema ${SCHEMA_VERSION} ready. Verified ${count} managed indexes.`);
  } finally {
    db.raw.close();
  }
}
prepare().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Schema preparation failed');
  process.exitCode = 1;
});
