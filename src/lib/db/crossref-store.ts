export interface GraphItem {
  workspace_id: string;
  id: string;
  source: string;
  source_id: string;
  item_type: string;
  title: string;
  body: string | null;
  author: string | null;
  created_at: string;
  metadata: string | null;
}

export interface CrossrefStore {
  candidates(item: GraphItem, days: number, reverse: boolean, references: [string,string][]): Promise<{
    ids: Set<string>;
    localVectors: boolean;
    shared: Map<string, {kind: string; frequency: number}[]>;
    topics: Map<string, number>;
  }>;
  items(owner: string, ids: string[]): Promise<GraphItem[]>;
}
