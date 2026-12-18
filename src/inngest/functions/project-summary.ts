// Regeneration follows a project change or an explicit refresh.
import { generateAndStore } from '@/lib/project-summary';
import { inngest } from '../client';

export const projectSummaryRegen = inngest.createFunction(
  {
    id: 'project-summary-regen',
    name: 'Project · regenerate AI summary',
    triggers: [{ event: 'workgraph/project-summary.regen' }],
    // One regen per project at a time — concurrent triggers collapse.
    concurrency: { key: 'event.data.projectKey', limit: 1 },
    retries: 2,
  },
  async ({ event, step }) => {
    const data = event.data as { projectKey: string; projectName: string };
    const projectKey = data.projectKey;
    const projectName = data.projectName ?? projectKey;

    const summary = await step.run('generate-and-store', () =>
      generateAndStore(projectKey, projectName),
    );

    return { projectKey, length: summary.length };
  },
);
