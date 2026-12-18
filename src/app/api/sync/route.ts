import {NextResponse} from 'next/server';
import {getUserWorkspaceId} from '@/lib/active-workspace';
import {manualSyncStore} from '@/lib/db/stores';
import {requestManualSync} from '@/lib/sync/manual';
import {inngest} from '@/inngest/client';

export async function POST(req: Request) {
  if (req.headers.get('origin') !== new URL(req.url).origin) {
    return NextResponse.json({ok:false,error:'Invalid origin'}, {status:403});
  }
  const workspace=await getUserWorkspaceId();
  if (!workspace) return NextResponse.json({ok:false,error:'Workspace unavailable'},{status:403});
  try {
    const result=await requestManualSync(workspace,run=>inngest.send({
      id:run.runId,name:'workgraph/manual-sync.requested',data:run,
    }));
    return NextResponse.json({ok:true,result},{status:result==='empty'?200:202});
  } catch {
    return NextResponse.json({ok:false,error:'Could not start processing. Please retry.'},{status:503});
  }
}

export async function GET() {
  const workspace=await getUserWorkspaceId();
  if (!workspace) return NextResponse.json({error:'Workspace unavailable'},{status:403});
  return NextResponse.json(await manualSyncStore.status(workspace));
}
