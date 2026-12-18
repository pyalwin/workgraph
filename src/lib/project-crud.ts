import { ensureSchemaAsync } from './db/init-schema-async';
import { projectStore } from './db/stores';
import type { CreatedVia, ProjectRecord } from './db/project-store';
import { validateProjectKey } from './project-connectors';
export type { CreatedVia, ProjectRecord } from './db/project-store';

export class ProjectKeyExistsError extends Error {
  constructor(public readonly key: string) {
    super(`project_key already exists: ${key}`);
    this.name = 'ProjectKeyExistsError';
  }
}
export async function getProject(workspaceId: string, key: string) {
  await ensureSchemaAsync();
  return projectStore.get(workspaceId, key.toUpperCase());
}
export async function createProject(
  workspaceId: string,
  input: { key: string; name: string; createdVia: CreatedVia },
): Promise<ProjectRecord> {
  await ensureSchemaAsync();
  const key = input.key.toUpperCase();
  validateProjectKey(key);
  const created = await projectStore.create(workspaceId, key, input.name.trim() || key, input.createdVia);
  if (!created) throw new ProjectKeyExistsError(key);
  return created;
}
export async function deleteProject(workspaceId: string, key: string) {
  await ensureSchemaAsync();
  return projectStore.remove(workspaceId, key.toUpperCase());
}
export async function projectAvailable(workspaceId: string, key: string) {
  if (!workspaceId || !key) return false;
  await ensureSchemaAsync();
  return projectStore.exists(workspaceId, key.toUpperCase());
}
