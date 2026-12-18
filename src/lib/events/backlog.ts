// A random per-view marker lets the sender use its HTTP result directly.
// It never selects the workspace or authorizes a read.
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function backlogNotice(project: string, view?: string | null) {
  return project.toUpperCase() + (view && uuid.test(view) ? ':' + view : '');
}

export function shouldReadBacklog(project: string, view: string, notice?: string) {
  if (!notice) return true; // Initial subscription, recovery or an older producer.
  const [key, sender] = notice.split(':');
  return key === project.toUpperCase() && sender !== view;
}
