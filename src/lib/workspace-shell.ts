import { cache } from 'react';
import { ensureSchemaAsync } from './db/init-schema-async';
import { workspaceShellStore } from './db/stores';

// React caches within a server render. Never retain account data across
// requests or use browser-selected workspace IDs for access decisions.
export const workspaceShell = cache(async (owner: string) => {
  await ensureSchemaAsync();
  const workspaces = await workspaceShellStore.list(owner);
  const workspaceId = workspaces.find((workspace) => workspace.enabled)?.id ?? null;
  return { workspaces, workspaceId, setupComplete: workspaceId !== null };
});
