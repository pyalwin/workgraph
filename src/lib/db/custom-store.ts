export type CustomRow = Record<string, string | number | boolean | null>;
export type PipelineTable = 'deals' | 'investors' | 'people';

// Every operation starts with an authorized workspace. No SQL types cross this boundary.
export interface CustomStore {
  list(owner: string, table: string, order: string): Promise<CustomRow[]>;
  get(owner: string, table: string, id: string): Promise<CustomRow | undefined>;
  insert(owner: string, table: string, id: string, row: CustomRow): Promise<void>;
  patch(owner: string, table: string, id: string, changes: CustomRow): Promise<CustomRow | undefined>;
  remove(owner: string, table: string, id: string): Promise<boolean>;
  matches(owner: string, domains: string[], emails: string[]): Promise<{table_id: PipelineTable; id: string}[]>;
  dealNames(owner: string): Promise<{id:string; name:string}[]>;
  ids(owner: string, table: string): Promise<{id:string}[]>;
  reconcile(owner: string, table: string, id: string): Promise<void>;
}
