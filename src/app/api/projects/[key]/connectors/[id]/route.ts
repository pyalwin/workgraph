import {ownedWorkspaceId} from '@/lib/active-workspace';
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { detachProjectConnector } from '@/lib/project-connectors';

export const dynamic = 'force-dynamic';

export async function DELETE(
  _req: NextRequest,
  props: { params: Promise<{ key: string; id: string }> },
) {
  const { user } = await withAuth();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const params = await props.params;
  const projectKey = params.key.toUpperCase();
  const workspaceId = await ownedWorkspaceId(user.id);
  if (!workspaceId) return NextResponse.json({error:'Workspace unavailable'},{status:403});

  const removed = await detachProjectConnector(workspaceId, projectKey, params.id);
  if (!removed) {
    return NextResponse.json({ error: 'connector_not_found' }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
