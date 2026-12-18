// Compare the records needed to populate navigation and connector suggestions.
// Excludes dashboard content, subscription tokens, session and protocol overhead.
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { ownedWorkspaceId } from '../src/lib/active-workspace';
import { createWorkspaceConfig, listWorkspaceConfigsForUser } from '../src/lib/workspace-config';
import { listConnectorConfigs, redactConfig } from '../src/lib/connectors/config-store';
import { workspaceShell } from '../src/lib/workspace-shell';

async function run() {
  process.env.DATABASE_URL = 'file::memory:';
  const db = getLibsqlDb();
  try {
    await prepareSchemaAsync();
    const owner = 'test-owner';
    const workspace = await createWorkspaceConfig({
      authUserId: owner,
      name: 'Operations',
      preset: 'operations',
    });
    const sources = ['gcal', 'gmail', 'gdrive', 'jira'];
    for (const source of sources) {
      await db
        .prepare(
          `INSERT INTO workspace_connector_configs(id,workspace_id,slot,source,server_id,transport)
        VALUES(?,?,?,?,?,'http')`,
        )
        .run(source, workspace.id, source, source, source);
    }
    const execute = mock.method(db.raw, 'execute');
    const bytes = (data: unknown) => Buffer.byteLength(JSON.stringify(data));
    for (const logBytes of [0, 4096]) {
      await db.prepare('UPDATE workspace_connector_configs SET last_sync_log=?').run('x'.repeat(logBytes));
      execute.mock.resetCalls();
      // The previous dashboard, workspace endpoint and connector access check.
      const id = await ownedWorkspaceId(owner);
      const workspaces = await listWorkspaceConfigsForUser(owner);
      assert.equal(await ownedWorkspaceId(owner), id);
      const configs = (await listConnectorConfigs(id!)).map(redactConfig);
      const previousCalls = execute.mock.callCount();
      const previousBytes = bytes({ setupComplete: true, workspaces }) + bytes({ ok: true, configs });
      execute.mock.resetCalls();
      const shell = await workspaceShell(owner);
      const currentCalls = execute.mock.callCount();
      assert.equal(shell.workspaceId, id);
      assert.deepEqual([...shell.workspaces[0].configuredSources].sort(), [...sources].sort());
      console.log({
        logBytes,
        previousCalls,
        currentCalls,
        previousBytes,
        currentBytes: bytes(shell.workspaces),
      });
    }
  } finally {
    db.raw.close();
  }
}
void run();
