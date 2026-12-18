import {getLibsqlDb} from './libsql';
import type {MailStore} from './mail-store';

export const libsqlMail:MailStore = {
  async stats(owner) {
    const [items,tags,links] = await getLibsqlDb().raw.batch([
      {sql:`SELECT COUNT(*) AS total,COUNT(enriched_at) AS enriched,COUNT(NULLIF(summary,'')) AS summaries,
          SUM(EXISTS(SELECT 1 FROM item_chunks c WHERE c.item_id=wi.id)) AS chunked,
          SUM(EXISTS(SELECT 1 FROM item_chunks c JOIN chunk_embeddings_meta e ON e.chunk_id=c.id WHERE c.item_id=wi.id)) AS embedded,
          SUM((SELECT COUNT(*) FROM entity_mentions m WHERE m.item_id=wi.id)) AS mentions
        FROM work_items wi WHERE workspace_id=? AND source='gmail'`,args:[owner]},
      {sql:`SELECT SUM(category='topic') AS topics,SUM(category='gmail_category') AS categories
        FROM tags WHERE workspace_id=?`,args:[owner]},
      {sql:`SELECT COUNT(*) AS n FROM (
          SELECT l.id FROM work_items a JOIN links l ON l.source_item_id=a.id JOIN work_items b ON b.id=l.target_item_id
            WHERE a.workspace_id=? AND b.workspace_id=? AND a.source='gmail'
          UNION ALL
          SELECT l.id FROM work_items b JOIN links l ON l.target_item_id=b.id JOIN work_items a ON a.id=l.source_item_id
            WHERE b.workspace_id=? AND a.workspace_id=? AND b.source='gmail' AND a.source<>'gmail'
        )`,args:[owner,owner,owner,owner]},
    ],'read');
    const item=items.rows[0];
    return {
      totalGmail:Number(item.total),enriched:Number(item.enriched),chunked:Number(item.chunked),
      embedded:Number(item.embedded),entityMentions:Number(item.mentions),topicTags:Number(tags.rows[0].topics),
      gmailCategoryTags:Number(tags.rows[0].categories),withSummary:Number(item.summaries),gmailLinks:Number(links.rows[0].n),
    };
  },
  async classified(owner,ids) {
    return getLibsqlDb().prepare(`SELECT id,source,source_id,title,metadata FROM work_items
      WHERE workspace_id=? AND source='gmail' AND enriched_at IS NOT NULL
        AND id IN (SELECT value FROM json_each(?))`)
      .all<{id:string;source:string;source_id:string;title:string;metadata:string|null}>(owner,JSON.stringify(ids));
  },
};
