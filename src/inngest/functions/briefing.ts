import { inngest } from '../client';
import { refreshBriefing, registerWatch } from '@/lib/briefing/service';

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
  triggers: [{ event: 'google/briefing.watch' }],
  concurrency: { key: 'event.data.generation', limit: 1 },
  retries: 3,
}, async ({ step, event }) => {
  const {generation, deadline} = event.data;
  const next = await step.run('register', () => registerWatch(generation, deadline));
  if (!next) return;
  await step.sendEvent('snapshot', {name: 'google/briefing.requested', data: {generation}});
  await step.sleepUntil('watch-expiry-margin', new Date(next));
  await step.sendEvent('renew', {name: 'google/briefing.watch', id: generation + '-' + next,
    data: {generation, deadline: next}});
});
