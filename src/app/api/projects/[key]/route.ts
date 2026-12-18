import {projectAvailable} from '@/lib/project-crud';
import {ownedWorkspaceId} from '@/lib/active-workspace';
import {getUserWorkspaceId} from '@/lib/active-workspace';
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getLibsqlDb } from '@/lib/db/libsql';
import { projectItemFilters } from '@/lib/project-connectors';
import { getProjectDetail } from '@/lib/project-queries';
import { getProjectReadme } from '@/lib/sync/project-readme';
import { getProjectOKRs, type ProjectOKR } from '@/lib/sync/project-okrs';
import { deleteProject } from '@/lib/project-crud';

export const dynamic = 'force-dynamic';

interface AnomalyEvidence {
  id: string;
  source_id: string;
  title: string;
  url: string | null;
}

interface ProjectAnomaly {
  id: string;
  scope: string;
  kind: string;
  severity: number;
  explanation: string | null;
  evidence_item_ids: string[];
  evidence: AnomalyEvidence[];
  detected_at: string;
}

interface ProjectActionItem {
  id: string;
  source_item_id: string;
  source_id: string;
  source_title: string;
  text: string;
  assignee: string | null;
  ai_priority: string | null;
  user_priority: string | null;
  due_at: string | null;
}

type ItemFilter = ReturnType<Awaited<ReturnType<typeof projectItemFilters>>>;

async function getProjectAnomalies(workspaceId:string,projectKey: string,filter: ItemFilter): Promise<ProjectAnomaly[]> {
  const db = getLibsqlDb();
  // project-scoped anomalies + item-scoped anomalies for items in this project.
  const rows = await db
    .prepare(
      `SELECT id, scope, kind, severity, explanation, evidence_item_ids, detected_at,
              action_item_id, jira_issue_key, handled_at, dismissed_by_user
       FROM anomalies
       WHERE workspace_id=? AND resolved_at IS NULL
         AND (
           (dismissed_by_user = 0 AND handled_at IS NULL)
           OR (handled_at IS NOT NULL AND datetime(handled_at) > datetime('now', '-7 days'))
         )
         AND (
           scope = ?
           OR scope IN (
             SELECT 'item:' || id FROM work_items
             WHERE ${filter.sql}
           )
         )
       ORDER BY handled_at IS NULL DESC, severity DESC LIMIT 30`,
    )
    .all<{
      id: string;
      scope: string;
      kind: string;
      severity: number;
      explanation: string | null;
      evidence_item_ids: string;
      detected_at: string;
      action_item_id: string | null;
      jira_issue_key: string | null;
      handled_at: string | null;
      dismissed_by_user: number;
    }>(workspaceId,`project:${projectKey}`,...filter.params);

  const parsed = rows.map((r) => ({
    ...r,
    evidence_item_ids: safeParse<string[]>(r.evidence_item_ids, []),
  }));

  // Collect every distinct work_item id we need to resolve into a source link.
  const allIds = new Set<string>();
  for (const a of parsed) {
    for (const id of a.evidence_item_ids) allIds.add(id);
    if (a.scope.startsWith('item:')) allIds.add(a.scope.slice('item:'.length));
  }

  const evidenceMap = new Map<string, AnomalyEvidence>();
  if (allIds.size > 0) {
    const placeholders = Array.from(allIds).map(() => '?').join(',');
    const items = await db
      .prepare(
        `SELECT id, source_id, title, url FROM work_items WHERE workspace_id=? AND id IN (${placeholders})`,
      )
      .all<AnomalyEvidence>(workspaceId,...allIds);
    for (const it of items) evidenceMap.set(it.id, it);
  }

  return parsed.map((a) => {
    // For item-scoped anomalies, prefer the scope target as the primary link.
    const ids = a.scope.startsWith('item:')
      ? [a.scope.slice('item:'.length), ...a.evidence_item_ids]
      : a.evidence_item_ids;
    const seen = new Set<string>();
    const evidence: AnomalyEvidence[] = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const hit = evidenceMap.get(id);
      if (hit) evidence.push(hit);
    }
    return { ...a, evidence };
  });
}

async function getProjectActionItems(workspaceId:string,projectKey: string, filter:ItemFilter): Promise<ProjectActionItem[]> {
  const db = getLibsqlDb();
  // Match on the project-hub source_id (legacy 'jira' or new 'manual' hub)
  // OR on any work_item that the project's connector bindings claim — covers
  // github-only projects with action items anchored to repo / release rows.
  return db
    .prepare(
      `SELECT ai.id, ai.source_item_id, wi.source_id, wi.title AS source_title,
              ai.text, ai.assignee, ai.ai_priority, ai.user_priority, ai.due_at
       FROM action_items ai
       JOIN work_items wi ON wi.id = ai.source_item_id
       WHERE wi.workspace_id=? AND ai.state = 'open'
         AND (
           wi.source_id = ?
           OR (${filter.sql})
         )
       ORDER BY COALESCE(ai.user_priority, ai.ai_priority, 'p9') ASC,
                ai.due_at ASC NULLS LAST
       LIMIT 30`,
    )
    .all<ProjectActionItem>(workspaceId,`project:${projectKey}`, ...filter.params);
}

function safeParse<T>(s: string, fallback: T): T {
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

export async function GET(req: NextRequest, props: { params: Promise<{ key: string }> }) {
  const params = await props.params;
  await ensureSchemaAsync();

  const workspaceId = await getUserWorkspaceId();
  if (!workspaceId) return NextResponse.json({error:'Workspace unavailable'},{status:403});
  const period = req.nextUrl.searchParams.get('period') || '30d';
  const projectKey = params.key.toUpperCase();

  if (!await projectAvailable(workspaceId,projectKey)) return NextResponse.json({error:'Project unavailable'},{status:404});
  const filters = await projectItemFilters(workspaceId,projectKey);
  const baseDetail = await getProjectDetail(workspaceId,projectKey, period,filters);
  const detail = baseDetail as Awaited<ReturnType<typeof getProjectDetail>> & {
    anomalies?: ProjectAnomaly[];
    actionItems?: ProjectActionItem[];
    readme?: { content: string | null; generatedAt: string | null };
    okrs?: ProjectOKR[];
  };

  // getProjectDetail includes the stored recap. Page reads never enqueue AI.
  const [anomalies, actions, readme, okrs] = await Promise.all([
    getProjectAnomalies(workspaceId,projectKey,filters()), getProjectActionItems(workspaceId,projectKey,filters('wi')),
    getProjectReadme(workspaceId,projectKey), getProjectOKRs(workspaceId,projectKey),
  ]);
  detail.anomalies = anomalies;
  detail.actionItems = actions;
  detail.readme = {content: readme.readme, generatedAt: readme.generatedAt};
  detail.okrs = okrs;

  return NextResponse.json(detail);
}

export async function DELETE(_req: NextRequest, props: { params: Promise<{ key: string }> }) {
  const { user } = await withAuth();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  await ensureSchemaAsync();
  const params = await props.params;
  const projectKey = params.key.toUpperCase();
  const workspaceId = await ownedWorkspaceId(user.id);
  if (!workspaceId) return NextResponse.json({error:'Workspace unavailable'},{status:403});
  const deleted = await deleteProject(workspaceId,projectKey);
  if (!deleted) {
    return NextResponse.json({ error: 'project_not_found' }, { status: 404 });
  }
  return NextResponse.json({ ok: true, projectKey });
}
