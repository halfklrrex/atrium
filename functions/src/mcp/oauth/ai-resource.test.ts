import { describe, expect, it } from 'vitest';
import { authorizeRequest } from './consent';
import { MCP_AI_RESOURCE_URL, MCP_RESOURCE_URL } from './constants';
import { CLAUDE_REDIRECT, UID, harness, rejection, type Harness } from './test-helpers';

const AI = 'ai-user';
const ai = () => new URL(MCP_AI_RESOURCE_URL);
const personal = () => new URL(MCP_RESOURCE_URL);

function setup(aiUid: string | null = AI) {
  const h = harness();
  h.store.accounts.set(AI, 'approved');
  h.store.aiUid = aiUid;
  return h;
}

async function approvedAiCode(h: Harness) {
  const client = await h.register();
  const { requestId } = await h.startAuth(client, { resource: ai() });
  const code = await h.consent(requestId, undefined, AI);
  return { client, requestId, code };
}

async function connectAi(h: Harness) {
  const { client, code } = await approvedAiCode(h);
  const tokens = await h.provider.exchangeAuthorizationCode(
    client,
    code,
    undefined,
    CLAUDE_REDIRECT,
    ai(),
  );
  return { client, tokens };
}

describe('the AI address (/mcp-ai)', () => {
  it('issues the AI account a token bound to /mcp-ai, and keeps it there on refresh', async () => {
    const h = setup();
    const { client, tokens } = await connectAi(h);
    const info = await h.provider.verifyAccessToken(tokens.access_token);
    expect(info.resource?.href).toBe(MCP_AI_RESOURCE_URL);

    const next = await h.provider.exchangeRefreshToken(client, tokens.refresh_token!);
    const after = await h.provider.verifyAccessToken(next.access_token);
    expect(after.resource?.href).toBe(MCP_AI_RESOURCE_URL);
  });

  it('refuses consent from any other account', async () => {
    const h = setup();
    const client = await h.register();
    const { requestId } = await h.startAuth(client, { resource: ai() });
    const error = await rejection(h.consent(requestId, undefined, UID));
    expect(error.message).toContain('only connects the AI account');
    expect(h.store.requests.get(requestId)!.status).toBe('pending');
  });

  it('refuses everyone while no AI account is configured', async () => {
    const h = setup(null);
    const client = await h.register();
    const { requestId } = await h.startAuth(client, { resource: ai() });
    await rejection(authorizeRequest(h.store, h.clock.now, AI, { requestId, decision: 'allow' }));
  });

  it('still lets another account deny the request', async () => {
    const h = setup();
    const client = await h.register();
    const { requestId } = await h.startAuth(client, { resource: ai() });
    await authorizeRequest(h.store, h.clock.now, UID, { requestId, decision: 'deny' });
    expect(h.store.requests.get(requestId)!.status).toBe('denied');
  });

  it('does not lock the personal address', async () => {
    const h = setup();
    const { tokens } = await h.connect();
    const info = await h.provider.verifyAccessToken(tokens.access_token);
    expect(info.resource?.href).toBe(MCP_RESOURCE_URL);
  });

  it('rechecks the lock at the code exchange', async () => {
    const h = setup();
    const { client, code } = await approvedAiCode(h);
    h.store.aiUid = 'someone-else';
    await rejection(h.provider.exchangeAuthorizationCode(client, code));
    expect(h.store.tokens.size).toBe(0);
  });

  it('cuts off access and refresh when the AI account is changed or cleared', async () => {
    const h = setup();
    const { client, tokens } = await connectAi(h);
    h.store.aiUid = null;
    await rejection(h.provider.verifyAccessToken(tokens.access_token));
    await rejection(h.provider.exchangeRefreshToken(client, tokens.refresh_token!));
  });

  it('refuses a /token call that names the other address', async () => {
    const h = setup();
    const { client, code } = await approvedAiCode(h);
    await rejection(
      h.provider.exchangeAuthorizationCode(client, code, undefined, CLAUDE_REDIRECT, personal()),
    );
    const tokens = await h.provider.exchangeAuthorizationCode(client, code);
    await rejection(
      h.provider.exchangeRefreshToken(client, tokens.refresh_token!, undefined, personal()),
    );
  });

  it('never turns a request without a resource into an AI token', async () => {
    const h = setup();
    const client = await h.register();
    const { requestId } = await h.startAuth(client, { resource: undefined });
    expect(h.store.requests.get(requestId)!.resource).toBe(MCP_RESOURCE_URL);
  });
});
