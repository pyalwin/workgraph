import { connectorTransportAllowed, localConnectorsAllowed } from './transport-policy';
import type { MCPServerConfig, MCPClient } from './types';
import { getConnectorConfigBySource, toServerConfig } from './config-store';
import { ensureFreshAccessToken } from '../oauth/refresh';

export type { MCPClient };

// Dynamic imports — @modelcontextprotocol/sdk is listed in serverExternalPackages
// so webpack externalizes it rather than bundling it. Regular import() is
// required here so webpack emits proper runtime resolution code; the old
// `new Function` trick bypassed the bundler entirely, causing "Cannot find
// package" errors in the Vercel Lambda environment.
async function loadSdk() {
  const [core, stdio, sse, http] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/stdio.js'),
    import('@modelcontextprotocol/sdk/client/sse.js').catch(() => null),
    import('@modelcontextprotocol/sdk/client/streamableHttp.js').catch(() => null),
  ]);
  return { Client: core.Client, stdio, sse, http };
}

export async function connectMCP(server: MCPServerConfig): Promise<MCPClient> {
  if (server.transport.kind === 'stdio' && !localConnectorsAllowed()) {
    throw new Error('Local commands are disabled. Use a hosted connector.');
  }
  const sdk = await loadSdk();
  const client = new sdk.Client({ name: 'workgraph-connector', version: '0.1.0' }, { capabilities: {} });

  let transport: any;
  if (server.transport.kind === 'http') {
    const url = new URL(server.transport.url);
    const headers = server.transport.headers ?? {};
    // Heuristic: if URL ends in /sse, prefer SSE transport. Atlassian's MCP
    // and Linear's MCP both expose /sse endpoints that don't accept the
    // Streamable HTTP POST handshake.
    const looksSse = /\/sse\/?$/.test(url.pathname);
    const useSse = server.transport.preferSse || looksSse;

    // Avoid logging authorization data or forwarding credentials on redirects.
    const requestInit: RequestInit = localConnectorsAllowed() ? { headers } : { headers, redirect: 'error' };

    if (useSse && sdk.sse) {
      transport = new sdk.sse.SSEClientTransport(url, { requestInit });
    } else if (sdk.http) {
      transport = new sdk.http.StreamableHTTPClientTransport(url, { requestInit });
    } else if (sdk.sse) {
      transport = new sdk.sse.SSEClientTransport(url, { requestInit });
    } else {
      throw new Error(`No HTTP transport available in @modelcontextprotocol/sdk for server ${server.id}`);
    }
  } else if (server.transport.kind === 'stdio') {
    // Pull leading --env=KEY=VAL args back into the spawned process env, so
    // presets can carry credentials as env without the saved config exposing
    // them to the command line.
    const rawArgs = server.transport.args ?? [];
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...(server.transport.env ?? {}),
    };
    const cmdArgs: string[] = [];
    for (const a of rawArgs) {
      if (a.startsWith('--env=')) {
        const [k, ...rest] = a.slice('--env='.length).split('=');
        if (k) env[k] = rest.join('=');
      } else {
        cmdArgs.push(a);
      }
    }
    // Compat shim: older Atlassian connector rows were saved with JIRA_*
    // env names; the mcp-atlassian package this repo depends on reads
    // ATLASSIAN_*. Mirror the values so both old and new rows work without
    // requiring a destructive DB migration.
    if (env.JIRA_URL && !env.ATLASSIAN_BASE_URL) env.ATLASSIAN_BASE_URL = env.JIRA_URL;
    if (env.JIRA_USERNAME && !env.ATLASSIAN_EMAIL) env.ATLASSIAN_EMAIL = env.JIRA_USERNAME;
    if (env.JIRA_API_TOKEN && !env.ATLASSIAN_API_TOKEN) env.ATLASSIAN_API_TOKEN = env.JIRA_API_TOKEN;
    // And the reverse — newer rows emit ATLASSIAN_* and we want any adapter
    // still reading JIRA_URL to keep working.
    if (env.ATLASSIAN_BASE_URL && !env.JIRA_URL) env.JIRA_URL = env.ATLASSIAN_BASE_URL;
    if (env.ATLASSIAN_EMAIL && !env.JIRA_USERNAME) env.JIRA_USERNAME = env.ATLASSIAN_EMAIL;
    if (env.ATLASSIAN_API_TOKEN && !env.JIRA_API_TOKEN) env.JIRA_API_TOKEN = env.ATLASSIAN_API_TOKEN;
    transport = new sdk.stdio.StdioClientTransport({
      command: server.transport.command,
      args: cmdArgs,
      env,
    });
  }

  await client.connect(transport);

  return {
    async callTool(name, args) {
      const result = await client.callTool({ name, arguments: args });
      // MCP returns { content: [...] } — adapters expect the raw payload.
      // We extract the first text content as JSON when present, else return raw.
      const content = (result as any)?.content;
      if (Array.isArray(content) && content.length > 0) {
        const first = content[0];
        if (first?.type === 'text' && typeof first.text === 'string') {
          try {
            return JSON.parse(first.text);
          } catch {
            return first.text;
          }
        }
        if (first?.type === 'json' && first.json !== undefined) {
          return first.json;
        }
      }
      return result;
    },
    async close() {
      await client.close();
    },
  };
}

export async function resolveServerConfig(
  serverId: string,
  source: string,
  workspaceId: string | null,
  env: NodeJS.ProcessEnv,
): Promise<MCPServerConfig | null> {
  if (!workspaceId) return localConnectorsAllowed() ? buildServerFromEnv(serverId, env) : null;
  const cfg = await getConnectorConfigBySource(workspaceId, source);
  if (!cfg || cfg.status === 'skipped') return null;
  const oauth = cfg.config.options?.oauth === true;
  if (!connectorTransportAllowed(source, cfg.transport, cfg.config.url, oauth)) return null;
  if (!oauth) return toServerConfig(cfg);

  const token = await ensureFreshAccessToken(workspaceId, source);
  if (!token) return null;
  if (cfg.transport === 'http') {
    return {
      id: cfg.serverId,
      label: cfg.serverId,
      transport: {
        kind: 'http',
        url: cfg.config.url!,
        headers: { Authorization: `Bearer ${token.accessToken}` },
      },
    };
  }

  const { getProvider } = await import('../oauth/providers');
  const envVar = getProvider(source)?.stdioEnvVar;
  if (!envVar) return null;
  const tokenEnv: Record<string, string> = { [envVar]: token.accessToken };
  const teamId = token.metadata?.slack_team_id;
  if (source === 'slack' && teamId) tokenEnv.SLACK_TEAM_ID = String(teamId);
  return {
    id: cfg.serverId,
    label: cfg.serverId,
    transport: {
      kind: 'stdio',
      command: cfg.config.command ?? '',
      args: cfg.config.args ?? [],
      env: tokenEnv,
    },
  };
}

export function buildServerFromEnv(serverId: string, env: NodeJS.ProcessEnv): MCPServerConfig | null {
  const prefix = `MCP_${serverId.toUpperCase()}_`;
  const url = env[`${prefix}URL`];
  const command = env[`${prefix}COMMAND`];
  const token = env[`${prefix}TOKEN`];
  const label = env[`${prefix}LABEL`] || serverId;

  if (command) {
    return {
      id: serverId,
      label,
      transport: {
        kind: 'stdio',
        command,
        args: env[`${prefix}ARGS`]?.split(' ').filter(Boolean) ?? [],
      },
    };
  }
  if (url) {
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return {
      id: serverId,
      label,
      transport: { kind: 'http', url, headers },
    };
  }
  return null;
}
