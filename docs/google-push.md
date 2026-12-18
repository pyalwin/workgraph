# Read-only Google briefing

## What ships

The dashboard can connect a single Google account per workspace. This is a separate OAuth flow from the full archive connectors. It requests Gmail read access and read-only Calendar event access. It never requests send permissions. The feature is off until configured. No local CLI or sandbox participates.

[Google Gmail push](https://developers.google.com/workspace/gmail/api/guides/push) uses authenticated Cloud Pub/Sub delivery. [Calendar events.watch](https://developers.google.com/workspace/calendar/api/v3/reference/events/watch) delivers directly over HTTPS. Both target `/api/google/push`. Google reports a change. The notification itself has insufficient information to produce a briefing.

The receiver checks Pub/Sub signature, issuer, audience, expiry, verified service account and subscription, or Calendar channel ID, secret and resource ID. It sends Inngest a generation ID and a stable delivery ID. It returns 503 on enqueue failure for a known binding. Unknown bindings and initial Calendar sync messages receive 204. No Google token, message text or email address goes into the event.

Within a warm application instance, simultaneous copies of the same delivery share the binding lookup and queue acknowledgement. The instance remembers up to 512 accepted fingerprints for two minutes, with no background timers. Pending requests are bounded separately at 512 keys. Additional distinct requests use the ordinary delivery path. A fingerprint includes the delivery and binding, including the hashed Calendar secret. Gmail authentication runs before the cache check. A failed delivery returns 503 to all waiters and remains retryable. Unknown bindings are never cached. Calendar initialization messages cause no database work. The stable Inngest ID remains necessary across instances, cold starts and evictions. Distinct changes still enter the queue.

Inngest groups notifications for 30 seconds with a two-minute maximum wait and serializes work per connection. Each refresh reads up to ten primary unread threads from the past week and up to six events in the next 24 hours. The window intentionally omits older mail, other inbox categories and additional meetings. It replaces the snapshot instead of importing an archive. A SHA-256 digest avoids repeat AI calls on unchanged results. Empty results need no model. When sources change, the server sends bounded snippets, meeting titles and times to Gemini via AI Gateway, with no tools. It only accepts links from the original Google response.

Output is limited to four suggestions and 550 tokens. Each workspace has 12 attempts per UTC day, including unsuccessful generations. The monthly quota is checked before each attempt. Successful usage is recorded under enrich. Monthly price estimates use the repository price table and can lag provider billing. Configure a provider-side spend limit as an independent safeguard.

Connecting sends a watch registration event. Inngest sleeps until the earlier of 23 hours and 80% of the shorter watch lifetime, then sends a single renewal for that generation. Registration requests a snapshot to catch missed pushes. There is no global sweep. If registration exhausts retries, inspect the failed Inngest run and replay it or reconnect. A meeting crossing the 24-hour boundary alone does not produce a Google notification. Disconnect deletes the connection, tokens and briefing, attempts to stop both watches, and makes previous generation IDs unusable. Google account access can also be revoked in Google Account settings. The daily usage counter survives disconnect. Disable new connections only after disconnecting pilot accounts if immediate token removal is required.

## Recover a stale briefing

**Refresh briefing** sends a same-origin authenticated POST to `/api/google/refresh`. The server resolves the workspace from the session. A connection can request a snapshot once every five minutes across all tabs. The endpoint returns 202 after enqueue, 429 if no eligible connection can claim the request, 403 for unauthorized requests or 503 when delivery fails. A failed enqueue releases its own cooldown. Google pushes continue during the cooldown.

The worker applies the same debounce, digest check and spending limits to all requests. **Last confirmed refresh** records a saved change, a successful manual check or recovery from an error. An unchanged automatic refresh still reads Gmail and Calendar, but skips the briefing write and notification. The timestamp can stay the same while delivery is healthy. The worker checks workspace ownership and enabled status before reading Google and when saving a result. Errors and budget limits preserve the previous success time and suggestions. During upgrade, only previously ready rows receive a confirmed time. A manual refresh does not recreate expired Google watches. If fresh data appears only after manual requests, inspect registration and reconnect if needed.

## Pilot setup

1. Use a dedicated staging project with Gmail API, Calendar API and Pub/Sub enabled. Register an OAuth web app with the exact callback `https://HOST/api/oauth/callback` and add a consenting test user. Use a verified HTTPS domain for Calendar notifications.
2. Create a Pub/Sub topic in the OAuth project. Grant `gmail-api-push@system.gserviceaccount.com` publisher on that topic only. Configure a [wrapped authenticated push subscription](https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions) using a dedicated service account. Set endpoint and OIDC audience to exactly `https://HOST/api/google/push`. Follow Google's service-agent token signing and service account permissions instructions.
3. Configure these server variables through the deployment secret manager. Keep the existing WorkOS and database settings. Use a stable encryption key across instances.

| Variable | Value |
| --- | --- |
| GOOGLE_BRIEFING_ENABLED | true |
| OAUTH_REDIRECT_BASE_URL | https://HOST with no path |
| OAUTH_GOOGLE_CLIENT_ID, OAUTH_GOOGLE_CLIENT_SECRET | Google web application credentials |
| GOOGLE_GMAIL_TOPIC | projects/PROJECT/topics/TOPIC |
| GOOGLE_PUSH_SUBSCRIPTION | projects/PROJECT/subscriptions/SUBSCRIPTION |
| GOOGLE_PUSH_SERVICE_ACCOUNT | Service account email used to sign the push |
| WORKGRAPH_SECRET_KEY | 32 random bytes encoded as hex or base64 |
| AI_GATEWAY_API_KEY | Operator's Vercel AI Gateway key |
| INNGEST_EVENT_KEY, INNGEST_SIGNING_KEY | Matching production Inngest credentials |

4. Deploy and sync Inngest at `/api/inngest`. Confirm google-briefing-refresh and google-briefing-maintenance are registered. Open Dashboard, connect both scopes, wait for the first refresh and reload. Check a test email, a changed event, unchanged duplicate delivery, and disconnect. Verify another owner cannot see the briefing. In a browser with several Google accounts, open Gmail in the connected account.
5. Run `npm run test:hosted` locally. The tests use generated keys, simulated APIs and isolated in-memory databases. They do not verify cloud configuration. Compare Vercel CPU, provisioned memory duration, invocations, queue delay, model spend and Google request counts per connected workspace over matching windows before and after rollout.

## Compatibility and launch gates

- Chat, one-shot prompts and Gmail enrichment use the provider API. Old local AI preferences are ignored. The self-hosted repository analysis features (Almanac generation and backlog scans) still require a legacy agent. They are off by default. Set NEXT_PUBLIC_LEGACY_REPO_AGENT=true at build time only for installations retaining them. Existing agent clients will otherwise receive auth failures and stop. Drain outstanding local jobs before upgrading.
- The legacy Gmail backfill operates on historical records with no tenant ID. It is disabled unless WORKGRAPH_LEGACY_MAIL_WORKSPACE explicitly identifies a dedicated single-owner installation. Leave it unset in shared deployments. The new briefing never writes to this archive. General archive queries and chat tools using shared work_items still require tenant isolation before a shared paid launch.
- Existing unowned workspaces require explicit ownership assignment. Early installations with a required agent_jobs.agent_id column need a data-preserving migration before startup. Back up and test upgrades on a copy first.
- For a public application, [Google's Gmail scope policy](https://developers.google.com/workspace/gmail/api/auth/scopes) treats gmail.readonly as restricted. Plan for OAuth verification and the applicable security assessment for server processing and transmission. Review the provider's retention, training, data handling and subprocessor terms against Google's Limited Use requirements before any customer pilot.
- Drive and Meet push are future integrations. They are not registered by this pilot.
