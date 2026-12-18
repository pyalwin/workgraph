import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import ts from 'typescript';

function prefetchesPrivateLink(file:string,code:string) {
  const source = ts.createSourceFile(file,code,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const imports = new Set(source.statements.flatMap(s =>
    ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text==='next/link'
      && s.importClause?.name ? [s.importClause.name.text] : []));
  function visit(node:ts.Node):boolean {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && imports.has(node.tagName.getText())) {
      return !node.attributes.properties.some(a=>ts.isJsxAttribute(a) && a.name.getText()==='prefetch' &&
        a.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression?.kind===ts.SyntaxKind.FalseKeyword);
    }
    return !!ts.forEachChild(node,visit);
  }
  return visit(source);
}

test('Rule 101 prevents recurring schedules and polling in application code', () => {
  const violations: string[] = [];
  for (const root of ['src','packages/agent/src']) {
    for (const path of readdirSync(root,{recursive:true,encoding:'utf8'})) {
      if (!/\.[jt]sx?$/.test(path)) continue;
      const file = join(root,path);
      const code = readFileSync(file,'utf8');
      if ((file.startsWith('src/app/(app)/') || file.startsWith('src/components/')) &&
          code.includes('next/link') && prefetchesPrivateLink(file,code)) violations.push(file);
      if (file.includes("src/app/api/") && code.includes("seedWorkspaceConfig(")) violations.push(file);
      if (/\bsetInterval\s*\(|\bcron\s*:|\b(?:refreshInterval|refetchInterval|pollInterval)\s*:|\.cron\s*\(/.test(code)) violations.push(file);
      if (/api\/.*(?:events|jobs\/poll)\/route\.ts$/.test(file) && /\bwhile\s*\(|\bsetTimeout\s*\(|new ReadableStream/.test(code)) violations.push(file);
    }
  }
  if (existsSync('vercel.json')) assert.equal(JSON.parse(readFileSync('vercel.json','utf8')).crons?.length ?? 0,0);
  assert.deepEqual(violations, []);
});
