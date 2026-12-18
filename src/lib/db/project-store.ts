export type CreatedVia = 'manual' | 'jira-sync' | 'connector-attach';
export type ProjectRecord = {
  projectKey: string;
  name: string;
  createdVia: CreatedVia | null;
  updatedAt: string | null;
};
export type ProjectAggregate = {
  key: string;
  name: string | null;
  recap: string | null;
  total: number;
  done: number;
  velocity: number;
  previous: number;
  stale: number;
  prCount: number;
};
export interface ProjectStore {
  changedProjects(
    owner: string,
    refs: string[],
  ): Promise<{ projectKey: string; hasReadme: number; hasOkrs: number }[]>;
  cards(owner: string, start: string, end: string, prior: string): Promise<ProjectAggregate[]>;
  get(owner: string, key: string): Promise<ProjectRecord | null>;
  create(owner: string, key: string, name: string, via: CreatedVia): Promise<ProjectRecord | null>;
  remove(owner: string, key: string): Promise<boolean>;
  exists(owner: string, key: string): Promise<boolean>;
  content(
    owner: string,
    key: string,
  ): Promise<
    | {
        name: string;
        recap: string | null;
        summary_generated_at: string | null;
        readme: string | null;
        readme_generated_at: string | null;
      }
    | undefined
  >;
  save(owner: string, key: string, name: string, field: 'recap' | 'readme', text: string): Promise<void>;
}
