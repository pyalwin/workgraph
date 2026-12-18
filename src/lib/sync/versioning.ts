import { isDeepStrictEqual } from 'node:util';
import type { WorkItemInput } from './types';

const TRACKED_FIELDS = [
  'item_type',
  'title',
  'body',
  'status',
  'priority',
  'author',
  'url',
  'metadata',
] as const;
export type ExistingItem = Omit<WorkItemInput, 'metadata' | 'created_at'> & {
  id: string;
  metadata: string | null;
};
export type Changes = Record<string, { old: string | null; new: string | null }>;

function sourceMetadata(metadata: string | null, jira: boolean): unknown {
  if (!metadata) return jira ? {} : null;
  try {
    const parsed = JSON.parse(metadata);
    if (jira && parsed && typeof parsed === 'object') {
      delete parsed.is_mine;
      delete parsed.assigned_to_me;
    }
    return parsed;
  } catch {
    // Treat malformed historical JSON as different from any valid input.
    return metadata;
  }
}

export function diffFields(
  existing: ExistingItem,
  item: WorkItemInput,
  metadata: string | null,
): Changes | null {
  const changes: Changes = {};
  for (const field of TRACKED_FIELDS) {
    const oldValue = existing[field] ?? null;
    const incoming = field === 'metadata' ? metadata : (item[field] ?? null);
    if (oldValue === incoming) continue;
    if (field === 'metadata') {
      const jira = item.source === 'jira';
      const before = sourceMetadata(oldValue, jira);
      const after = sourceMetadata(incoming, jira);
      if (isDeepStrictEqual(before, after)) continue;
      changes[field] = {
        old: oldValue === null ? null : JSON.stringify(before),
        new: incoming === null ? null : JSON.stringify(after),
      };
    } else {
      changes[field] = { old: oldValue, new: incoming };
    }
  }
  return Object.keys(changes).length ? changes : null;
}
