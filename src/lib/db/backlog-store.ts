import type { BacklogItem, ListFilter, UpdateInput, UpsertInput } from '../project-backlog';

export type IdentifiedItem = UpsertInput & { id: string; legacy: string };
export interface BacklogStore {
  queue(
    owner: string,
    project: string,
    jobs: { id: string; repoKey: string; ref: string }[],
  ): Promise<string[]>;
  list(owner: string, project: string, filter: ListFilter): Promise<BacklogItem[]>;
  ingest(input: IdentifiedItem): Promise<'inserted' | 'updated' | 'skipped'>;
  create(input: IdentifiedItem): Promise<BacklogItem | null>;
  update(
    owner: string,
    project: string,
    id: string,
    patch: UpdateInput,
  ): Promise<{ item: BacklogItem; changed: boolean } | null>;
  remove(owner: string, project: string, id: string): Promise<boolean>;
  lastIngest(owner: string, project: string): Promise<string | null>;
}
