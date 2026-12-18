/**
 * Identity resolution — Phase 2.4.
 *
 * Auth gives us a WorkOS user (id + email + first/last name).
 * Sources give us display names, emails, account IDs, handles.
 * `workspace_user_aliases` is the user-edited lookup table that connects them.
 *
 * `is_mine` on a work_item is computed by checking whether any alias for
 * the auth user appears in the item's metadata.assignees_raw /
 * reporters_raw fields, OR matches the item's `author`.
 */
import type { WorkItemInput } from './types';

export interface AuthIdentity {
  id: string;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}

function normalizeAlias(alias: string): string {
  return alias.trim().toLowerCase();
}

export function authAliases(identity: AuthIdentity): string[] {
  const candidates = new Set<string>();
  const fullName = [identity.firstName, identity.lastName].filter(Boolean).join(' ').trim();
  if (fullName) candidates.add(fullName);
  if (identity.firstName) candidates.add(identity.firstName);
  if (identity.email) {
    candidates.add(identity.email);
    const handle = identity.email.split('@')[0];
    if (handle) candidates.add(handle);
  }

  return [...new Set(Array.from(candidates, normalizeAlias).filter(Boolean))];
}

/** Resolve assignment from the authenticated owner's aliases before ingestion.
 * Connector payloads cannot supply their own assignment flags. */
export function jiraIdentity(item: WorkItemInput, aliases: ReadonlySet<string>): WorkItemInput {
  const metadata = { ...item.metadata };
  const matches = (value: unknown) => typeof value === 'string' && aliases.has(normalizeAlias(value));
  const includesAlias = (value: unknown) => Array.isArray(value) && value.some(matches);
  const assigned = matches(item.author);
  metadata.is_mine =
    assigned || includesAlias(metadata.assignees_raw) || includesAlias(metadata.reporters_raw);
  metadata.assigned_to_me = assigned;
  return { ...item, metadata };
}
