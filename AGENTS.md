# Workgraph

## Rule 101

Everything must be event driven. Identify a concrete user action, authenticated provider notification, state transition or resource deadline for every workflow. An idle workspace must never trigger recurring checks, model calls or open serverless functions.

- Do not introduce cron scans, polling loops, interval refreshes or always-on paired agents. Use provider push, durable events and client subscriptions.
- Keep public pages static and private navigations user-triggered. Disable prefetch for authenticated Next.js links. After a production build, run npm run test:public-build to check caching and authentication boundaries.
- Scope each event to its owner. Coalesce bursts and skip unchanged input. Make duplicate deliveries safe.
- Only schedule one-shot work tied to a specific event. Bound retries and batch continuations. Validate the current resource generation before acting on a deadline.
- Add tests for idle behavior, replay and tenant boundaries. Run `npm run test:hosted` and `npm run build -- --webpack` before release. Update `docs/rule-101.md` when triggers change.

## Rule 102 — Database changes

- Give every schema or index change a version, migration, upgrade test and review entry in docs/schema-review.md. Never create tables or indexes on a user read. Keep hosted DDL in src/lib/db/init-schema-async.ts. No new changes to the legacy synchronous schema without a migration plan.
- Use a storage interface for new domain operations. Keep driver types, JSON expressions, placeholders, upserts and query hints in the adapter. Specify ownership, uniqueness, nulls, ordering and deletion semantics. Test two owners with identical external IDs.
- Document the exact query behind each index. Check existing primary keys, uniqueness constraints and overlapping prefixes first. Require EXPLAIN evidence for selective lookups and measure storage and write cost with and without the index. Test skew, deletion and backfill. Avoid indexes on large event bodies or user-selected fields by default.
- Review lock duration, safe rollout order, rollback, backup restoration and provider compatibility. Use bounded resumable backfills outside request paths. Preserve data without verified ownership.
- Run npm run schema:snapshot locally and inspect the diff. Add a plan assertion in scripts/test-schema.ts for each new or changed explicit index. Name every removed index in the new review entry with replacement plans, workload measurements and rollback steps. Run npm run test:hosted and the production build. Never refresh a snapshot in CI to suppress a mismatch.
- Keep prepareSchemaAsync in release tooling and test fixtures. Use ensureSchemaAsync for read-only readiness checks. Gate deployment on scripts/prepare-schema.ts succeeding against the restored target, including verification of all managed tables, indexes, views and triggers. For an existing deployment use `npx tsx scripts/prepare-schema.ts --check-only` to inspect readiness without applying migrations. Do not bypass drift by changing the version marker.
