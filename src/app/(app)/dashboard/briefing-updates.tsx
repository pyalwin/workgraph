'use client';
import {useEffect, useMemo, useRef, useState} from 'react';
import type {BriefingView} from '@/lib/briefing/view';
import {coalesce} from '@/lib/events/coalesce';
import {useWorkspaceEvents} from '@/lib/events/use-workspace-events';

export function BriefingUpdates({workspace, initial}: {workspace:string; initial:BriefingView}) {
  const [row, setRow] = useState<BriefingView | null>(initial);
  const revision = useRef(initial.revision);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const refresh = useMemo(() => coalesce(async () => {
    if (!active.current) return;
    try {
      const response = await fetch('/api/google/briefing?workspace=' + encodeURIComponent(workspace), {
        headers: {'X-Briefing-Revision': revision.current}, cache: 'no-store', redirect: 'error',
      });
      if (!active.current || response.status === 204) return;
      if (response.status === 403 || response.status === 404) {
        setRow(null);
        return;
      }
      if (!response.ok) return;
      const latest: BriefingView = await response.json();
      if (!active.current) return;
      revision.current = latest.revision;
      setRow(latest);
    } catch {
      // Keep the last confirmed snapshot until the next change or reconnect.
    }
  }), [workspace]);
  useWorkspaceEvents(['briefing.changed'], refresh, Boolean(row));
  if (!row) return <p>Briefing unavailable. <a href="/dashboard" className="underline">Reload dashboard</a></p>;
  const {items} = row;
  return <>
    {row.status === 'pending' && <p>Preparing your first briefing.</p>}
    {row.status === 'error' && <p>The latest refresh failed. Check your Google connection. Earlier suggestions may be outdated.</p>}
    {row.status === 'budget' && <p>AI budget reached. Earlier suggestions may be outdated.</p>}
    {row.status === 'ready' && !items.length && <p>No follow-ups found in your recent unread mail or next 24 hours.</p>}
    {items.map((item, index) => <p key={index}>{item.text}{' '}
      <a className="underline" href={item.href} target="_blank" rel="noreferrer">Open in {item.title}</a>
    </p>)}
    <RefreshBriefing key={row.checked_at} />
    <form action="/api/google/disconnect" method="post" className="flex flex-wrap justify-between gap-2 text-sm text-slate-500">
      <span>{row.last_success_at ? 'Last confirmed refresh ' + new Date(row.last_success_at).toUTCString() : 'No confirmed check time yet'}</span>
      <button type="submit" className="underline">Disconnect and clear briefing</button>
    </form>

  </>;
}

export function RefreshBriefing() {
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  async function refresh() {
    setSending(true);
    setMessage('');
    try {
      const response = await fetch('/api/google/refresh', {method: 'POST'});
      if (response.status === 202) setMessage('Refresh requested. New results may take a few minutes.');
      else if (response.status === 429) setMessage('Refresh unavailable. Check your connection or wait five minutes between requests.');
      else if (response.status === 403) setMessage('Sign in again to refresh.');
      else setMessage('Could not request a refresh. Please try again.');
    } catch {
      setMessage('Check your network connection and try again.');
    } finally {
      setSending(false);
    }
  }
  return <div className="flex flex-wrap items-center gap-3 text-sm">
    <button type="button" className="btn btn-secondary" onClick={refresh} disabled={sending}>
      {sending ? 'Requesting…' : 'Refresh briefing'}
    </button>
    <span role="status">{message}</span>
  </div>;
}
