import { inngest } from '../../inngest/client';

export async function queueIndex(workspaceId: string) {
  try {
    await inngest.send({name: 'workgraph/chunk-embed.run', data: {workspaceId}});
  } catch {
    // The item is committed. A later change or explicit replay can index it.
    console.warn('Failed to enqueue workspace indexing');
  }
}
