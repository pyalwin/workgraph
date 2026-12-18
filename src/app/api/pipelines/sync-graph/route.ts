import {getUserWorkspaceId} from '@/lib/active-workspace';
import { NextResponse } from 'next/server';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { rebuildPipelineMatchesAndGraph } from '@/lib/pipelines/graph-sync';

export const dynamic = 'force-dynamic';

/**
 * Full rebuild: re-runs pipeline matching against every existing gmail/gcal/
 * gdrive item (matching normally only fires at ingest time), then
 * materializes synthetic work_items + edges for every deal/investor/candidate
 * row. Idempotent.
 */
export async function POST() {
  await ensureSchemaAsync();
  const owner = await getUserWorkspaceId();
  if (!owner) return NextResponse.json({error:'Workspace unavailable'}, {status:403});
  const result = await rebuildPipelineMatchesAndGraph(owner);
  return NextResponse.json({ ok: true, ...result });
}
