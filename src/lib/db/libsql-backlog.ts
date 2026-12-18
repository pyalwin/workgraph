import { getLibsqlDb } from './libsql';
import type { BacklogStore, IdentifiedItem } from './backlog-store';
import type {
  BacklogItem,
  BacklogState,
  BacklogKind,
  BacklogSource,
  BacklogEvidence,
} from '../project-backlog';

interface BacklogRow {
  id: string;
  workspace_id: string;
  project_key: string;
  kind: string;
  title: string;
  description: string | null;
  source: string;
  state: string;
  ai_generated: number;
  evidence: string | null;
  created_at: string;
  updated_at: string;
  done_at: string | null;
  dismissed_at: string | null;
}

function rowTo(row: BacklogRow): BacklogItem {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectKey: row.project_key,
    kind: row.kind as BacklogKind,
    title: row.title,
    description: row.description,
    source: (row.source as BacklogSource) ?? 'manual',
    state: row.state as BacklogState,
    aiGenerated: row.ai_generated === 1,
    evidence: parseEvidence(row.evidence),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    doneAt: row.done_at,
    dismissedAt: row.dismissed_at,
  };
}

function parseEvidence(raw: string | null): BacklogEvidence | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as BacklogEvidence) : null;
  } catch {
    return null;
  }
}

async function existingItem(input: IdentifiedItem) {
  const { id, legacy } = input;
  const row = await getLibsqlDb()
    .prepare(
      `SELECT * FROM project_backlog_items
    WHERE workspace_id=? AND project_key=? AND id IN (?,?) ORDER BY id=? DESC LIMIT 1`,
    )
    .get<BacklogRow>(input.workspaceId, input.projectKey.toUpperCase(), id, legacy, id);
  return { id, row };
}

