// Run offline against a SQLite export. The original file is opened read-only.
import { DatabaseSync, backup } from 'node:sqlite';
import { closeSync, openSync, unlinkSync } from 'node:fs';

const [source, destination] = process.argv.slice(2);
if (!source || !destination) throw new Error('Usage: node scripts/upgrade-items.mjs input.db new-copy.db');
const original = new DatabaseSync(source, {readOnly:true});
closeSync(openSync(destination, 'wx', 0o600));
try {
  await backup(original, destination);
  const db = new DatabaseSync(destination);
  try {
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='work_items'").get()?.sql;
    if (!schema) throw new Error('Missing work_items');
    const oldKey = /,\s*UNIQUE\s*\(\s*source\s*,\s*source_id\s*\)/i;
    const count = () => db.prepare('SELECT count(*) AS n FROM work_items').get().n;
    const before = count();
    if (oldKey.test(schema)) {
      const dependents = db.prepare(`SELECT sql FROM sqlite_schema WHERE tbl_name='work_items'
        AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type`).all();
      const create = schema.replace(oldKey, '').replace(/^CREATE TABLE\s+"?work_items"?\s*\(/i,
        'CREATE TABLE work_items_upgrade (');
      if (!create.startsWith('CREATE TABLE work_items_upgrade (')) throw new Error('Unsupported work_items schema');
      db.exec(create);
      db.exec(`INSERT INTO work_items_upgrade SELECT * FROM work_items;
        DROP TABLE work_items;
        ALTER TABLE work_items_upgrade RENAME TO work_items;`);
      for (const {sql} of dependents) db.exec(sql);
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('work_items') WHERE name='workspace_id'").get()) {
      db.exec('ALTER TABLE work_items ADD COLUMN workspace_id TEXT');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_items_workspace_source ON work_items(workspace_id,source,source_id)');
    const indexes = db.prepare("SELECT name FROM pragma_index_list('work_items') WHERE [unique]=1 AND partial=0").all()
      .map(({name}) => db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(name).map(r=>r.name).join(','));
    if (indexes.includes('source,source_id') || !indexes.includes('workspace_id,source,source_id')) {
      throw new Error('Unexpected uniqueness constraint');
    }
    if (count() !== before || db.prepare('PRAGMA foreign_key_check').get() ||
        db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Integrity check failed');
    const unassigned = db.prepare('SELECT count(*) AS n FROM work_items WHERE workspace_id IS NULL').get().n;
    db.exec('COMMIT');
    console.log(JSON.stringify({items:before, unassigned}));
  } finally {
    db.close();
  }
} catch (error) {
  unlinkSync(destination);
  throw error;
} finally {
  original.close();
}
