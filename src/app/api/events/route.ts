import { withAuth } from '@workos-inc/authkit-nextjs';
import { getSubscriptionToken } from 'inngest/realtime';
import { inngest } from '@/inngest/client';
import { ownedWorkspaceId } from '@/lib/active-workspace';
import { workspaceChannel } from '@/lib/events/publish';

export async function POST() {
  const { user } = await withAuth();
  const id = user && await ownedWorkspaceId(user.id);
  if (!id) return new Response(null, { status: 403 });
  const channel = workspaceChannel(id);
  const token = await getSubscriptionToken(inngest, { channel, topics: ['change'] });
  return Response.json({ channel: channel.name, topics: token.topics, key: token.key },
    { headers: { 'Cache-Control': 'private, no-store' } });
}
