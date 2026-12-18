/**
 * Mark an anomaly as dismissed_by_user. The user has reviewed it and decided
 * no follow-up is needed. The next anomaly scan won't re-create it because
 * the upsert keys on (workspace_id, scope, kind) and won't reset
 * dismissed_by_user.
 *
 * Body: { handled_note?: string }
 */
import { NextResponse } from 'next/server';
import { getUserWorkspaceId } from '@/lib/active-workspace';
import { anomalyStore } from '@/lib/db/stores';
import { loadAnomaly } from '@/lib/anomaly-actions';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const workspaceId = await getUserWorkspaceId();
  if (!workspaceId) return NextResponse.json({ ok: false, error: 'Workspace required' }, { status: 403 });

  const anomaly = await loadAnomaly(workspaceId, params.id);
  if (!anomaly) {
    return NextResponse.json({ ok: false, error: 'Anomaly not found' }, { status: 404 });
  }

  let handledNote: string | null = null;
  try {
    const body = (await req.json()) as { handled_note?: unknown };
    if (typeof body.handled_note === 'string' && body.handled_note.trim()) {
      handledNote = body.handled_note.trim();
    }
  } catch {
    // empty/invalid body is fine — dismiss has no required fields
  }

  if (!anomaly.dismissed_by_user && !(await anomalyStore.claim(workspaceId, anomaly.id, handledNote, true))) {
    return NextResponse.json({ ok: false, error: 'This finding is no longer open.' }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
