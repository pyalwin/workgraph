import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuid } from 'uuid';
import { verifyAgentToken, type AgentIdentity } from '@/lib/agent-auth';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';

export const dynamic = 'force-dynamic';

interface JobRow {
  id: string;
  workspace_id: string;
  kind: string;
  status: string;
  params: string;
  attempt: number;
  created_at: string;
}

async function tryAssignJob(identity: AgentIdentity): Promise<JobRow | null> {
  const db = getLibsqlDb();

  // Find the oldest queued job for this workspace whose retry cooldown
  // (if any) has expired. Jobs that hit a 429 set next_retry_at to a
  // future timestamp; the predicate keeps them invisible until then.
  const candidate = await db
    .prepare(
      `SELECT id, workspace_id, kind, status, params, attempt, created_at
       FROM agent_jobs
       WHERE status = 'queued'
         AND workspace_id = ?
         AND (next_retry_at IS NULL OR next_retry_at <= datetime('now'))
       ORDER BY created_at ASC
       LIMIT 1`,
    )
    .get<JobRow>(identity.workspaceId);

  if (!candidate) return null;

  // Atomically claim it — only succeeds if another worker hasn't grabbed it.
  const result = await db
    .prepare(
      `UPDATE agent_jobs
       SET status = 'assigned', assigned_to = ?, started_at = datetime('now')
       WHERE id = ? AND status = 'queued'`,
    )
    .run(identity.agentId, candidate.id);

  if (result.changes === 0) {
    // Race: another agent snatched it. Return null — caller will retry.
    return null;
  }

  return candidate;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const identity = await verifyAgentToken(req);
  if (!identity) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if ((await req.json().catch(() => null))?.mode !== 'on-demand') {
    return NextResponse.json({error: 'Upgrade to the on-demand agent'}, {status: 403});
  }
  await ensureSchemaAsync();
  const job = await tryAssignJob(identity);
  if (job) {
    return NextResponse.json({
      job: {
        id: job.id,
        workspace_id: job.workspace_id,
        kind: job.kind,
        params: JSON.parse(job.params) as unknown,
        attempt: job.attempt,
        created_at: job.created_at,
      },
    });
  }

  return NextResponse.json({job: null});
}
