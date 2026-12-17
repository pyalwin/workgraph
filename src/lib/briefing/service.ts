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
  // Maintenance will retry if delivery fails after the connection is saved.
  await enqueue(generation, 'connected').catch(() => console.warn('Briefing queued for maintenance retry'));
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
  // Even if Google is unreachable, stale notifications can no longer match.
  if (token) await stopWatches(row, token);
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
    if (row.renew_at <= Date.now()) {
      // Gmail sends a notification immediately after watch. Back off before
      // registration so a failed Calendar watch cannot cause a push loop.
      await db.prepare('UPDATE google_briefings SET renew_at=? WHERE generation=?')
        .run(Date.now() + 15 * 60_000, generation);
      await renew(row, token);
    }
    const sources = await snapshot(token);
    const digest = hash(JSON.stringify(sources));
    if (row.digest === digest) {
      await db.prepare("UPDATE google_briefings SET status='ready',checked_at=? WHERE generation=?")
        .run(Date.now(), generation);
      return;
    }
    const active = await db.prepare(
      `SELECT 1 FROM google_briefings b JOIN workspace_config w ON b.workspace_id=w.id
       WHERE b.generation=? AND b.owner=w.auth_user_id AND w.enabled=1`,
    ).get(generation);
    if (!active) return;
    const result = await generate(row.workspace_id, sources);
    await db.prepare(
      "UPDATE google_briefings SET content=?,digest=?,status='ready',checked_at=? WHERE generation=?",
    ).run(encrypt(JSON.stringify(result)), digest, Date.now(), generation);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const budget = message.includes('budget reached') || message.includes('call limit reached');
    await db.prepare('UPDATE google_briefings SET status=?,checked_at=? WHERE generation=?')
      .run(budget ? 'budget' : 'error', Date.now(), generation);
    // Do not expose message contents, credentials or provider errors in workflow logs.
    if (!budget) throw new Error('Briefing refresh failed');
  }
}
