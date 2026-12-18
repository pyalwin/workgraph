import {getUserWorkspaceId} from '@/lib/active-workspace';
import { ensureSchemaAsync } from '@/lib/db/init-schema-async';
import { getProjectSummaryCards } from '@/lib/project-queries';
import { ProjectsIndexClient } from './projects-client';
import { WorkspaceModuleGuard } from '@/components/workspace/workspace-module-guard';

export const dynamic = 'force-dynamic';

export default async function ProjectsPage() {
  await ensureSchemaAsync();
  

  const owner=await getUserWorkspaceId();
  const cards = owner ? await getProjectSummaryCards(owner,'30d') : [];
  return (
    <WorkspaceModuleGuard module="projects">
      <ProjectsIndexClient initialCards={cards} />
    </WorkspaceModuleGuard>
  );
}
