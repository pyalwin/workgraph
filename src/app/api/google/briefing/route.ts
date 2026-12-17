import {withAuth} from '@workos-inc/authkit-nextjs';
import {ensureSchemaAsync} from '@/lib/db/init-schema-async';
import {briefingEnabled} from '@/lib/briefing/config';
import {readBriefing} from '@/lib/briefing/view';

export async function GET(request: Request) {
  const headers = {'Cache-Control': 'private, no-store'};
  const {user} = await withAuth();
  if (!user || !briefingEnabled()) return new Response(null, {status: 403, headers});
  const workspace = new URL(request.url).searchParams.get('workspace');
  if (!workspace) return new Response(null, {status: 400, headers});
  await ensureSchemaAsync();
  const view = await readBriefing(workspace, user.id, request.headers.get('X-Briefing-Revision'));
  if (!view) return new Response(null, {status: 404, headers});
  if (view === 'unchanged') return new Response(null, {status: 204, headers});
  return Response.json(view, {headers});
}
