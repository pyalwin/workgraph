import { checkWorkspaceAccess } from '@/lib/workspace-access';
import { NextResponse } from 'next/server';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { createLinksForAll } from '@/lib/crossref';
import { getLibsqlDb } from '@/lib/db/libsql';

export const dynamic = 'force-dynamic';

/**
 * POST /api/workspaces/:id/crossref?mode=incremental|full
 *
 *  - incremental (default): re-runs createLinksForItem on items synced in the
 *    last 7 days, plus any item without a single existing link. Cheap, useful
 *    after enabling a new adapter or running a backfill.
 *  - full: nukes 'soft' links (mentions/references/discusses/executes) and
 *    re-runs createLinksForAll over the entire DB. Several minutes for large
 *    workspaces. Structural links (in_repo / in_project / child_of) survive.
 *
 * Returns counts so the UI can show progress.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await ensureSchemaAsync();
    const { id: workspaceId } = await params;
    const denied = await checkWorkspaceAccess(workspaceId);
    if (denied) return denied;
    const url = new URL(req.url);
    const mode = url.searchParams.get('mode') === 'full' ? 'full' : 'incremental';
    const db = getLibsqlDb();

    if (mode === 'full') {
      // Soft links only — preserve adapter-emitted structural edges.
      // Use a join because item_links_chunks references links via FK.
      await db
        .prepare(
          `DELETE FROM item_links_chunks WHERE link_id IN (
             SELECT id FROM links WHERE source_item_id IN (SELECT id FROM work_items WHERE workspace_id=?) AND link_type IN ('mentions','references','discusses','executes','related_code')
           )`,
        )
        .run(workspaceId);
      const r = await db
        .prepare(
          "DELETE FROM links WHERE source_item_id IN (SELECT id FROM work_items WHERE workspace_id=?) AND link_type IN ('mentions','references','discusses','executes','related_code')",
        )
        .run(workspaceId);
      console.error(`[crossref full] cleared ${r.changes} soft links`);

      const result = await createLinksForAll({ workspaceId });
      return NextResponse.json({ ok: true, mode, ...result });
    }

    // Incremental mode — process items synced recently.
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const candidates = await db
      .prepare(
        'SELECT id FROM work_items WHERE workspace_id=? AND (synced_at >= ? OR enriched_at IS NULL) ORDER BY synced_at DESC LIMIT 1000',
      )
      .all<{ id: string }>(workspaceId, cutoff);

    const { createLinksForItem } = await import('@/lib/crossref');
    let totalLinks = 0;
    for (const r of candidates) totalLinks += await createLinksForItem(r.id);

    return NextResponse.json({ ok: true, mode, items: candidates.length, links: totalLinks });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
