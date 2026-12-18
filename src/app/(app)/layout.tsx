import { workspaceShell } from '@/lib/workspace-shell';
import { AuthKitProvider } from '@workos-inc/authkit-nextjs/components';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { WorkgraphStateProvider } from '@/components/workspace/workgraph-state';
import { WorkspaceAppShell } from '@/components/workspace/workspace-app-shell';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { accessToken, ...initialAuth } = await withAuth();
  const initial = initialAuth.user ? (await workspaceShell(initialAuth.user.id)).workspaces : [];
  return (
    <AuthKitProvider initialAuth={initialAuth}>
      <WorkgraphStateProvider key={initialAuth.user?.id} initial={initial}>
        <WorkspaceAppShell>{children}</WorkspaceAppShell>
      </WorkgraphStateProvider>
    </AuthKitProvider>
  );
}
