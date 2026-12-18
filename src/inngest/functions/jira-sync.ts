import { projectStore } from '@/lib/db/stores';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';
import { runConnectorSync } from '@/lib/connectors/sync-runner';
import { reapStaleSyncs } from '@/lib/connectors/config-store';
import { JIRA_ENRICH_LIMIT } from '@/lib/sync/types';
import { enrichJiraGroup } from '@/lib/sync/enrich-rich';
import { inngest } from '../client';

interface ConnectorConfigRow {
  workspaceId: string;
  slot: string;
  source: string;
}

async function listEnabledConnectors(): Promise<ConnectorConfigRow[]> {
  await ensureSchemaAsync();
  const db = getLibsqlDb();
  return await db
    .prepare(
      `SELECT workspace_id AS workspaceId, slot, source
       FROM workspace_connector_configs
       WHERE status != 'skipped'`,
    )
    .all<ConnectorConfigRow>();
}

// ─── connector.sync.tick — on demand, all connectors ───────────────────

export const jiraSyncTick = inngest.createFunction(
  {
    id: 'connector-sync-tick',
    name: 'Connectors · explicit sync request',
    triggers: [{ event: 'workgraph/jira.sync.tick' }, { event: 'workgraph/connector.sync.tick' }],
  },
  async ({ step }) => {
    const reaped = await step.run('reap-stale-syncs', () => reapStaleSyncs());

    const configs = await step.run('list-enabled-connectors', () => listEnabledConnectors());

    if (configs.length === 0) {
      return { fanOut: 0, reaped };
    }

    const events: Array<{ name: string; data: any }> = [];
    for (const c of configs) {
      if (c.source === 'jira') {
        events.push({
          name: 'workgraph/jira.sync.workspace',
          data: { workspaceId: c.workspaceId, slot: c.slot, source: c.source, since: null },
        });
      } else {
        events.push({
          name: 'workgraph/connector.sync.workspace',
          data: { workspaceId: c.workspaceId, slot: c.slot, source: c.source, since: null },
        });
      }
      if (c.source === 'github') {
        events.push({
          name: 'workgraph/github.trails.refresh',
          data: { workspaceId: c.workspaceId, slot: c.slot, since: null },
        });
      }
    }

    await step.sendEvent('fan-out-per-workspace', events);

    return { fanOut: events.length, reaped };
  },
);

// ─── jira.sync.workspace — per-workspace pipeline ─────────────────────────

export const jiraSyncWorkspace = inngest.createFunction(
  {
    id: 'jira-sync-workspace',
    name: 'JIRA · sync + enrich for one workspace',
    triggers: [{ event: 'workgraph/jira.sync.workspace' }],
    concurrency: { key: 'event.data.workspaceId + "::" + event.data.slot', limit: 1 },
  },
  async ({ event, step }) => {
    const data = event.data as {
      workspaceId: string;
      slot: string;
      since?: string | null;
    };
    const workspaceId = data.workspaceId;
    const slot = data.slot;
    const since = data.since ?? null;

    if (!workspaceId || !slot) return { skipped: 'missing workspace or slot' };
    const syncResult = await step.run('run-sync', async () => {
      const result = await runConnectorSync(workspaceId, slot, 'jira', { since });
      return {
        ok: result.ok,
        itemsSynced: result.itemsSynced,
        itemsUpdated: result.itemsUpdated,
        itemsSkipped: result.itemsSkipped,
        changedJiraRefs: result.changedJiraRefs ?? [],
        changedJiraIds: result.changedJiraIds ?? [],
        errors: result.errors,
      };
    });

    if (!syncResult.ok) {
      console.warn(
        `[jira-sync] ${workspaceId}/${slot} completed with ${syncResult.errors.length} error(s):`,
        syncResult.errors.slice(0, 5),
      );
    }

    if (!syncResult.itemsSynced && !syncResult.itemsUpdated) return { workspaceId, slot, sync: syncResult };
    await step.sendEvent('scan-changed-workspace', {
      name: 'workgraph/anomalies.scan',
      data: { workspaceId },
    });

    // The import has already applied owner aliases. Only its committed
    // ticket IDs are eligible for paid work, never unrelated pending rows.
    const ids = (syncResult.changedJiraIds ?? []).slice(0, JIRA_ENRICH_LIMIT);
    const enriched = { ok: 0, failed: 0, total: ids.length };
    // Checkpoint a small group at a time. Only counts travel
    // through Inngest, and completed records are skipped on a step retry.
    for (let i = 0; i < ids.length; i += 3) {
      const successes = await step.run(`enrich-batch-${i}`, () =>
        enrichJiraGroup(ids.slice(i, i + 3), workspaceId),
      );
      enriched.ok += successes;
    }
    enriched.failed = ids.length - enriched.ok;

    const projects = await step.run('changed-projects', () =>
      projectStore.changedProjects(workspaceId, syncResult.changedJiraRefs ?? []),
    );
    const refreshes = projects.flatMap(({ projectKey, hasReadme, hasOkrs }) => {
      const data = { workspaceId, projectKey };
      const events = [{ name: 'workgraph/project.action-items.refresh', data }];
      if (!hasReadme) events.push({ name: 'workgraph/project.readme.refresh', data });
      else if (!hasOkrs) events.push({ name: 'workgraph/project.okrs.refresh', data });
      return events;
    });
    if (refreshes.length) await step.sendEvent('refresh-changed-projects', refreshes);

    const githubSlots = await step.run('list-github-slots', async () => {
      const db = getLibsqlDb();
      const rows = await db
        .prepare(
          `SELECT slot FROM workspace_connector_configs
           WHERE workspace_id = ? AND source = 'github' AND status != 'skipped'`,
        )
        .all<{ slot: string }>(workspaceId);
      return rows.map((r) => r.slot);
    });
    if (githubSlots.length > 0) {
      await step.sendEvent(
        'fan-out-github-trails',
        githubSlots.map((githubSlot) => ({
          name: 'workgraph/github.trails.refresh',
          data: { workspaceId, slot: githubSlot, since: null },
        })),
      );
    }

    if (syncResult.itemsSynced > 0 || syncResult.itemsUpdated > 0) {
      await step.sendEvent('fan-out-chunk-embed-jira', {
        name: 'workgraph/chunk-embed.run',
        data: { from: 'jira-sync', workspaceId, slot },
      });
    }

    return {
      workspaceId,
      slot,
      sync: syncResult,
      enriched,
      projectsRefreshed: projects.length,
      readmesSeeded: projects.filter((p) => !p.hasReadme).length,
      okrsSeeded: projects.filter((p) => p.hasReadme && !p.hasOkrs).length,
      trailsFannedOut: githubSlots.length,
    };
  },
);
