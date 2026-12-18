import type { AnomalyStore } from './anomaly-store';
import { getLibsqlDb } from './libsql';

// One statement sees a consistent snapshot and returns only the number of
// changes. Keep raw ticket descriptions and unbounded evidence out of Vercel.
// Rank by activity and ID so identical inputs always yield identical evidence.
export const scanInputs = `
WITH owner AS MATERIALIZED (
  SELECT id FROM workspace_config WHERE id=?1 AND enabled=1 AND auth_user_id IS NOT NULL
), tickets AS MATERIALIZED (
  SELECT w.id, w.status, w.author, coalesce(w.updated_at,w.created_at) activity,
    coalesce(json_extract(w.metadata,'$.project'),json_extract(w.metadata,'$.entity_key')) ref,
    cast(json_extract(w.metadata,'$.comment_count') AS integer) comments,
    coalesce(json_extract(w.metadata,'$.last_commented_at'),w.updated_at) last_comment
  FROM work_items w
  WHERE w.workspace_id=?1 AND EXISTS (SELECT 1 FROM owner) AND w.source='jira'
    AND w.status IN ('open','active','done','closed','resolved') AND json_valid(w.metadata)
), mapped AS MATERIALIZED (
  SELECT t.*, coalesce(c.project_key,t.ref) project
  FROM tickets t LEFT JOIN project_connectors c INDEXED BY idx_project_connectors_ref
    ON c.workspace_id=?1 AND c.kind='jira' AND c.ref=t.ref
  WHERE t.ref IS NOT NULL AND t.ref<>''
), active AS MATERIALIZED (
  SELECT *, julianday('now')-julianday(activity) age,
    row_number() OVER(PARTITION BY project ORDER BY activity,id) oldest,
    row_number() OVER(PARTITION BY project,coalesce(author,'')='' ORDER BY activity,id) owner_rank
  FROM mapped WHERE status IN ('active','open')
), stale AS (
  SELECT project, count(*) n, count(*) FILTER(WHERE age>14) late,
    json_group_array(id ORDER BY oldest) FILTER(WHERE age>14 AND oldest<=10) evidence
  FROM active GROUP BY project HAVING late>0
), closed AS (
  SELECT id,project,activity, NOT EXISTS(
    SELECT 1 FROM issue_trails t WHERE t.issue_item_id=m.id
  ) missing
  FROM mapped m WHERE status IN ('done','closed','resolved')
    AND julianday('now')-julianday(activity)>=1
    AND EXISTS(SELECT 1 FROM project_connectors c WHERE c.workspace_id=?1
      AND c.project_key=m.project AND c.kind='github')
), code_gaps AS (
  SELECT project,count(*) n,sum(missing) gaps,
    json_group_array(id ORDER BY pos) FILTER(WHERE missing AND pos<=10) evidence
  FROM (SELECT *,row_number() OVER(PARTITION BY project,missing ORDER BY activity DESC,id) pos FROM closed)
  GROUP BY project HAVING gaps>=5 AND gaps>=0.30*count(*)
), drift AS (
  SELECT g.id, g.name, count(*) n, count(*) FILTER(WHERE w.status IN ('done','closed','resolved')) done
  FROM goals g CROSS JOIN item_tags it ON it.tag_id=g.id CROSS JOIN work_items w ON w.id=it.item_id
  WHERE g.workspace_id=?1 AND EXISTS (SELECT 1 FROM owner) AND w.workspace_id=g.workspace_id
    AND g.status='active' AND julianday(g.target_at)-julianday('now') BETWEEN 0 AND 30
  GROUP BY g.id HAVING done*2<count(*)
), live(scope,kind,severity,evidence,explanation) AS MATERIALIZED (
  SELECT 'project:'||project,'stale',min(1.0,1.5*late/n),evidence,
    printf('%d of %d active items have gone more than 14 days without an update.',late,n) FROM stale
  UNION ALL
  SELECT 'item:'||id,'owner_gap',0.55,json_array(id),'Active for over 3 days with no recorded owner.'
    FROM active WHERE coalesce(author,'')='' AND age>3 AND owner_rank<=20
  UNION ALL
  SELECT 'item:'||id,'churning',min(1.0,comments/30.0),json_array(id),
    printf('%d comments followed by at least 7 days of silence.',comments)
    FROM active WHERE comments>=8 AND julianday('now')-julianday(last_comment)>=7
  UNION ALL
  SELECT 'project:'||project,'ticket_no_pr',0.4+0.6*gaps/n,evidence,
    printf('%d of %d closed tickets have no linked pull request. Check whether a code change was expected.',gaps,n)
    FROM code_gaps
  UNION ALL
  SELECT 'goal:'||id,'goal_drift',0.7,'[]',
    printf('“%s” is due within 30 days. %d of %d contributing items are done.',name,done,n) FROM drift
), changes AS MATERIALIZED (
  SELECT coalesce(a.id,lower(hex(randomblob(16)))) id,l.scope,l.kind,l.severity,l.evidence,l.explanation,
    datetime('now') detected_at,NULL resolved_at
  FROM live l LEFT JOIN anomalies a ON a.workspace_id=?1 AND a.scope=l.scope AND a.kind=l.kind
  WHERE a.id IS NULL OR a.resolved_at IS NOT NULL OR a.severity IS NOT l.severity
    OR a.evidence_item_ids IS NOT l.evidence OR a.explanation IS NOT l.explanation
  UNION ALL
  SELECT a.id,a.scope,a.kind,a.severity,a.evidence_item_ids,a.explanation,a.detected_at,datetime('now')
  FROM anomalies a
  WHERE a.workspace_id=?1 AND a.resolved_at IS NULL AND EXISTS (SELECT 1 FROM owner)
    -- Materialize one set of non-null keys instead of scanning live for each open row.
    AND json_array(a.scope,a.kind) NOT IN (SELECT json_array(scope,kind) FROM live)
    AND ((a.scope LIKE 'project:%' AND a.kind IN ('stale','ticket_no_pr'))
      OR (a.scope LIKE 'goal:%' AND a.kind='goal_drift')
      OR (a.scope LIKE 'item:%' AND a.kind IN ('owner_gap','churning')
        AND EXISTS(SELECT 1 FROM work_items wi WHERE wi.id=substr(a.scope,6)
          AND wi.workspace_id=?1 AND wi.source='jira')))
)`;

