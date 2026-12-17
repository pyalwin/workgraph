import { getUserWorkspaceId } from '@/lib/active-workspace';
import { NextResponse } from 'next/server';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { chunkAllPending } from '@/lib/chunking';
import { embedAllPending } from '@/lib/embeddings/embed';
import { inngest } from '@/inngest/client';

export const dynamic = 'force-dynamic';
// Steps 1-4 can take a couple minutes on a backfill; embedding a few
// thousand chunks is the longest leg. Bump the runtime ceiling.
export const maxDuration = 300;

interface Body {
  skip_anomalies?: unknown;
}

export async function POST(req: Request) {
  const workspaceId = await getUserWorkspaceId();
  if (!workspaceId) return NextResponse.json({error:'Workspace required'}, {status:403});
  await ensureSchemaAsync();

  let body: Body = {};
  try {
    body = (await req.json()) as Body;
  } catch {
    // empty body is fine
  }
  const skipAnomalies = body.skip_anomalies === true;

  const startedAt = Date.now();
  const result: {
    chunked: { items: number; chunks: number } | null;
    embedded: { embedded: number; skipped: number; failed: number; errors?: string[] } | null;
    enriched: { scanned: number; enriched: number; failed: number } | null;
    matcher: {
      scanned: number;
      matched: number;
      reviewable: number;
      moved_issue_ids: number;
    } | null;
    anomaly_scan: 'queued' | 'skipped' | null;
    duration_ms: number;
    errors: string[];
  } = {
    chunked: null,
    embedded: null,
    enriched: null,
    matcher: null,
    anomaly_scan: null,
    duration_ms: 0,
    errors: [],
  };

  // Step 1 — chunk
  try {
    result.chunked = await chunkAllPending({ workspaceId, force: false, limit: 500 });
  } catch (err) {
    result.errors.push(`chunk: ${(err as Error).message}`);
  }

  // Step 2 — embed
  try {
    const r = await embedAllPending({ workspaceId, concurrency: 4, limit: 100 });
    result.embedded = { embedded: r.embedded, skipped: r.skipped, failed: r.failed, errors: r.errors };
    if (r.errors.length > 0) result.errors.push(...r.errors.slice(0, 3).map((e) => `embed: ${e}`));
  } catch (err) {
    result.errors.push(`embed: ${(err as Error).message}`);
  }

  // Legacy unmatched PR rows lack workspace ownership.
  // Step 5 — anomaly scan (queue, don't block)
  if (skipAnomalies) {
    result.anomaly_scan = 'skipped';
  } else {
    try {
      await inngest.send({
        name: 'workgraph/anomalies.scan',
        data: { workspaceId, triggered_by: 'admin_kick_pipeline' },
      });
      result.anomaly_scan = 'queued';
    } catch (err) {
      result.errors.push(`anomaly_scan: ${(err as Error).message}`);
    }
  }

  result.duration_ms = Date.now() - startedAt;
  return NextResponse.json({ ok: result.errors.length === 0, ...result });
}
