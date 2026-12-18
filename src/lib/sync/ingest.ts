import { isDeepStrictEqual } from 'node:util';
import { v4 as uuid } from 'uuid';
import { parseEmailAddress } from '../enrichment/address';
import { ensureSchemaAsync } from '../db/init-schema-async';
import { ingestStore } from '../db/stores';
import type { ItemWrite, LinkRowInput } from '../db/ingest-store';
import { jiraIdentity } from './identity';
import { diffFields } from './versioning';
import { JIRA_ENRICH_LIMIT, type WorkItemInput, type SyncResult } from './types';

export type { LinkRowInput } from '../db/ingest-store';

// Bound each database request. Link lookup sends only IDs, even when callers
// provide complete work items as endpoints.
const LINK_PAGE = 250;
const ITEM_PAGE = 32;
const PAGE_BYTES = 512 * 1024;

export async function ingestLinks(links: LinkRowInput[], workspaceId = 'default') {
  await ensureSchemaAsync();
  let inserted = 0;
  for (let i = 0; i < links.length; i += LINK_PAGE) {
    inserted += await ingestStore.link(workspaceId, links.slice(i, i + LINK_PAGE));
  }
  return { inserted, skipped: links.length - inserted };
}

function externalKey(item: Pick<WorkItemInput, 'source' | 'source_id'>) {
  return JSON.stringify([item.source, item.source_id]);
}

