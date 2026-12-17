import { inngest } from '../client';
import { briefingEnabled } from '@/lib/briefing/config';
import { refreshBriefing } from '@/lib/briefing/service';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';

export const briefingRefresh = inngest.createFunction({
  id: 'google-briefing-refresh',
  triggers: [{ event: 'google/briefing.requested' }],
  debounce: { key: 'event.data.generation', period: '30s', timeout: '2m' },
  concurrency: { key: 'event.data.generation', limit: 1 },
  retries: 1,
}, async ({ event }) => {
  await refreshBriefing(event.data.generation);
});

export const briefingMaintenance = inngest.createFunction({
  id: 'google-briefing-maintenance',
  triggers: [{ cron: '17 * * * *' }],
  retries: 1,
}, async ({ step }) => {
  if (!briefingEnabled()) return;
  await ensureSchemaAsync();
  const now = Date.now();
  const rows = await getLibsqlDb().prepare(
    `SELECT b.generation FROM google_briefings b JOIN workspace_config w ON w.id=b.workspace_id
     WHERE w.enabled=1 AND w.auth_user_id=b.owner AND
     (b.renew_at<=? OR b.checked_at IS NULL OR b.checked_at<?)
     ORDER BY b.checked_at LIMIT 500`,
  ).all<{ generation: string }>(now, now - 6 * 3600_000);
  if (rows.length) await step.sendEvent('refresh', rows.map(data => ({ name: 'google/briefing.requested', data })));
});
