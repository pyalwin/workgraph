import { ALL_TASKS } from '@/lib/ai/task-backend-store';

export function GET() {
  return Response.json({
    tasks: ALL_TASKS.map(task => ({ task, backend_id: 'sdk', is_default: true })),
    backends: [{ id: 'sdk', label: 'Hosted API', available: true }],
  });
}
export function POST() {
  return Response.json({ error: 'Local AI routing has been retired' }, { status: 410 });
}
