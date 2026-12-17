import { BriefingUpdates, RefreshBriefing } from './briefing-updates';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { ownedWorkspaceId } from '@/lib/active-workspace';
import { getLibsqlDb } from '@/lib/db/libsql';
import { decrypt } from '@/lib/crypto';
import { briefingEnabled } from '@/lib/briefing/config';
import type { Suggestion } from '@/lib/briefing/model';

export async function Briefing() {
  if (!briefingEnabled()) return null;
  const { user } = await withAuth();
  if (!user) return null;
  const workspace = await ownedWorkspaceId(user.id);
  if (!workspace) return null;
  const row = await getLibsqlDb().prepare(
    'SELECT content, checked_at, last_success_at, status FROM google_briefings WHERE workspace_id=? AND owner=?',
  ).get<{ content: string | null; checked_at: number | null; last_success_at: number | null; status: string }>(workspace, user.id);
  const items: Suggestion[] = row?.content ? JSON.parse(decrypt(row.content)) : [];
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 text-slate-800">
      <h2 className="text-lg font-semibold">Your daily briefing</h2>
      {!row ? <>
        <p>See which emails may need a reply and what’s on your calendar in the next 24 hours.</p>
        <p className="text-sm text-slate-600">Workgraph sends short excerpts from up to 10 unread primary inbox threads and details of up to six meetings to its AI provider. Access is read-only.</p>
        <a className="btn btn-primary" href={'/api/oauth/start?source=google_briefing&workspace=' + encodeURIComponent(workspace)}>Connect Gmail and Calendar</a>
      </> : <>
        <BriefingUpdates />
        {row.status === 'pending' && <p>Preparing your first briefing.</p>}
        {row.status === 'error' && <p>The latest refresh failed. Check your Google connection. Earlier suggestions may be outdated.</p>}
        {row.status === 'budget' && <p>AI budget reached. Earlier suggestions may be outdated.</p>}
        {row.status === 'ready' && !items.length && <p>No follow-ups found in your recent unread mail or next 24 hours.</p>}
        {items.map((item, index) => <p key={index}>{item.text}{' '}
          <a className="underline" href={item.href} target="_blank" rel="noreferrer">Open in {item.title}</a>
        </p>)}
        <RefreshBriefing key={row.checked_at} />
        <form action="/api/google/disconnect" method="post" className="flex flex-wrap justify-between gap-2 text-sm text-slate-500">
          <span>{row.last_success_at ? 'Last successful check ' + new Date(row.last_success_at).toUTCString() : 'No confirmed check time yet'}</span>
          <button type="submit" className="underline">Disconnect and clear briefing</button>
        </form>
      </>}
    </section>
  );
}
