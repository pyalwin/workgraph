import { NextRequest, NextResponse } from 'next/server';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { computeAllMetrics } from '@/lib/metrics';
import { createLinksForAll } from '@/lib/crossref';
import { enrichAll } from '@/lib/sync/enrich';
import { generateAllRecaps } from '@/lib/sync/recap';
import { getLibsqlDb } from '@/lib/db/libsql';
import {
  buildWorkspaceItemFilter,
  getActiveWorkspaceId,
  getRequestWorkspaceId,
} from '@/lib/active-workspace';

export async function POST(req: NextRequest) {
  try {
    await ensureSchemaAsync();

    const workspaceId = await getRequestWorkspaceId(req.nextUrl.searchParams);

    // Enrich un-enriched items (summary, type, topics, entities, goals)
    const enrichResult = await enrichAll({ workspaceId, concurrency: 5 });

    // Cross-reference + metrics
    await createLinksForAll({workspaceId});
    await computeAllMetrics(workspaceId);

    // Project recaps
    await generateAllRecaps();

    const db = getLibsqlDb();
    const filter = await buildWorkspaceItemFilter(workspaceId, 'wi');
    const totalItemsRow = await db
      .prepare(`SELECT COUNT(*) as c FROM work_items wi WHERE ${filter.sql}`)
      .get<{ c: number }>(...filter.params);
    const totalItems = totalItemsRow?.c ?? 0;
    const totalLinksRow = await db.prepare('SELECT COUNT(*) as c FROM links l JOIN work_items w ON w.id=l.source_item_id WHERE w.workspace_id=?').get<{ c: number }>(workspaceId);
    const totalLinks = totalLinksRow?.c ?? 0;

    const counts = await db.prepare('SELECT source, COUNT(*) AS n FROM work_items WHERE workspace_id=? GROUP BY source')
      .all<{source:string; n:number}>(workspaceId);
    const breakdown = Object.fromEntries(counts.map(row => [row.source, row.n]));

    // Goals classification summary — counts scoped to this workspace.
    const goalStats = await db
      .prepare(
        `SELECT g.name, COUNT(wi.id) as item_count
         FROM goals g
         LEFT JOIN item_tags it ON it.tag_id = g.id
         LEFT JOIN work_items wi ON wi.id = it.item_id AND ${filter.sql}
         WHERE g.workspace_id = ? AND g.status = 'active'
         GROUP BY g.id
         ORDER BY g.sort_order`,
      )
      .all<{ name: string; item_count: number }>(...filter.params, workspaceId);

    return NextResponse.json({
      ok: true,
      message: 'Sync complete',
      totalItems,
      totalLinks,
      enriched: enrichResult.enriched,
      enrichFailed: enrichResult.failed,
      breakdown,
      goalStats,
    });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function GET() {
  try {
    await ensureSchemaAsync();
    const db = getLibsqlDb();
    const workspaceId = await getActiveWorkspaceId();

    const rows = await db.prepare(`
      SELECT c.source, c.lastSync, COUNT(w.id) AS n FROM (
        SELECT source, MAX(last_sync_completed_at) AS lastSync FROM workspace_connector_configs
        WHERE workspace_id=? GROUP BY source
      ) c LEFT JOIN work_items w ON w.source=c.source AND w.workspace_id=? GROUP BY c.source
    `).all<{source:string; lastSync:string|null; n:number}>(workspaceId,workspaceId);
    const status = Object.fromEntries(rows.map(r => [r.source,{count:r.n,lastSync:r.lastSync}]));
    const totalItemsRow = await db.prepare('SELECT COUNT(*) c FROM work_items WHERE workspace_id=?').get<{c:number}>(workspaceId);
    const totalVersionsRow = await db.prepare('SELECT COUNT(*) c FROM work_item_versions v JOIN work_items w ON w.id=v.item_id WHERE w.workspace_id=?').get<{c:number}>(workspaceId);
    const totalLinksRow = await db.prepare('SELECT COUNT(*) c FROM links l JOIN work_items w ON w.id=l.source_item_id WHERE w.workspace_id=?').get<{c:number}>(workspaceId);

    return NextResponse.json({
      totalItems: totalItemsRow?.c ?? 0,
      totalVersions: totalVersionsRow?.c ?? 0,
      totalLinks: totalLinksRow?.c ?? 0,
      sources: status,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
