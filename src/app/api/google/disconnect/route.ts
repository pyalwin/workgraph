import { withAuth } from '@workos-inc/authkit-nextjs';
import { ownedWorkspaceId } from '@/lib/active-workspace';
import { disconnect } from '@/lib/briefing/service';

export async function POST(request: Request) {
  if (request.headers.get('origin') !== new URL(request.url).origin) return new Response(null, { status: 403 });
  const { user } = await withAuth();
  const workspace = user && await ownedWorkspaceId(user.id);
  if (!workspace || !user) return new Response(null, { status: 403 });
  await disconnect(workspace, user.id);
  return Response.redirect(new URL('/dashboard', request.url), 303);
}
