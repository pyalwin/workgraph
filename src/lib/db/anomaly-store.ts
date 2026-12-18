export interface AnomalyAction {
  id: string;
  hubId: string;
  text: string;
  assignee: string | null;
  dueAt: string | null;
  priority: string | null;
  note: string | null;
  dismiss: boolean;
}

export interface AnomalyStore {
  /** Return the number of new, changed, reopened or resolved findings. */
  scan(workspaceId: string): Promise<number>;
  createAction(workspaceId: string, anomalyId: string, action: AnomalyAction): Promise<boolean>;
  /** Accept only the first request for an open finding. */
  claim(workspaceId: string, anomalyId: string, note: string | null, dismiss: boolean): Promise<boolean>;
  completeJira(workspaceId: string, anomalyId: string, key: string, dismiss: boolean): Promise<void>;
}
