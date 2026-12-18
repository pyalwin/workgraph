'use client';

import { useEffect, useRef } from 'react';
import type { WorkspaceEventKind } from './publish';

type Notice = {kind: WorkspaceEventKind; id?: string};
const listeners = new Set<(notice?: Notice) => void>();
let socket: {unsubscribe(): void} | undefined;
let connecting: AbortController | undefined;
let epoch = 0;
function notify(notice?: Notice) {
  for (const listener of listeners) listener(notice);
}
async function connect() {
  // Focus and network recovery often arrive together. Share a single
  // token request and handshake until it finishes or the last listener leaves.
  if (connecting || socket) return;
  const current = ++epoch;
  const controller = new AbortController();
  connecting = controller;
  try {
    const res = await fetch('/api/events', {method: 'POST', signal: controller.signal, redirect: 'error'});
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
  } finally {
    if (connecting === controller) connecting = undefined;
  }
}
function disconnect() {
  epoch++;
  connecting?.abort();
  connecting = undefined;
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