function parseMetadata(value: string | null): WorkItemInput['metadata'] {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

function eligibleTicket(item: WorkItemInput) {
  return (
    item.source === 'jira' &&
    item.metadata?.placeholder !== true &&
    item.item_type !== 'project' &&
    item.item_type !== 'project_hub' &&
    !item.source_id.startsWith('project:')
  );
}

export async function ingestItems(
  items: WorkItemInput[],
  workspaceId = 'default',
  changesOut?: Set<string> | Map<string, WorkItemInput>,
): Promise<SyncResult> {
  await ensureSchemaAsync();
  const result: SyncResult = {
    source: items[0]?.source || 'unknown',
    itemsSynced: 0,
    itemsUpdated: 0,
    itemsSkipped: 0,
    errors: [],
  };
  const aliases = new Set(
    items.some((i) => i?.source === 'jira')
      ? (await ingestStore.aliases(workspaceId)).map((a) => a.trim().toLowerCase()).filter(Boolean)
      : [],
  );
  const projects = new Set<string>();
  const tickets = new Map<string, number>();
  const rememberRef = (metadata: WorkItemInput['metadata']) => {
    const ref = metadata?.project ?? metadata?.entity_key;
    if (typeof ref === 'string' && ref.trim()) projects.add(ref.trim());
  };

  function committed(write: ItemWrite) {
    const { item, id, previous, changes } = write;
    if (previous && !changes) {
      result.itemsSkipped++;
      return;
    }
    if (previous) result.itemsUpdated++;
    else result.itemsSynced++;
    if (eligibleTicket(item)) {
      rememberRef(item.metadata);
      if (previous) rememberRef(parseMetadata(previous.metadata));
      if (write.reclassify) tickets.set(id, Date.parse(item.updated_at || item.created_at) || 0);
    }
    if (changesOut instanceof Map) changesOut.set(id, item);
    else changesOut?.add(id);
  }

  // A page has at most one outstanding write per external ID. A second
  // version in the same import reads the committed state from the first.
  async function processPage(page: WorkItemInput[], retry = true): Promise<void> {
    const existing = await ingestStore.existing(workspaceId, page);
    const byKey = new Map(existing.map((row) => [externalKey(row), row]));
    const writes: ItemWrite[] = [];
    for (const item of page) {
      const previous = byKey.get(externalKey(item));
      const metadata = item.metadata ? JSON.stringify(item.metadata) : null;
      if (!previous) {
        writes.push({ item, id: uuid(), metadata, reclassify: eligibleTicket(item) });
        continue;
      }
      if (
        (item.source === 'jira' && item.metadata?.placeholder === true) ||
        (previous.updated_at &&
          item.updated_at &&
          Date.parse(previous.updated_at) > Date.parse(item.updated_at))
      ) {
        result.itemsSkipped++;
        continue;
      }
      const changes = diffFields(previous, item, metadata);
      if (!changes) {
        const before = parseMetadata(previous.metadata);
        if (
          item.source !== 'jira' ||
          (before?.is_mine === item.metadata?.is_mine &&
            before?.assigned_to_me === item.metadata?.assigned_to_me)
        ) {
          result.itemsSkipped++;
          continue;
        }
      }
      // Only the fields used by the classification prompt can invalidate it.
      const reclassify =
        eligibleTicket(item) &&
        !!(
          changes?.title ||
          changes?.item_type ||
          (changes?.body && previous.body?.slice(0, 8000) !== item.body?.slice(0, 8000)) ||
          parseMetadata(previous.metadata)?.placeholder === true
        );
      writes.push({ item, id: previous.id, metadata, previous, changes: changes ?? undefined, reclassify });
    }
    if (!writes.length) return;
    let accepted: boolean[];
    try {
      accepted = await ingestStore.commit(workspaceId, writes);
    } catch (error) {
      // Keep failures local without retrying a whole page against a down service.
      if (writes.length > 1 && /SQLITE_CONSTRAINT|constraint failed/i.test(String(error))) {
        const half = Math.ceil(writes.length / 2);
        await processPage(
          writes.slice(0, half).map((w) => w.item),
          retry,
        );
        await processPage(
          writes.slice(half).map((w) => w.item),
          retry,
        );
      } else {
        for (const { item } of writes) result.errors.push(`${item.source_id}: ${String(error)}`);
      }
      return;
    }
    const conflicts: WorkItemInput[] = [];
    writes.forEach((write, i) => {
      if (accepted[i]) committed(write);
      else if (retry) conflicts.push(write.item);
      else result.errors.push(`${write.item.source_id}: concurrent import`);
    });
    if (conflicts.length) await processPage(conflicts, false);
  }

  const page = new Map<string, WorkItemInput>();
  let bytes = 0;
  async function flush() {
    if (!page.size) return;
    await processPage([...page.values()]);
    page.clear();
    bytes = 0;
  }
  for (const input of items) {
    if (
      !input ||
      !input.source ||
      !input.source_id ||
      !input.item_type ||
      typeof input.title !== 'string' ||
      !input.created_at
    ) {
      result.errors.push(`${input?.source_id ?? 'unknown'}: missing required fields`);
      continue;
    }
    const item =
      input.source === 'gmail'
        ? { ...input, author: parseEmailAddress(input.author)?.email ?? input.author }
        : input.source === 'jira'
          ? jiraIdentity(input, aliases)
          : input;
    const key = externalKey(item);
    const prior = page.get(key);
    // Jira emits the same synthetic project for every child, with a new
    // creation timestamp. Avoid flushing a database page for each repeat.
    if (
      prior &&
      item.source === 'jira' &&
      (item.metadata?.placeholder === true ||
        (item.item_type === 'project' && isDeepStrictEqual(prior, { ...item, created_at: prior.created_at })))
    ) {
      result.itemsSkipped++;
      continue;
    }
    const size = Buffer.byteLength(JSON.stringify(item));
    if (prior || page.size >= ITEM_PAGE || bytes + size > PAGE_BYTES) await flush();
    page.set(key, item);
    bytes += size;
  }
  await flush();
  if (projects.size) result.changedJiraRefs = [...projects];
  if (tickets.size)
    result.changedJiraIds = [...tickets]
      .sort((a, b) => b[1] - a[1])
      .slice(0, JIRA_ENRICH_LIMIT)
      .map(([id]) => id);
  return result;
}
