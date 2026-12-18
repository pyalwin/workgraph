export interface JiraTicket {
  id: string;
  item_type: string;
  title: string;
  body: string | null;
}

export interface ItemSignal {
  kind: string;
  severity: number;
  evidence: string;
}

export interface JiraClassification {
  summary: string;
  trace_role: string | null;
  substance: string | null;
  topics: string[];
  goals: string[];
  entities: Array<{ canonical_form: string; surface_form: string; type: string }>;
  anomaly_signals: ItemSignal[];
}

export interface JiraEnrichmentStore {
  pending(owner: string, id: string): Promise<JiraTicket | undefined>;
  save(owner: string, item: JiraTicket, result: JiraClassification): Promise<boolean>;
}
