export interface EntityInput {
  id: string;
  source: string;
  title: string;
  body: string | null;
  author: string | null;
  metadata: string | null;
}

export interface Mention {
  type: string;
  canonical: string;
  surface: string;
  tag: string;
  start?: number;
  end?: number;
  confidence: number;
}

export interface EntityStore {
  candidates(owner: string, limit: number, force: boolean): Promise<{ id: string }[]>;
  input(owner: string, id: string): Promise<EntityInput | undefined>;
  save(owner: string, input: EntityInput, mentions: Mention[]): Promise<number>;
}
