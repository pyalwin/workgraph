import { NextRequest, NextResponse } from 'next/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { hostedTools } from '@/lib/ai/chat-tools';
import { getUserWorkspaceId } from '@/lib/active-workspace';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ENABLED =
  process.env.MCP_SERVER_ENABLED === '1' ||
  (process.env.NODE_ENV !== 'production' && process.env.MCP_SERVER_ENABLED !== '0');

function buildServer(workspaceId: string): McpServer {
  const server = new McpServer({ name: 'workgraph', version: '0.1.0' });
  const chatTools = hostedTools(workspaceId);

  for (const [name, tool] of Object.entries(chatTools)) {
    // The AI SDK's zod and MCP SDK's zod have separate type roots in
    // node_modules — at runtime the shapes are structurally compatible, so
    // we cast through any. (This is the canonical pattern for cross-SDK
    // schema reuse.)
    const shape = (tool.inputSchema as unknown as { shape: Record<string, unknown> }).shape;
    server.registerTool(
      name,
      {
        description: tool.description,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        inputSchema: shape as any,
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (args: any) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await (tool.execute as any)(args, {
          toolCallId: `mcp-${Date.now()}`,
          messages: [],
        });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        };
      },
    );
  }
  return server;
}

async function handle(req: NextRequest): Promise<Response> {
  if (!ENABLED) {
    return NextResponse.json(
      { error: 'MCP server disabled. Set MCP_SERVER_ENABLED=1 to enable.' },
      { status: 404 },
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless mode
    enableJsonResponse: true,
  });
  const workspaceId = await getUserWorkspaceId();
  if (!workspaceId) return NextResponse.json({error:'Workspace required'}, {status:403});
  const server = buildServer(workspaceId);
  await server.connect(transport);
  return transport.handleRequest(req);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
