import { backlogNotice } from '@/lib/events/backlog';
import { emitWorkspaceEvent } from '@/lib/events/publish';
import { ownedWorkspaceId } from '@/lib/active-workspace';
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { deleteBacklogItem, isBacklogKind, isBacklogState, updateBacklogItem } from '@/lib/project-backlog';

export const dynamic = 'force-dynamic';

interface PatchBody {
  state?: unknown;
  kind?: unknown;
  title?: unknown;
  description?: unknown;
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ key: string; id: string }> }) {
  const { user } = await withAuth();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let body: PatchBody;
  try {
    body = (await req.json()) as PatchBody;
  } catch {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 });
  }

  const params = await props.params;
  const workspaceId = await ownedWorkspaceId(user.id);
  if (!workspaceId) return NextResponse.json({ error: 'Workspace unavailable' }, { status: 403 });

  const patch: Parameters<typeof updateBacklogItem>[3] = {};
  if (body.state !== undefined) {
    if (!isBacklogState(body.state)) return NextResponse.json({ error: 'invalid_state' }, { status: 400 });
    patch.state = body.state;
  }
  if (body.kind !== undefined) {
    if (!isBacklogKind(body.kind)) return NextResponse.json({ error: 'invalid_kind' }, { status: 400 });
    patch.kind = body.kind;
  }
  if (typeof body.title === 'string') patch.title = body.title;
  if (body.description !== undefined) {
    patch.description = typeof body.description === 'string' ? body.description : null;
  }

  const result = await updateBacklogItem(workspaceId, params.key, params.id, patch);
  if (!result) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  if (result.changed)
    await emitWorkspaceEvent(
      workspaceId,
      'backlog.changed',
      backlogNotice(params.key, req.headers.get('x-backlog-view')),
    );
  return NextResponse.json({ ok: true, item: result.item });
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ key: string; id: string }> }) {
  const { user } = await withAuth();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const params = await props.params;
  const workspaceId = await ownedWorkspaceId(user.id);
  if (!workspaceId) return NextResponse.json({ error: 'Workspace unavailable' }, { status: 403 });
  const removed = await deleteBacklogItem(workspaceId, params.key, params.id);
  if (!removed) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  await emitWorkspaceEvent(
    workspaceId,
    'backlog.changed',
    backlogNotice(params.key, req.headers.get('x-backlog-view')),
  );
  return NextResponse.json({ ok: true });
}
