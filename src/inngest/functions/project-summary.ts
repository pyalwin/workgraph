// Regeneration follows a project change or an explicit refresh.
import { generateAndStore } from '@/lib/project-summary';
import { projectAvailable } from '@/lib/project-crud';
import { inngest } from '../client';

export const projectSummaryRegen = inngest.createFunction(
  {
    id: 'project-summary-regen',
    name: 'Project · regenerate AI summary',
    triggers: [{ event: 'workgraph/project-summary.regen' }],
    // Serialize refreshes within a single workspace project.
    concurrency: { key: 'event.data.workspaceId + "::" + event.data.projectKey', limit: 1 },
    retries: 2,
  },
  async ({ event, step }) => {
    const { workspaceId, projectKey, projectName } = event.data as {
      workspaceId: string; projectKey: string; projectName?: string;
    };
    if (!workspaceId || !projectKey) return { skipped: 'missing owner or project' };
    const active = await step.run('verify-project', () => projectAvailable(workspaceId, projectKey));
    if (!active) return { skipped: 'project unavailable' };
    const summary = await step.run('generate-and-store', () =>
      generateAndStore(workspaceId, projectKey, projectName ?? projectKey),
    );

    return { projectKey, length: summary.length };
  },
);
