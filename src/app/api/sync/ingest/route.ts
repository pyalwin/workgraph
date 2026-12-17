import { queueIndex } from '@/lib/events/index-items';
import { getUserWorkspaceId } from '@/lib/active-workspace';
import { NextResponse } from 'next/server';
import { ingestItems } from '@/lib/sync/ingest';
import { startSyncLog, completeSyncLog, failSyncLog } from '@/lib/sync/log';
import type { WorkItemInput } from '@/lib/sync/types';

export async function POST(req: Request) {
  try {
    const workspaceId = await getUserWorkspaceId();
    if (!workspaceId) return NextResponse.json({ error: 'Workspace required' }, { status: 403 });
    const body = await req.json();
    const items: WorkItemInput[] = body.items;
    const source = body.source || items[0]?.source || 'unknown';

    const logId = await startSyncLog(source);

    try {
      const result = await ingestItems(items, workspaceId);
      await completeSyncLog(logId, result.itemsSynced + result.itemsUpdated);
      if (result.itemsSynced || result.itemsUpdated) await queueIndex(workspaceId);
      return NextResponse.json(result);
    } catch (err: any) {
      await failSyncLog(logId, err.message);
      throw err;
    }
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
