import { legacyAgentEnabled } from './legacy-agent';

export function projectRefreshEvents(workspaceId: string, projectKey: string) {
  return [
    { name: 'workgraph/project-summary.regen', data: { workspaceId, projectKey, projectName: projectKey } },
    { name: 'workgraph/project.readme.refresh', data: { workspaceId, projectKey } },
    { name: 'workgraph/project.okrs.refresh', data: { workspaceId, projectKey } },
    { name: 'workgraph/project.action-items.refresh', data: { workspaceId, projectKey } },
    ...backlogRefreshEvents(workspaceId, projectKey),
  ];
}

export function backlogRefreshEvents(workspaceId: string, projectKey: string) {
  return legacyAgentEnabled
    ? [{ name: 'workgraph/project.backlog.refresh', data: { workspaceId, projectKey } }]
    : [];
}
