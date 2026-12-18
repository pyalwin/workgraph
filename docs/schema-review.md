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

## 008-workspace-projects

Project creation, connector changes and generation events use the authenticated or event-bound workspace and project key. The composite primary key serves exact lookups and workspace lists. The default rowid table has one unique index for (workspace_id, project_key). No secondary index is needed. Both keys and the project name are required. Recap, README, timestamps for generated text and creation source can be absent. Workspace deletion cascades. Project deletion removes scoped dependencies atomically and retains imported tickets. Check the primary key plan and the previous release upgrade with the schema suite.

The new registry starts empty. The unversioned upgrade also stops inferring Jira bindings from the first configured workspace. Audit existing pc_jira_ bindings for provenance before launch. Legacy project_summaries has no tenant identifier. Leave those rows in place and import only records with independently verified ownership, including recap and README provenance. Bindings and Jira metadata can identify projects within the workspace without transferring historical text. Back up and restore staging, reconcile counts, and drain old generation events before switching. Events without workspace IDs are ignored. To roll back, pause generation, preserve new registry rows and restore a verified copy under access controls. Never switch hosted traffic back to globally keyed queries.

### Project storage and plans

Run `node scripts/benchmark-projects.mjs` with Node 24. The disposable in-memory libSQL fixture inserts ten projects each for 1,000 owners in one statement. The table below shows incremental bytes over the workspace database and bulk write time in a single run. Timings exclude network and contention.

| README bytes | Standard table bytes | Standard bulk ms | WITHOUT ROWID bytes | WITHOUT ROWID bulk ms |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 847,872 | 15 | 663,552 | 15 |
| 1,500 | 20,742,144 | 30 | 46,645,248 | 71 |
| 4,096 | 46,309,376 | 209 | 46,645,248 | 97 |
| 6,000 | 61,702,144 | 293 | 87,605,248 | 433 |

The standard table costs an extra 4 KiB when empty. It avoids substantial overflow page overhead for the 1,500 and 6,000 byte documents. Write speed depends on payload size. Repeat with representative documents and tenant skew before production. PostgreSQL can implement ProjectStore with the same composite key, a typed array for changed references and its own transaction and JSON logic.

`scripts/test-schema.ts` checks the indexed lookup for one workspace and project key. `scripts/test-projects.ts` explains the exact card query. The plan searches workspace-owned items, probes `idx_project_connectors_ref` for bindings and uses `idx_issue_trails_issue` for linked code changes. One 30-day list read returns aggregates for all visible projects. Per-owner work still scales with matching item count. The larger retained history should stay outside this path. Rehearse deletion and rollback with duplicate keys before release.

Rule 102 also covers index removals. When removing an explicit index, name it in a new review entry, record the replacement query plan, measure the workload and describe rollback. CI checks the name in the review diff. Reviewers verify the cost and rollback evidence.

## 009-workspace-labels

Replace global tag and entity name uniqueness with workspace-first composite keys. Remove idx_tags_workspace and idx_entities_workspace because the composite indexes support their leading-column probes. Existing IDs, null owners and foreign keys must survive the offline copy. Stage a backup restoration before release.

**Semantics.** New enrichment resolves tags with `SELECT id FROM tags WHERE workspace_id=? AND name=? AND category=?` and entities with `SELECT id FROM entities WHERE workspace_id=? AND canonical_form=? AND entity_type=?`. The same exact name may appear in different workspaces. Both keys use binary equality. SQL nulls remain distinct, including unverified owners and legacy tag categories. New enrichment supplies both owner and category. Deletion still removes dependent links before labels. PostgreSQL can use the same composite unique keys and null semantics. Keep case normalization explicit in the adapter.

**Plans.** The tests require SEARCH on uniq_tags_workspace_name_category and uniq_entities_workspace_canonical_type for all three key columns and for each owner-only lookup. The latter replaces idx_tags_workspace and idx_entities_workspace for lists and cleanup. The independent type and canonical indexes are unchanged. Gmail's case-insensitive comparison cannot use the full binary key. Measure that query separately before adding any expression index.

**Costs.** Run `node scripts/benchmark-labels.mjs` on Node 24. These are five-run medians in disposable SQLite databases with 40,000 tags and 40,000 entities. Half belong to one workspace and the rest span 1,000 others. Names are globally distinct so both versions can store the fixture. The probe column covers 10,000 hits on each table. Lists fetch all tag IDs for each of 1,001 owners.

| Keys | Total bytes | Bulk insert ms | Exact probes ms | Lists ms |
| --- | ---: | ---: | ---: | ---: |
| Global plus owner indexes | 10,178,560 | 188 | 85 | 51 |
| Workspace composite | 9,515,008 | 178 | 93 | 50 |

