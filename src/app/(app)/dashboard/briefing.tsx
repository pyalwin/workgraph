import { BriefingUpdates } from './briefing-updates';
import { briefingEnabled } from '@/lib/briefing/config';
import { readBriefing } from '@/lib/briefing/view';

export async function Briefing({workspace, owner}: {workspace: string; owner: string}) {
  if (!briefingEnabled()) return null;
  const row = await readBriefing(workspace, owner);
  if (row === 'unchanged') return null;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 text-slate-800">
      <h2 className="text-lg font-semibold">Your daily briefing</h2>
      {!row ? <>
        <p>See which emails may need a reply and what’s on your calendar in the next 24 hours.</p>
        <p className="text-sm text-slate-600">Workgraph sends short excerpts from up to 10 unread primary inbox threads and details of up to six meetings to its AI provider. Access is read-only.</p>
        <a className="btn btn-primary" href={'/api/oauth/start?source=google_briefing&workspace=' + encodeURIComponent(workspace)}>Connect Gmail and Calendar</a>
      </> : <BriefingUpdates key={row.revision} workspace={workspace} initial={row} />}
    </section>
  );
}
