import { withAuth } from '@workos-inc/authkit-nextjs';
import { ownedWorkspaceId } from '@/lib/active-workspace';
import { dashboardSnapshot } from '@/lib/dashboard';
import { Briefing } from './briefing';
import { TrackerSection } from './tracker';
import { DashboardHero } from './dashboard-hero';
import { ActivityFeed } from './activity-feed';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const { user } = await withAuth();
  if (!user) return null;
  const workspaceId = await ownedWorkspaceId(user.id);
  if (!workspaceId) return null;
  const greeting = user.firstName ?? user.email?.split('@')[0] ?? 'there';
  const {snapshot, activity, tracker} = await dashboardSnapshot(workspaceId, user);
  return (
    <div className="dash">
      <DashboardHero snapshot={snapshot} greeting={greeting} />
      <Briefing workspace={workspaceId} owner={user.id} />
      <TrackerSection data={tracker} />
      <ActivityFeed activity={activity} />
    </div>
  );
}
