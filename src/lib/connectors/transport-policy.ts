import { getProvider } from '../oauth/providers';
import { getPreset } from './presets';

// Local transports are for a trusted, self-managed installation. Vercel
// must never start a command supplied by a workspace, even from older rows.
export function localConnectorsAllowed(): boolean {
  return !process.env.VERCEL && process.env.WORKGRAPH_LOCAL_CONNECTORS === 'true';
}

export function connectorTransportAllowed(source: string, transport: string, url?: string, oauth = false) {
  if (transport === 'stdio') return localConnectorsAllowed();
  if (transport !== 'http' || !url || typeof url !== 'string') return false;
  const providerUrl = getProvider(source)?.mcpServerUrl;
  // A provider token can only be sent to its own registered destination.
  if (oauth) return url === providerUrl;
  return localConnectorsAllowed() || url === providerUrl || url === getPreset(source)?.http?.url;
}
