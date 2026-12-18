import { inngest } from '@/inngest/client';
import { legacyMailOwner } from '@/lib/briefing/legacy';
import { enrichAllGmailItems } from '@/lib/enrichment/gmail';

export const gmailEnrichOrchestrator = inngest.createFunction({
  id: 'gmail-enrich-orchestrator',
  triggers: [{ event: 'gmail/enrich.requested' }],
  concurrency: { key: 'event.data.workspace_id', limit: 1 },
  retries: 0,
}, async ({ event, step }) => {
  const { workspace_id, force, limit } = event.data;
  if (!await legacyMailOwner(workspace_id)) return;
  const result = await step.run('classify', () => enrichAllGmailItems(workspace_id, {
    force: force === true, limit: Math.min(20, Math.max(1, Number(limit) || 10)), concurrency: 1,
  }));
  if (result.enriched) await step.sendEvent('rebuild', {
    name: 'gmail/enrich.wave-complete', data: { workspace_id },
  });
  return result;
});

export const gmailEnrichWaveComplete = inngest.createFunction(
  {
    id: 'gmail-enrich-wave-complete',
    name: 'Gmail · rebuild graph after enrich wave',
    triggers: [{ event: 'gmail/enrich.wave-complete' }],
    concurrency: { key: 'event.data.workspace_id', limit: 1 },
  },
  async ({ event, step }: { event: { data: { workspace_id: string } }; step: any }) => {
    if (!await legacyMailOwner(event.data.workspace_id)) return;
    const crossref = await step.run('crossref', async () => {
      const { createLinksForAll } = await import('@/lib/crossref');
      return createLinksForAll({workspaceId: event.data.workspace_id});
    });

    const pipeline = await step.run('pipeline-graph', async () => {
      const { rebuildPipelineMatchesAndGraph } = await import('@/lib/pipelines/graph-sync');
      return rebuildPipelineMatchesAndGraph(event.data.workspace_id);
    });

    return { crossref, pipeline };
  },
);
