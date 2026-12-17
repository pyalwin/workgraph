import { inngest } from '../client';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { chunkAllPending } from '@/lib/chunking';
import { embedAllPending } from '@/lib/embeddings/embed';

export const chunkEmbedRun = inngest.createFunction(
  {
    id: 'chunk-embed-run',
    name: 'Embeddings · chunk & embed pending items',
    triggers: [
      { event: 'workgraph/chunk-embed.run' },
    ],
    // Single-flight — concurrent runs would chunk the same items and
    // duplicate embedding API calls.
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ event, step }) => {
    const workspaceId = event.data.workspaceId;
    if (typeof workspaceId !== 'string' || !workspaceId) return;
    await ensureSchemaAsync();

    const chunked = await step.run('chunk-pending', () =>
      chunkAllPending({ workspaceId, force: false, limit: 500 }),
    );

    // No chunks pending and no chunks waiting on embeddings — early exit
    // saves an embedding-API round-trip that would have returned 0 work.
    const embedded = await step.run('embed-pending', async () => {
      // embedAllPending already filters to chunks lacking embedding meta.
      // Cap concurrency conservatively so we don't fan out hundreds of
      // simultaneous embedding requests on a back-filled DB.
      return embedAllPending({ workspaceId, concurrency: 4, limit: 100 });
    });

    if (chunked.items === 500 || (embedded.embedded === 100 && embedded.failed === 0)) {
      await step.sendEvent('continue-full-batch', {name: 'workgraph/chunk-embed.run', data: {workspaceId}});
    }
    return {
      chunked_items: chunked.items,
      chunked_chunks: chunked.chunks,
      embedded_chunks: embedded.embedded,
      failed_chunks: embedded.failed,
      embedding_errors: embedded.errors.slice(0, 10),
    };
  },
);
