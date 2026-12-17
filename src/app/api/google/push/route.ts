import { createRemoteJWKSet, jwtVerify } from 'jose';
import { briefingEnabled, hash, mailboxHash, pushUrl } from '@/lib/briefing/config';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';
import { enqueue } from '@/lib/briefing/service';

const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const reply = (status: number) => new Response(null, { status });

export async function POST(request: Request) {
  if (!briefingEnabled()) return reply(404);
  const headers = request.headers;
  const channel = headers.get('x-goog-channel-id');
  let binding: { generation: string } | undefined;
  let delivery: string;
  if (channel) {
    const secret = headers.get('x-goog-channel-token');
    const resource = headers.get('x-goog-resource-id');
    const seq = headers.get('x-goog-message-number');
    if (!secret || !/^[0-9a-f]{64}$/.test(secret) || !resource || !seq || !/^\d+$/.test(seq)) return reply(400);
    await ensureSchemaAsync();
    binding = await getLibsqlDb().prepare(
      'SELECT generation FROM google_briefings WHERE channel=? AND channel_secret=? AND resource=?',
    ).get(channel, hash(secret), resource);
    if (headers.get('x-goog-resource-state') === 'sync') return reply(204);
    delivery = 'calendar:' + channel + ':' + seq;
  } else {
    const auth = headers.get('authorization');
    if (!auth?.startsWith('Bearer ')) return reply(401);
    try {
      const { payload } = await jwtVerify(auth.slice(7), keys, {
        audience: pushUrl(), issuer: ['accounts.google.com', 'https://accounts.google.com'],
        algorithms: ['RS256'], requiredClaims: ['exp', 'iat'],
      });
      if (payload.email_verified !== true || payload.email !== process.env.GOOGLE_PUSH_SERVICE_ACCOUNT) return reply(403);
    } catch {
      return reply(401);
    }
    let key: string;
    try {
      const { message, subscription } = await request.json();
      if (subscription !== process.env.GOOGLE_PUSH_SUBSCRIPTION) return reply(403);
      if (!message.messageId || typeof message.data !== 'string' || message.data.length > 4096) return reply(400);
      const data = JSON.parse(Buffer.from(message.data, 'base64url').toString('utf8'));
      if (!data.emailAddress || !data.historyId) return reply(400);
      key = mailboxHash(data.emailAddress);
      delivery = 'gmail:' + message.messageId;
    } catch {
      return reply(400);
    }
    await ensureSchemaAsync();
    binding = await getLibsqlDb().prepare('SELECT generation FROM google_briefings WHERE mailbox_hash=?').get(key);
  }
  if (binding) {
    try { await enqueue(binding.generation, delivery); } catch { return reply(503); }
  }
  return reply(204);
}
