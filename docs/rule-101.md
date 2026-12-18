# Rule 101 — Everything in Workgraph must be event driven

An idle workspace has no scheduled scan, app-server stream, queue check or model request. A connected Google watch has one known renewal deadline. Network connections to the realtime provider have their own transport overhead.

| Trigger | Work and stopping condition |
| --- | --- |
| Google consent | Queue one registration for the connection generation. Roll back the local connection if enqueue fails. |
| Successful watch registration | Request a snapshot and sleep durably until the renewal margin. Stop on a missing connection, changed owner, disabled workspace or superseded deadline. |
| User selects Refresh briefing | Atomically claim a five-minute cooldown on the owned connection. Queue one snapshot through the existing Google event path. Release the claim if enqueue fails. Never schedule a follow-up poll. |
| Valid Google push | Share concurrent identical deliveries within an instance, deliver a stable event ID, debounce per generation, compare the snapshot digest and apply spending limits before AI generation. |
| Sync command or connector event | Run the requested sync. A Jira change or explicit pipeline request can queue an anomaly check for that workspace. Unscoped anomaly events are ignored. |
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

For schema 009, run this step on existing databases with global label uniqueness, including 008. Use Node 24 and a consistent offline export from before cutover. Keep the original backup. The command reads the input and writes a new file with private permissions. It refuses an existing destination.

```sh
node scripts/upgrade-items.mjs workgraph-export.db workgraph-upgraded.db
```

