# Database capacity at 100,000 users and one billion events

**Confirmed target** — 100,000 users and one billion retained events in total. That is 10,000 events per user on average. Retention is a stock. Peak ingest rate, retention period and concurrent readers still need independent measurement. Capacity is unverified.

## What Workgraph uses today

The hosted code uses @libsql/client with DATABASE_URL and TURSO_AUTH_TOKEN for Turso. Local deployments can use a SQLite file. The client is shared within a process. Workspace IDs scope application records within the configured database. The live deployment settings and provider limits have not been confirmed.

A Google notification queues work in Inngest. Workgraph coalesces changes and updates a current briefing per workspace. Archive imports persist work items, versions, chunks and optional embeddings. A notification does not automatically become a permanent event row. Do not infer storage or AI cost from deliveries alone.

## Size the workload

| Assumption | Average | Planning implication |
| --- | --- | --- |
| 1 billion retained events across 100,000 users | 10,000 events per user | At 1 KB per retained event, payloads alone consume 1 TB in decimal units. Indexes, copies and backups add overhead. |
| One 1,024-dimensional float32 vector per event | 4,096 bytes per vector | 4.096 TB for a billion raw vectors alone. Embed only searchable changes. Multiple chunks per event would multiply this cost. |

Payload-only range at one billion events is 250 GB at 250 bytes each, 1 TB at 1 KB and 4 TB at 4 KB. Measure compressed bytes, indexes, replicas, backup retention and deletion overhead separately. Avoid multiplying per-user averages by an assumed peak rate.

## Storage portability

Ingestion, Jira enrichment, custom rows, pipeline matching and Google briefing storage have interfaces in src/lib/db. A replacement for `BriefingStore` must enforce active ownership, generation and revision checks, atomic quota claims and manual cooldowns. Schema 010 verifies 85 managed indexes. Google renewals use a unique generation lookup and a deadline check on one row. PostgreSQL adapters must preserve optimistic version checks, atomic history and enrichment writes, and the workspace-scoped label keys in [migration 009](schema-review.md#009-workspace-labels). The composition point in src/lib/db/stores.ts selects libSQL. An eventual PostgreSQL adapter can use JSONB, a generated or expression match key, bound arrays and ON CONFLICT. Keep owner checks, atomic field patches, null handling, stable sorting, uniqueness and link deletion identical. Run the same tenant fixtures against both adapters. Pipeline edge SQL, dashboard batches, vector operations and the wider application still depend on libSQL.

For migration, start with a restored copy and an explicit mapping of IDs and timestamps. Backfill in bounded owner ranges. Replay committed changes after the copy watermark using stable event IDs. Compare per-owner counts, checksums, query results and deletion outcomes. Switch a small cohort after parity checks. Preserve a rollback log and reconcile all writes before reversing the switch. Avoid independent dual writes without a durable outbox.

For retained history, benchmark an append-only store partitioned by time with tenant buckets, compressed segments and a manifest for tenant/time retrieval. Keep current views in the operational database. Test replay of one tenant without scanning others, selective erasure including derived data, and recovery after interrupted compaction. Run a staged load at 10 million, 100 million and one billion records. Include skewed owners and measure query tails, restore time, deletion lag and monthly cost at each step. This is a proposed design.

## Proposed event-driven design

1. **Receive** — Verify the provider and owner, assign an idempotency key and acknowledge only after durable acceptance. Benchmark Inngest throughput and price at the chosen volume. If necessary, use a managed queue or stream partitioned by workspace and source ahead of orchestration.
2. **Reduce** — Group notifications by connection. Fetch incremental changes and compare digests. Start AI work only for meaningful changes. Apply per-tenant quotas and keep retries bounded. Move embedding work from one global worker slot to bounded concurrency across workspaces after measuring provider limits.
3. **Serve** — Keep current permissions, source checkpoints and dashboard summaries in the operational database. Update summaries on committed changes. Test sharded libSQL or managed PostgreSQL if contention, recovery time or transactional requirements exceed the pilot design. A database swap alone does not solve a queue bottleneck.
4. **Retain selectively** — If replay or compliance requires history, write encrypted, partitioned batches to object storage with an explicit deletion policy. Add an analytical store such as ClickHouse only if interactive history queries justify it. Avoid retaining raw email bodies by default.
5. **Search** — The current SQL ranks matching vectors by exact distance. At larger corpus sizes, benchmark an indexed nearest-neighbor search with tenant filters and a recall test. Keep full-vector scans out of application memory.

## Evidence required before promising capacity

- Measure active users, concurrent requests, tenant skew, events per second at peak, payload percentiles, fan-out, duplicate rate and retention. Separate delivered, persisted, embedded and model-processed counts.
- Replay synthetic tenant traffic against a staging database with representative data. Include one noisy tenant, duplicate and out-of-order delivery, delayed webhooks, provider throttling and worker failure. Measure ingest latency, queue age, drain time, write contention, search latency and dashboard p95.
- Reconcile accepted event IDs against processed, deduplicated and failed IDs. Verify isolation across tenants and restoration from backup. Measure the cost of one million deliveries and one active workspace, including Vercel, storage, queue, model and embedding charges.
- The local 50,000-item benchmark exercises only dashboard reads. It does not validate one billion events or 100,000 concurrent users. Set customer-facing service objectives before accepting a production capacity commitment.

## Local tenant benchmark

Run `npx tsx scripts/benchmark-tenants.ts` to create and remove a temporary file-backed database. Each timed sample resolves the workspace by user ID and loads the dashboard. Each result must contain the expected item count. The fixture gives each synthetic user one workspace and adds 9,990 items to each of the first 100 workspaces in phase two.

| Total items | Items per sampled workspace | Sequential reads | Median | p95 | p99 |
| --- | --- | --- | --- | --- | --- |
| 1,000,000 | 10 | 500 | 1.56 ms | 3.70 ms | 33.44 ms |
| 1,999,000 | 10,000 | 100 | 4.00 ms | 9.13 ms | 23.23 ms |
| 1,999,000 | 10 | 500 | 1.63 ms | 3.22 ms | 13.97 ms |

One local run with 100,000 workspace owners, synthetic email titles, no bodies, vectors or populated action tables. A build was running concurrently. The second phase approximates the target mean item count for only 100 workspaces. These timings exclude network requests, authentication, browser rendering, concurrent writes and event processing. They establish a regression baseline for indexed reads. They cannot predict hosted throughput, tail latency or storage at one billion events.