export const libsqlBacklog: BacklogStore = {
  async queue(owner, project, jobs) {
    if (!jobs.length) return [];
    // Recheck the binding at insertion. A retried event can only add missing jobs.
    const rows = await getLibsqlDb()
      .prepare(
        `
    INSERT INTO agent_jobs(id,workspace_id,kind,status,params)
    SELECT json_extract(j.value,'$.id'),c.workspace_id,'almanac.backlog','queued',
      json_object('workspaceId',c.workspace_id,'projectKey',c.project_key,'repoKey',c.ref,'ref',json_extract(j.value,'$.ref'))
    FROM json_each(?) j CROSS JOIN project_connectors c
    JOIN workspace_config w ON w.id=c.workspace_id AND w.enabled=1 AND w.auth_user_id IS NOT NULL
    WHERE c.workspace_id=? AND c.project_key=? AND c.kind='github' AND c.ref=json_extract(j.value,'$.repoKey')
    ON CONFLICT(id) DO NOTHING RETURNING id`,
      )
      .all<{ id: string }>(JSON.stringify(jobs), owner, project);
    return rows.map((row) => row.id);
  },
  async list(workspaceId, projectKey, filter) {
    const db = getLibsqlDb();
    const clauses: string[] = ['workspace_id = ?', 'project_key = ?'];
    const params: string[] = [workspaceId, projectKey.toUpperCase()];

    if (filter.state && filter.state !== 'all') {
      clauses.push('state = ?');
      params.push(filter.state);
    }
    if (filter.kind && filter.kind !== 'all') {
      clauses.push('kind = ?');
      params.push(filter.kind);
    }

    const rows = await db
      .prepare(
        `SELECT * FROM project_backlog_items
       WHERE ${clauses.join(' AND ')}
       ORDER BY
         CASE state
           WHEN 'in_progress' THEN 0
           WHEN 'open' THEN 1
           WHEN 'done' THEN 2
           WHEN 'dismissed' THEN 3
         END,
         CASE kind WHEN 'todo' THEN 0 WHEN 'feature' THEN 1 END,
         updated_at DESC`,
      )
      .all<BacklogRow>(...params);
    return rows.map(rowTo);
  },
  async ingest(input) {
    const db = getLibsqlDb();
    const projectKey = input.projectKey.toUpperCase();
    const { id, row } = await existingItem(input);
    const evidence = input.evidence ? JSON.stringify(input.evidence) : null;
    if (row) {
      const description = input.description ?? row.description;
      const nextEvidence = evidence ?? row.evidence;
      if (description === row.description && nextEvidence === row.evidence) return 'skipped';
      const result = await db
        .prepare(
          `UPDATE project_backlog_items
      SET description=coalesce(?,description), evidence=coalesce(?,evidence), updated_at=datetime('now')
      WHERE workspace_id=? AND project_key=? AND id=?
        AND (description IS NOT coalesce(?,description) OR evidence IS NOT coalesce(?,evidence))`,
        )
        .run(
          input.description ?? null,
          evidence,
          input.workspaceId,
          projectKey,
          row.id,
          input.description ?? null,
          evidence,
        );
      return result.changes ? 'updated' : 'skipped';
    }
    const result = await db
      .prepare(
        `INSERT INTO project_backlog_items
    (id,workspace_id,project_key,kind,title,description,source,state,ai_generated,evidence)
    VALUES (?,?,?,?,?,?,?,'open',?,?) ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        id,
        input.workspaceId,
        projectKey,
        input.kind,
        input.title.trim(),
        input.description ?? null,
        input.source ?? 'almanac',
        input.aiGenerated === false ? 0 : 1,
        evidence,
      );
    return result.changes ? 'inserted' : 'skipped';
  },
  async create(input) {
    const row = await getLibsqlDb()
      .prepare(
        `INSERT INTO project_backlog_items
    (id, workspace_id, project_key, kind, title, description, source, state, ai_generated, evidence)
    SELECT ?,?,?,?,?,?,?,'open',0,?
    WHERE NOT EXISTS (SELECT 1 FROM project_backlog_items WHERE workspace_id=? AND project_key=? AND id=?)
    ON CONFLICT(id) DO NOTHING RETURNING *`,
      )
      .get<BacklogRow>(
        input.id,
        input.workspaceId,
        input.projectKey,
        input.kind,
        input.title,
        input.description ?? null,
        input.source ?? 'manual',
        input.evidence ? JSON.stringify(input.evidence) : null,
        input.workspaceId,
        input.projectKey,
        input.legacy,
      );
    return row ? rowTo(row) : null;
  },
  async update(owner, project, id, patch) {
    const db = getLibsqlDb();
    const scope = [owner, project, id];
    const sets: string[] = [];
    const changes: string[] = [];
    const values: (string | null)[] = [];
    // Only fixed, allowlisted column names appear in SQL. A duplicate edit
    // must not touch updated_at or reset the time a task was completed.
    for (const field of ['state', 'kind', 'title', 'description'] as const) {
      const value = patch[field];
      if (value === undefined) continue;
      sets.push(field + '=?');
      changes.push(field + ' IS NOT ?');
      values.push(value);
    }
    const timestamps: string[] = [];
    if (patch.state) {
      // Changing a description while resubmitting the same state keeps its timestamp.
      for (const state of ['done', 'dismissed']) {
        timestamps.push(patch.state);
        const stamp = state + '_at';
        const time = state === patch.state ? "datetime('now')" : 'NULL';
        sets.push(`${stamp}=CASE WHEN state=? THEN ${stamp} ELSE ${time} END`);
      }
    }
    if (changes.length) {
      const updated = await db
        .prepare(
          `UPDATE project_backlog_items SET ${sets.join(',')},updated_at=datetime('now')
      WHERE workspace_id=? AND project_key=? AND id=? AND (${changes.join(' OR ')}) RETURNING *`,
        )
        .get<BacklogRow>(...values, ...timestamps, ...scope, ...values);
      if (updated) return { item: rowTo(updated), changed: true };
    }
    const row = await db
      .prepare('SELECT * FROM project_backlog_items WHERE workspace_id=? AND project_key=? AND id=?')
      .get<BacklogRow>(...scope);
    return row ? { item: rowTo(row), changed: false } : null;
  },
  async remove(workspaceId, projectKey, id) {
    const result = await getLibsqlDb()
      .prepare(`DELETE FROM project_backlog_items WHERE workspace_id = ? AND project_key=? AND id = ?`)
      .run(workspaceId, projectKey.toUpperCase(), id);
    return result.changes > 0;
  },
  async lastIngest(workspaceId, projectKey) {
    const row = await getLibsqlDb()
      .prepare(
        `SELECT MAX(updated_at) AS latest FROM project_backlog_items
       WHERE workspace_id = ? AND project_key = ? AND source = 'almanac'`,
      )
      .get<{ latest: string | null }>(workspaceId, projectKey.toUpperCase());
    return row?.latest ?? null;
  },
};
