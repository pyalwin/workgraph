import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

test('Rule 101 prevents recurring schedules and polling in application code', () => {
  const violations: string[] = [];
  for (const root of ['src','packages/agent/src']) {
    for (const path of readdirSync(root,{recursive:true,encoding:'utf8'})) {
      if (!/\.[jt]sx?$/.test(path)) continue;
      const file = join(root,path);
      const code = readFileSync(file,'utf8');
      if (file.includes("src/app/api/") && code.includes("seedWorkspaceConfig(")) violations.push(file);
      if (/\bsetInterval\s*\(|\bcron\s*:|\b(?:refreshInterval|refetchInterval|pollInterval)\s*:|\.cron\s*\(/.test(code)) violations.push(file);
      if (/api\/.*(?:events|jobs\/poll)\/route\.ts$/.test(file) && /\bwhile\s*\(|\bsetTimeout\s*\(|new ReadableStream/.test(code)) violations.push(file);
    }
  }
  if (existsSync('vercel.json')) assert.equal(JSON.parse(readFileSync('vercel.json','utf8')).crons?.length ?? 0,0);
  assert.deepEqual(violations, []);
});
