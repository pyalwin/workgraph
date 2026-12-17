import { AuthKitProvider } from '@workos-inc/authkit-nextjs/components';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { WorkgraphStateProvider } from '@/components/workspace/workgraph-state';
import { WorkspaceAppShell } from '@/components/workspace/workspace-app-shell';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { accessToken, ...initialAuth } = await withAuth();
  return (
    <AuthKitProvider initialAuth={initialAuth}>
      <WorkgraphStateProvider>
        <WorkspaceAppShell>{children}</WorkspaceAppShell>
      </WorkgraphStateProvider>
    </AuthKitProvider>
  );
}
