import { createClient } from '@libsql/client';
import { readFileSync } from 'node:fs';
const schema = JSON.parse(readFileSync('docs/schema-contract.json', 'utf8')).schema;
for (const size of [0, 1500, 4096, 6000])
  for (const without of [true, false]) {
    const db = createClient({ url: 'file::memory:' });
    const run = async (sql) => (await db.execute(sql)).rows[0];
    const bytes = async () =>
      Number((await run('PRAGMA page_count')).page_count) * Number((await run('PRAGMA page_size')).page_size);
    await run(schema['table workspace_config']);
    await run(
      "WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<999) INSERT INTO workspace_config(id,auth_user_id) SELECT 'owner'||i,'user'||i FROM n",
    );
    const base = await bytes();
    const ddl = schema['table workspace_projects'] + ' WITHOUT ROWID';
    await run(without ? ddl : ddl.replace(' WITHOUT ROWID', ''));
    const empty = (await bytes()) - base;
    const start = performance.now();
    await run(
      "WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<9999) INSERT INTO workspace_projects(workspace_id,project_key,name,created_via,readme) SELECT 'owner'||(i/10),'P'||(i%10),'Project '||i,'manual'," +
        (size ? "printf('%0" + size + "d',i)" : 'NULL') +
        ' FROM n',
    );
    const ms = performance.now() - start;
    console.log({ size, without, empty, bytes: (await bytes()) - base, ms: Math.round(ms) });
    db.close();
  }
