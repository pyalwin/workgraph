import { NextRequest, NextResponse } from 'next/server';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { searchItems } from '@/lib/embeddings/search-items';
import { searchChunks } from '@/lib/embeddings/embed';
import {
  getRequestWorkspaceId,
} from '@/lib/active-workspace';

export const dynamic = 'force-dynamic';

interface SearchResult {
  id: string;
  title: string;
  source: string;
  item_type: string;
  trace_role: string | null;
  substance: string | null;
  url: string | null;
  created_at: string;
  match_excerpt: string;
  match_chunk_type: string;
  distance: number;
  workstream_ids: string[];
}

export async function GET(req: NextRequest) {
  await ensureSchemaAsync();
  const { searchParams } = new URL(req.url);
  const q = searchParams.get('q')?.trim();
  const k = Math.min(Math.max(parseInt(searchParams.get('k') || '30', 10) || 30, 1), 100);

  if (!q || q.length < 2) {
    return NextResponse.json({ results: [], query: q || '' });
  }

  try {
    const workspaceId = await getRequestWorkspaceId(searchParams);
    const hits = await searchChunks(q, k, { workspaceId });

    const rows = await searchItems(workspaceId, hits, true);
    const results: SearchResult[] = rows.map(({item,hit,workstreamIds}) => ({
      id: item.id, title: item.title, source: item.source, item_type: item.item_type,
      trace_role: item.trace_role, substance: item.substance, url: item.url, created_at: item.created_at,
      match_excerpt: hit.chunk_text.length > 320 ? hit.chunk_text.slice(0, 320) + '…' : hit.chunk_text,
      match_chunk_type: hit.chunk_type,
      distance: hit.distance,
      workstream_ids: workstreamIds,
    }));
    return NextResponse.json({
      query: q,
      total_chunks: hits.length,
      total_items: results.length,
      results,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
