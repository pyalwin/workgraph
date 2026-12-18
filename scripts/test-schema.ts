import {briefingQueries} from '../src/lib/db/libsql-briefing';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {getLibsqlDb} from '../src/lib/db/libsql';
import {verifyIndexes} from './verify-indexes';
import {ensureSchemaAsync,prepareSchemaAsync,_resetSchemaInitForTests} from '../src/lib/db/init-schema-async';
import {matchSql} from '../src/lib/db/libsql-custom';

test('application DDL stays in versioned migrations',()=>{
  const ddl=/\b(?:create\s+(?:unique\s+)?(?:table|index|trigger|view)|alter\s+table|drop\s+(?:table|index|trigger|view))\s+(?:if\b|[a-z_]+\s*(?:\(|on\b|add\b|rename\b|;)|["`$])/i;
  for(const file of readdirSync('src',{recursive:true,encoding:'utf8'})){
    if(!/\.[jt]sx?$/.test(file)||['lib/db/init-schema-async.ts','lib/schema.ts'].includes(file)) continue;
    const code=readFileSync('src/'+file,'utf8');
    assert.equal(ddl.test(code),false,file);
    assert.doesNotMatch(code,/\bprepareSchemaAsync\b/,file);
  }
});

const snapshot='docs/schema-contract.json';
const review='docs/schema-review.md';
const planChecks:Record<string,[string,string[],string]>={
  uniq_tags_workspace_name_category:['SELECT id FROM tags WHERE workspace_id=? AND name=? AND category=?',['a','review','topic'],'workspace_id=? AND name=? AND category=?'],
  uniq_entities_workspace_canonical_type:['SELECT id FROM entities WHERE workspace_id=? AND canonical_form=? AND entity_type=?',['a','Review','theme'],'workspace_id=? AND canonical_form=? AND entity_type=?'],
  idx_custom_match:[matchSql,['["acme.org"]','a','deals'],'match_key=?'],
  idx_scoped_pipeline_item:['DELETE FROM scoped_pipeline_links WHERE item_source=? AND workspace_id=?',['gmail','a'],'item_source=?'],
};

test('schema contract, versioned upgrades, foreign keys and indexed tenant queries',async t=>{
  process.env.DATABASE_URL='file::memory:';
  await prepareSchemaAsync();
  const db=getLibsqlDb();
  t.after(()=>db.raw.close());
  const catalog=async()=>Object.fromEntries((await db.prepare(`SELECT type,name,sql FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type,name`).all<{type:string;name:string;sql:string}>())
    .map(r=>[r.type+' '+r.name,r.sql]));
  const schema=await catalog();
  const version=(await db.prepare('SELECT version FROM workgraph_migrations ORDER BY version DESC LIMIT 1').get<{version:string}>())!.version;
  const serialized=JSON.stringify({version,schema},null,2)+'\n';
  if(process.env.WRITE_SCHEMA==='1' && !process.env.CI) writeFileSync(snapshot,serialized);
  assert.equal(readFileSync(snapshot,'utf8')===serialized,true,'Schema drift. Review DDL, bump version and run npm run schema:snapshot');
  assert.ok(readFileSync(review,'utf8').includes(version));
  if (!process.env.WRITE_SCHEMA) {
    await verifyIndexes(db);
    await db.exec('DROP INDEX idx_entities_type; CREATE INDEX idx_entities_type ON entities(metadata)');
    await assert.rejects(verifyIndexes(db),/idx_entities_type/);
    await db.exec('DROP INDEX idx_entities_type');
    await assert.rejects(verifyIndexes(db),/idx_entities_type/);
    await db.exec(schema['index idx_entities_type']);
  }
  const base=process.env.SCHEMA_BASE;
  if(base && !/^0+$/.test(base)){
    assert.match(base,/^[0-9a-f]{40}$/);
    const git=(...args:string[])=>execFileSync('git',args,{encoding:'utf8'});
    const files=git('diff','--name-only',base,'HEAD').split('\n');
    if(files.some(f=>['src/lib/db/schema.ts','src/lib/schema.ts','src/lib/db/init-schema-async.ts',snapshot].includes(f))){
      assert.ok(files.includes(review),'Document migration, query plans, write costs and rollback');
    }
    if(git('ls-tree','--name-only',base,snapshot).trim()){
      const old=JSON.parse(git('show',base+':'+snapshot));
      if(JSON.stringify(old.schema)!==JSON.stringify(schema)){
        assert.ok(parseInt(version,10)>parseInt(old.version,10),'Increment the schema version');
        for (const key of Object.keys(old.schema)) {
          if (key.startsWith('index ') && !(key in schema)) {
            const change=git('diff','-U0',base,'HEAD','--',review);
            assert.ok(change.split('\n').some(line=>line.startsWith('+') && line.includes(key.slice(6))),
              'Document replacement plans and rollback for removed '+key);
          }
        }
        for(const [key,sql] of Object.entries(schema)){
          if(key.startsWith('index ') && old.schema[key]!==sql)
            assert.ok(planChecks[key.slice(6)],'Add an EXPLAIN case for '+key);
        }
      }
    }
  }
  // 009 stored a global time index. Only the per-connection deadline
  // survives. Guard against removing a different custom index by name.
  await db.exec(`DELETE FROM workgraph_migrations;
    INSERT INTO workgraph_migrations(version) VALUES ('009-workspace-labels');
    INSERT INTO workspace_config(id,auth_user_id) VALUES ('timed','alice');
    INSERT INTO google_briefings(workspace_id,owner,generation,mailbox_hash,refresh_enc,access_enc,access_expiry,renew_at)
      VALUES ('timed','alice','grant','hash','refresh','access',0,123);
    CREATE INDEX idx_briefing_renew ON google_briefings(status);`);
  _resetSchemaInitForTests();
  await assert.rejects(prepareSchemaAsync(),/Unexpected definition for idx_briefing_renew/);
  await db.exec(`DROP INDEX idx_briefing_renew;
    CREATE INDEX idx_briefing_renew ON google_briefings(renew_at)`);
  _resetSchemaInitForTests();
  await prepareSchemaAsync();
  assert.deepEqual(await catalog(),schema);
  assert.equal((await db.prepare(briefingQueries.watch).get<{renew_at:number}>('grant',123))?.renew_at,123);
  await db.exec("DELETE FROM workspace_config WHERE id='timed'");
  assert.deepEqual(await db.prepare('SELECT * FROM google_briefings').all(),[]);
  // 008 may only advance after replacing both global uniqueness keys on a copy.
  await db.exec(`DELETE FROM workgraph_migrations;
    INSERT INTO workgraph_migrations(version) VALUES ('008-workspace-projects');
    DROP INDEX uniq_tags_workspace_name_category;
    DROP INDEX uniq_entities_workspace_canonical_type;
    CREATE UNIQUE INDEX legacy_names ON tags(name,category);
    INSERT INTO tags(id,name,category,workspace_id) VALUES ('legacy','Unknown','topic',NULL);`);
  _resetSchemaInitForTests();
  const beforeCheck=await catalog();
  await assert.rejects(ensureSchemaAsync(),/prepare-schema/);
  assert.deepEqual(await catalog(),beforeCheck);
  await assert.rejects(prepareSchemaAsync(),/offline backup/);
  assert.deepEqual(await db.prepare('SELECT version FROM workgraph_migrations').all(),[{version:'008-workspace-projects'}]);
  await db.exec(`DROP INDEX legacy_names;
    CREATE UNIQUE INDEX uniq_tags_workspace_name_category ON tags(workspace_id,name,category) WHERE category='goal'`);
  _resetSchemaInitForTests();
  await assert.rejects(prepareSchemaAsync(),/Unexpected definition/);
  assert.deepEqual(await db.prepare('SELECT version FROM workgraph_migrations').all(),[{version:'008-workspace-projects'}]);
  await db.exec('DROP INDEX uniq_tags_workspace_name_category');
  _resetSchemaInitForTests();
  await prepareSchemaAsync();
  assert.deepEqual(await catalog(),schema);
  assert.deepEqual(await db.prepare('SELECT workspace_id FROM tags').all(),[{workspace_id:null}]);
  await db.exec(`DROP TABLE workspace_projects;
    DELETE FROM workgraph_migrations;
    INSERT INTO workgraph_migrations(version) VALUES ('007-manual-sync');
    INSERT INTO project_summaries(project_key,name) VALUES ('XYZ','Unassigned');`);
  _resetSchemaInitForTests();
  await prepareSchemaAsync();
  assert.deepEqual(await catalog(),schema);
  assert.deepEqual(await db.prepare('SELECT * FROM workspace_projects').all(),[]);
  assert.deepEqual(await db.prepare('SELECT name FROM project_summaries').all(),[{name:'Unassigned'}]);
  // An unversioned upgrade must not assign old project text or bindings to
  // whichever connector happens to come first.
  await db.exec(`DELETE FROM workgraph_migrations;
    INSERT INTO workspace_connector_configs(id,workspace_id,slot,source,server_id,transport)
    VALUES ('a','unknown','one','jira','server','stdio')`);
  _resetSchemaInitForTests();
  await prepareSchemaAsync();
  assert.deepEqual(await db.prepare('SELECT * FROM project_connectors').all(),[]);
  assert.deepEqual(await db.prepare('SELECT * FROM workspace_projects').all(),[]);
  assert.deepEqual(await db.prepare('SELECT created_via FROM project_summaries').all(),[{created_via:null}]);
  await db.exec(`DROP TABLE workspace_sync_runs;
    DELETE FROM workgraph_migrations;
    INSERT INTO workgraph_migrations(version) VALUES ('006-custom-rows');
    INSERT INTO workspace_config(id,auth_user_id) VALUES ('pilot','owner');`);
  _resetSchemaInitForTests();
  await prepareSchemaAsync();
  assert.deepEqual(await catalog(),schema);
  assert.deepEqual(await db.prepare("SELECT id FROM workspace_config WHERE auth_user_id='owner'").all(),[{id:'pilot'}]);
  assert.deepEqual(await db.prepare('SELECT * FROM workspace_sync_runs').all(),[]);
  // Exercise the previous release path with legacy rows that cannot be safely attributed.
  await db.exec(`DROP TABLE scoped_pipeline_links; DROP TABLE custom_rows;
    DELETE FROM workgraph_migrations;
    INSERT INTO workgraph_migrations(version) VALUES ('005-dashboard-indexes');
    CREATE TABLE deals(id TEXT); INSERT INTO deals VALUES ('unassigned');`);
  _resetSchemaInitForTests();
  await prepareSchemaAsync();
  assert.deepEqual(await db.prepare('SELECT * FROM deals').all(),[{id:'unassigned'}]);
  assert.deepEqual(await db.prepare('SELECT * FROM custom_rows').all(),[]);
  const upgraded=await catalog();
  delete upgraded['table deals'];
  assert.deepEqual(upgraded,schema);
  const projectPlan=await db.prepare('EXPLAIN QUERY PLAN SELECT name FROM workspace_projects WHERE workspace_id=? AND project_key=?')
    .all<{detail:string}>('pilot','ABC');
  assert.ok(projectPlan.some(row=>row.detail.includes('SEARCH workspace_projects USING INDEX sqlite_autoindex_workspace_projects_') && row.detail.includes('workspace_id=? AND project_key=?')));
  const lookup=await db.prepare('EXPLAIN QUERY PLAN SELECT state FROM workspace_sync_runs WHERE workspace_id=?')
    .all<{detail:string}>('pilot');
  assert.ok(lookup.some(row=>row.detail.includes('SEARCH workspace_sync_runs USING PRIMARY KEY')));
  for(const [index,[sql,args,probe]] of Object.entries(planChecks)){
    const plan=await db.prepare('EXPLAIN QUERY PLAN '+sql).all<{detail:string}>(...args);
    assert.ok(plan.some(r=>r.detail.includes(probe)),JSON.stringify(plan));
    assert.ok(plan.some(r=>r.detail.includes('SEARCH ') && r.detail.includes(index+' ')),JSON.stringify(plan));
  }
  for (const [table,index] of [['tags','uniq_tags_workspace_name_category'],['entities','uniq_entities_workspace_canonical_type']]) {
    const plan=await db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM ${table} WHERE workspace_id=?`)
      .all<{detail:string}>('pilot');
    assert.ok(plan.some(row=>row.detail.includes(`SEARCH ${table} USING INDEX ${index} (workspace_id=?)`)),JSON.stringify(plan));
  }
  for (const [sql,args,key] of [
    [briefingQueries.watch,['grant',123],'generation'],
    [briefingQueries.refresh,['grant'],'generation'],
    [briefingQueries.gmail,['hash'],'mailbox_hash'],
    [briefingQueries.calendar,['chan','secret','resource'],'channel'],
  ] as const) {
    const plan=await db.prepare('EXPLAIN QUERY PLAN '+sql).all<{detail:string}>(...args);
    assert.ok(plan.some(r=>r.detail.includes('SEARCH google_briefings USING INDEX sqlite_autoindex_google_briefings_') &&
      r.detail.includes('('+key+'=?)')),JSON.stringify(plan));
    assert.ok(plan.some(r=>r.detail.includes('SEARCH w USING INDEX') && r.detail.includes('(id=?)')),JSON.stringify(plan));
  }
  assert.deepEqual(await db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.deepEqual(await db.prepare('PRAGMA integrity_check').all(),[{integrity_check:'ok'}]);

});
