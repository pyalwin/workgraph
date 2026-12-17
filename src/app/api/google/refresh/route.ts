import { withAuth } from '@workos-inc/authkit-nextjs';
import { ownedWorkspaceId } from '@/lib/active-workspace';
import { requestBriefingRefresh } from '@/lib/briefing/service';

export async function POST(request: Request) {
  if (request.headers.get('origin') !== new URL(request.url).origin) return new Response(null, {status: 403});
  const {user} = await withAuth();
  const workspace = user && await ownedWorkspaceId(user.id);
  if (!user || !workspace) return new Response(null, {status: 403});
  const result = await requestBriefingRefresh(workspace, user.id);
  if (result === 'queued') return new Response(null, {status: 202});
  if (result === 'failed') return new Response(null, {status: 503});
  return new Response(null, {status: 429});
}
