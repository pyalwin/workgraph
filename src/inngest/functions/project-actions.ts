/**
 * Project-level action items refresh.
 *
 * Triggered by `workgraph/project.action-items.refresh` which the JIRA
 * sync pipeline fans out (one event per distinct project_key seen in
 * the workspace) after enrichment finishes.
 *
 * Serialize generation within a single workspace project.
 */
import { generateProjectActionItems } from '@/lib/sync/project-actions';
import { projectAvailable } from '@/lib/project-crud';
import { inngest } from '../client';

export const projectActionsRefresh = inngest.createFunction(
  {
    id: 'project-actions-refresh',
    name: 'Project · refresh AI action items',
    triggers: [{ event: 'workgraph/project.action-items.refresh' }],
    concurrency: { key: 'event.data.workspaceId + "::" + event.data.projectKey', limit: 1 },
    retries: 1,
  },
  async ({ event, step }) => {
    const { workspaceId, projectKey } = event.data as {
      workspaceId: string; projectKey: string;
    };
    if (!workspaceId || !projectKey) return { skipped: 'missing owner or project' };
    const active = await step.run('verify-project', () => projectAvailable(workspaceId, projectKey));
    if (!active) return { skipped: 'project unavailable' };
    const result = await step.run('generate-and-persist', () =>
      generateProjectActionItems(workspaceId, projectKey),
    );
    return result;
  },
);
