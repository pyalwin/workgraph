// Self-hosted repository analysis only. Hosted AI never invokes a CLI.
export const legacyAgentEnabled = process.env.NEXT_PUBLIC_LEGACY_REPO_AGENT === 'true';
