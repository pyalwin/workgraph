import { projectAvailable } from '@/lib/project-crud';
import { getUserWorkspaceId } from '@/lib/active-workspace';
import { NextResponse } from 'next/server';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { generateProjectReadme } from '@/lib/sync/project-readme';

export const dynamic = 'force-dynamic';

export async function POST(_req: Request, props: { params: Promise<{ key: string }> }) {
  const params = await props.params;
  await ensureSchemaAsync();

  const projectKey = params.key.toUpperCase();
  const workspaceId = await getUserWorkspaceId();
  if (!workspaceId) return NextResponse.json({ error: 'Workspace unavailable' }, { status: 403 });
  if (!(await projectAvailable(workspaceId, projectKey)))
    return NextResponse.json({ error: 'Project unavailable' }, { status: 404 });
  const result = await generateProjectReadme(workspaceId, projectKey);
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.reason }, { status: 500 });
  }
  return NextResponse.json({ ok: true, length: result.length, chunks: result.chunks });
}
