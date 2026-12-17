# Workgraph

## Rule 101

Everything must be event driven. Identify a concrete user action, authenticated provider notification, state transition or resource deadline for every workflow. An idle workspace must never trigger recurring checks, model calls or open serverless functions.

- Do not introduce cron scans, polling loops, interval refreshes or always-on paired agents. Use provider push, durable events and client subscriptions.
- Scope each event to its owner. Coalesce bursts and skip unchanged input. Make duplicate deliveries safe.
- Only schedule one-shot work tied to a specific event. Bound retries and batch continuations. Validate the current resource generation before acting on a deadline.
- Add tests for idle behavior, replay and tenant boundaries. Run `npm run test:hosted` and `npm run build -- --webpack` before release. Update `docs/rule-101.md` when triggers change.
