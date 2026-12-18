# Database capacity at 100,000 users and one billion events

**Assessment** — Capacity at 100,000 users and one billion events is unverified. Keep libSQL for the pilot and separate historical event storage from the operational database before committing to that scale. The architecture below is a proposal.

## What Workgraph uses today

The hosted code uses @libsql/client with DATABASE_URL and TURSO_AUTH_TOKEN for Turso. Local deployments can use a SQLite file. The client is shared within a process. Workspace IDs scope application records within the configured database. The live deployment settings and provider limits have not been confirmed.

A Google notification queues work in Inngest. Workgraph coalesces changes and updates a current briefing per workspace. Archive imports persist work items, versions, chunks and optional embeddings. A notification does not automatically become a permanent event row. Do not infer storage or AI cost from deliveries alone.

## Size the workload

| Assumption | Average | Planning implication |
| --- | --- | --- |
| 1 billion retained events across 100,000 users | 10,000 events per user | At 1 KB per retained event, payloads alone consume 1 TB in decimal units. Indexes, copies and backups add overhead. |
| 1 billion incoming events per 30 days | 386 per second | A hypothetical tenfold burst is 3,858 per second. At 100,000 users the mean is 333 events per user per day. |
| 1 billion incoming events per day | 11,574 per second | A hypothetical tenfold burst is 115,741 per second. Test a dedicated ingestion path before choosing this target. |
| One 1,024-dimensional float32 vector per event | 4,096 bytes per vector | 4.096 TB for a billion raw vectors alone. Embed only searchable changes. Multiple chunks per event would multiply this cost. |

These are arithmetic scenarios. Peak rates, user concurrency, retention and event sizes are unknown. A billion lifetime deliveries and a billion retained events require different systems.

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
