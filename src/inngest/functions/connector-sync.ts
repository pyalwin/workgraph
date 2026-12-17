import { runConnectorSync } from '@/lib/connectors/sync-runner';
import { inngest } from '../client';

export const connectorSyncWorkspace = inngest.createFunction(
  {
    id: 'connector-sync-workspace',
    name: 'Connector · sync for one workspace+slot',
    triggers: [{ event: 'workgraph/connector.sync.workspace' }],
    concurrency: { key: 'event.data.workspaceId + "::" + event.data.slot', limit: 1 },
  },
  async ({ event, step }) => {
    const data = event.data as {
      workspaceId: string;
      slot: string;
      source: string;
      since?: string | null;
    };

    const result = await step.run('run-sync', async () => {
      const r = await runConnectorSync(data.workspaceId, data.slot, data.source, {
        since: data.since ?? null,
      });
      return {
        ok: r.ok,
        itemsSynced: r.itemsSynced,
        itemsUpdated: r.itemsUpdated,
        itemsSkipped: r.itemsSkipped,
        errors: r.errors,
      };
    });

    if (result.itemsSynced > 0 || result.itemsUpdated > 0) {
      await step.sendEvent('fan-out-chunk-embed', {
        name: 'workgraph/chunk-embed.run',
        data: { from: 'connector-sync', workspaceId: data.workspaceId, slot: data.slot },
      });
    }

    return { ...data, sync: result };
  },
);
