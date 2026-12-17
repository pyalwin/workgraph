import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';

const FALLBACK = 'default';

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

  await ensureSchemaAsync();
  const db = getLibsqlDb();

  const owned = await db
    .prepare('SELECT id FROM workspace_config WHERE auth_user_id = ? ORDER BY id LIMIT 1')
    .get<{ id: string }>(userId);
  if (owned?.id) return owned.id;

  return null;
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
  return (await getUserWorkspaceId()) ?? FALLBACK;
}

// The authenticated account determines scope, even for legacy URLs.
export async function getRequestWorkspaceId(_searchParams: URLSearchParams): Promise<string> {
  return getActiveWorkspaceId();
}

/**
 * Builds a SQL fragment that filters work_items to those whose source has
 * a connector configured in the given workspace. Used to scope user-facing
 * read paths to the active workspace under Option-2 (shared work_items
 * table; per-workspace visibility via JOIN).
 *
 * Usage:
 *   const filter = await buildWorkspaceItemFilter(workspaceId, 'wi');
 *   db.prepare(`SELECT * FROM work_items wi WHERE ${filter.sql}`).all(...filter.params);
 *
 * tableAlias: prefix used for `source`. Pass '' for unqualified queries.
 *
 * If the workspace has no connector configs, returns a fragment that matches
 * nothing — so a freshly-created workspace shows zero items rather than
 * leaking cross-workspace data.
 */
export async function buildWorkspaceItemFilter(
  workspaceId: string,
  tableAlias = '',
): Promise<{ sql: string; params: string[] }> {
  await ensureSchemaAsync();
  const rows = await getLibsqlDb()
    .prepare('SELECT DISTINCT source FROM workspace_connector_configs WHERE workspace_id = ?')
    .all<{ source: string }>(workspaceId);
  const sources = rows.map((r) => r.source).filter(Boolean);
  const prefix = tableAlias ? `${tableAlias}.` : '';
  if (sources.length === 0) {
    return { sql: '0 = 1', params: [] };
  }
  const placeholders = sources.map(() => '?').join(', ');
  return {
    sql: `${prefix}source IN (${placeholders})`,
    params: sources,
  };
}
