import { briefingStore } from '../db/stores';
import { decrypt } from '../crypto';
import { hash } from './config';
import type { Suggestion } from './model';

export interface BriefingView {
  status: string;
  checked_at: number | null;
  last_success_at: number | null;
  items: Suggestion[];
  revision: string;
}

export async function readBriefing(workspace: string, owner: string, known?: string | null) {
  const row = await briefingStore.view(workspace, owner);
  if (!row) return null;
  const { status, checked_at, last_success_at, content, generation } = row;
  const revision = hash(JSON.stringify([generation, status, checked_at, last_success_at, content]));
  if (known === revision) return 'unchanged';
  const items: Suggestion[] = content ? JSON.parse(decrypt(content)) : [];
  return { status, checked_at, last_success_at, items, revision };
}
