// Per-instance optimization only. Stable Inngest event IDs handle retries
// across cold starts, concurrent instances and evicted entries.
export function deliveryGate(limit = 512, ttlMs = 120_000, clock = Date.now) {
  const recent = new Map<string, number>();
  const pending = new Map<string, Promise<void>>();
  return async function deliver(key: string, submit: () => Promise<boolean>) {
    if ((recent.get(key) ?? 0) > clock()) return;
    const active = pending.get(key);
    if (active) return active;
    // Above capacity, use the ordinary durable path without retaining a key.
    if (pending.size >= limit) {
      await submit();
      return;
    }
    const task = Promise.resolve().then(submit).then(accepted => {
      if (!accepted) return;
      recent.delete(key);
      if (recent.size >= limit) recent.delete(recent.keys().next().value!);
      recent.set(key, clock() + ttlMs);
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  };
}
