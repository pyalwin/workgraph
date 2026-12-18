'use client';

import { useEffect, useMemo, useState } from 'react';
import { useWorkgraphState } from '@/components/workspace/workgraph-state';
import { useWorkspaceEvents } from '@/lib/events/use-workspace-events';
import { coalesce } from '@/lib/events/coalesce';
import type { SavedConnectorRow } from './connector-detail-panel';

type Rows = Record<string, SavedConnectorRow>;

// Both the directory and the detail panel consume the same owner-scoped snapshot.
export function useSavedConnectors(workspaceId: string) {
  const { updateConfiguredSources } = useWorkgraphState();
  const [snapshot, setSnapshot] = useState<{ workspaceId: string; saved: Rows }>();
  const reader = useMemo(() => {
    let controller: AbortController | undefined;
    const refresh = coalesce(async () => {
      const signal = controller?.signal;
      if (!signal || signal.aborted) return;
      try {
        const res = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/connectors`, {
          signal,
          cache: 'no-store',
          redirect: 'error',
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!data.ok || signal.aborted) return;
        const rows: SavedConnectorRow[] = data.configs;
        const sources = [
          ...new Set(rows.filter((row) => row.status === 'configured').map((row) => row.source)),
        ];
        updateConfiguredSources(workspaceId, sources);
        setSnapshot((previous) => {
          const saved: Rows = Object.create(null);
          for (const row of rows) {
            const prior = previous?.workspaceId === workspaceId && previous.saved[row.source];
            // Keep an in-progress form intact on sync status and focus events.
            saved[row.source] =
              prior && JSON.stringify(prior.config) === JSON.stringify(row.config)
                ? { ...row, config: prior.config }
                : row;
          }
          return { workspaceId, saved };
        });
      } catch {
        // Keep the last confirmed state until the next notification.
      }
    });
    return {
      refresh,
      start() {
        controller = new AbortController();
        void refresh();
        return () => controller?.abort();
      },
    };
  }, [workspaceId, updateConfiguredSources]);
  useEffect(() => reader.start(), [reader]);
  useWorkspaceEvents(['connector.changed'], reader.refresh);
  return {
    saved: snapshot?.workspaceId === workspaceId ? snapshot.saved : (Object.create(null) as Rows),
    refresh: reader.refresh,
  };
}
