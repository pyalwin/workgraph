import {randomUUID} from 'node:crypto';
import {manualSyncStore} from '../db/stores';
import {createLinksForItem} from '../crossref';
import {computeAllMetrics} from '../metrics';
import {enrichPendingItem} from './enrich';

export type ManualRun = {workspaceId:string;runId:string};

export async function requestManualSync(workspaceId:string,send:(run:ManualRun)=>Promise<unknown>) {
  const runId=randomUUID();
  const result=await manualSyncStore.claim(workspaceId,runId);
  if (result!=='claimed') return result;
  try {
    await send({workspaceId,runId});
    return result;
  } catch {
    await manualSyncStore.finish(workspaceId,runId,'failed',0,0);
    throw new Error('Unable to enqueue sync');
  }
}

// The durable step result contains counts only. Keep model inputs inside the worker.
export async function processManualItem({workspaceId,runId}:ManualRun,index:number,
  classify=enrichPendingItem, link=createLinksForItem) {
  const ids=await manualSyncStore.pending(workspaceId,runId);
  const id=ids[index];
  if (!id) return 'skipped';
  try {
    const result=await classify(workspaceId,id);
    if (result!=='enriched') return result;
    await link(id,workspaceId);
    return 'enriched';
  } catch {
    return 'failed';
  }
}

export async function finishManualSync({workspaceId,runId}:ManualRun,enriched:number,failed:number,
  metrics=computeAllMetrics) {
  if (!(await manualSyncStore.pending(workspaceId,runId)).length) return false;
  if (enriched) await metrics(workspaceId);
  return manualSyncStore.finish(workspaceId,runId,'complete',enriched,failed);
}
