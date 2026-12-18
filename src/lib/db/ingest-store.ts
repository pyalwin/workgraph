import type { WorkItemInput } from '../sync/types';
import type { ExistingItem, Changes } from '../sync/versioning';

type ExternalId = Pick<WorkItemInput, 'source' | 'source_id'>;
export interface LinkRowInput {
  from: ExternalId;
  to: ExternalId;
  link_type: string;
  confidence?: number;
}

export type ItemWrite = {
  id: string;
  item: WorkItemInput;
  metadata: string | null;
  reclassify: boolean;
  previous?: ExistingItem;
  changes?: Changes;
};

export interface IngestStore {
  aliases(owner: string): Promise<string[]>;
  existing(owner: string, keys: ExternalId[]): Promise<ExistingItem[]>;
  /** One transaction per page. False means another writer won the comparison. */
  commit(owner: string, writes: ItemWrite[]): Promise<boolean[]>;
  link(owner: string, links: LinkRowInput[]): Promise<number>;
}
