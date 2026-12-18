import {inngest} from '../client';
import {manualSyncStore} from '@/lib/db/stores';
import {ensureSchemaAsync} from '@/lib/db/init-schema-async';
import {emitWorkspaceEvent} from '@/lib/events/publish';
import {finishManualSync,processManualItem,type ManualRun} from '@/lib/sync/manual';

export const manualSync = inngest.createFunction({
  id:'manual-workspace-sync',
  triggers:[{event:'workgraph/manual-sync.requested'}],
  concurrency:{key:'event.data.workspaceId',limit:1},
  retries:0,
},async ({event,step})=>{
  const run=event.data as ManualRun;
  if (!run.workspaceId || !run.runId) return;
  const size=await step.run('check-run',async()=>{
    await ensureSchemaAsync();
    return (await manualSyncStore.pending(run.workspaceId,run.runId)).length;
  });
  if (!size) return;
  let enriched=0,failed=0;
  for(let index=0;index<size;index++){
    const outcome=await step.run('classify-'+index,()=>processManualItem(run,index));
    if (outcome==='enriched') enriched++;
    if (outcome==='failed') failed++;
  }
  await step.run('complete',async()=>{
    try {
      await finishManualSync(run,enriched,failed);
    } catch {
      await manualSyncStore.finish(run.workspaceId,run.runId,'failed',enriched,failed);
    }
    await emitWorkspaceEvent(run.workspaceId,'sync.changed');
  });
  return {enriched,failed};
});
