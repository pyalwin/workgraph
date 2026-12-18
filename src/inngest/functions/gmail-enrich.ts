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
    force: force === true, limit: Math.min(20, Math.max(1, Math.floor(Number(limit)) || 10)), concurrency: 1,
  }));
  if (result.enriched) await step.sendEvent('refresh-graph', {
    name: 'gmail/enrich.wave-complete', data: { workspace_id, item_ids: result.itemIds },
  });
  return result;
});

export const gmailEnrichWaveComplete = inngest.createFunction(
  {
    id: 'gmail-enrich-wave-complete',
    name: 'Gmail · refresh classified items',
    triggers: [{ event: 'gmail/enrich.wave-complete' }],
    concurrency: { key: 'event.data.workspace_id', limit: 1 },
  },
  async ({ event, step }) => {
    const {workspace_id, item_ids} = event.data;
    if (!await legacyMailOwner(workspace_id)) return;
    return step.run('refresh-items', async () => {
      const {refreshGmailGraph} = await import('@/lib/enrichment/gmail-graph');
      return refreshGmailGraph(workspace_id,item_ids);
    });
  },
);
