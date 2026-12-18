import { existsSync } from 'node:fs';
// Explicit release step for a new deployment. Never print database credentials.
import { prepareSchemaAsync, SCHEMA_VERSION } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import contract from '../docs/schema-contract.json';
import { verifySchema } from './verify-schema';

async function prepare() {
  const args = process.argv.slice(2);
  const checkOnly = args.length === 1 && args[0] === '--check-only';
  if (args.length && !checkOnly) throw Error('Usage: prepare-schema.ts [--check-only]');
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error('Set DATABASE_URL to the intended database');
  if (SCHEMA_VERSION !== contract.version) throw new Error('Review the schema contract before release.');
  if (checkOnly && url.startsWith('file:') && !existsSync(url.slice(5))) {
    throw Error('Read-only verification requires an existing database file.');
  }
  const db = getLibsqlDb();
  try {
    if (!checkOnly) await prepareSchemaAsync();
    const version = await db
      .prepare('SELECT version FROM workgraph_migrations ORDER BY version DESC LIMIT 1')
      .get<{ version: string }>()
      .catch((error: unknown) => {
        if (/no such table: (main\.)?workgraph_migrations/i.test(String(error))) return undefined;
        throw error;
      });
    if (version?.version !== SCHEMA_VERSION)
      throw new Error(
        'Expected schema ' + SCHEMA_VERSION + '. The database is unprepared or on a different version.',
      );
    const { table, index, trigger, view } = await verifySchema(db);
    console.log(
      `Workgraph schema ${SCHEMA_VERSION} ready. Verified ${index} managed indexes, ${table} tables, ${trigger} trigger${trigger === 1 ? '' : 's'} and ${view} views.`,
    );
  } finally {
    db.raw.close();
  }
}
prepare().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Schema preparation failed');
  process.exitCode = 1;
});
