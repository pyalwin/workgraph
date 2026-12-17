import { NextResponse } from 'next/server';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getUserWorkspaceId } from '@/lib/active-workspace';
import { readWorkspaceSettings, updateWorkspaceSettings } from '@/lib/workspace-config';

export async function GET() {
  try {
    await ensureSchemaAsync();
    const workspaceId = await getUserWorkspaceId();
    if (!workspaceId) return NextResponse.json({ error: 'Workspace required' }, { status: 403 });
    return NextResponse.json(await readWorkspaceSettings(workspaceId));
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    await ensureSchemaAsync();
    const workspaceId = await getUserWorkspaceId();
    if (!workspaceId) return NextResponse.json({ error: 'Workspace required' }, { status: 403 });
    const body = await req.json();

    await updateWorkspaceSettings(workspaceId, body);
    return NextResponse.json({ ok: true });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
