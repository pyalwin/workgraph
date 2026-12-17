'use client';
import {useState} from 'react';
import {useRouter} from 'next/navigation';
import {useWorkspaceEvents} from '@/lib/events/use-workspace-events';

export function BriefingUpdates() {
  const router = useRouter();
  useWorkspaceEvents(['briefing.changed'], () => router.refresh());
  return null;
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
