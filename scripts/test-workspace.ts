import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ensureSchemaAsync} from '../src/lib/db/init-schema-async';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {ingestItems} from '../src/lib/sync/ingest';
import {cleanupSourceData, getSourceDataStats} from '../src/lib/sync/cleanup';
import {chunkAllPending} from '../src/lib/chunking';
import {buildWorkspaceItemFilter} from '../src/lib/active-workspace';

test('changes, indexing, reads and deletion are isolated for identical source IDs', async t => {
  process.env.DATABASE_URL = 'file::memory:';
  await ensureSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  const item = {source:'gmail', source_id:'1', item_type:'email', title:'original', body:'Example content '.repeat(30),
    status:null, author:null, priority:null, url:null, metadata:null, created_at:new Date().toISOString(), updated_at:null};
  for (const id of ['a','b']) {
    const changes = new Set<string>();
    assert.equal((await ingestItems([item],id,changes)).itemsSynced,1);
    assert.equal(changes.size,1);
    changes.clear();
    assert.equal((await ingestItems([item],id,changes)).itemsSkipped,1);
    assert.equal(changes.size,0);
  }
  assert.equal((await ingestItems([{...item,title:'changed'}],'a')).itemsUpdated,1);
  assert.equal((await chunkAllPending({workspaceId:'a'})).items,1);
  const filter = await buildWorkspaceItemFilter('b');
  const visible = await db.prepare('SELECT title FROM work_items WHERE '+filter.sql).all<{title:string}>(...filter.params);
  assert.deepEqual(visible.map(r=>r.title),['original']);
  assert.equal((await cleanupSourceData('gmail','a')).itemsDeleted,1);
  assert.equal((await getSourceDataStats('gmail','b')).itemCount,1);
  assert.equal((await getSourceDataStats('gmail','a')).itemCount,0);
});
