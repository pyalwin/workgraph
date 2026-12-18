import { channel, staticSchema } from 'inngest/realtime';
import { inngest } from '../../inngest/client';

export type WorkspaceEventKind = 'connector.changed' | 'agent.status' | 'almanac.doc.changed'
  | 'chat.thread.changed' | 'job.changed' | 'briefing.changed' | 'backlog.changed' | 'sync.changed';

export const workspaceChannel = channel({
  name: (id: string) => 'workgraph:' + id,
  topics: { change: { schema: staticSchema<{kind: WorkspaceEventKind; id?: string}>() } },
});

// Send only invalidations. Clients read the current state through authenticated routes.
export async function emitWorkspaceEvent(workspaceId: string, kind: WorkspaceEventKind, payload?: unknown) {
  if (!process.env.INNGEST_SIGNING_KEY && process.env.NODE_ENV !== 'development') return;
  try {
    const id = typeof payload === 'string' ? payload : undefined;
    await inngest.realtime.publish(workspaceChannel(workspaceId).change, { kind, id });
  } catch {
    console.warn('Workspace notification failed', kind);
  }
}
