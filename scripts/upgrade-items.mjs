// Run offline against a SQLite export. The original file is opened read-only.
import { DatabaseSync, backup } from 'node:sqlite';
import { closeSync, openSync, unlinkSync } from 'node:fs';

const [source, destination] = process.argv.slice(2);
if (!source || !destination) throw new Error('Usage: node scripts/upgrade-items.mjs input.db new-copy.db');
const original = new DatabaseSync(source, { readOnly: true });
closeSync(openSync(destination, 'wx', 0o600));
try {
  await backup(original, destination);
  const db = new DatabaseSync(destination);
  try {
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    const schema = db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='work_items'")
      .get()?.sql;
    if (!schema) throw new Error('Missing work_items');
    const oldKey = /,\s*UNIQUE\s*\(\s*source\s*,\s*source_id\s*\)/i;
    const count = () => db.prepare('SELECT count(*) AS n FROM work_items').get().n;
    const before = count();
    if (oldKey.test(schema)) {
      const dependents = db
        .prepare(
          `SELECT sql FROM sqlite_schema WHERE tbl_name='work_items'
        AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type`,
        )
        .all();
      const create = schema
        .replace(oldKey, '')
        .replace(/^CREATE TABLE\s+"?work_items"?\s*\(/i, 'CREATE TABLE work_items_upgrade (');
      if (!create.startsWith('CREATE TABLE work_items_upgrade ('))
        throw new Error('Unsupported work_items schema');
      db.exec(create);
      db.exec(`INSERT INTO work_items_upgrade SELECT * FROM work_items;
        DROP TABLE work_items;
        ALTER TABLE work_items_upgrade RENAME TO work_items;`);
      for (const { sql } of dependents) db.exec(sql);
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('work_items') WHERE name='workspace_id'").get()) {
      db.exec('ALTER TABLE work_items ADD COLUMN workspace_id TEXT');
    }
    db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_items_workspace_source ON work_items(workspace_id,source,source_id)',
    );
    const indexes = db
      .prepare("SELECT name FROM pragma_index_list('work_items') WHERE [unique]=1 AND partial=0")
      .all()
      .map(({ name }) =>
        db
          .prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')
          .all(name)
          .map((r) => r.name)
          .join(','),
      );
    if (indexes.includes('source,source_id') || !indexes.includes('workspace_id,source,source_id')) {
      throw new Error('Unexpected uniqueness constraint');
    }
    // Rebuild only the two legacy inline uniqueness constraints. IDs,
    // unowned rows, child references and custom schema objects stay intact.
    for (const [table, first, second, newIndex, oldIndex, prefix] of [
      [
        'tags',
        'name',
        'category',
        'uniq_tags_workspace_name_category',
        'uniq_tags_name_category',
        'idx_tags_workspace',
      ],
      [
        'entities',
        'canonical_form',
        'entity_type',
        'uniq_entities_workspace_canonical_type',
        'uniq_entities_canonical_type',
        'idx_entities_workspace',
      ],
    ]) {
      const read = () =>
        db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table)?.sql;
      if (!read()) continue;
      if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, 'workspace_id')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN workspace_id TEXT`);
      }
      const columns = (name) =>
        db
          .prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')
          .all(name)
          .map((c) => c.name)
          .join(',');
      const keys = () =>
        db.prepare('SELECT name,partial FROM pragma_index_list(?) WHERE [unique]=1').all(table);
      const previousKey = first + ',' + second;
      // Remove an old explicit Drizzle key only when the columns match.
      for (const [name, expected] of [
        [prefix, 'workspace_id'],
        [oldIndex, previousKey],
      ]) {
        const index = db
          .prepare('SELECT [unique] AS is_unique,partial FROM pragma_index_list(?) WHERE name=?')
          .get(table, name);
        if (!index) continue;
        if (index.partial || index.is_unique !== Number(name === oldIndex) || columns(name) !== expected)
          throw new Error('Unexpected index ' + name);
        db.exec(`DROP INDEX ${name}`);
      }
      const inline =
        table === 'tags'
          ? /,\s*UNIQUE\s*\(\s*name\s*,\s*category\s*\)/i
          : /,\s*UNIQUE\s*\(\s*canonical_form\s*,\s*entity_type\s*\)/i;
      if (inline.test(read())) {
        const rows = () => db.prepare(`SELECT count(*) n FROM ${table}`).get().n;
        const n = rows();
        const objects = db
          .prepare(
            `SELECT sql FROM sqlite_schema WHERE tbl_name=?
          AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type`,
          )
          .all(table);
        const create = read()
          .replace(inline, '')
          .replace(/^CREATE TABLE\s+"?(tags|entities)"?\s*\(/i, 'CREATE TABLE ' + table + '_upgrade (');
        if (!create.startsWith('CREATE TABLE ' + table + '_upgrade ('))
          throw new Error('Unsupported ' + table + ' schema');
        db.exec(create);
        db.exec(`INSERT INTO ${table}_upgrade SELECT * FROM ${table};
          DROP TABLE ${table}; ALTER TABLE ${table}_upgrade RENAME TO ${table};`);
        for (const { sql } of objects) db.exec(sql);
        if (rows() !== n) throw new Error('Row count mismatch for ' + table);
      }
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${newIndex} ON ${table}(workspace_id,${first},${second})`);
      const valid =
        keys().some((i) => i.name === newIndex && !i.partial) &&
        db
          .prepare('SELECT name,coll FROM pragma_index_xinfo(?) WHERE [key]=1 ORDER BY seqno')
          .all(newIndex)
          .map((c) => (c.coll === 'BINARY' ? c.name : '#'))
          .join(',') ===
          'workspace_id,' + previousKey;
      if (keys().some((i) => columns(i.name) === previousKey) || !valid) {
        throw new Error('Unexpected uniqueness constraint on ' + table);
      }
    }
    if (
      count() !== before ||
      db.prepare('PRAGMA foreign_key_check').get() ||
      db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok'
    )
      throw new Error('Integrity check failed');
    const unassigned = db.prepare('SELECT count(*) AS n FROM work_items WHERE workspace_id IS NULL').get().n;
    db.exec('COMMIT');
    console.log(JSON.stringify({ items: before, unassigned }));
  } finally {
    db.close();
  }
} catch (error) {
  unlinkSync(destination);
  throw error;
} finally {
  original.close();
}
