import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';

export const dynamic = 'force-dynamic';


const TERMINAL_STATUSES = new Set(['done', 'failed', 'cancelled']);

interface EventRow {
  seq: number;
  type: string;
  payload: string;
  created_at: string;
}

interface JobStatusRow {
  status: string;
  workspace_id: string;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse | Response> {
  // Browser-side auth.
  const { user } = await withAuth();
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id: jobId } = await params;

  const sinceParam = req.nextUrl.searchParams.get('since');
  let since = sinceParam !== null ? parseInt(sinceParam, 10) : -1;
  if (isNaN(since)) since = -1;

  await ensureSchemaAsync();

  // Require ownership before opening a stream, even for a known job ID.
  const db = getLibsqlDb();
  const job = await db
    .prepare(`SELECT j.status, j.workspace_id FROM agent_jobs j
              JOIN workspace_config w ON w.id = j.workspace_id
              WHERE j.id = ? AND w.auth_user_id = ?`)
    .get<JobStatusRow>(jobId, user.id);

  if (!job) {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 });
  }

  const rows = await db.prepare(
    'SELECT seq,type,payload,created_at FROM job_events WHERE job_id=? AND seq>? ORDER BY seq',
  ).all<EventRow>(jobId, since);
  return NextResponse.json({
    events: rows.map(row => ({seq: row.seq, event: {...JSON.parse(row.payload), type: row.type}})),
    done: TERMINAL_STATUSES.has(job.status),
  }, {headers: {'Cache-Control': 'private, no-store'}});
}
