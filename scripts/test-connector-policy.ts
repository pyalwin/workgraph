import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { connectorTransportAllowed, localConnectorsAllowed } from '../src/lib/connectors/transport-policy';
import { connectMCP, resolveServerConfig } from '../src/lib/connectors/mcp-client';

test('hosted connections use only their provider and never inherit a local command or a shared credential', async (t) => {
  process.env.DATABASE_URL = 'file::memory:';
  process.env.VERCEL = '1';
  process.env.WORKGRAPH_LOCAL_CONNECTORS = 'true';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  assert.equal(localConnectorsAllowed(), false);
  assert.equal(connectorTransportAllowed('jira', 'stdio'), false);
  const jira = 'https://mcp.atlassian.com/v1/mcp';
  assert.equal(connectorTransportAllowed('jira', 'http', jira, true), true);
  assert.equal(connectorTransportAllowed('jira', 'http', jira + '?redirect=1', true), false);
  assert.equal(connectorTransportAllowed('meeting', 'http', 'https://api.granola.ai/mcp'), true);
  assert.equal(connectorTransportAllowed('github', 'http', jira), false);
  assert.equal(connectorTransportAllowed('jira', 'http', 'https://example.org/'), false);
  await assert.rejects(
    connectMCP({ id: 'demo', label: 'demo', transport: { kind: 'stdio', command: 'disabled' } }),
    /disabled/,
  );
  const env = { ...process.env, MCP_ATLASSIAN_URL: jira, MCP_ATLASSIAN_TOKEN: 'not-a-workspace-token' };
  await db.exec(`INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','owner'),('b','other');
    INSERT INTO workspace_connector_configs(id,workspace_id,slot,source,server_id,transport,config) VALUES
    ('c','a','tracker','jira','atlassian','http','{"url":"https://mcp.atlassian.com/v1/mcp","token":"own"}')`);
  const resolve = (owner: string) => resolveServerConfig('atlassian', 'jira', owner, env);
  const current = await resolve('a');
  assert.equal(current?.transport.kind === 'http' && current.transport.headers?.Authorization, 'Bearer own');
  assert.equal(await resolve('b'), null);
  assert.equal(await resolve(''), null);
  await db.exec("UPDATE workspace_connector_configs SET transport='stdio',config='{}'");
  assert.equal(await resolve('a'), null);
  delete process.env.VERCEL;
  assert.equal(localConnectorsAllowed(), true);
  assert.equal(connectorTransportAllowed('jira', 'http', 'https://example.org/', true), false);
  assert.equal(await resolve('b'), null);
  delete process.env.WORKGRAPH_LOCAL_CONNECTORS;
  assert.equal(localConnectorsAllowed(), false);
});
