import path from 'path';
import { config as loadEnv } from 'dotenv';
loadEnv({ path: path.join(process.cwd(), '.env.local') });
loadEnv({ path: path.join(process.cwd(), '.env') });

import { ensureSchemaAsync } from '../src/lib/db/init-schema-async';
import { getLibsqlDb } from '../src/lib/db/libsql';

async function main() {
  await ensureSchemaAsync();
  const db = getLibsqlDb();
  const cols = await db.prepare(`PRAGMA table_info(workspace_projects)`).all<{ name: string; type: string }>();
  console.log('workspace_projects columns:');
  for (const c of cols) console.log(' ', c.name, c.type);
  const count = await db.prepare('SELECT COUNT(*) n FROM workspace_projects').get<{n:number}>();
  console.log('Project count', count?.n);

}

main().catch((e) => { console.error(e); process.exit(1); });
