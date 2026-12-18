import type { LibsqlDb } from '../src/lib/db/libsql';
import contract from '../docs/schema-contract.json';

// Ignore formatting between SQL tokens, retaining quoted strings, operators
// and token boundaries. A changed WHERE literal must fail validation.
function tokens(sql: string) {
  return JSON.stringify(sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|\w+|[^\s]/g));
}

// One metadata query in the release command only. Leave custom indexes alone.
export async function verifyIndexes(db: LibsqlDb) {
  const rows = await db
    .prepare("SELECT name,sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL")
    .all<{ name: string; sql: string }>();
  const byName = new Map(rows.map((row) => [row.name, row.sql]));
  if (byName.has('idx_briefing_renew')) {
    throw new Error('Unexpected retired index idx_briefing_renew. Review before cutover.');
  }
  const managed = Object.entries(contract.schema).filter(([key]) => key.startsWith('index '));
  const mismatches = managed.filter(([key, sql]) => tokens(byName.get(key.slice(6)) ?? '') !== tokens(sql));
  if (mismatches.length) {
    throw new Error(
      'Missing or changed managed indexes. Review before cutover. ' +
        mismatches.map(([key]) => key.slice(6)).join(', '),
    );
  }
  return managed.length;
}
