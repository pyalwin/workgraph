'use client';
import {useRouter} from 'next/navigation';
import {useWorkspaceEvents} from '@/lib/events/use-workspace-events';

export function BriefingUpdates() {
  const router = useRouter();
  useWorkspaceEvents(['briefing.changed'], () => router.refresh());
  return null;
}
