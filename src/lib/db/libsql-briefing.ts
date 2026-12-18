import { getLibsqlDb } from './libsql';
import type { BriefingStore, WatchBinding, RefreshState } from './briefing-store';

const enabled = `EXISTS (SELECT 1 FROM workspace_config w WHERE w.id=google_briefings.workspace_id
  AND w.auth_user_id=google_briefings.owner AND w.enabled=1)`;
const access = 'generation,workspace_id,owner,access_enc,access_expiry,refresh_enc';
const watchFields = access + ',channel,resource,renew_at';
const watchGuard = `generation=? AND owner=? AND workspace_id=? AND renew_at=? AND ${enabled}`;
// IS compares nullable fields with null-safe equality in SQLite. On Postgres
// use IS NOT DISTINCT FROM for the snapshot comparison.
const guard = `generation=? AND workspace_id=? AND owner=? AND checked_at IS ?
  AND digest IS ? AND status=? AND ${enabled}`;
const values = (row: RefreshState) => [
  row.generation,
  row.workspace_id,
  row.owner,
  row.checked_at,
  row.digest,
  row.status,
];

export const briefingQueries = {
  gmail: `SELECT generation FROM google_briefings WHERE mailbox_hash=? AND ${enabled}`,
  calendar: `SELECT generation FROM google_briefings WHERE channel=? AND channel_secret=? AND resource=? AND ${enabled}`,
  watch: `SELECT ${watchFields} FROM google_briefings WHERE generation=? AND renew_at=? AND ${enabled}`,
  refresh: `SELECT ${access},digest,status,checked_at,last_success_at,manual_at FROM google_briefings
    WHERE generation=? AND ${enabled}`,
};

export const libsqlBriefing: BriefingStore = {
  async connect(row) {
    const result = await getLibsqlDb()
      .prepare(
        `INSERT INTO google_briefings
      (workspace_id,owner,generation,mailbox_hash,refresh_enc,access_enc,access_expiry)
      SELECT id,auth_user_id,?,?,?,?,? FROM workspace_config WHERE id=? AND auth_user_id=? AND enabled=1`,
      )
      .run(
        row.generation,
        row.mailbox_hash,
        row.refresh_enc,
        row.access_enc,
        row.access_expiry,
        row.workspace_id,
        row.owner,
      );
    return result.changes === 1;
  },
  async remove(generation) {
    return (
      (await getLibsqlDb().prepare('DELETE FROM google_briefings WHERE generation=?').run(generation))
        .changes === 1
    );
  },
  async binding(input) {
    const args =
      input.kind === 'gmail' ? [input.mailboxHash] : [input.channel, input.secretHash, input.resource];
    return (
      await getLibsqlDb()
        .prepare(briefingQueries[input.kind])
        .get<{ generation: string }>(...args)
    )?.generation;
  },
  async owned(workspace, owner) {
    // Permit consent cleanup even when the workspace has been disabled.
    return getLibsqlDb()
      .prepare(`SELECT ${watchFields} FROM google_briefings WHERE workspace_id=? AND owner=?`)
      .get<WatchBinding>(workspace, owner);
  },
  async watch(generation, deadline) {
    return getLibsqlDb().prepare(briefingQueries.watch).get<WatchBinding>(generation, deadline);
  },
  async watchFailed(row) {
    const result = await getLibsqlDb()
      .prepare(
        `UPDATE google_briefings SET status='error'
      WHERE ${watchGuard} AND status<>'error'`,
      )
      .run(row.generation, row.owner, row.workspace_id, row.renew_at);
    return result.changes === 1;
  },
  async renew(row, next) {
    const result = await getLibsqlDb()
      .prepare(
        `UPDATE google_briefings SET channel=?,resource=?,channel_secret=?,
      calendar_expiry=?,renew_at=? WHERE ${watchGuard}`,
      )
      .run(
        next.channel,
        next.resource,
        next.secretHash,
        next.expiry,
        next.deadline,
        row.generation,
        row.owner,
        row.workspace_id,
        row.renew_at,
      );
    return result.changes === 1;
  },
  async updateAccess(generation, encrypted, expires) {
    return (
      (
        await getLibsqlDb()
          .prepare('UPDATE google_briefings SET access_enc=?, access_expiry=? WHERE generation=?')
          .run(encrypted, expires, generation)
      ).changes === 1
    );
  },
  async refresh(generation) {
    return getLibsqlDb().prepare(briefingQueries.refresh).get<RefreshState>(generation);
  },
  async current(row) {
    return Boolean(
      await getLibsqlDb()
        .prepare(`SELECT 1 FROM google_briefings WHERE ${guard}`)
        .get(...values(row)),
    );
  },
  async commit(row, at, result) {
    const replacement = result.status === 'ready' ? result.replacement : undefined;
    const update = replacement ? ',content=?,digest=?' : '';
    const write = await getLibsqlDb()
      .prepare(
        `UPDATE google_briefings SET status=?,checked_at=?,last_success_at=?${update}
      WHERE ${guard}`,
      )
      .run(
        result.status,
        at,
        result.status === 'ready' ? at : row.last_success_at,
        ...(replacement ? [replacement.content, replacement.digest] : []),
        ...values(row),
      );
    return write.changes === 1;
  },
  async claim(workspace, owner, now, cooldown) {
    return (
      await getLibsqlDb()
        .prepare(
          `UPDATE google_briefings SET manual_at=?
      WHERE workspace_id=? AND owner=? AND (manual_at IS NULL OR manual_at<=?)
      AND ${enabled} RETURNING generation`,
        )
        .get<{ generation: string }>(now, workspace, owner, now - cooldown)
    )?.generation;
  },
  async release(generation, at) {
    await getLibsqlDb()
      .prepare('UPDATE google_briefings SET manual_at=NULL WHERE generation=? AND manual_at=?')
      .run(generation, at);
  },
  async view(workspace, owner) {
    return getLibsqlDb()
      .prepare(
        `SELECT generation,status,checked_at,last_success_at,content FROM google_briefings
      WHERE workspace_id=? AND owner=? AND ${enabled}`,
      )
      .get<NonNullable<Awaited<ReturnType<BriefingStore['view']>>>>(workspace, owner);
  },
  async reserve(workspace, limit) {
    const result = await getLibsqlDb()
      .prepare(
        `INSERT INTO briefing_budget(workspace_id,day,calls) VALUES (?,date('now'),1)
      ON CONFLICT(workspace_id) DO UPDATE SET day=excluded.day,
        calls=CASE WHEN day=excluded.day THEN calls+1 ELSE 1 END
      WHERE day<>excluded.day OR calls<?`,
      )
      .run(workspace, limit);
    return result.changes === 1;
  },
};
