import { withAuth } from '@workos-inc/authkit-nextjs';
import { NextResponse } from 'next/server';
import { ownedWorkspaceId } from './active-workspace';

export async function checkWorkspaceAccess(id: string) {
  const { user } = await withAuth();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (await ownedWorkspaceId(user.id) !== id) {
    return NextResponse.json({ error: 'Workspace unavailable' }, { status: 403 });
  }
  return null;
}
