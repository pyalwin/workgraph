// A generation identifies one consent grant. Never use a workspace ID alone
// to authorize a worker, because disconnect and reconnect can race a delivery.
export interface BriefingAccess {
  generation: string;
  access_enc: string;
  refresh_enc: string;
  access_expiry: number;
}

export interface WatchBinding extends BriefingAccess {
  workspace_id: string;
  owner: string;
  channel: string | null;
  resource: string | null;
  renew_at: number;
}

export interface RefreshState extends BriefingAccess {
  workspace_id: string;
  owner: string;
  digest: string | null;
  status: string;
  checked_at: number | null;
  last_success_at: number | null;
  manual_at: number | null;
}

export type PushBinding =
  | { kind: 'gmail'; mailboxHash: string }
  | { kind: 'calendar'; channel: string; secretHash: string; resource: string };

export type RefreshResult =
  | { status: 'ready'; replacement?: { digest: string; content: string } }
  | { status: 'budget' | 'error' };

export interface BriefingStore {
  connect(
    row: BriefingAccess & { workspace_id: string; owner: string; mailbox_hash: string },
  ): Promise<boolean>;
  remove(generation: string): Promise<boolean>;
  binding(input: PushBinding): Promise<string | undefined>;
  owned(workspace: string, owner: string): Promise<WatchBinding | undefined>;
  watch(generation: string, deadline: number): Promise<WatchBinding | undefined>;
  watchFailed(row: WatchBinding): Promise<boolean>;
  renew(
    row: WatchBinding,
    next: { channel: string; secretHash: string; resource: string; expiry: number; deadline: number },
  ): Promise<boolean>;
  updateAccess(generation: string, encrypted: string, expires: number): Promise<boolean>;
  refresh(generation: string): Promise<RefreshState | undefined>;
  current(row: RefreshState): Promise<boolean>;
  commit(row: RefreshState, at: number, result: RefreshResult): Promise<boolean>;
  claim(workspace: string, owner: string, now: number, cooldown: number): Promise<string | undefined>;
  release(generation: string, at: number): Promise<void>;
  view(
    workspace: string,
    owner: string,
  ): Promise<
    | (Pick<RefreshState, 'generation' | 'status' | 'checked_at' | 'last_success_at'> & {
        content: string | null;
      })
    | undefined
  >;
  reserve(workspace: string, limit: number): Promise<boolean>;
}
