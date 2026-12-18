import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { anomalyStore } from '@/lib/db/stores';
import { emitWorkspaceEvent } from '@/lib/events/publish';
import { inngest } from '../client';

export const anomalyScan = inngest.createFunction(
  {
    id: 'anomaly-scan',
    name: 'Anomaly · scan changed workspace',
    triggers: [{ event: 'workgraph/anomalies.scan' }],
    debounce: { key: 'event.data.workspaceId', period: '10s', timeout: '1m' },
    concurrency: { key: 'event.data.workspaceId', limit: 1 },
    retries: 1,
  },
  async ({ event, step }) => {
    const workspaceId = event.data.workspaceId;
    if (typeof workspaceId !== 'string' || !workspaceId) return { skipped: 'missing workspace' };
    const changed = await step.run('scan-workspace', async () => {
      await ensureSchemaAsync();
      return anomalyStore.scan(workspaceId);
    });
    if (changed) await step.run('notify', () => emitWorkspaceEvent(workspaceId, 'sync.changed'));
    return { workspaceId, changed };
  },
);