The composite layout saves 6.5% on this fixture with a small increase in probe time. Repeat with real workspace ID lengths, tenant distribution and remote latency before projecting costs. Page counts exclude backup and migration space.

**Rollout and rollback.** Pause writes and drain jobs before the final export. Run `node scripts/upgrade-items.mjs source.db staging.db` even on 008. It rebuilds affected tables inside a single transaction only on a private copy. Allow space for the original, copy, rebuilt tables and transaction journal. Verify integrity, counts, triggers, tenant-specific links and duplicate-name behavior. Restore to a separate staging database, run schema preparation and smoke tests, then switch traffic. Keep the prior database read-only. If validation fails before cutover, discard the copy. After cutover, pause writes, preserve changes and reconcile them against the backup before reverting. Global unique keys cannot be recreated while names overlap. Never delete or merge labels across owners to force a downgrade.

### Release verification

Application requests and event handlers now share a read-only check of the latest migration marker. A missing or stale marker fails the check. In 009, the explicit `scripts/prepare-schema.ts` command applies migrations and verifies all 86 named managed indexes in one metadata read. It compares SQL tokens, including quoted filter values, and reports missing or changed definitions. Custom indexes are preserved. Verify those separately for redundancy. The test suite exercises a changed column, a missing index, a partial unique key and simultaneous cold reads. The deployment must require command success even on databases already marked current. If verification fails, inspect the definition, repair on a copy through a reviewed migration and repeat verification before switching traffic.

## 010-event-renewal

Remove `idx_briefing_renew` on `google_briefings(renew_at)`. The worker receives a generation ID and the expected deadline from one durable event. It never lists all due connections. The existing unique generation index searches one connection, then the worker checks the deadline and the workspace primary key. Concurrent renewal compares the old deadline before saving the replacement. The mailbox hash and channel unique indexes serve the other push lookups. CI explains all four adapter queries and verifies indexed owner lookups, preservation of a deadline, cascade deletion and rejection of a mismatched index definition. No backfill is required. PostgreSQL can use the same unique keys and a null-safe comparison for state updates.

Run `node scripts/benchmark-briefing-index.mjs` using Node 24. Five alternating local SQLite runs used 100,000 distinct owners, half with the same deadline. Bytes are additional page allocation after creating empty tables and indexes and loading owners. The update measures the deadline field alone. Network and provider costs are excluded.

| Layout | Allocated bytes | Insert ms | 10,000 generation probes ms | 10,000 deadline writes ms |
| --- | ---: | ---: | ---: | ---: |
| With deadline index | 37,048,320 | 298 | 139 | 33 |
| Without deadline index | 35,364,864 | 275 | 136 | 23 |

Restore a backup to an isolated database before release. Apply any required offline upgrades through 009, then run schema preparation on the copy. The release command drops the verified index and records the migration in one transaction. Allow for a schema write lock and space for the journal. Existing files can reuse freed pages without immediately shrinking. Verify all 85 remaining indexes, watch ownership and deadline preservation before switching. To roll back to 009, pause writes, restore the verified copy and reconcile later changes, or on an isolated copy recreate `CREATE INDEX idx_briefing_renew ON google_briefings(renew_at)` and restore the previous migration state with the matching release. Verify all 009 indexes before switching back. Never delete connection records to roll back an index.

### Verification of existing deployments

Run `npx tsx scripts/prepare-schema.ts --check-only` with an explicit DATABASE_URL and a read-only token for the selected Turso database. The command reads the migration marker and metadata. It skips migrations, row scans and writes. A missing or outdated marker, missing definition, changed constraint or retired global key blocks release. An unavailable database also fails the check. Do not assume the schema is current when a check fails.

The earlier check accepted an already-stamped 010 database with no `google_briefings.manual_at` column and no `reset_empty_chunk_item` trigger. The new check covers 61 tables, 85 named indexes and one trigger at version 010. It also checks any views registered in the contract. It compares SQL tokens, preserving quoted values, expressions, composite key order, defaults and foreign key actions. It accepts whole declarations in a different order and SQLite's double quotes on renamed tables. This accommodates the offline upgrade and columns added by older releases. Other differences require review, even if they look equivalent.

Unrelated custom objects are preserved. An additional unique index on either ordering of a former global identity pair on work items, entities or tags fails validation, as does the retired renewal index. Check customer-defined objects separately for compatibility. Rehearse repairs on a restored copy, run the normal preparation command there and verify again in read-only mode before cutover. Keep ownership reconciliation, integrity checks and recovery tests in the rollout. Metadata verification cannot establish data correctness.

This changes release tooling only. There is no new schema version or runtime query. The regression fixture in `scripts/test-schema-release.mjs` checks the file bytes before and after verification and exercises a missing marker, drift despite a current marker, a custom index and the old global uniqueness rule.
