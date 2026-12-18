import {deliveryGate} from '../src/lib/briefing/delivery';
import {readBriefing} from '../src/lib/briefing/view';
import { MockLanguageModelV3 } from 'ai/test';
import { getMonthlyUsage } from '../src/lib/ai/usage-store';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { prepareSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';
import { decrypt } from '../src/lib/crypto';
import { manualCooldownMs, requestBriefingRefresh, registerWatch, connectBriefing, disconnect, refreshBriefing } from '../src/lib/briefing/service';
import { reserveCall, summarize } from '../src/lib/briefing/model';
import { inngest } from '../src/inngest/client';
import { POST } from '../src/app/api/google/push/route';
import { legacyMailOwner } from '../src/lib/briefing/legacy';

test('Google briefing lifecycle with isolated test data', async t => {
  Object.assign(process.env, {
    DATABASE_URL: 'file::memory:', WORKGRAPH_SECRET_KEY: randomBytes(32).toString('hex'),
    GOOGLE_BRIEFING_ENABLED: 'true', OAUTH_GOOGLE_CLIENT_ID: 'test', OAUTH_GOOGLE_CLIENT_SECRET: 'test',
    OAUTH_REDIRECT_BASE_URL: 'https://test.example', GOOGLE_GMAIL_TOPIC: 'test',
    GOOGLE_PUSH_SUBSCRIPTION: 'test', GOOGLE_PUSH_SERVICE_ACCOUNT: 'test', AI_GATEWAY_API_KEY: 'test',
    WORKGRAPH_LEGACY_MAIL_WORKSPACE: 'a', INNGEST_SIGNING_KEY:'test', INNGEST_EVENT_KEY:'test',
  });
  await prepareSchemaAsync();
  const db = getLibsqlDb();
  t.after(() => db.raw.close());
  await db.exec("INSERT INTO workspace_config(id,auth_user_id) VALUES ('a','alice'),('b','bob')");
  assert.equal(await legacyMailOwner('a'), false);
  let calendar: { id: string; token: string } | undefined;
  let snippet = 'Please send your proposal';
  let reads = 0;
  let stops = 0;
  let sent = 0;
  let queueDown = false;
  const notifications=t.mock.method(inngest.realtime,'publish',async()=>{});
  const deliveries = new Set<string>();
  t.mock.method(inngest, 'send', async (event: { id: string; data: object }) => {
    assert.deepEqual(Object.keys(event.data), sent ? ['generation'] : ['generation','deadline']);
    if (queueDown) throw new Error('queue offline');
    deliveries.add(event.id);
    sent++;
  });
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'fixture' };
  const expiry = String(Date.now() + 604800_000);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/certs')) return Response.json({ keys: [jwk] });
    if (url.endsWith('/profile')) return Response.json({ emailAddress: 'alice@example.com' });
    if (url.endsWith('/events/watch')) {
      calendar = JSON.parse(String(init.body));
      return Response.json({ resourceId: 'calendar', expiration: expiry });
    }
    if (url.endsWith('/watch')) return Response.json({ expiration: expiry });
    if (url.includes('/threads?')) {
      reads++;
      return Response.json({ threads: [{ id: 'ab12', snippet }] });
    }
    if (url.includes('/events?')) return Response.json({ items: [
      { start: { date: '2026-01-01' }, htmlLink: 'https://calendar.google.com/event', summary: 'Meeting' },
      { start: {}, htmlLink: 'https://calendar.google.com.evil.example/', summary: 'Invalid link' },
    ] });
    if (url.endsWith('/stop')) { stops++; return new Response(null, { status: 204 }); }
    throw new Error('Unexpected request');
  });
  await connectBriefing('a', 'alice', 'token', 'refresh', new Date(Date.now() + 3600000).toISOString());
  const row = await db.prepare('SELECT * FROM google_briefings').get<{ generation: string; refresh_enc: string }>();
  assert.ok(row);
  assert.notEqual(row.refresh_enc, 'refresh');
  assert.ok(await registerWatch(row.generation, 0));
  assert.equal(await registerWatch(row.generation, 0), undefined);
  let calls = 0;
  const refresh = () => refreshBriefing(row.generation, async (workspace, sources) => {
    assert.equal(workspace, 'a');
    assert.equal(sources.length, 2);
    calls++;
    return [{ text: 'Test suggestion', href: sources[0].href, title: 'Gmail' }];
  });
  await refresh();
  const changes=()=>db.prepare('SELECT total_changes() n').get();
  const unchanged=await changes();
  const first=await readBriefing('a','alice');
  assert.ok(first && first!=='unchanged');
  notifications.mock.resetCalls();
  await refresh();
  assert.equal(calls, 1);
  assert.equal(notifications.mock.callCount(),0);
  assert.deepEqual(await changes(),unchanged);
  assert.equal(await readBriefing('a','alice',first.revision),'unchanged');
  assert.ok(calendar);
  const push = (token: string, seq = '123', state = 'exists') => POST(new Request('https://test.example/api/google/push', {
    method: 'POST', headers: {
      'x-goog-channel-id': calendar!.id, 'x-goog-resource-id': 'calendar',
      'x-goog-channel-token': token, 'x-goog-message-number': seq, 'x-goog-resource-state': state,
    },
  }));
  assert.equal((await POST(new Request('https://test.example/api/google/push'))).status, 401);
  await push('wrong');
  assert.equal(sent, 1);
  const lookup = t.mock.method(db.raw,'execute');
  assert.equal((await push(calendar.token,'1','sync')).status,204);
  assert.equal(lookup.mock.callCount(),0);
  const burst = await Promise.all(Array.from({length:100},()=>push(calendar!.token)));
  assert.ok(burst.every(r=>r.status===204));
  await push(calendar.token);
  assert.equal(lookup.mock.callCount(),1);
  assert.equal(sent,2);
  assert.equal(deliveries.size, 2);
  queueDown = true;
  const failedBurst = await Promise.all([push(calendar.token,'124'),push(calendar.token,'124')]);
  assert.ok(failedBurst.every(r=>r.status===503));
  assert.equal(lookup.mock.callCount(),2);
  queueDown = false;
  assert.equal((await push(calendar.token,'124')).status,204);
  assert.equal(lookup.mock.callCount(),3);
  assert.equal(sent,3);
  // A syntactically valid but unrelated secret must miss the accepted cache.
  const otherToken = (calendar.token[0] === 'f' ? '0' : 'f') + calendar.token.slice(1);
  await push(otherToken);
  await push(otherToken);
  assert.equal(lookup.mock.callCount(),5);
  assert.equal(sent,3);
  lookup.mock.restore();
  const gmail = async (email: string, subscription: string, audience = 'https://test.example/api/google/push') => {
    const jwt = await new SignJWT({ email, email_verified: true })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).setAudience(audience)
      .setIssuer('https://accounts.google.com').setIssuedAt().setExpirationTime('5m').sign(privateKey);
    const data = Buffer.from(JSON.stringify({ emailAddress: 'Alice@example.com', historyId: '42' })).toString('base64url');
    return POST(new Request('https://test.example/api/google/push', {
      method: 'POST', headers: { authorization: 'Bearer ' + jwt },
      body: JSON.stringify({ message: { messageId: 'message', data }, subscription }),
    }));
  };
  assert.equal((await gmail('other', 'test')).status, 403);
  assert.equal((await gmail('test', 'other')).status, 403);
  assert.equal((await gmail('test', 'test', 'wrong')).status, 401);
  assert.equal((await gmail('test', 'test')).status, 204);
  assert.equal((await gmail('test', 'test')).status, 204);
  assert.equal(sent,4);
  assert.equal(deliveries.size, 4);
  snippet = 'Updated';
  await refresh();
  assert.equal(calls, 2);
  const saved = await db.prepare('SELECT content FROM google_briefings').get<{ content: string }>();
  assert.ok(saved && !saved.content.includes('suggestion'));
  assert.equal(JSON.parse(decrypt(saved.content))[0].text, 'Test suggestion');
  const view = await readBriefing('a','alice');
  assert.ok(view && view !== 'unchanged');
  assert.equal(view.items[0].text,'Test suggestion');
  assert.equal(await readBriefing('a','bob',view.revision),null);
  assert.equal(await readBriefing('a','alice',view.revision),'unchanged');
  assert.deepEqual(Object.keys(view).sort(), ['checked_at','items','last_success_at','revision','status']);
  const now = Date.now();
  const request = (time = now) => requestBriefingRefresh('a', 'alice', time);
  assert.equal(await requestBriefingRefresh('a', 'bob', now), 'unavailable');
  queueDown = true;
  assert.equal(await request(), 'failed');
  queueDown = false;
  assert.deepEqual((await Promise.all([request(), request()])).sort(), ['queued','unavailable']);
  assert.equal(await request(now + manualCooldownMs - 1), 'unavailable');
  assert.equal(await request(now + manualCooldownMs), 'queued');
  assert.equal(sent, 6);
  assert.equal(reads, 3); // Only the worker may read Google.
  notifications.mock.resetCalls();
  await refresh(); // A queued manual check confirms unchanged input once.
  await refresh();
  assert.equal(calls,2);
  assert.equal(notifications.mock.callCount(),1);
  const confirmed=await readBriefing('a','alice',view.revision);
  assert.ok(confirmed && confirmed!=='unchanged' && confirmed.last_success_at!>view.last_success_at!);
  assert.equal((await db.prepare('SELECT content FROM google_briefings').get<{content:string}>())?.content,saved.content);
  await db.exec('UPDATE google_briefings SET last_success_at=123');
  snippet = 'Test outage';
  await assert.rejects(refreshBriefing(row.generation, async () => {throw new Error('private');}), /Briefing refresh failed/);
  const failedOnce=await changes();
  notifications.mock.resetCalls();
  await assert.rejects(refreshBriefing(row.generation, async () => {throw new Error('private');}), /Briefing refresh failed/);
  assert.deepEqual(await changes(),failedOnce);
  assert.equal(notifications.mock.callCount(),0);
  const state = () => db.prepare('SELECT last_success_at,status,content FROM google_briefings')
    .get<{last_success_at:number;status:string;content:string}>();
  assert.equal((await state())?.last_success_at, 123);
  assert.equal((await state())?.content, saved.content);
  assert.equal((await state())?.status, 'error');
  const failed = await readBriefing('a','alice',view.revision);
  assert.ok(failed && failed !== 'unchanged' && failed.status === 'error');
  await refreshBriefing(row.generation, async () => {throw new Error('Daily briefing budget reached');});
  assert.equal((await state())?.status, 'budget');
  assert.equal((await state())?.last_success_at, 123);
  snippet = 'Updated';
  await refresh();
  assert.equal((await state())?.status, 'ready');
  assert.ok((await state())!.last_success_at > 123);
  assert.equal(calls, 2);
  assert.equal(reads,9);
  // A newer completion and an ownership change both invalidate in-flight work.
  notifications.mock.resetCalls();
  snippet='older';
  await refreshBriefing(row.generation,async()=>{
    snippet='newer';
    await refresh();
    return [{title:'Gmail',href:'https://mail.google.com/',text:'Stale'}];
  });
  assert.equal(notifications.mock.callCount(),1);
  const latest=await readBriefing('a','alice');
  assert.ok(latest && latest!=='unchanged' && latest.items[0].text==='Test suggestion');
  snippet='disabled in flight';
  await refreshBriefing(row.generation,async()=>{
    await db.exec("UPDATE workspace_config SET enabled=0 WHERE id='a'");
    return [];
  });
  assert.equal(notifications.mock.callCount(),1);
  await db.exec("UPDATE workspace_config SET enabled=1 WHERE id='a'");
  assert.equal(await readBriefing('a','alice',latest.revision),'unchanged');
  await db.exec("UPDATE workspace_config SET enabled=0 WHERE id='a'");
  assert.equal((await push(calendar.token,'126')).status,204);
  assert.equal(sent,6);
  await refresh();
  assert.equal(reads,12);
  assert.equal(await readBriefing('a','alice'),null);
  assert.equal(await request(now + 2 * manualCooldownMs), 'unavailable');
  await disconnect('a', 'bob');
  assert.equal(stops, 0);
  await disconnect('a', 'alice');
  assert.equal(stops, 2);
  await push(calendar.token, '125');
  assert.equal(sent, 6);
  assert.equal(await db.prepare('SELECT * FROM google_briefings').get(), undefined);
  assert.deepEqual(await summarize('a', []), []);
  for (let i = 0; i < 12; i++) assert.equal(await reserveCall('a'), true);
  assert.equal(await reserveCall('a'), false);
  assert.equal(await reserveCall('b'), true);
  const model = new MockLanguageModelV3({
    doGenerate: {
      content: [{ type: 'text', text: JSON.stringify({ items: [
        { source: 0, text: 'Prepare the proposal' }, { source: 99, text: 'Invented reference' },
      ] }) }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 20, text: 20, reasoning: 0 },
      },
      warnings: [],
    },
  });
  const sources = [{ title: 'Gmail', href: 'https://mail.google.com/mail/u/0/#all/abc', excerpt: 'Proposal' }];
  const items = await summarize('b', sources, model);
  assert.equal(items.length, 1);
  assert.equal(items[0].href, sources[0].href);
  assert.equal((await getMonthlyUsage('b')).totalCalls, 1);
  assert.equal((await getMonthlyUsage('a')).totalCalls, 0);
  process.env.WORKGRAPH_FREE_LIMIT_TOTAL = '1';
  await assert.rejects(summarize('b', sources, model), /monthly call limit/);
  assert.equal(model.doGenerateCalls.length, 1);
});

test('delivery cache expires, evicts and never remembers missing bindings', async () => {
  let now = 1000;
  const deliver = deliveryGate(2, 100, () => now);
  let count = 0;
  const submit = async () => { count++; return true; };
  await deliver('a',async () => false);
  await deliver('a',submit);
  await deliver('a',submit);
  assert.equal(count,1);
  now += 100;
  await deliver('a',submit);
  await deliver('b',submit);
  await deliver('c',submit);
  await deliver('a',submit);
  assert.equal(count,5);
});
