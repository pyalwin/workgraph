import { randomBytes, randomUUID } from 'node:crypto';
import { decrypt, encrypt } from '../crypto';
import { getLibsqlDb } from '../db/libsql';
import { hash, pushUrl } from './config';

export const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me';
const calendar = 'https://www.googleapis.com/calendar/v3';
const events = calendar + '/calendars/primary/events';

export interface Connection {
  generation: string;
  workspace_id: string;
  mailbox_hash: string;
  access_enc: string;
  refresh_enc: string;
  access_expiry: number;
  channel: string | null;
  resource: string | null;
  calendar_expiry: number | null;
  renew_at: number;
  digest: string | null;
  content: string | null;
}

export async function google<T>(token: string, url: string, data?: object): Promise<T> {
  const res = await fetch(url, {
    method: data ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
    cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('Google request failed (' + res.status + ')');
  return res.status === 204 ? undefined as T : res.json();
}

export async function accessToken(row: Connection) {
  if (row.access_expiry > Date.now() + 90_000) return decrypt(row.access_enc);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: decrypt(row.refresh_enc),
      client_id: process.env.OAUTH_GOOGLE_CLIENT_ID!, client_secret: process.env.OAUTH_GOOGLE_CLIENT_SECRET!,
    }),
  });
  if (!res.ok) throw new Error('Google reconnect required');
  const data = await res.json();
  if (!data.access_token) throw new Error('Google token unavailable');
  const result = await getLibsqlDb().prepare(
    'UPDATE google_briefings SET access_enc=?, access_expiry=? WHERE generation=?',
  ).run(encrypt(data.access_token), Date.now() + Number(data.expires_in || 3600) * 1000, row.generation);
  if (!result.changes) throw new Error('Disconnected');
  return String(data.access_token);
}

async function stopCalendar(row: Connection, token: string) {
  if (row.channel && row.resource) {
    await google(token, calendar + '/channels/stop', { id: row.channel, resourceId: row.resource });
  }
}

export async function stopWatches(row: Connection, token: string) {
  await Promise.allSettled([stopCalendar(row, token), google(token, gmail + '/stop', {})]);
}

export async function renew(row: Connection, token: string) {
  const now = Date.now();
  const watch = await google<{ expiration: string }>(token, gmail + '/watch', {
    topicName: process.env.GOOGLE_GMAIL_TOPIC, labelIds: ['INBOX'], labelFilterBehavior: 'INCLUDE',
  });
  const id = randomUUID();
  const secret = randomBytes(32).toString('hex');
  const channel = await google<{ resourceId: string; expiration: string }>(token, events + '/watch', {
    id, token: secret, address: pushUrl(), type: 'web_hook', params: { ttl: '604800' },
  });
  // A sync notification can arrive before watch returns. The registration
  // job always refreshes the snapshot after saving the new channel.
  const expiry = Math.min(Number(watch.expiration), Number(channel.expiration));
  if (!Number.isFinite(expiry) || expiry <= now + 60_000 || !channel.resourceId) throw new Error('Invalid Google watch');
  const deadline = Math.min(now + 23 * 3600_000, now + Math.floor((expiry - now) * 0.8));
  const saved = await getLibsqlDb().prepare(
    `UPDATE google_briefings SET channel=?, resource=?, channel_secret=?, calendar_expiry=?, renew_at=?
     WHERE generation=?`,
  ).run(id, channel.resourceId, hash(secret), Number(channel.expiration),
    deadline, row.generation);
  if (!saved.changes) {
    await stopCalendar({ ...row, channel: id, resource: channel.resourceId }, token);
    throw new Error('Disconnected');
  }
  await stopCalendar(row, token).catch(() => undefined);
  return deadline;
}

export interface Source {
  title: string;
  href: string;
  excerpt: string;
}

export async function snapshot(token: string, now = Date.now()): Promise<Source[]> {
  // A bounded view handles deletions, read-state changes and missed pushes
  // without indexing a mailbox or following an unbounded history chain.
  const query = new URLSearchParams({
    timeMin: new Date(now).toISOString(), timeMax: new Date(now + 86400_000).toISOString(),
    singleEvents: 'true', orderBy: 'startTime', maxResults: '6', fields: 'items(summary,start,htmlLink)',
  });
  const [mail, meetings] = await Promise.all([
    google<{ threads?: { id: string; snippet?: string }[] }>(token,
      gmail + '/threads?maxResults=10&q=' + encodeURIComponent('in:inbox is:unread category:primary newer_than:7d') +
      '&fields=threads(id,snippet)'),
    google<{ items?: { summary?: string; start: { dateTime?: string; date?: string }; htmlLink?: string }[] }>(
      token, events + '?' + query),
  ]);
  const sources: Source[] = [];
  for (const thread of mail.threads ?? []) {
    if (thread.snippet && /^[a-f0-9]+$/i.test(thread.id)) {
      sources.push({ title: 'Gmail', href: 'https://mail.google.com/mail/u/0/#all/' + thread.id,
        excerpt: thread.snippet.slice(0, 400) });
    }
  }
  for (const event of meetings.items ?? []) {
    if (!event.htmlLink || !/^https:\/\/(calendar|www)\.google\.com\//.test(event.htmlLink)) continue;
    sources.push({ title: 'Calendar', href: event.htmlLink,
      excerpt: [event.start.dateTime ?? event.start.date, event.summary?.slice(0, 160)].join(' ') });
  }
  return sources;
}
