import { withAuth } from '@workos-inc/authkit-nextjs';
import { ownedWorkspaceId } from '@/lib/active-workspace';
import { NextRequest, NextResponse } from 'next/server';
import { getLibsqlDb } from '@/lib/db/libsql';
import { legacyMailOwner } from '@/lib/briefing/legacy';

async function allowedWorkspace() {
  const { user } = await withAuth();
  const id = user && await ownedWorkspaceId(user.id);
  return id && await legacyMailOwner(id) ? id : null;
}

export async function GET() {
  if (!await allowedWorkspace()) return NextResponse.json({ error: 'Use the dashboard briefing' }, { status: 403 });
  const db = getLibsqlDb();
  const [
    totalGmailRow,
    enrichedRow,
    chunkedRow,
    embeddedRow,
    entityRow,
    topicRow,
    categoryRow,
    summaryRow,
    linksRow,
  ] = await Promise.all([
    db.prepare(`SELECT COUNT(*) c FROM work_items WHERE source='gmail'`).get<{ c: number }>(),
    db.prepare(`SELECT COUNT(*) c FROM work_items WHERE source='gmail' AND enriched_at IS NOT NULL`).get<{ c: number }>(),
    db.prepare(`SELECT COUNT(DISTINCT wi.id) c FROM work_items wi JOIN item_chunks ic ON ic.item_id=wi.id WHERE wi.source='gmail'`).get<{ c: number }>(),
    db.prepare(`SELECT COUNT(DISTINCT wi.id) c FROM work_items wi JOIN item_chunks ic ON ic.item_id=wi.id JOIN chunk_embeddings_meta ce ON ce.chunk_id=ic.id WHERE wi.source='gmail'`).get<{ c: number }>(),
    db.prepare(`SELECT COUNT(*) c FROM entity_mentions em JOIN work_items wi ON wi.id=em.item_id WHERE wi.source='gmail'`).get<{ c: number }>(),
    db.prepare(`SELECT COUNT(*) c FROM tags WHERE category='topic'`).get<{ c: number }>(),
    db.prepare(`SELECT COUNT(*) c FROM tags WHERE category='gmail_category'`).get<{ c: number }>(),
    db.prepare(`SELECT COUNT(*) c FROM work_items WHERE source='gmail' AND summary IS NOT NULL AND summary != ''`).get<{ c: number }>(),
    db.prepare(`SELECT COUNT(*) c FROM links l JOIN work_items a ON a.id=l.source_item_id JOIN work_items b ON b.id=l.target_item_id WHERE a.source='gmail' OR b.source='gmail'`).get<{ c: number }>(),
  ]);
  return NextResponse.json({
    totalGmail: totalGmailRow?.c ?? 0,
    enriched: enrichedRow?.c ?? 0,
    chunked: chunkedRow?.c ?? 0,
    embedded: embeddedRow?.c ?? 0,
    entityMentions: entityRow?.c ?? 0,
    topicTags: topicRow?.c ?? 0,
    gmailCategoryTags: categoryRow?.c ?? 0,
    withSummary: summaryRow?.c ?? 0,
    gmailLinks: linksRow?.c ?? 0,
  });
}

export async function POST(req: NextRequest) {
  const workspace = await allowedWorkspace();
  if (!workspace) return NextResponse.json({ error: 'Use the dashboard briefing' }, { status: 403 });
  const params = req.nextUrl.searchParams;
  const force = params.get('force') === 'true';
  const limit = Math.min(20, Math.max(1, Math.floor(Number(params.get('limit')) || 10)));
  const { inngest } = await import('@/inngest/client');
  await inngest.send({
    name: 'gmail/enrich.requested',
    data: { workspace_id: workspace, force, limit },
  });
  return NextResponse.json({ ok: true, workspace });
}
