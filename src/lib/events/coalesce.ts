// A burst arriving during a read needs at most one trailing snapshot.
// The trailing read covers changes committed after the first read began.
export function coalesce(read: () => Promise<void>) {
  let active = false;
  let pending = false;
  return async function request() {
    if (active) {
      pending = true;
      return;
    }
    active = true;
    try {
      do {
        pending = false;
        await read();
      } while (pending);
    } finally {
      active = false;
    }
  };
}
