<div align="center">

# WorkGraph

### Local-first work intelligence — your tickets, docs, meetings, and chat, unified.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/pyalwin/workgraph/pulls)
[![GitHub stars](https://img.shields.io/github/stars/pyalwin/workgraph?style=social)](https://github.com/pyalwin/workgraph/stargazers)
[![Next.js](https://img.shields.io/badge/Next.js-14-black?logo=next.js&logoColor=white)](https://nextjs.org/)
[![Powered by Claude](https://img.shields.io/badge/Powered%20by-Claude-D97757?logo=anthropic&logoColor=white)](https://anthropic.com/)

[**Quickstart**](#-quickstart) · [**Features**](#-features) · [**Contributing**](CONTRIBUTING.md) · [**License**](LICENSE)

</div>

---

## Why WorkGraph

You probably ship work that lives across a dozen tools. A Jira ticket, a Notion design doc, a Slack thread debating it, a Granola meeting where the call was made, a GitHub PR that landed it. The signal is everywhere; the picture is nowhere.

**WorkGraph stitches those scattered artifacts back into the thing they actually were: one piece of work.**

---

## How to use it

You have two choices — same code, same features, different ownership of the runtime.

### Cloud (coming soon)

A hosted, managed instance backed by **Turso** — libSQL (SQLite-compatible) with native vector search, one database per tenant, edge-replicated for low-latency reads. We run the app, you sign in, your data lives in your own physically isolated tenant database. Zero setup, free trial, paid tier for teams.

> **Status:** waitlist. [Sign up here](https://github.com/pyalwin/workgraph/issues/new?title=Cloud+waitlist&body=Add+me+to+the+cloud+waitlist) — we'll email when it opens.

### Self-host (available now)

Clone, deploy, own everything. Your code, your database, your AI key, your data — never touches our infrastructure. Recommended for security-sensitive teams and anyone who'd rather pay for infra than for SaaS.

- **Local** — `bun dev` on your laptop. Database is a single **SQLite file** (`data/workgraph.db`) with `sqlite-vec` for embeddings. Zero external services.
- **Vercel** — push to your own Vercel project, behind your auth.
- **Docker** — `docker compose up`.

Same codebase, same SQL queries as the cloud version — Turso is libSQL, which is a SQLite fork. The only thing that changes between modes is the connection string and who runs the Inngest workers.

See [**Quickstart**](#-quickstart) below.

---

## Table of Contents

- [Features](#-features)
- [Tech Stack](#-tech-stack)
- [Quickstart](#-quickstart)
- [Configuration](#-configuration)
- [Project Structure](#-project-structure)
- [Data Flow](#-data-flow)
- [Privacy & Security](#-privacy--security)
- [Roadmap](#-roadmap)
- [Acknowledgments](#-acknowledgments)


---

## Features

- **Multi-source ingest.** Eleven connectors out of the box: Jira, Confluence, Notion, Slack, GitHub, GitLab, Linear, Granola, Google Calendar, Google Drive, Microsoft Teams.
- **Cross-referencing.** Items are linked by issue keys, URL matches, title similarity, and vector neighbors — so a meeting transcript automatically connects to the ticket it was about.
- **Goal classification.** Define strategic goals; items are tagged automatically using keywords plus embeddings.
- **Workstream summaries.** Connected components in the graph become workstreams, narrated by Claude Sonnet.
- **Decision extraction.** First-class detection of decisions made vs. decisions still open, pulled from threads and meetings.
- **Knowledge graph viz.** Pan, zoom, and click through a force-directed network of items and links.
- **Project pages.** Per-project health snapshots, ticket lists, velocity, and Haiku-generated daily summaries.
- **Metrics dashboard.** Cross-source velocity, cycle time, deployment frequency, adoption charts.
- **OAuth + MCP.** Secure OAuth 2.0 flows for SaaS sources, plus Model Context Protocol support for Claude-native tools.
- **Local-first.** SQLite + sqlite-vec. Encrypted token storage. No analytics, no telemetry, no cloud.

---

## Tech Stack

| Layer | Choice |
|---|---|
| Framework | [Next.js 14](https://nextjs.org/) (App Router) + [React 18](https://react.dev/) |
| Language | [TypeScript 5](https://www.typescriptlang.org/) |
| Storage | [SQLite](https://sqlite.org/) via [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3) + [`sqlite-vec`](https://github.com/asg017/sqlite-vec) for vector search |
| LLM | [OpenRouter](https://openrouter.ai/) (default model: `google/gemini-2.5-flash-lite`) via [Vercel AI SDK](https://ai-sdk.dev/) |
| Tool integration | [Model Context Protocol](https://modelcontextprotocol.io/) |
| UI | [Tailwind CSS](https://tailwindcss.com/) + [Radix UI](https://www.radix-ui.com/) primitives |
| Graph viz | [`react-force-graph-2d`](https://github.com/vasturiano/react-force-graph) |
| Markdown | [`react-markdown`](https://github.com/remarkjs/react-markdown) + [`remark-gfm`](https://github.com/remarkjs/remark-gfm) |
| Runtime | Node 20+ / [Bun](https://bun.sh/) |

---

## Quickstart

### Prerequisites

- Node.js 20+ or Bun 1.x
- An [OpenRouter API key](https://openrouter.ai/keys) (or whichever AI SDK provider you wire in)
- OAuth credentials for whichever sources you want to connect (optional — you can start with just MCP-backed sources)

### 1. Clone and install

```bash
git clone https://github.com/pyalwin/workgraph.git
cd workgraph
bun install
# or: npm install
```

### 2. Configure environment

Create `.env.local` in the project root:

```bash
# Required — AI provider key for summaries, classification, decision extraction.
# Default provider is OpenRouter (model: google/gemini-2.5-flash-lite). You can also
# set this in Settings → AI; values saved there take precedence over env.
OPENROUTER_API_KEY=sk-or-...

# Required — encryption key for stored OAuth tokens and AI provider keys
WORKGRAPH_SECRET_KEY=<generate with: bun scripts/gen-secret.ts>

# Required — base URL for OAuth redirects (must match provider apps)
OAUTH_REDIRECT_BASE_URL=http://localhost:3000
```

### 3. Initialize the database

For hosted libSQL, set `DATABASE_URL` and the Turso token in the release environment. Run `npx tsx scripts/prepare-schema.ts` before starting web or worker processes. A missing or mismatched managed index blocks release. Existing databases with global item or label uniqueness require the [offline upgrade](docs/rule-101.md#upgrade-an-existing-sqlite-export) first. Always test on a separate copy.

For a new local database with legacy vector support, use the local initializer.

```bash
bun scripts/init-db.ts
```

Idempotent — safe to re-run any time.

### 4. Start the dev server

```bash
bun dev
```

Open <http://localhost:3000>, wire up connectors under **Settings**, and run your first sync.

---

## Configuration

| Variable | Required | Description |
|---|---|---|
| `OPENROUTER_API_KEY` | yes¹ | OpenRouter key — default provider, used for enrichment, summaries, decisions, classification (model: `google/gemini-2.5-flash-lite`) |
| `WORKGRAPH_SECRET_KEY` | yes | 32-byte hex key (AES-GCM) for encrypting OAuth tokens and stored AI provider keys |
| `OAUTH_REDIRECT_BASE_URL` | yes | Public-facing base URL for OAuth callbacks (e.g. `http://localhost:3000`) |

¹ Optional if you save the key in **Settings → AI** instead — the runtime checks the database first, then falls back to env.

Per-connector OAuth client IDs and secrets are configured in the **Settings → Connectors** UI and stored encrypted in the database.

---

## Project Structure

```
workgraph/
├── src/
│   ├── app/                  Next.js routes (UI + API)
│   │   ├── api/              REST endpoints (sync, graph, search, oauth, …)
│   │   ├── knowledge/        Graph visualization
│   │   ├── projects/         Projects index + detail
│   │   ├── metrics/          Metrics dashboard
│   │   └── settings/         Connector + workspace management
│   ├── components/           Reusable UI (Radix + Tailwind)
│   ├── lib/
│   │   ├── connectors/       Source adapters + sync orchestrator
│   │   ├── sync/             Ingest, enrich, extract, cleanup
│   │   ├── chunking/         Per-source content chunkers
│   │   ├── embeddings/       Embedding generation (Hugging Face Inference)
│   │   ├── decision/         Decision extraction + summarization
│   │   ├── workstream/       Workstream assembly + narrative
│   │   ├── oauth/            OAuth provider definitions, tokens, refresh
│   │   ├── modules/          Pluggable dashboard modules
│   │   ├── crossref.ts       Multi-signal item linking
│   │   ├── classify.ts       Goal classification
│   │   ├── metrics.ts        Snapshot computation
│   │   └── schema.ts         SQLite schema + migrations
│   └── styles/
├── scripts/                  CLI tools (sync, validate, maintenance)
├── data/                     Local SQLite DB and seed files (gitignored)
└── docs/                     Specs and implementation plans
```

---

## Data Flow

1. **Sync** — A connector adapter fetches new/updated items from a source and writes them to `work_items` (deduped by `(source, source_id)`).
2. **Enrich** — Claude Haiku adds summaries, tags, and authorship signals.
3. **Extract entities** — Issue keys, URLs, mentions, and dates are pulled into a structured form.
4. **Embed** — Each item (and its chunks) gets a vector embedding stored in `sqlite-vec`.
5. **Link** — `crossref.ts` builds edges in the `links` table from explicit issue-key references, URL matches, title similarity, and vector neighbors.
6. **Classify** — Items are assigned to user-defined goals using keywords + embeddings.
7. **Assemble** — Connected components become workstreams; Claude Sonnet writes a narrative for each.
8. **Surface** — The UI queries this graph for the overview, knowledge view, project pages, and metrics.

Every step is incremental and resumable — re-running any phase only touches what's new or changed.

---

## Privacy & Security

**Self-hosted mode** (today)

- **Local-first by design.** Your database is yours — SQLite on disk for single-tenant installs, Postgres in your cloud account for team deployments. The application never makes a connection to any database we operate.
- **Encrypted tokens.** OAuth tokens are encrypted at rest with `WORKGRAPH_SECRET_KEY` (AES-256-GCM via [`src/lib/crypto.ts`](src/lib/crypto.ts)).
- **No analytics, no telemetry.** This project does not phone home, ever.
- **Outbound traffic.** Only to (a) the source APIs you've connected and (b) your configured AI provider (OpenRouter by default).
- **Open code.** Every line is in this repo — audit it yourself.

**Cloud mode** (coming soon)

- **Per-tenant database.** Each customer gets their own Turso database — isolation is physical, not policy-based. There is no shared database across tenants. A bug in our app cannot leak data across customers because there's no shared store to leak from.
- **Same OSS code.** The hosted offering runs the exact same codebase as the self-hosted version. No proprietary fork. Anything we run, you can run yourself.
- **Bring your own AI key.** Your AI provider key is stored encrypted; we charge for the infra, not for inference. Or use the included pooled key with metered billing.
- **Open audit.** If you stop trusting us, you can `turso db dump` your tenant DB and rehost it on the OSS version with no data loss.

---

## Roadmap

- [ ] Self-hosted deployment guide (Docker + reverse proxy)
- [x] Embeddings via Hugging Face Inference (BAAI/bge-large-en-v1.5, 1024-dim)
- [ ] Plugin API for community-contributed connectors
- [ ] Export to Markdown / Obsidian
- [ ] Mobile-friendly UI
- [ ] CI / GitHub Actions

Have an idea? [Open an issue](https://github.com/pyalwin/workgraph/issues/new) or [start a discussion](https://github.com/pyalwin/workgraph/discussions).

---

## Acknowledgments

Built on the shoulders of giants:

- [Anthropic](https://anthropic.com/) for Claude and the Model Context Protocol.
- [Vercel](https://vercel.com/) for Next.js.
- [Alex Garcia](https://github.com/asg017) for `sqlite-vec` — the reason this whole thing fits in a single SQLite file.
- [Vasco Asturiano](https://github.com/vasturiano) for `react-force-graph`.
- The maintainers of every package in [`package.json`](package.json).

---

<div align="center">

**If WorkGraph is useful to you, consider [starring the repo](https://github.com/pyalwin/workgraph) — it helps others find it.**

Made with care by [Arun Venkataramanan](https://github.com/pyalwin) · MIT Licensed · Built to be forked

</div>
