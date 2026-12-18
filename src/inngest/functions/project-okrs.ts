/**
 * Project OKRs refresh — durable AI generation via Inngest.
 *
 * Triggered by `workgraph/project.okrs.refresh`. Requires the project
 * README to exist; the JIRA pipeline therefore fans this out only AFTER
 * project-readme has had a chance to write one.
 */
import { generateProjectOKRs } from '@/lib/sync/project-okrs';
import { projectAvailable } from '@/lib/project-crud';
import { inngest } from '../client';

export const projectOkrsRefresh = inngest.createFunction(
  {
    id: 'project-okrs-refresh',
    name: 'Project · regenerate OKRs',
    triggers: [{ event: 'workgraph/project.okrs.refresh' }],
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
      generateProjectOKRs(workspaceId, projectKey),
    );
    return result;
  },
);
