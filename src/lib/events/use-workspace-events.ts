'use client';

import { useEffect, useRef } from 'react';
import type { WorkspaceEventKind } from './publish';

type Notice = {kind: WorkspaceEventKind; id?: string};
const listeners = new Set<(notice?: Notice) => void>();
let socket: {unsubscribe(): void} | undefined;
let epoch = 0;
function notify(notice?: Notice) {
  for (const listener of listeners) listener(notice);
}
async function connect() {
  const current = ++epoch;
  try {
    const res = await fetch('/api/events', {method: 'POST'});
    if (!res.ok || current !== epoch) return;
    const token: {channel: string; topics: string[]; key: string} = await res.json();
    const {subscribe} = await import('inngest/realtime');
    if (current !== epoch) return;
    const sub = await subscribe({...token, onMessage(message: {kind: string; data?: unknown}) {
      if (current === epoch && message.kind === 'data') notify(message.data as Notice);
    }, onError() {
      if (current === epoch) disconnect();
    }});
    if (current !== epoch) return sub.unsubscribe();
    socket = sub;
    notify();
  } catch {
    // A focus or online event can re-establish the subscription.
  }
}
function disconnect() {
  epoch++;
  socket?.unsubscribe();
  socket = undefined;
}
function resume() {
  if (!socket) void connect();
  else notify();
}
export function useWorkspaceEvents(kinds: WorkspaceEventKind[], refresh: (notice?: Notice) => void, enabled = true) {
  const latest = useRef({kinds, refresh});
  latest.current = {kinds, refresh};
  useEffect(() => {
    if (!enabled) return;
    function receive(notice?: Notice) {
      if (!notice || latest.current.kinds.includes(notice.kind)) latest.current.refresh(notice);
    }
    listeners.add(receive);
    if (listeners.size === 1) {
      window.addEventListener('focus', resume);
      window.addEventListener('online', resume);
      void connect();
    }
    return () => {
      listeners.delete(receive);
      if (!listeners.size) {
        disconnect();
        window.removeEventListener('focus', resume);
        window.removeEventListener('online', resume);
      }
    };
  }, [enabled]);
}