The tool replaces the historical table constraint on `(source, source_id)` with uniqueness on `(workspace_id, source, source_id)`. It also scopes tag and entity names by workspace while preserving IDs, associations and null owners. It checks row counts, database integrity and foreign keys. See the [schema review](schema-review.md#009-workspace-labels) for release and rollback steps. It preserves existing ownership and reports unassigned items. It runs only when explicitly invoked. No schema rebuild runs inside a web request.

Test the copy in an isolated staging instance. Match every historical row to verified import provenance before assigning it to an owner. Keep ambiguous rows quarantined. Validate dependent settings, tags, reports and search against two signed-in accounts before switching traffic. Sync configuration now uses the workspace ID as its key. Review any global `default` settings separately. Leave existing production data untouched until verification is complete. For Turso use an offline SQLite export and restore into a separate database. The script cannot migrate an active remote URL.

Workspace setup remains available through the explicit database initialization command. Application requests never seed the default workspace. Settings reads use a single batch after authorization. A repeated settings update skips identical stored JSON.

## Dashboard regression measurement

Run `npx tsx --test scripts/test-dashboard.ts`. The fixture calls the summary and tracker loader 100 times across a database containing two owners. Expect 100 read batches, zero standalone statements and no row changes inside the loader. Each batch contains ten SQL statements. Authentication, workspace resolution, subscription setup and the optional briefing read are measured separately. This checks database calls locally. Use Vercel telemetry to measure production request costs.

### Dashboard query plans and rollout

Run `npx tsx scripts/benchmark-dashboard.ts` on Node 24. It forces an in-memory database, creates two synthetic workspaces with 50,000 items, 10,000 open actions and 1,000 decisions in total, then samples 30 summary and tracker reads for the 10,000-item workspace. Inspect the plan and compare read latency, fixture load time and database size on the same machine. These timings exclude Vercel, network latency and provider calls.

The activity and Jira indexes supply rows in display order. A partial action index finds the first open priority by source item. A normalized assignee index narrows personal actions. Counts still depend on the size of the selected workspace. Indexes trade storage and import work for faster reads.

Before routing traffic to a new release, back up the database and run `npx tsx scripts/prepare-schema.ts` with the target DATABASE_URL and any required Turso credentials in the environment. This applies pending schema updates, including index creation. Test on a staging copy first. On large installations, allow for write locks and extra disk space during index creation. The command checks all managed table, index, trigger and view definitions against the contract and exits unsuccessfully on drift. For read-only verification of an existing deployment, use `npx tsx scripts/prepare-schema.ts --check-only` with the target DATABASE_URL and read-only credentials. Gate traffic on a successful command. A request or background worker only checks the latest migration marker once per process and fails on an unprepared schema. Restart workers after preparation. No recurring job is required.

Two paired local runs against revision `c651924` reversed the order of the two builds. Median loader times were 275.3 vs 7.1 ms and 253.5 vs 6.7 ms. The database grew from 16,875,520 to 21,565,440 bytes (+27.8%). Fixture insertion took 271–375 ms before and 322–407 ms after. The fixture contains short synthetic titles and two tenants. Benchmark a copy of realistic data before estimating hosting savings.

### Verify webhook retries

The Google fixture in `npm run test:hosted` submits 100 simultaneous copies of a Calendar notification and a sequential replay to a single process. It expects one binding lookup and one queue submission. It also tests shared failure, recovery, cache expiry, token isolation, missing bindings and separate sequence numbers. This optimization reduces downstream requests. Each provider HTTP delivery still reaches the application. Compare actual Vercel function invocation counts and compute separately before drawing conclusions about billing.

## Account deletion

A signed-in, same-origin DELETE request starts the cleanup. One libSQL write batch resolves ownership, reads encrypted credentials and removes workspace records in dependency order. A database error rolls back the batch before any provider call. After commit, Workgraph attempts provider revocation and asks WorkOS to delete the identity. A failed identity request returns 503 and keeps the session cookie for a user-initiated retry. Already absent identities count as success.

Before launch, verify a large deletion against staging transaction limits, confirm Google watch expiration and revocation, and test recovery if the client disconnects after commit. The local test uses a mocked identity provider. Legacy custom tables can have shared names and no verified owner. Never drop them by config name. Review historical ownership and migrate or quarantine them before enabling those workflows for paying tenants.

## Custom tables and graph events

Row actions and source changes resolve one owner. Rebuilds only process that workspace and skip the fresh-ingestion Gmail enrichment hook. Link reconciliation skips historical matching when no row match fields changed. Table reads do not run custom DDL. See docs/schema-review.md for the ownership migration, query plans and rollback.

## Connector changes and Gmail graph updates

Both connector runners pass the final successfully changed version of each item to pipeline matching. Gmail sender addresses are normalized before comparing records so that a repeated display name cannot create another version and another model request. The import remains responsible for resolving structural links supplied by the connector.

An explicit legacy Gmail enrichment action can classify at most 20 messages. Its completion event carries only successful item IDs and the workspace ID. The consumer validates ownership, source and classification status, collapses duplicate IDs and processes just those messages. Missing or oversized ID lists perform no graph work. Drain pre-upgrade completion events before switching. A manual rebuild remains available for older data. Reconciliation of already-classified items skips Gmail classification.

Run `npx tsx scripts/benchmark-crossref.ts` with Node 24. The disposable local fixture contains a source message, 120 other messages in the same workspace and 400 in a second workspace. Exactly one local item shares the issue reference. Each execute or batch counts as one client call.

| Operation | Previous calls | New calls | Previous row changes | New row changes |
| --- | ---: | ---: | ---: | ---: |
| First graph update | 2,451 | 8 | 3 | 3 |
| Identical replay | 2,450 | 7 | 2 | 0 |

The graph adapter scopes the time window, author, explicit references, shared entities and topic counts to the workspace. It reads candidate bodies in pages of 64 and checks whether local vector support exists before attempting legacy vector lookups. SQLite can store duplicate NULL keys, so the evidence writer matches nullable chunk IDs explicitly. The local fixture measures client calls and changed rows. It does not measure Vercel CPU, Turso billing or remote latency. Large time windows still require per-candidate scoring, and dense graphs still require work per matching edge. Keep the hosted staging check separate from this regression benchmark.

## Settings batches and project reads

Project detail GET requests display the stored recap, README and objectives. They never dispatch regeneration or fall back to a model on a cache miss. Explicit refresh buttons and integration change events remain available. Migration 008 keys projects by workspace and project key. Workers require the workspace ID and verify the project before generation. Unverified historical summaries remain separate. Audit previously inferred Jira bindings and drain legacy events before enabling the new workers.

Jira ingestion records changed project references, including both sides of a project move. The worker resolves them to project keys within that workspace and sends a batch of applicable refreshes. Unchanged imports skip the fan-out. Attaching an identical binding skips regeneration. Repository analysis is sent only when the optional self-hosted worker is enabled. Backlog imports verify the session or agent identity, preserve scoped historical IDs and publish only on changes.

Run `npx tsx --test scripts/test-projects.ts` for duplicate keys, ignored replays, conflicting bindings, a forged bearer, one-query list reads and transactional rollback. Deleting the registry entry retains imported work. Raw Jira projects can still appear through those source records until the source data is removed.

In Settings → Advanced, **Process batch** requests classification of up to ten pending imported records. It does not fetch new connector data or generate project recaps. The server chooses the authenticated workspace, skips synthetic pipeline records and stores one active run per workspace. Duplicate clicks share the pending run. An empty request sends no event and changes no rows.

The `workgraph/manual-sync.requested` event carries the workspace and run IDs. Inngest serializes runs per workspace. Each step checks for an active run, a current owner, an enabled workspace and an unclassified item before spending. The worker passes the workspace to the model meter and ignores results if the title, body, metadata or status changed during classification. Successful records trigger link discovery. Metrics run once if at least one item completed. The worker publishes `sync.changed` and the client reads totals on completion, reconnect or a manual status check. There are no automatic batch continuations or scheduled status checks.

Prepare schema 007 and register the updated Inngest functions together before enabling the UI. Test a real event, missed notification and queue outage in staging. A queue rejection releases the claim. A stopped worker's claim expires after 15 minutes, evaluated on the next status read or request. Check status and start another batch for remaining items. The endpoint returns HTTP 202 for accepted and already active work and 200 for an empty batch. Its POST response no longer contains aggregate counts. GET returns current totals and the last run state. The model provider can bill an interrupted call even if no result was saved.

## Project alerts and follow-up

A Jira change or an explicit pipeline request emits `workgraph/anomalies.scan`. The Inngest worker groups bursts per workspace for 10 seconds with a one-minute ceiling, runs one scan at a time and allows one retry. It ignores missing IDs. A disabled or unclaimed workspace produces no changes. Age thresholds are evaluated on the next event. They do not start a timer.

One libSQL statement computes the current findings for that workspace and changes only new, different, reopened or resolved records. It sends the number of changes back to the worker. Only a nonzero count leads to a realtime notification. The scan uses the existing workspace/source, project reference, issue trail, goal, tag and open anomaly indexes. It still examines eligible Jira records in one workspace. Monitor write lock duration on larger tenants. A future PostgreSQL adapter can implement the same AnomalyStore interface.

The scanner owns project inactivity, Jira owner gaps and stalled discussions, missing code links in GitHub-bound projects, and goal progress. It preserves independent enrichment and PR review findings. A finding retains its ID, review state and evidence across unchanged deliveries. The user must explicitly submit an action, dismissal or Jira issue. Authentication and workspace checks precede the mutation. Action creation and its claim commit together. A Jira submission claims the finding immediately before the external call. If Jira fails to confirm an issue key, the finding remains unconfirmed to prevent a duplicate submission. Verify the outcome with the provider before any manual recovery. Automatic reconciliation is still pending.

### Local scan measurement

Run `npx tsx scripts/benchmark-anomalies.ts` with Node 24. The in-memory fixture contains 100 projects, 10,000 active Jira records and 2,100 findings. The baseline used the scan function from cc39923 on the same fixture. Calls count libSQL execute operations inside each scan. Times are illustrative single runs with client instrumentation. They exclude network, Inngest, hosted database contention and Vercel billing.

| Pass | Previous calls | Current calls | Previous rows changed | Current rows changed | Previous ms | Current ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial | 2,603 | 1 | 2,100 | 2,100 | 4,235 | 228 |
| Unchanged replay | 2,603 | 1 | 2,100 | 0 | 3,743 | 101 |

Run `npx tsx --test scripts/test-anomalies.ts scripts/test-connector-policy.ts`. Verify signed-out rejection, matching keys in two workspaces, disabled owners, query plans, independent alerts, concurrent clicks and forced rollback. Test a real authorized Jira submission separately in staging.

## Connector ingestion and classification

An import reads owner aliases once for Jira and applies them before comparison. Replays ignore metadata key order and derived assignment flags. A change to a local assignment flag alone updates the flag without creating source history or starting downstream jobs. Jira placeholders cannot replace real records. Out-of-order older versions are skipped when both timestamps are valid. Ownership, source and external ID select each item and both endpoints of each link. Pages hold at most 32 items with a 512 KiB input target, or one larger item. Links are grouped in batches of 250. A source update and its version commit together with an optimistic check and one bounded retry on conflict.

The Jira worker receives up to 25 committed ticket IDs, prioritizing recent records. Only new tickets or changes to the classification input qualify. The worker processes three at a time with one prompt per group. A project move also refreshes the old project. Status and assignment updates can affect alerts and project summaries without invalidating the individual text classification. Overflow remains pending for explicit processing. The worker checks active ownership and pending status before generation and checks the input again when committing the summary, labels, mentions and signals. A superseded result cannot replace newer text.

### Ingestion benchmark

Run `npx tsx scripts/benchmark-ingest.ts` on Node 24. The disposable fixture uses 1,000 Jira tickets, one owner alias and 999 links. The baseline at 06b9abb includes the old assignment pass. Calls count client execute and batch invocations. Row changes include history and links. These local timings exclude provider APIs, models, hosted network and cross-reference scoring.

| Pass | Previous calls | Current calls | Previous rows changed | Current rows changed | Previous ms | Current ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial | 5,999 | 69 | 2,999 | 1,999 | 941 | 171 |
| Identical replay | 6,999 | 37 | 3,000 | 0 | 1,153 | 36 |

Run `npx tsx --test scripts/test-ingest.ts` for duplicate and stale deliveries, overlapping source IDs, a forced rollback of both ingestion and enrichment, owner-only assignment and indexed endpoint lookups. Stage with representative payload sizes and a real libSQL connection to verify transport limits and transaction behavior.

### Explicit entity extraction

The legacy command-line extractor defaults to the default workspace. It selects candidates by workspace and creation time with an indexed check for existing mentions. Even a forced run stays inside the selected workspace. It reads at most 8,000 body characters, loads that workspace's mapping and saves aliases, tags and mentions in one transaction per item. The adapter verifies input and ownership again before writing. Replaying the same mentions changes zero rows, including when offsets are absent. A forced run can still spend model tokens. Keep the legacy full processing script confined to isolated single-tenant data because other phases still perform global maintenance.

## Public traffic and workspace navigation

The public homepage is generated at build time. It does not read cookies or call WorkOS. **Open WorkGraph** is a plain link to the protected dashboard. WorkOS handles signed-out visitors when they follow that link. Cookies, viewer identity and provider secrets must stay out of the public HTML. Keep the proxy exception exact. A static route still consumes CDN requests and bandwidth.

Private links require an explicit navigation. Leave Next.js prefetch disabled for workspace menus, project cards and tables. Settings tabs and connector selection update the local URL through browser history. A selected connector can still load its own data statistics. Browser focus can trigger AuthKit session verification and a fresh subscription snapshot.

The layout and dashboard share a React request cache keyed by the authenticated user. The database reads the workspace ID, navigation fields and configured source names through the existing ownership and connector indexes. The browser cannot override the workspace ID from local storage. Startup and onboarding use this summary without calling the workspace list, ownership or connector configuration endpoints. Workspace mutations refresh the summary. Settings shares a single connector snapshot between its directory and detail panel and updates the banner from the same data. The last listener aborts an outstanding token request. Overlapping focus and network recovery events share the pending handshake. A successful subscription still requests a catch-up snapshot so changes during the connection window are visible.

### Release checks

1. Run `npm run test:hosted` for indexed lookups, browser state, overlapping notifications and signed-out paths.
2. Run `npm run build -- --webpack` followed by `npm run test:public-build`. The HTTP test starts an isolated loopback server, checks the prerender manifest, compares public HTML with and without a workspace cookie and requires 50 cache hits. It also checks that signed-out dashboard and workspace API requests redirect to WorkOS without following the redirect.
3. In staging inspect Vercel route metrics for the homepage and proxy separately from private pages. Test a real sign-in, account switch, workspace creation and deep link. Confirm that a connector status event leaves in-progress edits intact and that moving between settings tabs does not read the full directory again unless it remounts.

### Local results

At a5ff8ae the production homepage returned a private, no-store response and had no prerender entry. In a single 50-request loopback run the median was 24.44 ms. After the change, two independent HTTP release checks each recorded 50 cache hits in 50 requests with medians of 5.21 and 7.31 ms. Neither hit rate nor loopback latency establishes Vercel CPU savings. Measure deployment traffic, regional caches, bot volume and route costs separately.

Run `npx tsx scripts/benchmark-workspace-shell.ts` with Node 24. The fixture has an Operations workspace and four configured connectors. It compares the old dashboard ownership read, workspace list and connector endpoint path with one workspace summary read. Calls count libSQL client execute operations after preparation. Bytes count uncompressed JSON for the corresponding navigation and connector state. They exclude session handling, dashboard contents, HTTP headers and React transport.

| Sync log bytes per connector | Prior calls | Current calls | Prior JSON bytes | Current JSON bytes |
| --- | ---: | ---: | ---: | ---: |
| 0 | 4 | 1 | 8,177 | 1,023 |
| 4,096 | 4 | 1 | 24,561 | 1,023 |

The browser fixture covers the provider, onboarding and suggestions using simulated DOM events. Twenty focus and online events while connecting make one token request. Twenty refresh events during a connector read produce a single trailing read. Check an authenticated production browser separately, including AuthKit session checks, realtime catch-up and provider-specific callbacks.

### Unchanged Google deliveries

Run `npx tsx scripts/benchmark-briefing.ts` with Node 24. In a local simulation of 100 unchanged automatic refreshes after debounce, libSQL calls fell from 200 to 100. Row writes and notifications each fell from 100 to zero. Both versions made 200 simulated Google reads and zero generation calls. Changed snapshots still produced one write and one notification each. A disabled workspace made no provider calls. This fixture stubs generation and bypasses model quota accounting. It measures worker behavior, not production spend.

A manual request or recovery still confirms success even when the digest matches. The visible timestamp describes the last recorded confirmation. Each renewal event carries its connection generation and deadline. Schema 010 removes the unused index for scanning all deadlines. See [schema review](schema-review.md) for the upgrade and measurements.

### Project backlog

The hosted backlog is for follow-ups added by users. Opening the list, a change from another view of the same project or a subscription catch-up can read it. A successful manual change updates the editing view from the response. A temporary view ID suppresses the matching notification in that view. The server derives the owner from authentication. The ID grants no access. An overlapping older list read is discarded and triggers a single trailing read. Replaying the same edit preserves completion times and sends no new notification.

The previous backlog button requested a recap, README, OKRs and action items even when the repository worker was disabled. Hosted backlog edits now queue none of these. A failed connector attachment refresh can be retried explicitly in project settings. Self-hosted repository scans send only the backlog event. Inngest groups requests per workspace and project for ten seconds, with a one-minute maximum. The worker rechecks enabled GitHub bindings and inserts jobs in one statement. Stable IDs per event and repository prevent duplicate jobs after a partial failure. The import endpoint accepts a verified agent token for an active owner or an authenticated workspace session. Requests with invalid credentials are rejected before parsing the body.

Run `npx tsx scripts/benchmark-backlog.ts` on Node 24. Each phase used 100 manual tasks in local libSQL after schema preparation. Counts cover storage operations only. The HTTP handler also verifies the owner and checks project availability for new items.

| Operation | Previous client calls | Current client calls | Previous rows changed | Current rows changed |
| --- | ---: | ---: | ---: | ---: |
| Create | 300 | 100 | 100 | 100 |
| Complete | 200 | 100 | 100 | 100 |
| Replay completion | 200 | 200 | 100 | 0 |

Verify with `scripts/test-backlog.tsx` and `scripts/test-backlog-agent.ts`. In staging, open two views of the same project and one different project. Complete a task and verify that only the second view reloads its list. Replay the request and confirm that the completion time stays fixed. Check an unauthorized import, a disabled workspace and a scan after a binding is removed.

### Verify a deployment

Run `node scripts/check-deployment.mjs https://workgraph.space` for production or supply a preview origin. Use Node 24 with `NODE_USE_ENV_PROXY=1` if the network requires an environment proxy. This is an on-demand check with no credentials. It requests the homepage twice, checks that the second visit hits the cache, verifies public access to privacy and terms, and checks that signed-out dashboard and workspace API requests redirect to WorkOS. It never follows a redirect. Exit 0 means the checks passed, 1 indicates unexpected route behavior and 2 indicates an inaccessible target. A Vercel sign-in redirect requires a separate authenticated preview review. Check route-level CPU, memory duration and invocation counts separately in Vercel.
