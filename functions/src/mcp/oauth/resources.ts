import { MCP_AI_RESOURCE_URL, MCP_RESOURCE_URL } from './constants';
import type { McpStore } from './store';

/**
 * The addresses a token can be bound to, and who may hold one. A token works only on the address it
 * was issued for. `/mcp-ai` is locked to one account and fails closed: with no
 * `system/mcpConfig.aiUid`, nobody can connect to it.
 */

const RESOURCES: readonly string[] = [MCP_RESOURCE_URL, MCP_AI_RESOURCE_URL];

/** The known resource a request or token names (ignoring a fragment or one trailing slash). */
export function knownResource(resource: URL | string): string | null {
  const plain = String(resource).replace(/#.*$/, '').replace(/\/$/, '');
  return RESOURCES.includes(plain) ? plain : null;
}

export async function mayUseResource(
  reader: Pick<McpStore, 'getAiUid'>,
  resource: string,
  uid: string,
): Promise<boolean> {
  if (resource !== MCP_AI_RESOURCE_URL) return true;
  return (await reader.getAiUid()) === uid;
}
