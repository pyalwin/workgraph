'use client';

import { createContext, useContext, useEffect, useState, ReactNode, useCallback, useRef } from 'react';
import type { WorkspaceSummary } from '@/lib/db/workspace-shell-store';
import { useRouter } from 'next/navigation';

export type Theme = 'warm' | 'mono';
export type Density = 'compact' | 'comfortable' | 'spacious';
export type Variation = 'briefing' | 'agenda' | 'canvas';
export type ProjLayout = 'ledger' | 'atlas';

export interface WgState {
  workspaceId: string;
  role: string;
  source: string;
  theme: Theme;
  dark: boolean;
  density: Density;
  variation: Variation;
  projLayout: ProjLayout;
  projAtRisk: boolean;
  showCapture: boolean;
  showDigest: boolean;
  showPillars: boolean;
}

const DEFAULTS: WgState = {
  workspaceId: 'default',
  role: 'owner',
  source: 'Primary System',
  theme: 'warm',
  dark: false,
  density: 'comfortable',
  variation: 'briefing',
  projLayout: 'ledger',
  projAtRisk: true,
  showCapture: true,
  showDigest: true,
  showPillars: false,
};

interface Ctx {
  state: WgState;
  setState: (update: Partial<WgState> | ((s: WgState) => WgState)) => void;
  workspaces: WorkspaceSummary[];
  activeWorkspace: WorkspaceSummary;
  setupComplete: boolean;
  loadingWorkspaces: boolean;
  refreshWorkspaces: () => Promise<void>;
  updateConfiguredSources: (id: string, sources: string[]) => void;
}

const WgCtx = createContext<Ctx | null>(null);

export function WorkgraphStateProvider({ children, initial }: { children: ReactNode; initial: WorkspaceSummary[] }) {
  const router = useRouter();
  const [state, setStateRaw] = useState<WgState>(() => ({
    ...DEFAULTS, workspaceId: initial.find(w => w.enabled)?.id ?? initial[0]?.id ?? DEFAULTS.workspaceId,
  }));
  const [workspaces, setWorkspaces] = useState(initial);
  const setupComplete = workspaces.some(w => w.enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const prevWorkspaceId = useRef<string | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem('wg-tweaks');
      // A previous browser session may belong to another account.
      if (raw) {
        const preferences = JSON.parse(raw);
        setStateRaw(prev => ({ ...prev, ...preferences, workspaceId: prev.workspaceId }));
      }
    } catch {
      // ignore
    }
    setHydrated(true);
  }, []);

  const refreshWorkspaces = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch('/api/workspaces?view=shell', { cache: 'no-store', redirect: 'error' });
      if (!res.ok) return;
      const data = await res.json();
      if (!Array.isArray(data.workspaces)) return;
      const next: WorkspaceSummary[] = data.workspaces;
      const owned = next.find(w => w.enabled) ?? next[0];
      setWorkspaces(next);
      const workspaceId = owned?.id ?? DEFAULTS.workspaceId;
      // Onboarding and settings handle their own navigation after a mutation.
      prevWorkspaceId.current = workspaceId;
      setStateRaw(prev => ({ ...prev, workspaceId }));
    } catch {
      // Retain the last confirmed snapshot on a failed refresh.
    } finally {
      setRefreshing(false);
    }
  }, []);

  const updateConfiguredSources = useCallback((id: string, sources: string[]) => {
    setWorkspaces(prev => {
      const current = prev.find(w => w.id === id);
      if (!current || (current.configuredSources.length === sources.length &&
        sources.every(source => current.configuredSources.includes(source)))) return prev;
      return prev.map(w => w.id === id ? {...w, configuredSources: sources} : w);
    });
  }, []);

  const setState = useCallback(
    (update: Partial<WgState> | ((s: WgState) => WgState)) => {
      setStateRaw((prev) => (typeof update === 'function' ? update(prev) : { ...prev, ...update }));
    },
    [],
  );

  useEffect(() => {
    if (!hydrated || workspaces.length === 0) return;
    const current = workspaces.find((w) => w.id === state.workspaceId);
    if (current && current.enabled === false) {
      const firstEnabled = workspaces.find((w) => w.enabled !== false);
      if (firstEnabled && firstEnabled.id !== state.workspaceId) {
        // Auto-correction is not a user-initiated switch; prime the ref so
        // the redirect effect below treats the resulting state change as a
        // baseline rather than a navigation event.
        prevWorkspaceId.current = firstEnabled.id;
        setState({ workspaceId: firstEnabled.id });
      }
    }
  }, [workspaces, state.workspaceId, hydrated, setState]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem('wg-tweaks', JSON.stringify(state));
    } catch {
      // ignore
    }
    // Mirror workspaceId into a cookie so server components and API routes
    // can read the active workspace without a query param. Read by
    // getActiveWorkspaceId() on the server.
    try {
      document.cookie = `wg-workspace=${encodeURIComponent(state.workspaceId)}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
    } catch {
      // ignore
    }
    document.body.classList.toggle('dark', state.dark);
    document.body.classList.toggle('theme-mono', state.theme === 'mono');
    document.body.dataset.density = state.density;
  }, [state, hydrated]);

  const activeWorkspace =
    workspaces.find((workspace) => workspace.id === state.workspaceId && workspace.enabled !== false) ??
    workspaces.find((workspace) => workspace.enabled !== false) ??
    {
      id: 'default',
      configuredSources: [] as string[],
      name: 'Default Workspace',
      preset: 'bare',
      enabled: true,
      modules: { overview: true, projects: false, knowledge: true, goals: true },
      ui: {
        menu: [
          { id: 'overview', label: 'Overview', href: '/dashboard', module: 'overview' },
          { id: 'knowledge', label: 'Knowledge', href: '/knowledge', module: 'knowledge' },
          { id: 'goals', label: 'Metrics', href: '/metrics', module: 'goals' },
        ],
        roles: [{ id: 'owner', label: 'Workspace Owner', primarySource: 'Primary System' }],
        terminology: { searchPlaceholder: 'Search entities, artifacts, decisions...' },
      },
    };

  useEffect(() => {
    // Wait for the localStorage hydration effect to settle before establishing
    // a baseline. Without this guard, the hydrated workspaceId looks like a
    // user-initiated switch and pushes the user off whatever deep link they
    // opened (e.g., /agents/connect?code=...).
    if (!hydrated) return;
    if (prevWorkspaceId.current === null) {
      prevWorkspaceId.current = state.workspaceId;
      return;
    }
    if (prevWorkspaceId.current !== state.workspaceId) {
      const menu = activeWorkspace.ui?.menu;
      const landingHref = menu?.[0]?.href ?? '/dashboard';
      router.push(landingHref);
      prevWorkspaceId.current = state.workspaceId;
    }
  }, [state.workspaceId, activeWorkspace, router, hydrated]);

  return (
    <WgCtx.Provider
      value={{
        state,
        setState,
        workspaces,
        activeWorkspace,
        setupComplete,
        loadingWorkspaces: !hydrated || refreshing,
        updateConfiguredSources,
        refreshWorkspaces,
      }}
    >
      {children}
    </WgCtx.Provider>
  );
}

export function useWorkgraphState() {
  const ctx = useContext(WgCtx);
  if (!ctx) throw new Error('useWorkgraphState must be used within WorkgraphStateProvider');
  return ctx;
}
