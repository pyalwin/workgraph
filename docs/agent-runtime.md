# Hosted execution decision

Use the AI SDK already installed in Workgraph for chat and one-shot generation. Let Inngest handle event grouping, concurrency, retries and watch renewal. No always-on sandbox is needed to transform a few excerpts into suggestions.

| Option | Workgraph use | Trade-off |
| --- | --- | --- |
| [Vercel AI SDK](https://ai-sdk.dev/docs/agents/overview) | Current choice for structured generation and bounded tool use. Chat uses streamText with a five-step limit. ToolLoopAgent is available for reusable multi-step workflows. | Workgraph still owns authorization, costs and product data. |
| [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) | First pilot for asynchronous repository analysis or substantial document work that needs a managed tool loop and execution environment. | Additional provider boundary. Validate retention, credentials and model cost. Restrict host access using [environment policy](https://platform.claude.com/docs/en/managed-agents/environments). |
| [Vercel Sandbox](https://vercel.com/docs/sandbox) | Alternative when a task requires isolated code execution and Workgraph wants to keep its existing model routing. | Supplies isolation. The application still needs an agent loop and lifecycle controls. |
| [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) and [Google ADK](https://google.github.io/adk-docs/) | Evaluate if tracing, specialist handoffs or platform-specific tools become requirements. | Both add a second orchestration framework to an existing TypeScript AI SDK app. |

## Runtime cost comparison

For 1,000 three-minute jobs, the workload occupies 50 running hours. [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing) lists $0.08 per running session hour, or $4 of runtime. [Vercel Sandbox pricing](https://vercel.com/docs/sandbox/pricing) lists $0.0212 per GB-hour and $0.128 per active CPU-hour in iad1 on Pro. With 4 GB and 20 active CPU seconds per job the estimate is $4.24 memory plus $0.71 CPU. A single continuously running 4 GB sandbox would cost about $61 in memory over 30 days. These examples exclude model tokens, storage, network, included allowances, application hosting and queue charges. Verify current region and plan rates. The services provide different levels of orchestration.

Pilot one read-only workflow against the same sanitized fixtures. Compare completion rate, human corrections, p95 latency, tokens and total spend per accepted result. Give each job only the selected documents, restrict outbound destinations, keep customer OAuth credentials out of the sandbox, set a hard runtime limit, and tear down on success, timeout or cancellation. Require explicit user approval before any external writes. No managed-agent account or sandbox has been provisioned.

## Connector boundary for hosted installations

Vercel accepts registered remote MCP endpoints for Jira, GitHub, Notion, Linear and Granola. The direct Google APIs have their own OAuth path. Connections require workspace configuration. A missing workspace connector cannot inherit a server-wide credential. OAuth access tokens are bound to the provider's registered URL. The MCP client no longer logs request URLs or authorization fragments.

Local command transports, including the current Slack preset, and custom MCP URLs require an isolated self-managed installation with `WORKGRAPH_LOCAL_CONNECTORS=true`. Leave that variable unset for hosted use. Vercel rejects local commands regardless of the flag. An existing saved command must be replaced with a supported provider connection before it can sync on Vercel. Keep the optional repository worker separate. Enabling local connectors does not enable that worker.

Before rollout, inventory saved transports and replace unsupported choices. Verify OAuth connection, revocation and missing-config behavior with test accounts. Check historical log access and retention because earlier connector diagnostics included URL and authorization fragments. Run `npx tsx --test scripts/test-connector-policy.ts` locally.
