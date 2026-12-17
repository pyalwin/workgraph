# Rule 101 — Everything in Workgraph must be event driven

An idle workspace has no scheduled scan, app-server stream, queue check or model request. A connected Google watch has one known renewal deadline. Network connections to the realtime provider have their own transport overhead.

| Trigger | Work and stopping condition |
| --- | --- |
| Google consent | Queue one registration for the connection generation. Roll back the local connection if enqueue fails. |
| Successful watch registration | Request a snapshot and sleep durably until the renewal margin. Stop on a missing connection, changed owner, disabled workspace or superseded deadline. |
| User selects Refresh briefing | Atomically claim a five-minute cooldown on the owned connection. Queue one snapshot through the existing Google event path. Release the claim if enqueue fails. Never schedule a follow-up poll. |
| Valid Google push | Deliver a stable event ID, debounce per generation, compare the snapshot digest and apply spending limits before AI generation. |
| Sync command or connector event | Run the requested sync. Changed Jira records fan out anomaly checks. A manual bulk event can still request a full sweep. |
| Changed records or new notes | Index pending records for that workspace. A full batch can trigger a continuation. No automatic scan of idle workspaces. |
| Explicit unmatched PR matching event | Legacy single-tenant operation only. Unmatched PRs lack reliable ownership. Keep this operation out of hosted user actions. |
| Workspace creation | Save normalized owner aliases in the workspace creation transaction. Dashboard views resolve legacy aliases without writing. |
| Briefing change or subscription catch-up | Read only the authenticated briefing card. Unchanged revisions return 204. Coalesce notifications arriving during a read. Disconnect invalidates other open tabs. |
| Workspace mutation | Send a typed invalidation over Inngest Realtime. The browser reads authenticated snapshots, including job deltas by sequence. Focus and reconnect provide catch-up opportunities. Delivery is best effort. |
| Legacy operator command | Confirm pairing interactively. Each run drains eligible jobs and exits on empty. Service restart loops are disabled. Deferred work requires another invocation. |

## Rollout

1. Back up the database. The schema adds nullable workspace ownership. Reconcile historical rows against trusted import records before exposing them. Never infer ownership from connector type or the first user. Old databases with a unique constraint on source and source ID require a data-preserving table migration before two tenants can import the same external ID. Test upgrades on a copy. Review all legacy project, graph and reporting queries before a shared production launch.
2. Remove existing legacy services with `workgraph service uninstall` before upgrading. Old job clients are rejected. Hosted chat and MCP expose scoped item tools. Configure Inngest signing and event keys. Follow [Google push setup](google-push.md). Reconnect existing pilot connections to start their watch chain.
3. Run `npm run test:hosted`, agent type checking and the production build. The static check catches common schedule and polling patterns. Inspect any new timer, background callback, third-party scheduler and self-triggered workflow manually.
4. Sync the deployed Inngest registry. Check for obsolete Vercel, provider and external schedules. Verify a real push, duplicate, delivery failure, disconnect and old renewal. Test workspace visibility and job events in separate signed-in browsers.
5. Compare equivalent idle and active traffic windows in Vercel. Separate function invocations, active CPU, provisioned memory duration, database reads, Inngest operations and model tokens. During an idle window with no due watch renewals expect zero repeating application requests. Repeat with a dashboard open and verify that an actual change refreshes it. Record any missed event and replay it explicitly.

An event-driven design trades periodic recovery for explicit replay. A provider outage, failed publish or exhausted retry may leave a stale view. Non-Google integrations without provider events require an explicit sync. The old weekly checks no longer update age-based flags solely because time passed.

## Upgrade an existing SQLite export

Use Node 24 and a consistent offline export from before cutover. Keep the original backup. The command reads the input and writes a new file with private permissions. It refuses an existing destination.

```sh
node scripts/upgrade-items.mjs workgraph-export.db workgraph-upgraded.db
```

The tool replaces the historical table constraint on `(source, source_id)` with uniqueness on `(workspace_id, source, source_id)`. It checks row counts, database integrity and foreign keys. It preserves existing ownership and reports unassigned items. It runs only when explicitly invoked. No schema rebuild runs inside a web request.

Test the copy in an isolated staging instance. Match every historical row to verified import provenance before assigning it to an owner. Keep ambiguous rows quarantined. Validate dependent settings, tags, reports and search against two signed-in accounts before switching traffic. Sync configuration now uses the workspace ID as its key. Review any global `default` settings separately. Leave existing production data untouched until verification is complete. For Turso use an offline SQLite export and restore into a separate database. The script cannot migrate an active remote URL.

Workspace setup remains available through the explicit database initialization command. Application requests never seed the default workspace. Settings reads use a single batch after authorization. A repeated settings update skips identical stored JSON.

## Dashboard regression measurement

Run `npx tsx --test scripts/test-dashboard.ts`. The fixture calls the summary and tracker loader 100 times across a database containing two owners. Expect 100 read batches, zero standalone statements and no row changes inside the loader. Each batch contains ten SQL statements. Authentication, workspace resolution, subscription setup and the optional briefing read are measured separately. This checks database calls locally. Use Vercel telemetry to measure production request costs.
