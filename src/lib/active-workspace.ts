import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';



/** Resolve ownership without assigning unclaimed customer data at login. */
export async function ownedWorkspaceId(userId: string): Promise<string | null> {
  await ensureSchemaAsync();
  const row = await getLibsqlDb()
    .prepare('SELECT id FROM workspace_config WHERE auth_user_id = ? AND enabled = 1 ORDER BY id LIMIT 1')
    .get<{ id: string }>(userId);
  return row?.id ?? null;
}

export async function getUserWorkspaceId(): Promise<string | null> {
  // Lazy import: withAuth pulls in the authkit-nextjs request hooks which
  // would crash when imported from worker contexts that never see this
  // helper anyway.
  let userId: string | null = null;
  try {
    const { withAuth } = await import('@workos-inc/authkit-nextjs');
    const { user } = await withAuth();
    userId = user?.id ?? null;
  } catch {
    return null;
  }
  if (!userId) return null;

  return ownedWorkspaceId(userId);
}

/**
 * Returns true if the authenticated user already owns a workspace. Used
 * by onboarding/UI to block creation of a second one.
 */
export async function userHasWorkspace(): Promise<boolean> {
  const id = await getUserWorkspaceId();
  return id !== null;
}

export async function getActiveWorkspaceId(): Promise<string> {
  const id = await getUserWorkspaceId();
  if (!id) throw new Error('Active workspace required');
  return id;
}

// The authenticated account determines scope, even for legacy URLs.
export async function getRequestWorkspaceId(_searchParams: URLSearchParams): Promise<string> {
  return getActiveWorkspaceId();
}

/** The owning workspace is stored on every imported item. Source names
 * are shared by unrelated customers and cannot establish visibility. */
export async function buildWorkspaceItemFilter(
  workspaceId: string,
  tableAlias = '',
): Promise<{ sql: string; params: string[] }> {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  return { sql: `${prefix}workspace_id = ?`, params: [workspaceId] };
}
