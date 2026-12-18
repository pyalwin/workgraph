// Count worker cost after debounce. No provider, model or queue traffic.
import { mock } from 'node:test';
import { randomBytes } from 'node:crypto';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { encrypt } from '../src/lib/crypto';
import { refreshBriefing } from '../src/lib/briefing/service';
import { inngest } from '../src/inngest/client';

async function run() {
  Object.assign(process.env, {
    DATABASE_URL: 'file::memory:',
    WORKGRAPH_SECRET_KEY: randomBytes(32).toString('hex'),
    GOOGLE_BRIEFING_ENABLED: 'true',
    OAUTH_GOOGLE_CLIENT_ID: 'test',
    OAUTH_GOOGLE_CLIENT_SECRET: 'test',
    OAUTH_REDIRECT_BASE_URL: 'https://example.invalid',
    GOOGLE_GMAIL_TOPIC: 'test',
    GOOGLE_PUSH_SUBSCRIPTION: 'test',
    GOOGLE_PUSH_SERVICE_ACCOUNT: 'test',
    AI_GATEWAY_API_KEY: 'test',
    INNGEST_SIGNING_KEY: 'test',
    INNGEST_EVENT_KEY: 'test',
  });
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  try {
    await db.exec("INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice')");
    await db
      .prepare(
        `INSERT INTO google_briefings
      (workspace_id,owner,generation,mailbox_hash,refresh_enc,access_enc,access_expiry)
      VALUES ('a','alice','g','box',?,?,?)`,
      )
      .run(encrypt('test'), encrypt('test'), Date.now() + 3_600_000);
    const notifications = mock.method(inngest.realtime, 'publish', async () => {});
    let snippet = 'A';
    const google = mock.method(globalThis, 'fetch', async (url: string) => {
      if (url.includes('/threads?')) return Response.json({ threads: [{ id: 'ab12', snippet }] });
      if (url.includes('/events?')) return Response.json({ items: [] });
      throw Error('Unexpected request');
    });
    const generate = mock.fn(async () => [
      { title: 'Gmail', href: 'https://mail.google.com/', text: snippet },
    ]);
    const refresh = () => refreshBriefing('g', generate);
    await refresh();
    for (const phase of ['unchanged', 'changed', 'disabled']) {
      if (phase === 'disabled') await db.exec("UPDATE workspace_config SET enabled=0 WHERE id='a'");
      const calls = mock.method(db.raw, 'execute');
      notifications.mock.resetCalls();
      google.mock.resetCalls();
      generate.mock.resetCalls();
      for (let i = 0; i < 100; i++) {
        if (phase === 'changed') snippet = String(i);
        await refresh();
      }
      const writes = (await Promise.all(calls.mock.calls.map((c) => c.result))).reduce(
        (n, r) => n + (r?.rowsAffected ?? 0),
        0,
      );
      console.log({
        phase,
        queries: calls.mock.callCount(),
        writes,
        notifications: notifications.mock.callCount(),
        providerReads: google.mock.callCount(),
        modelCalls: generate.mock.callCount(),
      });
      calls.mock.restore();
    }
  } finally {
    mock.restoreAll();
    db.raw.close();
  }
}
void run();
