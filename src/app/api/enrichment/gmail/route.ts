import { withAuth } from '@workos-inc/authkit-nextjs';
import { ownedWorkspaceId } from '@/lib/active-workspace';
import { NextRequest, NextResponse } from 'next/server';
import {mailStore} from '@/lib/db/stores';
import { legacyMailOwner } from '@/lib/briefing/legacy';

async function allowedWorkspace() {
  const { user } = await withAuth();
  const id = user && await ownedWorkspaceId(user.id);
  return id && await legacyMailOwner(id) ? id : null;
}

export async function GET() {
  const owner = await allowedWorkspace();
  if (!owner) return NextResponse.json({ error: 'Use the dashboard briefing' }, { status: 403 });
  return NextResponse.json(await mailStore.stats(owner));
}

export async function POST(req: NextRequest) {
  const workspace = await allowedWorkspace();
  if (!workspace) return NextResponse.json({ error: 'Use the dashboard briefing' }, { status: 403 });
  const params = req.nextUrl.searchParams;
  const force = params.get('force') === 'true';
  const limit = Math.min(20, Math.max(1, Math.floor(Number(params.get('limit')) || 10)));
  const { inngest } = await import('@/inngest/client');
  await inngest.send({
    name: 'gmail/enrich.requested',
    data: { workspace_id: workspace, force, limit },
  });
  return NextResponse.json({ ok: true, workspace });
}
