import {getLibsqlDb} from '../db/libsql';
import type {ChunkSearchHit} from './embed';

interface Item {
  id: string;
  title: string;
  source: string;
  source_id: string;
  status: string | null;
  item_type: string;
  trace_role: string | null;
  substance: string | null;
  url: string | null;
  created_at: string;
  streams: string;
}

// Fetch metadata once for the best chunk per item. Recheck ownership even
// when an upstream search has already restricted candidates to the workspace.
export async function searchItems(workspace: string, hits: ChunkSearchHit[], includeStreams = false) {
  const best = new Map<string,ChunkSearchHit>();
  for (const hit of hits) {
    const prior = best.get(hit.item_id);
    if (!prior || hit.distance < prior.distance) best.set(hit.item_id, hit);
  }
  if (!best.size) return [];
  const streams = includeStreams
    ? '(SELECT json_group_array(workstream_id) FROM workstream_items WHERE item_id=wi.id)'
    : "'[]'";
  const rows = await getLibsqlDb().prepare(
    `SELECT wi.id,wi.title,wi.source,wi.source_id,wi.status,wi.item_type,wi.trace_role,
       wi.substance,wi.url,wi.created_at,${streams} AS streams
     FROM work_items wi WHERE wi.id IN (SELECT value FROM json_each(?)) AND wi.workspace_id=?`,
  ).all<Item>(JSON.stringify([...best.keys()]), workspace);
  return rows.map(({streams, ...item}) => ({
    item, hit: best.get(item.id)!, workstreamIds: JSON.parse(streams) as string[],
  })).sort((a,b)=>a.hit.distance-b.hit.distance);
}
