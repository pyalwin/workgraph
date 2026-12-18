import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unstable_doesMiddlewareMatch} from 'next/experimental/testing/server';
import {readFileSync} from 'node:fs';

// Next requires a literal matcher. Read that literal without loading the WorkOS runtime.
const source = readFileSync('src/proxy.ts', 'utf8');
const config = {matcher: [JSON.parse(source.match(/^    ("\/.*"),$/m)![1])]};

test('static public pages and machine callbacks skip browser auth only on exact routes', () => {
  for (const url of ['/','/?campaign=pilot','/privacy','/terms','/brand/gmail.png','/_next/static/a.js','/api/google/push',
    '/api/inngest','/api/agent/jobs/abc/events','/api/agent/pair/start','/api/almanac/docs/abc/sections/s']) {
    assert.equal(unstable_doesMiddlewareMatch({config,url}),false,url);
  }
  for (const url of ['/dashboard','/dashboard?campaign=pilot','/api/workspaces','/sign-in','/auth/callback','/api/mcp','/api/agent/pair/confirm','/api/google/briefing',
    '/api/google/push/other','/api/inngest-other','/api/almanac/docs/abc/sections/s/regen','/api/items/file.png']) {
    assert.equal(unstable_doesMiddlewareMatch({config,url}),true,url);
  }
});
