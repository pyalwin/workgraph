import { emitWorkspaceEvent } from '../events/publish';
import { randomUUID } from 'node:crypto';
import { inngest } from '../../inngest/client';
import { encrypt } from '../crypto';
import { ensureSchemaAsync } from '../db/init-schema-async';
import { getLibsqlDb } from '../db/libsql';
import { briefingEnabled, hash, mailboxHash } from './config';
import { accessToken, gmail, google, renew, snapshot, stopWatches, type Connection } from './google';
import { summarize } from './model';

export async function connectBriefing(workspace: string, owner: string, token: string, refresh: string, expires: string | null) {
  await ensureSchemaAsync();
  const db = getLibsqlDb();
  const profile = await google<{ emailAddress: string }>(token, gmail + '/profile');
  const generation = randomUUID();
  // Replacing a connected mailbox requires an explicit disconnect first.
  await db.prepare(
    `INSERT INTO google_briefings(workspace_id, owner, generation, mailbox_hash, refresh_enc, access_enc, access_expiry)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(workspace, owner, generation, mailboxHash(profile.emailAddress), encrypt(refresh), encrypt(token),
    expires ? Date.parse(expires) : 0);
  try {
    await inngest.send({name: 'google/briefing.watch', id: hash(generation), data: {generation, deadline: 0}});
  } catch {
    await db.prepare('DELETE FROM google_briefings WHERE generation=?').run(generation);
    throw new Error('Could not start Google notifications');
  }
}

export async function enqueue(generation: string, delivery: string) {
  await inngest.send({ name: 'google/briefing.requested', id: hash(generation + ':' + delivery), data: { generation } });
}

export async function disconnect(workspace: string, owner: string) {
  const db = getLibsqlDb();
  const row = await db.prepare('SELECT * FROM google_briefings WHERE workspace_id=? AND owner=?')
    .get<Connection>(workspace, owner);
  if (!row) return;
  const token = await accessToken(row).catch(() => null);
  await db.prepare('DELETE FROM google_briefings WHERE generation=?').run(row.generation);
  await emitWorkspaceEvent(workspace, 'briefing.changed');
  // Even if Google is unreachable, stale notifications can no longer match.
  if (token) await stopWatches(row, token);
}

export async function registerWatch(generation: string, deadline: number) {
  if (!briefingEnabled()) return;
  await ensureSchemaAsync();
  const db = getLibsqlDb();
  const row = await db.prepare(
    `SELECT b.* FROM google_briefings b JOIN workspace_config w ON w.id=b.workspace_id
     WHERE b.generation=? AND w.auth_user_id=b.owner AND w.enabled=1`,
  ).get<Connection>(generation);
  if (!row) return;
  if (row.renew_at !== deadline || deadline > Date.now()) return;
  try {
    return await renew(row, await accessToken(row));
  } catch {
    await db.prepare("UPDATE google_briefings SET status='error' WHERE generation=?").run(generation);
    await emitWorkspaceEvent(row.workspace_id, 'briefing.changed');
    throw new Error('Google watch registration failed');
  }
}

export async function refreshBriefing(generation: string, generate = summarize) {
  if (!briefingEnabled()) return;
  await ensureSchemaAsync();
  const db = getLibsqlDb();
  const row = await db.prepare(
    `SELECT b.* FROM google_briefings b JOIN workspace_config w ON w.id=b.workspace_id
     WHERE b.generation=? AND w.auth_user_id=b.owner AND w.enabled=1`,
  ).get<Connection>(generation);
  if (!row) return;
  try {
    const token = await accessToken(row);
    const sources = await snapshot(token);
    const digest = hash(JSON.stringify(sources));
    const checkedAt = Date.now();
    if (row.digest === digest) {
      await db.prepare("UPDATE google_briefings SET status='ready',checked_at=?,last_success_at=? WHERE generation=?")
        .run(checkedAt, checkedAt, generation);
      return;
    }
    const active = await db.prepare(
      `SELECT 1 FROM google_briefings b JOIN workspace_config w ON b.workspace_id=w.id
       WHERE b.generation=? AND b.owner=w.auth_user_id AND w.enabled=1`,
    ).get(generation);
    if (!active) return;
    const result = await generate(row.workspace_id, sources);
    await db.prepare(
      "UPDATE google_briefings SET content=?,digest=?,status='ready',checked_at=?,last_success_at=? WHERE generation=?",
    ).run(encrypt(JSON.stringify(result)), digest, checkedAt, checkedAt, generation);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const budget = message.includes('budget reached') || message.includes('call limit reached');
    await db.prepare('UPDATE google_briefings SET status=?,checked_at=? WHERE generation=?')
      .run(budget ? 'budget' : 'error', Date.now(), generation);
    // Do not expose message contents, credentials or provider errors in workflow logs.
    if (!budget) throw new Error('Briefing refresh failed');
  } finally {
    await emitWorkspaceEvent(row.workspace_id, 'briefing.changed');
  }
}

export const manualCooldownMs = 5 * 60_000;

export async function requestBriefingRefresh(workspace: string, owner: string, now = Date.now()) {
  if (!briefingEnabled()) return 'unavailable';
  await ensureSchemaAsync();
  const db = getLibsqlDb();
  // Claim the cooldown in a single statement across tabs and server instances.
  const claim = await db.prepare(
    `UPDATE google_briefings SET manual_at=?
     WHERE workspace_id=? AND owner=? AND (manual_at IS NULL OR manual_at<=?)
       AND EXISTS (SELECT 1 FROM workspace_config w WHERE w.id=google_briefings.workspace_id
         AND w.enabled=1 AND w.auth_user_id=google_briefings.owner)
     RETURNING generation`,
  ).get<{generation:string}>(now, workspace, owner, now - manualCooldownMs);
  if (!claim) return 'unavailable';
  try {
    await enqueue(claim.generation, 'manual-' + now);
    return 'queued';
  } catch {
    await db.prepare('UPDATE google_briefings SET manual_at=NULL WHERE generation=? AND manual_at=?')
      .run(claim.generation, now);
    return 'failed';
  }
}
