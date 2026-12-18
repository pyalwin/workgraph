import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { entityStore } from '../src/lib/db/stores';
import { extractEntitiesForItem } from '../src/lib/sync/extract-entities';

test('entity extraction scopes candidates and aliases, ignores stale input and deduplicates missing offsets', async (t) => {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec(`INSERT INTO workspace_config(id,config) VALUES
    ('a','{"sourceMappings":{"example":{"vendor":"organization"}}}'),('b','{}');
    INSERT INTO work_items(id,workspace_id,source,source_id,title,body,metadata,item_type,created_at) VALUES
      ('one','a','example','1','',' ','{"vendor":"Acme"}','task','2025-02-01'),
      ('two','b','example','1','Private','Confidential',NULL,'task','2025-02-02');
    INSERT INTO entities(id,workspace_id,canonical_form,entity_type,aliases) VALUES
      ('old','a','Acme','organization','["ACME"]'),('other','b','Acme','organization','[]');
    INSERT INTO tags(id,workspace_id,name,category) VALUES ('prior','a','organization:acme','entity')`);
  assert.deepEqual(await entityStore.candidates('a', 10, false), [{ id: 'one' }]);
  assert.equal(await extractEntitiesForItem('a', 'two'), 0);
  assert.equal(await entityStore.input('b', 'one'), undefined);
  const input = await entityStore.input('a', 'one');
  assert.ok(input);
  const m = {
    type: 'organization',
    canonical: 'Acme',
    tag: 'organization:acme',
    surface: 'Acme',
    confidence: 1,
  };
  const count = () => db.prepare('SELECT total_changes() n').get();
  const before = await count();
  assert.equal(await entityStore.save('b', input, [m]), 0);
  assert.equal(await entityStore.save('a', { ...input, title: 'Stale' }, [m]), 0);
  assert.deepEqual(await count(), before);
  const calls = t.mock.method(db.raw, 'batch');
  assert.equal(await extractEntitiesForItem('a', 'one'), 1);
  assert.equal(calls.mock.callCount(), 1);
  calls.mock.restore();
  assert.deepEqual(await db.prepare('SELECT tag_id FROM item_tags').all(), [{ tag_id: 'prior' }]);
  assert.deepEqual(await db.prepare('SELECT entity_id FROM entity_mentions').all(), [{ entity_id: 'old' }]);
  assert.deepEqual(await db.prepare('SELECT aliases FROM entities ORDER BY id').all(), [
    { aliases: '["ACME","Acme"]' },
    { aliases: '[]' },
  ]);
  assert.deepEqual(await entityStore.candidates('a', 10, false), []);
  assert.deepEqual(await entityStore.candidates('a', 10, true), [{ id: 'one' }]);
  const saved = await count();
  assert.equal(await extractEntitiesForItem('a', 'one'), 0);
  assert.equal(await entityStore.save('a', input, [m, m]), 0);
  assert.deepEqual(await count(), saved);
  const alias = { ...m, surface: 'Acme Co', start: 0, end: 7 };
  assert.equal(await entityStore.save('a', input, [alias, alias]), 1);
  assert.equal(await entityStore.save('a', input, [alias]), 0);
  assert.equal(
    await entityStore.save('a', input, [
      { ...m, canonical: 'Acme!', tag: 'organization:acme!', surface: 'Acme!' },
    ]),
    1,
  );
  assert.deepEqual(await db.prepare('SELECT count(*) n FROM entities WHERE workspace_id=?').all('a'), [
    { n: 2 },
  ]);
});
