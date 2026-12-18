/**
 * project-backlog.refresh — listens for `workgraph/project.backlog.refresh`,
 * queues one `almanac.backlog` agent job per github repo bound to the project.
 *
 * The agent then runs Claude over each repo and POSTs items to
 * `/api/projects/<key>/backlog/ingest` (idempotent on stable id).
 *
 * Skips silently when:
 *   - the project has no github bindings (nothing to scan)
 *   - the project has no workspace_id we can resolve
 */

import { v5 as uuid } from 'uuid';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { backlogStore } from '@/lib/db/stores';
import { listProjectConnectors } from '@/lib/project-connectors';
import { projectAvailable } from '@/lib/project-crud';
import { inngest } from '../client';

export const projectBacklogRefresh = inngest.createFunction(
  {
    id: 'project-backlog-refresh',
    name: 'Project · backlog refresh',
    triggers: [{ event: 'workgraph/project.backlog.refresh' }],
    debounce: { key: 'event.data.workspaceId + "::" + event.data.projectKey', period: '10s', timeout: '1m' },
    retries: 2,
    concurrency: { key: 'event.data.workspaceId + "::" + event.data.projectKey', limit: 1 },
  },
  async ({ event, step, runId }) => {
    const { workspaceId, projectKey } = event.data as {
      workspaceId: string;
      projectKey: string;
    };
    if (!workspaceId || !projectKey) return { skipped: 'missing owner or project' };
    const active = await step.run('verify-project', () => projectAvailable(workspaceId, projectKey));
    if (!active) return { skipped: 'project unavailable' };
    const githubBindings = await step.run('list-github-bindings', async () => {
      const all = await listProjectConnectors(workspaceId, projectKey);
      return all.filter((c) => c.kind === 'github');
    });

    if (githubBindings.length === 0) {
      return { skipped: 'no-github-bindings', projectKey };
    }

    const queued = await step.run('queue-jobs', async () => {
      await ensureSchemaAsync();
      const jobs = githubBindings.map((binding) => {
        const repoKey = binding.ref;
        const ref = (binding.config?.['defaultBranch'] as string | undefined) ?? 'main';
        const id = uuid(JSON.stringify([workspaceId, projectKey, repoKey, event.id ?? runId]), uuid.URL);
        return { id, repoKey, ref };
      });
      return backlogStore.queue(workspaceId, projectKey, jobs);
    });

    return { projectKey, repos: githubBindings.length, jobIds: queued };
  },
);
