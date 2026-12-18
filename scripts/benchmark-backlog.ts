import { mock } from 'node:test';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { createBacklogItem, updateBacklogItem } from '../src/lib/project-backlog';

async function run() {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  try {
    const ids: string[] = [];
    const changes = async () => Number((await db.prepare('SELECT total_changes() n').get())?.n);
    const calls = mock.method(db.raw, 'execute');
    for (const phase of ['create', 'complete', 'replay']) {
      const before = await changes();
      calls.mock.resetCalls();
      for (let i = 0; i < 100; i++) {
        if (phase === 'create') {
          const row = await createBacklogItem({
            workspaceId: 'a',
            projectKey: 'OPS',
            kind: 'todo',
            title: 'Task ' + i,
          });
          ids.push(row.id);
        } else if (!(await updateBacklogItem('a', 'OPS', ids[i], { state: 'done' })))
          throw Error('Missing row');
      }
      const count = calls.mock.callCount();
      console.log(phase, count, 'calls', (await changes()) - before, 'writes');
    }
  } finally {
    mock.restoreAll();
    db.raw.close();
  }
}
void run();
