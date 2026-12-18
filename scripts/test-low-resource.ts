import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { chunkAllPending } from '../src/lib/chunking';
import { saveOAuthToken } from '../src/lib/connectors/oauth-tokens';
import { runDirectConnector } from '../src/lib/connectors/direct-runner';
import { gmailConnector } from '../src/lib/connectors/adapters/gmail';
import { gcalConnector } from '../src/lib/connectors/adapters/gcal';
import { gdriveConnector } from '../src/lib/connectors/adapters/gdrive';

test('Google paging and safe checkpointing', async t => {
  Object.assign(process.env, { DATABASE_URL: 'file::memory:', WORKGRAPH_SECRET_KEY: randomBytes(32).toString('hex') });
  await prepareSchemaAsync();
  await saveOAuthToken({ workspaceId: 'a', source: 'google', accessToken: 'fixture' });
  let replies: Array<object | number> = [];
  const urls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(new URL(url));
    const data = replies.shift();
    if (typeof data === 'number') return Response.json({ reason: 'notFound' }, { status: data });
    assert.ok(data);
    return Response.json(data);
  });
  const run = (connector: typeof gmailConnector, marker: string | null, limit = 3) =>
    runDirectConnector(connector, { workspaceId: 'a', dryRun: true, limit,
      configRow: { id: 'a', source: connector.source, sync_marker: marker, oauth_provider: 'google', options: {} } });
  replies = [{ historyId: '12', nextPageToken: 'p' }, { historyId: '15' }];
  assert.equal((await run(gmailConnector, '10')).nextSyncMarker, '15');
  assert.equal(urls[1].searchParams.get('pageToken'), 'p');
  replies = [{ historyId: '12', nextPageToken: 'more' }];
  assert.equal((await run(gmailConnector, '10', 1)).nextSyncMarker, null);
  replies = [404, { historyId: '20' }, { nextPageToken: 'second' }, {}];
  assert.equal((await run(gmailConnector, '10')).nextSyncMarker, '20');
  assert.equal(urls.at(-1)?.searchParams.get('pageToken'), 'second');
  replies = [410, { nextPageToken: 'next' }, { nextSyncToken: 'ok' }];
  assert.equal((await run(gcalConnector, 'old')).nextSyncMarker, 'ok');
  assert.equal(urls.at(-1)?.searchParams.has('syncToken'), false);
  replies = [{ startPageToken: 'first' }, { nextPageToken: 'p' }, {}];
  assert.equal((await run(gdriveConnector, null)).nextSyncMarker, 'first');
  assert.equal(urls.filter(u => u.pathname.endsWith('startPageToken')).length, 1);
  replies = [{ historyId: '30' }, { threads: [{ id: '123' }] }, 401];
  assert.equal((await run(gmailConnector, null)).nextSyncMarker, null);
});

test('empty items do not starve future batches and embeddings use bounded reads', async t => {
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  await db.exec(`INSERT INTO work_items(id,source,source_id,item_type,title,created_at)
    VALUES ('one','manual','one','note','brief','2025-06-01')`);
  assert.equal((await chunkAllPending()).items, 1);
  assert.equal((await chunkAllPending()).items, 0);
  await db.exec("UPDATE work_items SET body='Long enough content with several useful words about business' WHERE id='one'");
  assert.equal((await chunkAllPending()).chunks, 1);
  const { embedChunkIds, embedAllPending } = await import('../src/lib/embeddings/embed');
  const { TEXT_MODEL } = await import('../src/lib/embeddings/huggingface');
  await db.exec(`WITH RECURSIVE seq(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM seq WHERE i<101)
    INSERT INTO item_chunks(item_id,chunk_type,chunk_text) SELECT 'one','generic','fixture' FROM seq`);
  await db.prepare('INSERT INTO chunk_embeddings_meta(chunk_id,model,dim) SELECT id,?,1024 FROM item_chunks').run(TEXT_MODEL);
  const execute = t.mock.method(db.raw, 'execute');
  const result = await embedChunkIds(Array.from({ length: 101 }, (_, i) => i+1));
  assert.equal(result.skipped, 101);
  assert.equal(execute.mock.callCount(), 3);
  delete process.env.HF_TOKEN;
  assert.match((await embedAllPending()).errors[0], /disabled/);
  assert.equal(execute.mock.callCount(), 3);
});
