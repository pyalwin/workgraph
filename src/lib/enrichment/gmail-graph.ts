import {createLinksForItem} from '../crossref';
import {mailStore} from '../db/stores';
import {persistPipelineLinksForItems} from '../pipelines/persist';

// A completion event is a bounded delta, never a request for a full rebuild.
export async function refreshGmailGraph(workspaceId: string, ids: unknown) {
  if (!Array.isArray(ids) || ids.length > 20 || !ids.length ||
      ids.some(id => typeof id !== 'string' || !id)) return {items:0,links:0};
  const rows = await mailStore.classified(workspaceId,ids);
  let links = 0;
  for (const row of rows) links += await createLinksForItem(row.id,workspaceId);
  const items = rows.map(row => {
    let metadata: Record<string,unknown> | null = null;
    try { if (row.metadata) metadata = JSON.parse(row.metadata); } catch { /* legacy metadata */ }
    return {...row,metadata};
  });
  await persistPipelineLinksForItems(workspaceId,items,'classified');
  return {items:rows.length,links};
}
