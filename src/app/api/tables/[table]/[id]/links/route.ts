import {customStore} from '@/lib/db/stores';
import { randomUUID } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';
import { getCustomRow, resolveWorkspaceForTable } from '@/lib/custom-tables';
import { syncPipelineRowToGraph, type PipelineTable } from '@/lib/pipelines/graph-sync';

const PIPELINE_TABLE_IDS = new Set(['deals', 'investors', 'people']);

export const dynamic = 'force-dynamic';

interface LinkBody {
  source?: unknown;
  source_id?: unknown;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ table: string; id: string }> },
) {
  await ensureSchemaAsync();
  const { table: tableId, id: rowId } = await params;
  const resolved = await resolveWorkspaceForTable(tableId);
  if (!resolved) {
    return NextResponse.json({ error: 'unknown_table' }, { status: 404 });
  }
  const row = await getCustomRow(resolved.table, rowId);
  if (!row) return NextResponse.json({ error: 'not_found' }, { status: 404 });

  let body: LinkBody;
  try {
    body = (await req.json()) as LinkBody;
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const source = typeof body.source === 'string' ? body.source.trim() : '';
  const sourceId = typeof body.source_id === 'string' ? body.source_id.trim() : '';
  if (!source || !sourceId) {
    return NextResponse.json({ error: 'source_and_source_id_required' }, { status: 400 });
  }

  const db = getLibsqlDb();
  const item = await db.prepare('SELECT id FROM work_items WHERE workspace_id=? AND source=? AND source_id=?')
    .get(resolved.workspace.id,source,sourceId);
  if (!item) return NextResponse.json({error:'not_found'},{status:404});
  await db
    .prepare(
      `INSERT OR IGNORE INTO scoped_pipeline_links
        (id, workspace_id, pipeline_table, pipeline_row_id, item_source, item_source_id, match_reason, confidence)
       VALUES (?, ?, ?, ?, ?, ?, 'manual', 1.0)`,
    )
    .run(randomUUID(), resolved.workspace.id, tableId, rowId, source, sourceId);

  await customStore.reconcile(resolved.workspace.id,tableId,rowId);
  if (PIPELINE_TABLE_IDS.has(tableId)) {
    await syncPipelineRowToGraph(tableId as PipelineTable, rowId,{workspaceId:resolved.workspace.id,backfillMatches:false});
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ table: string; id: string }> },
) {
  await ensureSchemaAsync();
  const { table: tableId, id: rowId } = await params;
  const resolved = await resolveWorkspaceForTable(tableId);
  if (!resolved) {
    return NextResponse.json({ error: 'unknown_table' }, { status: 404 });
  }

  // DELETE accepts both query params and a JSON body.
  const url = new URL(req.url);
  let source = url.searchParams.get('source') ?? '';
  let sourceId = url.searchParams.get('source_id') ?? '';
  if (!source || !sourceId) {
    try {
      const body = (await req.json()) as LinkBody;
      if (typeof body.source === 'string') source = body.source;
      if (typeof body.source_id === 'string') sourceId = body.source_id;
    } catch {
      // no body — fall through to validation
    }
  }
  source = source.trim();
  sourceId = sourceId.trim();
  if (!source || !sourceId) {
    return NextResponse.json({ error: 'source_and_source_id_required' }, { status: 400 });
  }

  const db = getLibsqlDb();
  const result = await db
    .prepare(
      `DELETE FROM scoped_pipeline_links
        WHERE workspace_id=? AND pipeline_table = ?
          AND pipeline_row_id = ?
          AND item_source = ?
          AND item_source_id = ?
          AND match_reason = 'manual'`,
    )
    .run(resolved.workspace.id, tableId, rowId, source, sourceId);

  await customStore.reconcile(resolved.workspace.id,tableId,rowId);
  if (PIPELINE_TABLE_IDS.has(tableId)) {
    await syncPipelineRowToGraph(tableId as PipelineTable, rowId,{workspaceId:resolved.workspace.id,backfillMatches:false});
  }
  return NextResponse.json({ ok: true, removed: result.changes });
}
