import { ensureSchemaAsync } from '../db/init-schema-async';
import { getLibsqlDb } from '../db/libsql';

// Historical work_items have no tenant key. Only a dedicated single-customer
// installation with an explicitly designated owner can backfill this data.
export async function legacyMailOwner(id: string) {
  if (!id || id !== process.env.WORKGRAPH_LEGACY_MAIL_WORKSPACE) return false;
  await ensureSchemaAsync();
  return Boolean(await getLibsqlDb().prepare(
    `SELECT 1 FROM workspace_config WHERE id=? AND auth_user_id IS NOT NULL AND enabled=1
     AND NOT EXISTS (SELECT 1 FROM workspace_config WHERE id<>? AND auth_user_id IS NOT NULL)`,
  ).get(id, id));
}