const scanSql = `${scanInputs}
INSERT INTO anomalies(id,workspace_id,scope,kind,severity,evidence_item_ids,explanation,detected_at,resolved_at)
SELECT id,?1,scope,kind,severity,evidence,explanation,detected_at,resolved_at FROM changes WHERE true
ON CONFLICT(workspace_id,scope,kind) DO UPDATE SET
  severity=excluded.severity,evidence_item_ids=excluded.evidence_item_ids,explanation=excluded.explanation,
  detected_at=excluded.detected_at,resolved_at=excluded.resolved_at`;

const open = 'workspace_id=? AND id=? AND handled_at IS NULL AND resolved_at IS NULL AND dismissed_by_user=0';

export const libsqlAnomalies: AnomalyStore = {
  async scan(owner) {
    if (!owner) return 0;
    return (await getLibsqlDb().prepare(scanSql).run(owner)).changes;
  },
  async createAction(owner, id, action) {
    // Both statements must succeed. Concurrent requests see the first claim.
    const [claim] = await getLibsqlDb().raw.batch(
      [
        {
          sql: `UPDATE anomalies SET handled_at=datetime('now'),action_item_id=?,handled_note=?,dismissed_by_user=?
        WHERE ${open} AND EXISTS(SELECT 1 FROM work_items WHERE workspace_id=? AND id=?)`,
          args: [action.id, action.note, Number(action.dismiss), owner, id, owner, action.hubId],
        },
        {
          sql: `INSERT INTO action_items(id,source_item_id,text,assignee,due_at,user_priority,state)
          SELECT ?,?,?,?,?,?,'open' WHERE changes()=1`,
          args: [action.id, action.hubId, action.text, action.assignee, action.dueAt, action.priority],
        },
      ],
      'write',
    );
    return claim.rowsAffected === 1;
  },
  async claim(owner, id, note, dismiss) {
    const result = await getLibsqlDb()
      .prepare(
        `UPDATE anomalies SET handled_at=datetime('now'),
      handled_note=?, dismissed_by_user=? WHERE ${open}`,
      )
      .run(note, Number(dismiss), owner, id);
    return result.changes === 1;
  },
  async completeJira(owner, id, key, dismiss) {
    const result = await getLibsqlDb()
      .prepare(
        `UPDATE anomalies SET jira_issue_key=?,dismissed_by_user=?
      WHERE workspace_id=? AND id=? AND handled_at IS NOT NULL AND action_item_id IS NULL
        AND jira_issue_key IS NULL AND dismissed_by_user=0`,
      )
      .run(key, Number(dismiss), owner, id);
    if (!result.changes) throw new Error('Could not record Jira issue');
  },
};
