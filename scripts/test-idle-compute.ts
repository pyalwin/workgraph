import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareSchemaAsync, ensureSchemaAsync, _resetSchemaInitForTests } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { ownedWorkspaceId } from '../src/lib/active-workspace';

import { NextRequest } from 'next/server';

test('fresh install, cold restart and agent ownership', async (t) => {
  process.env.DATABASE_URL = 'file::memory:';
  process.env.NEXT_PUBLIC_LEGACY_REPO_AGENT = 'true';
  const { hashToken, verifyAgentToken } = await import('../src/lib/agent-auth');
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await assert.rejects(ensureSchemaAsync(), /prepare-schema/);
  assert.deepEqual(await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all(), []);
  await Promise.all([prepareSchemaAsync(), prepareSchemaAsync()]);
  await db.exec(`
    INSERT INTO workspace_config(id,auth_user_id) VALUES ('alpha','alice'), ('beta','bob'), ('legacy',NULL);
    INSERT INTO agent_jobs(id,workspace_id,kind,next_retry_at) VALUES ('job','alpha','noop',NULL);
    SELECT sync_marker, oauth_provider FROM workspace_connector_configs;
    SELECT codex_available, gemini_available FROM agents;
  `);
  await db.prepare('INSERT INTO agents(id,workspace_id,user_id,token_hash) VALUES (?,?,?,?)')
    .run('agent', 'alpha', 'alice', hashToken('test-token'));
  _resetSchemaInitForTests();
  const execute = t.mock.method(db.raw, 'execute');
  const batch = t.mock.method(db.raw, 'batch');
  await Promise.all([ensureSchemaAsync(), ensureSchemaAsync()]);
  assert.equal(execute.mock.callCount(), 1);
  assert.equal(batch.mock.callCount(), 0);
  assert.equal(await ownedWorkspaceId('alice'), 'alpha');
  assert.equal(await ownedWorkspaceId('unknown'), null);
  const req = new NextRequest('https://example.org', { headers: { authorization: 'Bearer test-token' } });
  assert.equal((await verifyAgentToken(req))?.workspaceId, 'alpha');
  const {POST} = await import('../src/app/api/agent/jobs/poll/route');
  const claim = (body: object) => POST(new NextRequest('https://example.org', {
    method: 'POST', headers: {authorization: 'Bearer test-token'}, body: JSON.stringify(body),
  }));
  assert.equal((await claim({wait_ms: 25000})).status, 403);
  assert.equal((await (await claim({mode:'on-demand'})).json()).job.id, 'job');
  const before = execute.mock.callCount();
  assert.equal((await (await claim({mode:'on-demand'})).json()).job, null);
  assert.equal(execute.mock.callCount() - before, 2); // Verify identity, then one queue read.
  await db.exec("UPDATE workspace_config SET enabled=0 WHERE id='alpha'");
  assert.equal(await verifyAgentToken(req), null);
  assert.equal(await ownedWorkspaceId('alice'), null);
});
