import type { LibsqlDb } from '../src/lib/db/libsql';
import contract from '../docs/schema-contract.json';

// Compare declared SQL without executing catalog text. Keep quoted values,
// expressions, compound keys and token boundaries intact.
function definition(kind: string, sql: string) {
  const tokens =
    sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|\w+|[^\s]/g) ?? [];
  if (kind !== 'table' || tokens[3] !== '(') return JSON.stringify(tokens);

  // SQLite quotes a renamed table and ALTER ADD appends columns. Only the
  // order of whole top-level declarations can differ after an offline upgrade.
  // Never sort the columns within a key or the arguments of an expression.
  const declarations: string[] = [];
  let depth = 0;
  let start = 4;
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    if (depth === 0 && (token === ',' || token === ')')) {
      declarations.push(JSON.stringify(tokens.slice(start, i)));
      if (token === ')') {
        return JSON.stringify([
          tokens[0],
          tokens[1],
          tokens[2].replace(/^"(\w+)"$/, '$1'),
          declarations.sort(),
          tokens.slice(i + 1),
        ]);
      }
      start = i + 1;
    } else if (token === '(') depth++;
    else if (token === ')') depth--;
  }
  return JSON.stringify(tokens);
}

const retired = 'idx_briefing_renew';

// One metadata read, independent of the number of users or work items.
// Ignore unrelated custom objects. Never send their definitions to the logs.
export async function verifySchema(db: LibsqlDb) {
  const expected = Object.entries(contract.schema);
  const names = expected.map(([key]) => key.slice(key.indexOf(' ') + 1));
  const rows = await db
    .prepare(
      `SELECT type,name,sql FROM sqlite_master
    WHERE name IN (SELECT value FROM json_each(?)) AND sql IS NOT NULL
    UNION ALL
    SELECT 'global', t.name, '' FROM sqlite_master t, pragma_index_list(t.name) i
    WHERE t.type='table' AND t.name IN ('work_items','tags','entities') AND i.[unique]=1
      AND (SELECT group_concat(coalesce(name,'#'),',' ORDER BY name)
           FROM pragma_index_info(i.name)) = CASE t.name
        WHEN 'work_items' THEN 'source,source_id'
        WHEN 'tags' THEN 'category,name'
        WHEN 'entities' THEN 'canonical_form,entity_type' END`,
    )
    .all<{ type: string; name: string; sql: string }>(JSON.stringify([...names, retired]));
  const globalKey = rows.find((row) => row.type === 'global');
  if (globalKey)
    throw Error('Unexpected global uniqueness on ' + globalKey.name + '. Review before cutover.');
  const actual = new Map(rows.map((row) => [row.type + ' ' + row.name, row.sql]));
  if (actual.has('index ' + retired))
    throw Error('Unexpected retired index ' + retired + '. Review before cutover.');
  const drift: string[] = [];
  const counts = { table: 0, index: 0, trigger: 0, view: 0 };
  for (const [key, sql] of expected) {
    const kind = key.split(' ')[0] as keyof typeof counts;
    counts[kind]++;
    const current = actual.get(key);
    if (!current || definition(kind, current) !== definition(kind, sql)) drift.push(key);
  }
  if (drift.length)
    throw Error('Missing or changed managed definitions. Review before cutover. ' + drift.join(', '));
  return counts;
}
