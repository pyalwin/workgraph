import { createHash } from 'node:crypto';
import { isCryptoConfigured } from '../crypto';

export const pushUrl = () => process.env.OAUTH_REDIRECT_BASE_URL?.replace(/\/$/, '') + '/api/google/push';

export function briefingEnabled() {
  const env = process.env;
  return Boolean(env.GOOGLE_BRIEFING_ENABLED === 'true' && isCryptoConfigured() &&
    env.OAUTH_GOOGLE_CLIENT_ID && env.OAUTH_GOOGLE_CLIENT_SECRET && pushUrl().startsWith('https://') &&
    env.GOOGLE_GMAIL_TOPIC && env.GOOGLE_PUSH_SUBSCRIPTION && env.GOOGLE_PUSH_SERVICE_ACCOUNT &&
    env.AI_GATEWAY_API_KEY && (env.NODE_ENV !== 'production' || (env.INNGEST_EVENT_KEY && env.INNGEST_SIGNING_KEY)));
}

export const hash = (input: string) => createHash('sha256').update(input).digest('hex');
export const mailboxHash = (email: string) => hash(email.trim().toLowerCase());
