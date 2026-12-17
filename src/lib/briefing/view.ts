import {getLibsqlDb} from '../db/libsql';
import {decrypt} from '../crypto';
import {hash} from './config';
import type {Suggestion} from './model';

export interface BriefingView {
  status: string;
  checked_at: number | null;
  last_success_at: number | null;
  items: Suggestion[];
  revision: string;
}

export async function readBriefing(workspace: string, owner: string, known?: string | null) {
  const row = await getLibsqlDb().prepare(
    `SELECT b.generation,b.status,b.checked_at,b.last_success_at,b.content
     FROM google_briefings b JOIN workspace_config w ON w.id=b.workspace_id
     WHERE w.id=? AND w.auth_user_id=? AND b.owner=w.auth_user_id AND w.enabled=1`,
  ).get<Omit<BriefingView,'items'|'revision'> & {generation:string;content:string|null}>(workspace, owner);
  if (!row) return null;
  const {status, checked_at, last_success_at, content, generation} = row;
  const revision = hash(JSON.stringify([generation, status, checked_at, last_success_at, content]));
  if (known === revision) return 'unchanged';
  const items: Suggestion[] = content ? JSON.parse(decrypt(content)) : [];
  return {status, checked_at, last_success_at, items, revision};
}
