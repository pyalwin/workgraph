import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AppRouterContext,
  type AppRouterInstance,
} from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { workspaceShell } from '../src/lib/workspace-shell';
import { shellSql } from '../src/lib/db/libsql-workspace-shell';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { WorkgraphStateProvider, useWorkgraphState } from '../src/components/workspace/workgraph-state';
import { useSavedConnectors } from '../src/components/connectors/use-saved-connectors';
import { SuggestedConnectorsBanner } from '../src/components/connectors/suggested-connectors-banner';
import { WorkspaceOnboarding } from '../src/components/workspace/workspace-onboarding';
const { JSDOM } = require('jsdom');

test('navigation reads one indexed workspace projection without loading credentials or logs', async (t) => {
  process.env.DATABASE_URL = 'file::memory:';
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec(`INSERT INTO workspace_config(id,auth_user_id,enabled,config) VALUES
    ('a','alice',1,'{"id":"b","name":"Ops","preset":"operations","sources":{"secret":"secret"},"ui":{"menu":[{"id":"one","label":"Home","href":"/dashboard","extra":"secret"}]}}'),
    ('b','bob',1,'{"name":"Private"}'),('c','alice',0,'{}'),('legacy',NULL,1,'{}');
    INSERT INTO workspace_connector_configs(id,workspace_id,slot,source,server_id,transport,status,config,last_sync_log)
    VALUES ('1','a','one','gcal','test','http','configured','{"token":"secret"}','secret'),
      ('2','b','two','gmail','test','http','configured','{}','secret'),
      ('3','a','three','failed','test','http','error','{}','secret'),
      ('4','a','four','gcal','test','http','configured','{}',NULL),
      ('5','c','five','disabled','test','http','configured','{}',NULL);`);
  const plans = (await db.prepare('EXPLAIN QUERY PLAN ' + shellSql).all<{ detail: string }>('alice'))
    .map((r) => r.detail)
    .join('\n');
  assert.match(plans, /SEARCH w USING INDEX idx_workspace_config_auth_user/);
  assert.match(plans, /SEARCH c USING INDEX .*workspace_id=\?/);
  const before = await db.prepare('SELECT total_changes() n').get();
  const calls = t.mock.method(db.raw, 'execute');
  const shell = await workspaceShell('alice');
  assert.equal(calls.mock.callCount(), 1);
  calls.mock.restore();
  assert.equal(shell.workspaceId, 'a');
  assert.deepEqual(
    shell.workspaces.map((w) => [w.id, w.configuredSources]),
    [
      ['a', ['gcal']],
      ['c', []],
    ],
  );
  assert.doesNotMatch(JSON.stringify(shell), /secret|Private|legacy|gmail/);
  assert.equal((await workspaceShell('bob')).workspaceId, 'b');
  assert.equal((await workspaceShell('new')).setupComplete, false);
  assert.deepEqual(await db.prepare('SELECT total_changes() n').get(), before);
  await db.exec("UPDATE workspace_config SET enabled=0 WHERE id='a'");
  assert.equal((await workspaceShell('alice')).workspaceId, null);
});

test('mounting, returning from another account and opening onboarding make zero app requests', async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.invalid/dashboard' });
  const { window } = dom;
  Object.assign(globalThis, {
    window,
    self: window,
    document: window.document,
    localStorage: window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(window.document.querySelector('#root'));
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
  });
  window.localStorage.setItem('wg-tweaks', JSON.stringify({ workspaceId: 'foreign', theme: 'mono' }));
  const router = { push: t.mock.fn(), replace: t.mock.fn() } as unknown as AppRouterInstance;
  const requests: string[] = [];
  let aborted = false;
  let finish: (() => void) | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    requests.push(url);
    if (url === '/api/events')
      return new Promise<Response>((resolve) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          resolve(new Response(null, { status: 403 }));
        });
      });
    if (url === '/api/workspaces/a/connectors') {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return Response.json({ ok: true, configs: [{ source: 'gcal', status: 'configured', config: {} }] });
    }
    throw Error('Unexpected request');
  });
  let refresh: () => Promise<void>;
  function Connectors() {
    const { saved, refresh: refetch } = useSavedConnectors('a');
    refresh = refetch;
    return <span>{saved.gcal?.status}</span>;
  }
  function View({ settings }: { settings: boolean }) {
    const { state, setupComplete, loadingWorkspaces } = useWorkgraphState();
    if (loadingWorkspaces) return null;
    if (!setupComplete) return <WorkspaceOnboarding />;
    return (
      <>
        <span>
          {state.workspaceId}/{state.theme}
        </span>
        <SuggestedConnectorsBanner />
        {settings && <Connectors />}
      </>
    );
  }
  const workspace = {
    id: 'a',
    name: 'Ops',
    preset: 'operations',
    enabled: true,
    modules: {},
    ui: { menu: [], roles: [], terminology: {} },
    configuredSources: [],
  };
  async function render(settings = false, empty = false) {
    await act(async () =>
      root.render(
        <AppRouterContext.Provider value={router}>
          <WorkgraphStateProvider key={empty ? 'new' : 'owner'} initial={empty ? [] : [workspace]}>
            <View settings={settings} />
          </WorkgraphStateProvider>
        </AppRouterContext.Provider>,
      ),
    );
  }
  await render();
  assert.match(window.document.body.textContent, /a\/mono/);
  assert.match(window.document.cookie, /wg-workspace=a/);
  assert.equal(requests.length, 0);
  await render(true);
  for (let i = 0; i < 20; i++) window.dispatchEvent(new window.Event(i % 2 ? 'focus' : 'online'));
  assert.equal(requests.filter((url) => url === '/api/events').length, 1);
  assert.equal(requests.filter((url) => url.endsWith('/connectors')).length, 1);
  await act(async () => {
    for (let i = 0; i < 20; i++) void refresh();
    finish!();
  });
  assert.equal(requests.filter((url) => url.endsWith('/connectors')).length, 2);
  await act(async () => finish!());
  assert.match(window.document.body.textContent, /configured/);
  await render(false, true);
  assert.ok(aborted);
  assert.match(window.document.body.textContent, /Choose the workspace/);
  assert.equal(requests.length, 3);
});
