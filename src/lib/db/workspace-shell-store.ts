import type { WorkspaceUiConfig } from '../workspace-config';

// Only data needed by navigation, onboarding and connector suggestions.
export interface WorkspaceSummary {
  id: string;
  name: string;
  preset: string;
  enabled: boolean;
  modules: Record<string, boolean>;
  ui: WorkspaceUiConfig;
  configuredSources: string[];
}

export interface WorkspaceShellStore {
  list(owner: string): Promise<WorkspaceSummary[]>;
}
