import type { ProjectStore, ProjectRecord, ProjectAggregate } from './project-store';
import { getLibsqlDb } from './libsql';

const fields = 'project_key AS projectKey,name,created_via AS createdVia,updated_at AS updatedAt';
const scope = 'workspace_id=? AND project_key=?';

export const libsqlProjects: ProjectStore = {
  async changedProjects(owner, refs) {
    if (!refs.length) return [];
    return getLibsqlDb()
      .prepare(
        `
      WITH refs AS (SELECT value ref FROM json_each(?)),
      changed AS (
        SELECT c.project_key FROM refs r CROSS JOIN project_connectors c
          WHERE c.workspace_id=? AND c.kind='jira' AND c.ref=r.ref
        UNION SELECT ref FROM refs r
          WHERE NOT EXISTS(SELECT 1 FROM project_connectors WHERE workspace_id=? AND kind='jira' AND ref=r.ref)
            AND NOT EXISTS(SELECT 1 FROM project_connectors WHERE workspace_id=? AND project_key=r.ref)
      )
      SELECT d.project_key AS projectKey, p.readme IS NOT NULL AS hasReadme,
        EXISTS(SELECT 1 FROM goals WHERE workspace_id=? AND project_key=d.project_key
          AND kind='objective' AND derived_from='ai_okr' AND status='active') AS hasOkrs
      FROM changed d LEFT JOIN workspace_projects p ON p.workspace_id=? AND p.project_key=d.project_key
    `,
      )
      .all<{ projectKey: string; hasReadme: number; hasOkrs: number }>(
        JSON.stringify(refs),
        owner,
        owner,
        owner,
        owner,
        owner,
      );
  },
  async cards(owner, start, end, prior) {
    // Resolve each source reference against the workspace's existing binding
    // index. Deduplicate tickets which match both metadata aliases.
    return getLibsqlDb()
      .prepare(
        `
      WITH items AS MATERIALIZED (
        SELECT id,source,status,updated_at,created_at,
          CASE WHEN json_valid(metadata) THEN CASE source
            WHEN 'jira' THEN json_extract(metadata,'$.project')
            WHEN 'github' THEN json_extract(metadata,'$.repo')
            WHEN 'slack' THEN json_extract(metadata,'$.channel_id')
            WHEN 'notion' THEN json_extract(metadata,'$.database_id') END END AS ref1,
          CASE WHEN json_valid(metadata) THEN CASE source
            WHEN 'jira' THEN json_extract(metadata,'$.entity_key')
            WHEN 'github' THEN json_extract(metadata,'$.repo_full_name')
            WHEN 'slack' THEN json_extract(metadata,'$.channel')
            WHEN 'notion' THEN json_extract(metadata,'$.page_id') END END AS ref2
        FROM work_items WHERE workspace_id=? AND source IN ('jira','github','slack','notion')
      ), matched AS MATERIALIZED (
        SELECT c.project_key,i.id,i.status,i.created_at,i.updated_at FROM items i
        CROSS JOIN project_connectors c WHERE c.workspace_id=? AND c.kind=i.source AND c.ref IN (i.ref1,i.ref2)
        UNION
        SELECT coalesce(i.ref1,i.ref2),i.id,i.status,i.created_at,i.updated_at FROM items i
        WHERE i.source='jira' AND coalesce(i.ref1,i.ref2) IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM project_connectors c WHERE c.workspace_id=?
            AND c.kind='jira' AND c.ref=coalesce(i.ref1,i.ref2))
          AND NOT EXISTS (SELECT 1 FROM project_connectors c WHERE c.workspace_id=?
            AND c.project_key=coalesce(i.ref1,i.ref2))
      ), keys AS (
        SELECT project_key FROM workspace_projects WHERE workspace_id=?
        UNION SELECT project_key FROM project_connectors WHERE workspace_id=?
        UNION SELECT project_key FROM matched
      ), totals AS (
        SELECT project_key,COUNT(*) total,
          COUNT(*) FILTER(WHERE status IN ('done','closed','resolved')) done,
          COUNT(*) FILTER(WHERE status IN ('done','closed','resolved') AND updated_at BETWEEN ? AND ?) velocity,
          COUNT(*) FILTER(WHERE status IN ('done','closed','resolved') AND updated_at>=? AND updated_at<?) previous,
          COUNT(*) FILTER(WHERE coalesce(status,'') NOT IN ('done','closed','resolved')
            AND julianday(coalesce(updated_at,created_at))<=julianday('now','-14 days')) stale
        FROM matched GROUP BY project_key
      ), prs AS (
        SELECT m.project_key,COUNT(DISTINCT t.pr_ref) n FROM matched m CROSS JOIN issue_trails t
          WHERE t.issue_item_id=m.id AND t.match_status IN ('matched','ai_matched') GROUP BY m.project_key
      )
      SELECT k.project_key AS key,p.name,substr(p.recap,1,400) recap,
        coalesce(t.total,0) total,coalesce(t.done,0) done,coalesce(t.velocity,0) velocity,
        coalesce(t.previous,0) previous,coalesce(t.stale,0) stale,coalesce(prs.n,0) prCount
      FROM keys k LEFT JOIN workspace_projects p ON p.workspace_id=? AND p.project_key=k.project_key
        LEFT JOIN totals t ON t.project_key=k.project_key LEFT JOIN prs ON prs.project_key=k.project_key
    `,
      )
      .all<ProjectAggregate>(owner, owner, owner, owner, owner, owner, start, end, prior, start, owner);
  },
  async get(owner, key) {
    return (
      (await getLibsqlDb()
        .prepare(`SELECT ${fields} FROM workspace_projects WHERE ${scope}`)
        .get<ProjectRecord>(owner, key)) ?? null
    );
  },
  async create(owner, key, name, via) {
    return (
      (await getLibsqlDb()
        .prepare(
          `INSERT INTO workspace_projects(workspace_id,project_key,name,created_via)
      VALUES (?,?,?,?) ON CONFLICT(workspace_id,project_key) DO NOTHING RETURNING ${fields}`,
        )
        .get<ProjectRecord>(owner, key, name, via)) ?? null
    );
  },
  async exists(owner, key) {
    if (!owner || !key) return false;
    const row = await getLibsqlDb()
      .prepare(
        `SELECT 1 FROM workspace_config
      WHERE id=? AND enabled=1 AND auth_user_id IS NOT NULL AND (
        EXISTS(SELECT 1 FROM workspace_projects WHERE ${scope}) OR
        EXISTS(SELECT 1 FROM project_connectors WHERE ${scope}) OR
        (NOT EXISTS(SELECT 1 FROM project_connectors WHERE workspace_id=? AND kind='jira' AND ref=?)
        AND EXISTS(SELECT 1 FROM work_items WHERE workspace_id=? AND source='jira'
          AND CASE WHEN json_valid(metadata) THEN
            coalesce(json_extract(metadata,'$.project'),json_extract(metadata,'$.entity_key'))=? END))
      )`,
      )
      .get(owner, owner, key, owner, key, owner, key, owner, key);
    return !!row;
  },
  async content(owner, key) {
    return getLibsqlDb()
      .prepare(
        `SELECT name,recap,summary_generated_at,readme,readme_generated_at FROM workspace_projects WHERE ${scope}`,
      )
      .get<{
        name: string;
        recap: string | null;
        summary_generated_at: string | null;
        readme: string | null;
        readme_generated_at: string | null;
      }>(owner, key);
  },
  async save(owner, key, name, field, text) {
    const [col, stamp] =
      field === 'recap' ? ['recap', 'summary_generated_at'] : ['readme', 'readme_generated_at'];
    const now = new Date().toISOString();
    await getLibsqlDb()
      .prepare(
        `INSERT INTO workspace_projects(workspace_id,project_key,name,${col},${stamp},updated_at)
      VALUES (?,?,?,?,?,?) ON CONFLICT(workspace_id,project_key) DO UPDATE SET
      ${col}=excluded.${col},${stamp}=excluded.${stamp},updated_at=excluded.updated_at`,
      )
      .run(owner, key, name, text, now, now);
  },
  async remove(owner, key) {
    // Evaluate the existence guard within the same transaction as every deletion.
    const guard = `EXISTS(SELECT 1 FROM workspace_projects WHERE ${scope})`;
    const goals = `SELECT id FROM goals WHERE ${scope}`;
    const dependents = [
      `DELETE FROM metrics_snapshots WHERE goal_id IN (${goals})`,
      `DELETE FROM projects WHERE goal_id IN (${goals})`,
      `DELETE FROM almanac_doc_sections WHERE doc_id IN (SELECT id FROM almanac_docs WHERE ${scope})`,
      ...[
        'project_connectors',
        'project_github_configs',
        'almanac_docs',
        'project_backlog_items',
        'goals',
      ].map((table) => `DELETE FROM ${table} WHERE ${scope}`),
    ];
    const results = await getLibsqlDb().raw.batch(
      [
        ...dependents.map((sql) => ({ sql: sql + ' AND ' + guard, args: [owner, key, owner, key] })),
        { sql: `DELETE FROM workspace_projects WHERE ${scope}`, args: [owner, key] },
      ],
      'write',
    );
    return results[results.length - 1].rowsAffected === 1;
  },
};
