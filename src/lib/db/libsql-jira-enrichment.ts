import { v4 as uuid } from 'uuid';
import type { InStatement, InValue } from '@libsql/client';
import { getLibsqlDb } from './libsql';
import type { JiraEnrichmentStore, JiraTicket } from './jira-enrichment-store';

const pending = `id=?1 AND workspace_id=?2 AND source='jira' AND enriched_at IS NULL
  AND EXISTS(SELECT 1 FROM workspace_config w WHERE w.id=work_items.workspace_id
    AND w.enabled=1 AND w.auth_user_id IS NOT NULL)`;

// Only attach data to the ticket version used for the model input. Stamp
// enriched_at last so all derived rows and the summary commit together.
const current = `${pending} AND item_type IS ?3 AND title IS ?4 AND substr(body,1,8000) IS ?5`;
const guard = `EXISTS (SELECT 1 FROM work_items WHERE ${current})`;

export const libsqlJiraEnrichment: JiraEnrichmentStore = {
  async pending(owner, id) {
    return getLibsqlDb()
      .prepare(`SELECT id,item_type,title,substr(body,1,8000) AS body FROM work_items WHERE ${pending}`)
      .get<JiraTicket>(id, owner);
  },
  async save(owner, item, result) {
    const values = [item.id, owner, item.item_type, item.title, item.body];
    const stmt = (sql: string, ...extra: InValue[]): InStatement => ({ sql, args: [...values, ...extra] });
    const topics = JSON.stringify([
      ...new Set(result.topics.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2)),
    ]);
    const goals = JSON.stringify([...new Set(result.goals)]);
    const entities = JSON.stringify(
      result.entities
        .map((e) => [
          uuid(),
          e.type,
          e.canonical_form.trim(),
          e.surface_form.trim() || e.canonical_form.trim(),
        ])
        .filter((row) => row[2]),
    );
    // The workspace scan and PR review have independent lifecycles.
    const managed = ['stale', 'scope_creep', 'priority_inversion', 'deadline_risk'];
    const signals = JSON.stringify(
      result.anomaly_signals
        .filter((a) => managed.includes(a.kind))
        .map((a) => [uuid(), a.kind, a.severity, a.evidence]),
    );
    const managedKinds = JSON.stringify(managed);
    // Legacy uniqueness may prevent creating a duplicate name. Always resolve
    // the owner again after insert. Never borrow a global ID on a collision.
    const batch = [
      stmt(
        `INSERT OR IGNORE INTO tags(id,name,category,workspace_id)
        SELECT ?2||':topic:'||value,value,'topic',?2 FROM json_each(?6) WHERE ${guard}`,
        topics,
      ),
      stmt(
        `INSERT OR IGNORE INTO item_tags(item_id,tag_id,confidence)
        SELECT ?1,t.id,1.0 FROM json_each(?6) j CROSS JOIN tags t
        WHERE ${guard} AND t.name=j.value AND t.category='topic' AND t.workspace_id=?2`,
        topics,
      ),
      stmt(`DELETE FROM item_tags WHERE ${guard} AND item_id=?1 AND EXISTS(
          SELECT 1 FROM tags t WHERE t.id=item_tags.tag_id AND t.category='goal' AND t.workspace_id=?2)`),
      stmt(
        `INSERT OR IGNORE INTO tags(id,name,category,workspace_id)
        SELECT g.id,g.name,'goal',?2 FROM json_each(?6) j CROSS JOIN goals g
        WHERE ${guard} AND g.id=j.value AND g.workspace_id=?2 AND g.status='active'`,
        goals,
      ),
      stmt(
        `INSERT OR IGNORE INTO item_tags(item_id,tag_id,confidence)
        SELECT ?1,t.id,1.0 FROM json_each(?6) j CROSS JOIN tags t CROSS JOIN goals g
        WHERE ${guard} AND t.id=j.value AND t.category='goal' AND t.workspace_id=?2
          AND g.id=t.id AND g.workspace_id=?2 AND g.status='active'`,
        goals,
      ),
      stmt(`DELETE FROM entity_mentions WHERE ${guard} AND item_id=?1 AND start_offset IS NULL`),
      stmt(
        `INSERT OR IGNORE INTO entities(id,entity_type,canonical_form,aliases,workspace_id)
        SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),'[]',?2
        FROM json_each(?6) WHERE ${guard}`,
        entities,
      ),
      stmt(
        `INSERT INTO entity_mentions(item_id,entity_id,surface_form,confidence)
        SELECT DISTINCT ?1,e.id,json_extract(j.value,'$[3]'),0.85 FROM json_each(?6) j CROSS JOIN entities e
        WHERE ${guard} AND e.entity_type=json_extract(j.value,'$[1]')
          AND e.canonical_form=json_extract(j.value,'$[2]') AND e.workspace_id=?2`,
        entities,
      ),
      stmt(
        `UPDATE anomalies SET resolved_at=datetime('now')
        WHERE ${guard} AND workspace_id=?2 AND scope='item:'||?1 AND resolved_at IS NULL
          AND kind IN (SELECT value FROM json_each(?6))
          AND kind NOT IN (SELECT json_extract(value,'$[1]') FROM json_each(?7))`,
        managedKinds,
        signals,
      ),
      stmt(
        `INSERT INTO anomalies(id,workspace_id,scope,kind,severity,evidence_item_ids,explanation)
        SELECT json_extract(value,'$[0]'),?2,'item:'||?1,json_extract(value,'$[1]'),
          json_extract(value,'$[2]'),json_array(?1),json_extract(value,'$[3]') FROM json_each(?6)
        WHERE ${guard}
        ON CONFLICT(workspace_id,scope,kind) DO UPDATE SET severity=excluded.severity,
          explanation=excluded.explanation,detected_at=excluded.detected_at,resolved_at=NULL
        WHERE anomalies.resolved_at IS NOT NULL OR anomalies.severity IS NOT excluded.severity
          OR anomalies.explanation IS NOT excluded.explanation`,
        signals,
      ),
      stmt(
        `UPDATE work_items SET summary=?6,trace_role=?7,substance=?8,trace_event_at=coalesce(updated_at,created_at),
        enriched_at=datetime('now') WHERE ${current}`,
        result.summary,
        result.trace_role,
        result.substance,
      ),
    ];
    const saved = await getLibsqlDb().raw.batch(batch, 'write');
    return saved[saved.length - 1].rowsAffected === 1;
  },
};
