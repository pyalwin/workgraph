import { backlogRefreshEvents, projectRefreshEvents } from '@/lib/project-events';
import { projectAvailable } from '@/lib/project-crud';
import { ownedWorkspaceId } from '@/lib/active-workspace';
/**
 * Unified "regenerate everything" endpoint.
 *
 * Fires every project-scoped refresh event so the project detail page
 * (recap, README, OKRs, action items, backlog) repopulates after a binding
 * change. Called automatically by github-attach; also exposed as a
 * "Regenerate" button in the UI.
 *
 * Each refresh is its own Inngest event; this endpoint just dispatches
 * them and returns. The actual generation happens asynchronously.
 */

import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { inngest } from '@/inngest/client';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, props: { params: Promise<{ key: string }> }) {
  const { user } = await withAuth();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const params = await props.params;
  const projectKey = params.key.toUpperCase();
  const workspaceId = await ownedWorkspaceId(user.id);
  if (!workspaceId) return NextResponse.json({ error: 'Workspace unavailable' }, { status: 403 });
  if (!(await projectAvailable(workspaceId, projectKey)))
    return NextResponse.json({ error: 'Project unavailable' }, { status: 404 });

  const scope = req.nextUrl.searchParams.get('scope');
  if (scope !== null && scope !== 'backlog')
    return NextResponse.json({ error: 'Invalid scope' }, { status: 400 });
  const events =
    scope === 'backlog'
      ? backlogRefreshEvents(workspaceId, projectKey)
      : projectRefreshEvents(workspaceId, projectKey);
  if (!events.length) return NextResponse.json({ error: 'Repository scans are disabled' }, { status: 404 });
  try {
    await inngest.send(events);
    return NextResponse.json({ ok: true, projectKey, dispatched: events.map((e) => e.name), failed: [] });
  } catch {
    return NextResponse.json(
      { ok: false, projectKey, dispatched: [], error: 'Refresh unavailable' },
      { status: 503 },
    );
  }
}
