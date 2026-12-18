# Schema review log

## 006-custom-rows

**Trigger and scope** — A user creates or edits a row, pins an item or requests a rebuild. Ingestion matches only the owning workspace. Creating a table definition updates configuration. Reading one no longer issues DDL or enumerates other tenants.

**Keys and deletion** — One physical row store serves all logical tables. The primary key is (workspace, table, row). WITHOUT ROWID avoids a second primary-key tree. A composite foreign key cascades row deletion to links. The link uniqueness constraint starts with the same three fields and adds source and external ID, so it supports listing and deduplication. Legacy tables and links stay separate. Do not assign old rows by table name. Changes to a definition require one primary key. Column index flags remain metadata and cannot create physical indexes.

**Query plans** — The libSQL adapter passes distinct keys through json_each and probes idx_custom_match with workspace, table and normalized match key. SQLite chose a two-column primary key prefix without INDEXED BY in the empty-schema test, so the adapter explicitly requires this index. The virtual column chooses one of domain, partner email or email. The partial index skips missing keys. idx_scoped_pipeline_item covers cleanup by workspace and source. The external item ID is unnecessary for that delete. Row ordering and Drive title matching still examine one tenant's logical table. Measure large tables before adding a sort index or text search.

### Local cost evidence

Run `npx tsx scripts/benchmark-indexes.ts`. These are medians of five in-memory libSQL runs per configuration with 30,000 deals and 30,000 links. Each read is the average of 20 probes within a run. The source probe uses one rare source to measure selection before cleanup. The CI plan check uses the actual delete. The machine also ran a build, so compare orders of magnitude and repeat on staging.

| Extra indexes | Database bytes | Bulk insert ms | Domain probe ms | Source probe ms |
| --- | ---: | ---: | ---: | ---: |
| None | 5,136,384 | 203.38 | 66.66 | 3.58 |
| Match only | 6,045,696 | 222.60 | 0.090 | 4.24 |
| Source only | 5,656,576 | 204.67 | 54.89 | 0.074 |
| Both | 6,565,888 | 221.50 | 0.101 | 0.051 |

Both indexes increased fixture size by 27.8% and median bulk load time by 8.9%. The repeated lookup savings justify keeping them in the pilot. This fixture cannot estimate costs for historical event storage.

### Release and rollback

1. Take and restore a staging backup. Inventory old tables, active integrations and unassigned links. Verify 005 migration status. Prepare with `npx tsx scripts/prepare-schema.ts` against the intended environment before traffic switches. New tables start empty. No historical copy runs in a request.
2. Test two workspaces with the same external IDs. Verify scoped reads, matching, deletion, duplicate delivery and a second cold start. Reconcile counts and hashes for any separately verified import. Quarantine disputed rows. Release only when owners can access their verified data.
3. On failure, pause affected writes and preserve new rows and events. Roll back the affected feature behind access controls. Never re-enable global table lookup. Restore a verified backup to a separate database and reconcile changes since the backup before switching. Dropping new tables loses post-release data.

### Validation policy

The hosted tests compare actual schema SQL against docs/schema-contract.json, check integrity and foreign keys, reconstruct the previous release path and inspect selective query plans. GitHub Actions passes the base commit to check review changes, version increments and plan coverage for new or changed explicit indexes. Inline constraints also change the snapshot. The application DDL scan catches common literal statements. Review generated SQL, implicit indexes and destructive migrations manually. Require the Database contract job in branch settings before launch.

## 007-manual-sync

Settings requests a batch of up to ten pending items. A single row per workspace holds its run ID, start time, state, bounded list of item IDs and counts. It stores no prompt or generated text. The workspace primary key supports the claim, status check, completion and deletion. WITHOUT ROWID avoids a second unique index. There are no secondary indexes or background expiration scans. Pending items use the existing workspace and creation-time index. A workspace with many processed items can still require a scan within its own history.

The upgrade adds an empty table without copying historical data. Check 006 to 007 parity and the primary-key query plan with the schema test. Prepare staging from a restored copy before switching workers. Drain pending runs before reverting application code. Keep the table on rollback and reconcile any newly enriched records before retrying. A workspace deletion removes its run.

In a disposable in-memory libSQL database, the empty table added 4,096 bytes. With 10,000 synthetic owners and one run per owner containing ten UUIDs, the table added about 530 bytes per owner including page overhead. A single bulk insert took 70 ms and a bulk completion update took 15 ms in that run. These timings exclude network, queuing, candidate selection and AI. The integration test simulates twelve concurrent submissions, verifies a single claim and checks that an empty submission changes no rows. Run `npx tsx --test scripts/test-manual-sync.ts scripts/test-schema.ts` before rollout.
