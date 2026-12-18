// One operator-triggered release check. No cookies, auth tokens, redirect
// following or logging of response bodies and OAuth query parameters.
const target = new URL(process.argv[2] ?? 'https://workgraph.space');
const local = target.hostname === '127.0.0.1' || target.hostname === 'localhost';
if (
  target.username ||
  target.password ||
  target.pathname !== '/' ||
  target.search ||
  target.hash ||
  !(target.protocol === 'https:' || (local && target.protocol === 'http:'))
) {
  throw Error('Pass a bare HTTPS deployment origin or a loopback development origin.');
}

async function check(path, isPublic, warmup = false) {
  const response = await fetch(new URL(path, target), {
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  const location = response.headers.get('location');
  const host = location ? new URL(location, target).hostname : '';
  const cache = response.headers.get('x-vercel-cache') ?? response.headers.get('x-nextjs-cache') ?? '-';
  const control = response.headers.get('cache-control') ?? '';
  const status = response.status;
  if (
    (host === 'vercel.com' && location.includes('/sso-api')) ||
    response.headers.has('x-vercel-mitigated')
  ) {
    await response.body?.cancel();
    return 'protected';
  }
  let ok;
  if (isPublic) {
    const html = await response.text();
    ok =
      status === 200 &&
      response.headers.get('content-type')?.includes('text/html') &&
      !response.headers.has('set-cookie') &&
      !/private|no-store/i.test(control) &&
      (path !== '/' || ((warmup || cache === 'HIT') && /<a href="\/dashboard"[^>]*>Open WorkGraph/.test(html)));
  } else {
    await response.body?.cancel();
    ok = status === 307 && host === 'api.workos.com' && new URL(location, target).protocol === 'https:';
  }
  console.log(
    !ok ? 'FAIL' : warmup ? 'WARMUP' : 'PASS',
    path,
    status,
    isPublic ? `cache=${cache} ${control}` : `redirect=${host || 'none'}`,
  );
  return ok ? 'ok' : 'failed';
}

async function main() {
  // A cold edge can miss on first access. Require a cache hit on the next visit.
  const first = await check('/', true, true);
  if (first === 'protected') {
    console.error('Access protection intercepted the request. Application behavior is unverified.');
    return 2;
  }
  let failed = first !== 'ok';
  for (const path of ['/', '/privacy', '/terms', '/dashboard', '/api/workspaces']) {
    const state = await check(path, !path.startsWith('/api/') && path !== '/dashboard');
    if (state === 'protected') return 2;
    if (state !== 'ok') failed = true;
  }
  return failed ? 1 : 0;
}
try {
  process.exitCode = await main();
} catch (err) {
  console.error('Unable to verify deployment.', err.cause?.code ?? err.name);
  process.exitCode = 2;
}
