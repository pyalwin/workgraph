export const SYNC_LIMIT = 10;
export const SYNC_LEASE_MS = 15 * 60 * 1000;
export type RunStatus = {
  state: 'pending' | 'failed' | 'complete' | 'expired';
  requested: number;
  enriched: number;
  failed: number;
};
export type SyncTotals = {
  totalItems: number;
  totalVersions: number;
  totalLinks: number;
  pending: number;
  sources: Record<string,{count:number;lastSync:string|null}>;
  run: RunStatus | null;
};
export interface ManualSyncStore {
  claim(workspace:string,run:string):Promise<'claimed'|'busy'|'empty'>;
  status(workspace:string):Promise<SyncTotals>;
  pending(workspace:string,run:string):Promise<string[]>;
  finish(workspace:string,run:string,state:'complete'|'failed',enriched:number,failed:number):Promise<boolean>;
}
