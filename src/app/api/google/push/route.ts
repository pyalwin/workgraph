import { deliveryGate } from '@/lib/briefing/delivery';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { briefingEnabled, hash, mailboxHash, pushUrl } from '@/lib/briefing/config';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';
import { enqueue } from '@/lib/briefing/service';

const deliver = deliveryGate();
const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const reply = (status: number) => new Response(null, { status });

export async function POST(request: Request) {
  if (!briefingEnabled()) return reply(404);
  const headers = request.headers;
  const channel = headers.get('x-goog-channel-id');
  let lookup: string;
  let args: string[];
  let delivery: string;
  if (channel) {
    const secret = headers.get('x-goog-channel-token');
    const resource = headers.get('x-goog-resource-id');
    const seq = headers.get('x-goog-message-number');
    if (!secret || !/^[0-9a-f]{64}$/.test(secret) || !resource || !seq || !/^\d+$/.test(seq)) return reply(400);
    // Registration already requests a snapshot. The sync handshake never
    // authorizes work or returns information about a connection.
    if (headers.get('x-goog-resource-state') === 'sync') return reply(204);
    lookup = 'SELECT generation FROM google_briefings WHERE channel=? AND channel_secret=? AND resource=?';
    args = [channel, hash(secret), resource];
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
    lookup = 'SELECT generation FROM google_briefings WHERE mailbox_hash=?';
    args = [key];
  }
  // Include the complete binding in the key. Calendar message numbers are
  // channel-local, and invalid tokens must never share an authorized result.
  const fingerprint = hash(JSON.stringify([delivery, ...args]));
  try {
    await deliver(fingerprint, async () => {
      await ensureSchemaAsync();
      const binding = await getLibsqlDb().prepare(lookup).get<{generation:string}>(...args);
      if (!binding) return false;
      await enqueue(binding.generation, delivery);
      return true;
    });
    return reply(204);
  } catch {
    return reply(503);
  }
}
