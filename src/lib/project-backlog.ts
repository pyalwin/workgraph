/**
 * Project backlog — AI-suggested + user-managed todos and feature ideas.
 *
 * Repeated imports may refine descriptions and evidence. Keep the original
 * state and title. New identifiers include the workspace. Check historical
 * identifiers only within the authenticated workspace and project.
 */

import { createHash } from 'crypto';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { backlogStore } from './db/stores';

export type BacklogKind = 'todo' | 'feature';
export const BACKLOG_KINDS: readonly BacklogKind[] = ['todo', 'feature'];

export type BacklogState = 'open' | 'in_progress' | 'done' | 'dismissed';
export const BACKLOG_STATES: readonly BacklogState[] = ['open', 'in_progress', 'done', 'dismissed'];

export type BacklogSource = 'almanac' | 'manual';

export interface BacklogEvidence {
  paths?: string[];
  refs?: string[];
  commits?: string[];
  notes?: string;
}

export interface BacklogItem {
  id: string;
  workspaceId: string;
  projectKey: string;
  kind: BacklogKind;
  title: string;
  description: string | null;
  source: BacklogSource;
  state: BacklogState;
  aiGenerated: boolean;
  evidence: BacklogEvidence | null;
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
  dismissedAt: string | null;
}

export function isBacklogKind(v: unknown): v is BacklogKind {
  return typeof v === 'string' && (BACKLOG_KINDS as readonly string[]).includes(v);
}

export function isBacklogState(v: unknown): v is BacklogState {
  return typeof v === 'string' && (BACKLOG_STATES as readonly string[]).includes(v);
}

function backlogIds(input: UpsertInput) {
  const project = input.projectKey.toUpperCase();
  const normalized = input.title.trim().toLowerCase().replace(/\s+/g, ' ');
  const id = createHash('sha256')
    .update(JSON.stringify([input.workspaceId, project, input.kind, normalized]))
    .digest('hex');
  const legacy = createHash('sha1').update(`${project}|${input.kind}|${normalized}`).digest('hex');
  return { id, legacy };
}

export interface ListFilter {
  state?: BacklogState | 'all';
  kind?: BacklogKind | 'all';
}

export async function listBacklog(
  workspaceId: string,
  projectKey: string,
  filter: ListFilter = {},
): Promise<BacklogItem[]> {
  await ensureSchemaAsync();
  return backlogStore.list(workspaceId, projectKey.toUpperCase(), filter);
}

export interface UpsertInput {
  workspaceId: string;
  projectKey: string;
  kind: BacklogKind;
  title: string;
  description?: string | null;
  source?: BacklogSource;
  aiGenerated?: boolean;
  evidence?: BacklogEvidence | null;
}

export async function ingestBacklogItem(input: UpsertInput) {
  await ensureSchemaAsync();
  return backlogStore.ingest({ ...input, ...backlogIds(input), projectKey: input.projectKey.toUpperCase() });
}

export async function createBacklogItem(input: UpsertInput) {
  await ensureSchemaAsync();
  const title = input.title.trim();
  if (!title) throw Error('title is required');
  const item = await backlogStore.create({
    ...input,
    ...backlogIds(input),
    projectKey: input.projectKey.toUpperCase(),
    title,
  });
  if (!item) throw Error('an item with this title already exists for this project');
  return item;
}

export interface UpdateInput {
  state?: BacklogState;
  kind?: BacklogKind;
  title?: string;
  description?: string | null;
}

export async function updateBacklogItem(
  workspaceId: string,
  projectKey: string,
  id: string,
  patch: UpdateInput,
) {
  await ensureSchemaAsync();
  return backlogStore.update(workspaceId, projectKey.toUpperCase(), id, {
    ...patch,
    title: patch.title?.trim() || undefined,
  });
}

export async function deleteBacklogItem(workspaceId: string, projectKey: string, id: string) {
  await ensureSchemaAsync();
  return backlogStore.remove(workspaceId, projectKey.toUpperCase(), id);
}

export async function getLastIngestAt(workspaceId: string, projectKey: string) {
  await ensureSchemaAsync();
  return backlogStore.lastIngest(workspaceId, projectKey.toUpperCase());
}
