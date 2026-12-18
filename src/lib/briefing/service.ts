import { emitWorkspaceEvent } from '../events/publish';
import { randomUUID } from 'node:crypto';
import { inngest } from '../../inngest/client';
import { encrypt } from '../crypto';
import { ensureSchemaAsync } from '../db/init-schema-async';
import { briefingStore as store } from '../db/stores';
import type { RefreshResult } from '../db/briefing-store';
import { briefingEnabled, hash, mailboxHash } from './config';
import { accessToken, gmail, google, renew, snapshot, stopWatches } from './google';
import { summarize } from './model';

export async function connectBriefing(
  workspace: string,
  owner: string,
  token: string,
  refresh: string,
  expires: string | null,
) {
  await ensureSchemaAsync();
  const profile = await google<{ emailAddress: string }>(token, gmail + '/profile');
  const generation = randomUUID();
  // Replacing a connected mailbox requires an explicit disconnect first.
  const connected = await store.connect({
    workspace_id: workspace,
    owner,
    generation,
    mailbox_hash: mailboxHash(profile.emailAddress),
    refresh_enc: encrypt(refresh),
    access_enc: encrypt(token),
    access_expiry: expires ? Date.parse(expires) : 0,
  });
  if (!connected) throw new Error('Workspace unavailable');
  try {
    await inngest.send({
      name: 'google/briefing.watch',
      id: hash(generation),
      data: { generation, deadline: 0 },
    });
  } catch {
    await store.remove(generation);
    throw new Error('Could not start Google notifications');
  }
}

export async function enqueue(generation: string, delivery: string) {
  await inngest.send({
    name: 'google/briefing.requested',
    id: hash(generation + ':' + delivery),
    data: { generation },
  });
}

export async function disconnect(workspace: string, owner: string) {
  const row = await store.owned(workspace, owner);
  if (!row) return;
  const token = await accessToken(row).catch(() => null);
  if (!(await store.remove(row.generation))) return;
  await emitWorkspaceEvent(workspace, 'briefing.changed');
  // Even if Google is unreachable, stale notifications can no longer match.
  if (token) await stopWatches(row, token);
}

export async function registerWatch(generation: string, deadline: number) {
  if (!briefingEnabled()) return;
  await ensureSchemaAsync();
  if (deadline > Date.now()) return;
  const row = await store.watch(generation, deadline);
  if (!row) return;
  try {
    return await renew(row, await accessToken(row));
  } catch {
    if (await store.watchFailed(row)) await emitWorkspaceEvent(row.workspace_id, 'briefing.changed');
    throw new Error('Google watch registration failed');
  }
}

export async function refreshBriefing(generation: string, generate = summarize) {
  if (!briefingEnabled()) return;
  await ensureSchemaAsync();
  const row = await store.refresh(generation);
  if (!row) return;
  // A manual claim survives debounce even if a later push supplied the final
  // event. Record its completion once, including when the input is identical.
  const manual = row.manual_at !== null && (row.checked_at === null || row.manual_at >= row.checked_at);
  const checkedAt = Math.max(Date.now(), (row.manual_at ?? 0) + 1, (row.checked_at ?? 0) + 1);
  let result: RefreshResult;
  try {
    const sources = await snapshot(await accessToken(row));
    const digest = hash(JSON.stringify(sources));
    if (row.digest === digest) {
      if (!manual && row.status === 'ready' && row.last_success_at !== null) return;
      result = { status: 'ready' };
    } else {
      if (!(await store.current(row))) return;
      const items = sources.length ? await generate(row.workspace_id, sources) : [];
      result = { status: 'ready', replacement: { content: encrypt(JSON.stringify(items)), digest } };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const budget = message.includes('budget reached') || message.includes('call limit reached');
    result = { status: budget ? 'budget' : 'error' };
  }
  // Repeated failures still trigger the bounded workflow retry. They do not
  // keep writing an identical status or waking every subscribed dashboard.
  if (result.status === 'ready' || manual || row.status !== result.status) {
    if (await store.commit(row, checkedAt, result))
      await emitWorkspaceEvent(row.workspace_id, 'briefing.changed');
  }
  if (result.status === 'error') throw new Error('Briefing refresh failed');
}

export const manualCooldownMs = 5 * 60_000;

export async function requestBriefingRefresh(workspace: string, owner: string, now = Date.now()) {
  if (!briefingEnabled()) return 'unavailable';
  await ensureSchemaAsync();
  // Claim the cooldown in a single statement across tabs and server instances.
  const claim = await store.claim(workspace, owner, now, manualCooldownMs);
  if (!claim) return 'unavailable';
  try {
    await enqueue(claim, 'manual-' + now);
    return 'queued';
  } catch {
    await store.release(claim, now);
    return 'failed';
  }
}
