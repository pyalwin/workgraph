// Run after the production build. Exercise the local HTTP boundary without a
// real WorkOS session or following the browser's redirect to the provider.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { test } from 'node:test';

test(
  'homepage is public, cacheable and independent of sign-in, private routes still redirect',
  { timeout: 45000 },
  async (t) => {
    const manifest = JSON.parse(readFileSync('.next/prerender-manifest.json', 'utf8'));
    assert.ok(manifest.routes['/'], 'Build the static homepage before verification');
    assert.equal(manifest.routes['/dashboard'], undefined);
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = String(listener.address().port);
    await new Promise((resolve) => listener.close(resolve));
    const origin = 'http://127.0.0.1:' + port;
    const child = spawn(
      process.execPath,
      ['node_modules/next/dist/bin/next', 'start', '-p', port, '-H', '127.0.0.1'],
      {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NEXT_TELEMETRY_DISABLED: '1',
          DATABASE_URL: 'file::memory:',
          WORKOS_CLIENT_ID: 'client_test',
          WORKOS_API_KEY: 'sk_test',
          WORKOS_COOKIE_PASSWORD: randomBytes(32).toString('hex'),
          NEXT_PUBLIC_WORKOS_REDIRECT_URI: origin + '/auth/callback',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, 'exit');
        child.kill();
        await exit;
      }
    });
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (data) => {
        if (/Ready in/.test(String(data))) resolve();
      });
      child.once('error', reject);
      child.once('exit', () => reject(Error('Local production server stopped before becoming ready')));
    });
    const read = async (path, headers = {}) => {
      const response = await fetch(origin + path, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      const html = await response.text();
      return { response, html };
    };
    const { response, html } = await read('/');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /s-maxage=[1-9]/);
    assert.equal(response.headers.has('set-cookie'), false);
    assert.match(html, /<a href="\/dashboard"[^>]*>Open WorkGraph/);
    const returning = await read('/?campaign=return', { cookie: 'wg-workspace=previous-visitor' });
    assert.equal(returning.html, html);
    for (const path of [
      '/dashboard',
      '/api/workspaces',
      '/api/workspaces?view=shell',
      '/api/projects/OPS/backlog',
      '/api/projects/OPS/regenerate',
      '/api/projects/OPS/backlog/ingest/other',
    ]) {
      const { response } = await read(path);
      assert.equal(response.status, 307, path);
      assert.equal(new URL(response.headers.get('location')).hostname, 'api.workos.com');
    }
    for (const headers of [{}, { authorization: 'Bearer invalid' }]) {
      const denied = await fetch(origin + '/api/projects/OPS/backlog/ingest', {
        method: 'POST',
        headers,
        body: 'invalid',
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(denied.status, 401, 'Ingest must reject unauthenticated requests before parsing a body');
    }
    execFileSync(process.execPath, ['scripts/check-deployment.mjs', origin], {
      timeout: 15000, env: { PATH: process.env.PATH }, stdio: 'inherit',
    });
    const times = [];
    for (let i = 0; i < 50; i++) {
      const start = performance.now();
      const { response } = await read('/');
      times.push(performance.now() - start);
      assert.equal(response.headers.get('x-nextjs-cache'), 'HIT');
    }
    times.sort((a, b) => a - b);
    t.diagnostic(
      `50/50 local cache hits. Median ${times[24].toFixed(2)} ms, p95 ${times[47].toFixed(2)} ms.`,
    );
  },
);
