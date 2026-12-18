import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createService, type McpService } from '@atrium/mcp-core';
import { createFakeClient } from '@atrium/mcp-core/fake-client';
import { FakeMcpIdempotencyStore } from './idempotency';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { RefusalAuditLimiter } from './audit-tools';
import { MCP_RESOURCE_METADATA_URL, createMcpApp } from './app';
import { MinuteLimiter, usageDay, type UsageVerdict, type WriteBudgetStore } from './limits';
import { authorizeRequest } from './oauth/consent';
import { MCP_AI_RESOURCE_URL, MCP_RESOURCE_URL } from './oauth/constants';
import { FakeMcpStore } from './oauth/fake-store';
import {
  READ_ONLY_MESSAGE,
  UNEXPECTED_MESSAGE,
  WRITES_PAUSED_MESSAGE,
  buildServerFor,
  dailyLimitMessage,
  stripControlChars,
  type ServerDeps,
} from './server';

const UID = 'u1';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const META_REDIRECT = 'https://agent.meta.ai/api/hatch/oauth/callback';
const ORIGIN = 'https://atrium-workboards.web.app';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

/** A usage store in memory that applies the same caps as the Firestore one. */
class FakeUsage implements WriteBudgetStore {
  calls = 0;
  writes = 0;
  constructor(
    private caps = { calls: 2000, writes: 500 },
    readonly seen: { day: string; write: boolean }[] = [],
  ) {}
  async consume(_uid: string, day: string, write: boolean): Promise<UsageVerdict> {
    this.seen.push({ day, write });
    if (this.calls >= this.caps.calls) return 'calls';
    if (write && this.writes >= this.caps.writes) return 'writes';
    this.calls += 1;
    if (write) this.writes += 1;
    return 'ok';
  }
  async begin(_uid: string, day: string, write: boolean): Promise<UsageVerdict> {
    this.seen.push({ day, write });
    if (this.calls >= this.caps.calls) return 'calls';
    if (write && this.writes >= this.caps.writes) return 'writes';
    this.calls += 1;
    if (write) this.writes += 1;
    return 'ok';
  }
  async refundWrite(): Promise<void> {
    if (this.writes > 0) this.writes -= 1;
    this.refunded += 1;
  }
  refunded = 0;
}

interface Options {
  enabled?: boolean;
  /** Put a body parser in front, the way the Functions framework does. */
  preParse?: boolean;
  service?: Partial<McpService>;
  limiterMax?: number;
  refusalAudit?: RefusalAuditLimiter;
  usage?: WriteBudgetStore;
  writesEnabled?: () => Promise<boolean>;
}

async function start(options: Options = {}) {
  const store = new FakeMcpStore();
  store.accounts.set(UID, 'approved');
  const clock = { now: Date.now() };
  const state: { enabled: boolean; service?: McpService } = { enabled: options.enabled ?? true };
  const usage = options.usage ?? new FakeUsage();
  const service = {
    listWorkspaces: async () => ({
      workspaces: [{ id: 'w1', name: 'Home', role: 'owner', archived: false }],
    }),
    getBoard: async () => ({ name: 'Tab\tBoard\u0007\u001b[31mX' }),
    createBoard: async () => ({ id: 'b-new' }),
    ...options.service,
  } as unknown as McpService;
  const serverDeps: ServerDeps = {
    createService: () => state.service ?? service,
    usage,
    limiter: new MinuteLimiter(options.limiterMax ?? 60, () => clock.now),
    audit: store,
    now: () => clock.now,
    ...(options.refusalAudit ? { refusalAudit: options.refusalAudit } : {}),
    ...(options.writesEnabled ? { writesEnabled: options.writesEnabled } : {}),
  };
  const mcp = createMcpApp({ store, server: serverDeps, isEnabled: async () => state.enabled });
  const outer = express();
  if (options.preParse) outer.use(express.urlencoded({ extended: false }), express.json());
  outer.use(mcp);
  const server = createServer(outer);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const setService = (next: McpService) => {
    state.service = next;
  };
  return { store, clock, state, usage, base, app: mcp, setService };
}

type Harness = Awaited<ReturnType<typeof start>>;

/** Registers, authorizes (checking the 302), consents and exchanges, all over HTTP. */
async function connect(
  h: Harness,
  scopes: string[] = ['atrium:read', 'atrium:write'],
  authMethod = 'none',
  resource = MCP_RESOURCE_URL,
  redirect = REDIRECT,
) {
  const reg = await fetch(`${h.base}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: 'atrium:read atrium:write',
      client_name: 'Claude',
      token_endpoint_auth_method: authMethod,
    }),
  });
  expect(reg.status).toBe(201);
  const client = (await reg.json()) as { client_id: string };

  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorize = new URL(`${h.base}/authorize`);
  for (const [key, value] of Object.entries({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st',
    resource,
    scope: 'atrium:read atrium:write',
  })) {
    authorize.searchParams.set(key, value);
  }
  const auth = await fetch(authorize, { redirect: 'manual' });
  expect(auth.status).toBe(302);
  const location = new URL(auth.headers.get('location')!);
  expect(`${location.origin}${location.pathname}`).toBe(`${ORIGIN}/connect`);
  const requestId = location.searchParams.get('request')!;

  const { redirectUrl } = await authorizeRequest(h.store, h.clock.now, UID, {
    requestId,
    decision: 'allow',
    scopes: scopes as ('atrium:read' | 'atrium:write')[],
  });
  const code = new URL(redirectUrl).searchParams.get('code')!;

  const token = await fetch(`${h.base}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: client.client_id,
      redirect_uri: redirect,
      resource,
    }),
  });
  const body = (await token.json()) as {
    access_token: string;
    refresh_token: string;
    scope: string;
    token_type: string;
  };
  return { status: token.status, body, clientId: client.client_id, redirectUrl };
}

let nextId = 1;
async function rpc(h: Harness, token: string | null, method: string, params?: unknown) {
  const res = await fetch(`${h.base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
  return res;
}

async function callTool(h: Harness, token: string, name: string, args: unknown = {}) {
  const res = await rpc(h, token, 'tools/call', { name, arguments: args });
  expect(res.status).toBe(200);
  const json = (await res.json()) as {
    result: { isError?: boolean; content: { type: string; text: string }[] };
  };
  return json.result;
}

describe('kill switch', () => {
  const routes: [string, string][] = [
    ['GET', '/.well-known/oauth-authorization-server'],
    ['GET', '/.well-known/oauth-protected-resource/mcp'],
    ['GET', '/authorize'],
    ['POST', '/token'],
    ['POST', '/register'],
    ['POST', '/revoke'],
    ['POST', '/mcp'],
    ['GET', '/mcp'],
    ['DELETE', '/mcp'],
    ['GET', '/anything-else'],
  ];

  it('answers 503 connector_disabled with no-store on every route and touches nothing', async () => {
    const h = await start({ enabled: false });
    for (const [method, path] of routes) {
      const res = await fetch(`${h.base}${path}`, { method });
      expect(res.status, `${method} ${path}`).toBe(503);
      expect(res.headers.get('cache-control'), `${method} ${path}`).toBe('no-store');
      expect(await res.json()).toEqual({ error: 'connector_disabled' });
    }
    expect(h.store.clients.size + h.store.requests.size + h.store.tokens.size).toBe(0);
  });

  it('is read on every request, so flipping it takes effect without a restart', async () => {
    const h = await start({ enabled: false });
    expect((await fetch(`${h.base}/mcp`, { method: 'POST' })).status).toBe(503);
    h.state.enabled = true;
    expect((await fetch(`${h.base}/mcp`, { method: 'POST' })).status).toBe(401);
  });
});

describe('dynamic client registration', () => {
  const register = (h: Harness, body: object) =>
    fetch(`${h.base}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it.each(['client_secret_post', 'client_secret_basic', 'none'])(
    'accepts %s but registers a public client without a secret',
    async (method) => {
      const h = await start();
      const res = await register(h, {
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: method,
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.token_endpoint_auth_method).toBe('none');
      expect(body).not.toHaveProperty('client_secret');
      expect(body).not.toHaveProperty('client_secret_expires_at');
    },
  );

  it('registers the Meta client exactly as it sends it', async () => {
    const h = await start();
    const res = await register(h, {
      redirect_uris: [META_REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'atrium:read atrium:write',
      client_name: 'Meta',
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { client_id: string; redirect_uris: string[] };
    expect(body.client_id).toBeTruthy();
    expect(body.redirect_uris).toEqual([META_REDIRECT]);
  });

  it('still refuses a redirect URI outside the allow-list', async () => {
    const h = await start();
    const res = await register(h, {
      redirect_uris: ['https://evil.example.com/cb'],
      token_endpoint_auth_method: 'client_secret_post',
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_client_metadata');
  });

  it('exchanges a code for a client that asked for client_secret_post, with no secret', async () => {
    const h = await start();
    const { status, body } = await connect(h, undefined, 'client_secret_post');
    expect(status).toBe(200);
    expect(body.access_token).toBeTruthy();
  });
});

describe('metadata documents', () => {
  it('serves the exact authorization-server metadata', async () => {
    const h = await start();
    const res = await fetch(`${h.base}/.well-known/oauth-authorization-server`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      // The SDK serializes the issuer URL, so it carries the trailing slash (the PRM lists it the same).
      issuer: `${ORIGIN}/`,
      authorization_endpoint: `${ORIGIN}/authorize`,
      token_endpoint: `${ORIGIN}/token`,
      registration_endpoint: `${ORIGIN}/register`,
      scopes_supported: ['atrium:read', 'atrium:write'],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      // Every client is public (registration forces none), so only none is advertised.
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      revocation_endpoint: `${ORIGIN}/revoke`,
      revocation_endpoint_auth_methods_supported: ['none'],
    });
  });

  it('serves the exact protected-resource metadata', async () => {
    const h = await start();
    const res = await fetch(`${h.base}/.well-known/oauth-protected-resource/mcp`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      resource: MCP_RESOURCE_URL,
      authorization_servers: [`${ORIGIN}/`],
      scopes_supported: ['atrium:read', 'atrium:write'],
      resource_name: 'Atrium',
    });
  });
});

describe('POST /mcp authentication', () => {
  it('answers 401 with a resource_metadata challenge when there is no token', async () => {
    const h = await start();
    const res = await rpc(h, null, 'tools/list');
    expect(res.status).toBe(401);
    const header = res.headers.get('www-authenticate')!;
    expect(header).toMatch(/^Bearer /);
    expect(header).toContain(`resource_metadata="${MCP_RESOURCE_METADATA_URL}"`);
    expect(MCP_RESOURCE_METADATA_URL).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    expect(header).toBe(
      `Bearer error="invalid_token", error_description="Missing Authorization header", scope="atrium:read atrium:write", resource_metadata="${MCP_RESOURCE_METADATA_URL}"`,
    );
    expect(header).toContain('error="invalid_token"');
  });

  it('answers 401 for a token that does not exist', async () => {
    const h = await start();
    const res = await rpc(h, 'atr_not-a-token', 'tools/list');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata=');
  });

  it('verifies a real token and lists every tool', async () => {
    const h = await start();
    const { status, body } = await connect(h);
    expect(status).toBe(200);
    expect(body.token_type.toLowerCase()).toBe('bearer');
    const res = await rpc(h, body.access_token, 'tools/list');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { tools: { name: string }[] } };
    const names = json.result.tools.map((tool) => tool.name);
    const { defineTools } = await import('@atrium/mcp-core');
    expect(names).toHaveLength(defineTools({} as McpService).length);
    expect(names).toContain('atrium_list_workspaces');
  });

  it('rejects a pending or blocked account with 401 invalid_token', async () => {
    const h = await start();
    const { body } = await connect(h);
    for (const status of ['pending', 'blocked'] as const) {
      h.store.accounts.set(UID, status);
      h.clock.now += 61 * 1000; // past the 60 s account cache
      const res = await rpc(h, body.access_token, 'tools/list');
      expect(res.status, status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
    }
  });

  it('rejects an expired token', async () => {
    const h = await start();
    const { body } = await connect(h);
    h.clock.now += 2 * 60 * 60 * 1000;
    expect((await rpc(h, body.access_token, 'tools/list')).status).toBe(401);
  });
});

describe('trust proxy', () => {
  it('is a hop count, never true (a spoofable X-Forwarded-For would bypass the IP rate limits)', async () => {
    const h = await start();
    expect(h.app.get('trust proxy')).toBe(2);
  });
});

describe('other methods and routes', () => {
  it('answers 405 with Allow: POST on GET and DELETE /mcp', async () => {
    const h = await start();
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const res = await fetch(`${h.base}/mcp`, { method });
      expect(res.status, method).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
    }
  });

  it('answers 404 JSON on unknown routes', async () => {
    const h = await start();
    const res = await fetch(`${h.base}/nope`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('sends no CORS headers', async () => {
    const h = await start();
    const res = await fetch(`${h.base}/mcp`, {
      method: 'POST',
      headers: { origin: 'https://x.test' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('/token under a body parser', () => {
  it.each([
    ['its own urlencoded parser', false],
    ['a body parser in front (as the Functions framework does)', true],
  ])('exchanges a code sent form-urlencoded with %s', async (_label, preParse) => {
    const h = await start({ preParse });
    const { status, body } = await connect(h);
    expect(status).toBe(200);
    expect(body.access_token).toMatch(/^atr_/);
    expect(body.refresh_token).toMatch(/^atr_/);
    expect(body.scope).toBe('atrium:read atrium:write');

    const refreshed = await fetch(`${h.base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: body.refresh_token,
        client_id: [...h.store.clients.keys()][0]!,
      }),
    });
    expect(refreshed.status).toBe(200);
    expect(((await refreshed.json()) as { access_token: string }).access_token).not.toBe(
      body.access_token,
    );
  });
});

describe('tools', () => {
  it('runs a read tool and audits the call without any token', async () => {
    const h = await start();
    const { body, clientId } = await connect(h);
    const result = await callTool(h, body.access_token, 'atrium_list_workspaces');
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      workspaces: [{ id: 'w1', name: 'Home', role: 'owner', archived: false }],
    });
    const calls = h.store.audit.filter((entry) => entry.kind === 'tool_call');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      tool: 'atrium_list_workspaces',
      uid: UID,
      clientId,
      ok: true,
    });
    expect(calls[0]!.ms).toBeGreaterThanOrEqual(0);
    expect(calls[0]!.grantId).toBeTruthy();
    expect(JSON.stringify(h.store.audit)).not.toContain(body.access_token);
    expect(JSON.stringify(h.store.audit)).not.toContain(body.refresh_token);
  });

  it('records the boardId of a call and strips control characters from the result', async () => {
    const h = await start();
    const { body } = await connect(h);
    const result = await callTool(h, body.access_token, 'atrium_get_board', { boardId: 'board1' });
    expect(JSON.parse(result.content[0]!.text)).toEqual({ name: 'Tab\tBoard[31mX' });
    expect(h.store.audit.find((entry) => entry.tool === 'atrium_get_board')).toMatchObject({
      boardId: 'board1',
      ok: true,
    });
  });

  it('records the first id of a call as the audit target, whatever the tool', async () => {
    const h = await start();
    const { body } = await connect(h);
    await callTool(h, body.access_token, 'atrium_get_board', { boardId: 'board1' });
    expect(h.store.audit.at(-1)).toMatchObject({
      boardId: 'board1',
      targetKind: 'board',
      targetId: 'board1',
    });
  });

  it('refuses a write tool on a read-only connection, and still lets reads through', async () => {
    const h = await start();
    const { body } = await connect(h, ['atrium:read']);
    expect(body.scope).toBe('atrium:read');
    const denied = await callTool(h, body.access_token, 'atrium_create_board', { name: 'X' });
    expect(denied.isError).toBe(true);
    expect(denied.content[0]!.text).toBe(READ_ONLY_MESSAGE);
    expect(h.store.audit.at(-1)).toMatchObject({
      tool: 'atrium_create_board',
      ok: false,
      error: 'read_only',
    });
    const allowed = await callTool(h, body.access_token, 'atrium_list_workspaces');
    expect(allowed.isError).toBeUndefined();
  });

  it('lets a write tool run with atrium:write', async () => {
    const h = await start();
    const { body } = await connect(h);
    const ok = await callTool(h, body.access_token, 'atrium_create_board', { name: 'X' });
    expect(ok.isError).toBeUndefined();
    expect(JSON.parse(ok.content[0]!.text)).toEqual({ id: 'b-new' });
  });

  it('returns a McpUserError as a plain tool error', async () => {
    const { McpUserError } = await import('@atrium/mcp-core');
    const h = await start({
      service: {
        getBoard: async () => {
          throw new McpUserError('Board not found.');
        },
      },
    });
    const { body } = await connect(h);
    const result = await callTool(h, body.access_token, 'atrium_get_board', { boardId: 'b1' });
    expect(result).toMatchObject({ isError: true, content: [{ text: 'Board not found.' }] });
    expect(h.store.audit.at(-1)).toMatchObject({ ok: false, error: 'user_error' });
  });

  it('returns a picture as an image block and keeps its bytes out of the text and the audit', async () => {
    const { IMAGE_CONTENT } = await import('@atrium/mcp-core');
    const data = Buffer.from('fake-png-bytes-for-the-test').toString('base64');
    const h = await start({
      service: {
        getImage: async () => {
          const result = { itemId: 'i1', inline: true, url: 'https://storage.example.com/x' };
          Object.defineProperty(result, IMAGE_CONTENT, {
            value: { type: 'image', data, mimeType: 'image/png' },
            enumerable: false,
          });
          return result;
        },
      } as unknown as Partial<McpService>,
    });
    const { body } = await connect(h);
    const result = (await callTool(h, body.access_token, 'atrium_get_image', {
      boardId: 'b1',
      itemId: 'i1',
      imageId: 'img1',
    })) as unknown as { content: Array<Record<string, string>> };
    expect(result.content).toHaveLength(2);
    expect(result.content[0]!.type).toBe('text');
    expect(result.content[0]!.text).not.toContain(data);
    expect(JSON.parse(result.content[0]!.text!)).toMatchObject({ itemId: 'i1', inline: true });
    expect(result.content[1]).toEqual({ type: 'image', data, mimeType: 'image/png' });
    expect(JSON.stringify(h.store.audit)).not.toContain(data);
    expect(h.store.audit.at(-1)).toMatchObject({ ok: true, tool: 'atrium_get_image' });
  });

  it('returns only text when a picture result has no image block (the link only)', async () => {
    const h = await start({
      service: {
        getImage: async () => ({
          itemId: 'i1',
          inline: false,
          url: 'https://storage.example.com/x',
        }),
      } as unknown as Partial<McpService>,
    });
    const { body } = await connect(h);
    const result = await callTool(h, body.access_token, 'atrium_get_image', {
      boardId: 'b1',
      itemId: 'i1',
      imageId: 'img1',
    });
    expect(result.content.map((c) => c.type)).toEqual(['text']);
  });

  it('hides an unexpected error behind a generic message', async () => {
    const h = await start({
      service: {
        getBoard: async () => {
          throw new Error('secret internal detail');
        },
      },
    });
    const { body } = await connect(h);
    const result = await callTool(h, body.access_token, 'atrium_get_board', { boardId: 'b1' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(
      new RegExp(`^${UNEXPECTED_MESSAGE} \\(error [0-9a-f]{8}\\)\\. It is safe to retry a read`),
    );
    expect(result.content[0]!.text).toContain('atrium_find_items');
    expect(result.content[0]!.text).not.toContain('secret internal detail');
    const errorId = /error ([0-9a-f]{8})/.exec(result.content[0]!.text)![1];
    expect(h.store.audit.at(-1)).toMatchObject({ errorId });
    expect(h.store.audit.at(-1)).toMatchObject({ ok: false, error: 'unexpected' });
  });
});

describe('usage limits', () => {
  it('allows 60 calls a minute per user, then recovers after the window', async () => {
    const h2 = await start({ limiterMax: 3 });
    const t = (await connect(h2)).body.access_token;
    for (let i = 0; i < 3; i += 1) {
      expect((await callTool(h2, t, 'atrium_list_workspaces')).isError).toBeUndefined();
    }
    const limited = await callTool(h2, t, 'atrium_list_workspaces');
    expect(limited.isError).toBe(true);
    expect(limited.content[0]!.text).toMatch(
      /^Too many requests \(60 a minute\)\. Wait about \d+ seconds and try again\.$/,
    );
    expect(h2.store.audit.at(-1)).toMatchObject({ ok: false, error: 'rate_limited' });
    h2.clock.now += 61 * 1000;
    expect((await callTool(h2, t, 'atrium_list_workspaces')).isError).toBeUndefined();
  });

  it('stops at the daily call cap with "Daily limit reached"', async () => {
    const usage = new FakeUsage({ calls: 2, writes: 500 });
    const h = await start({ usage });
    const { body } = await connect(h);
    await callTool(h, body.access_token, 'atrium_list_workspaces');
    await callTool(h, body.access_token, 'atrium_list_workspaces');
    const limited = await callTool(h, body.access_token, 'atrium_list_workspaces');
    expect(limited.isError).toBe(true);
    expect(limited.content[0]!.text).toMatch(
      /^Daily limit reached: 2000 calls a day\. The count starts over at 00:00 UTC, in about /,
    );
    expect(h.store.audit.at(-1)).toMatchObject({ ok: false, error: 'daily_limit' });
    expect(usage.seen[0]).toEqual({ day: usageDay(h.clock.now), write: false });
  });

  it('caps writes separately from reads', async () => {
    const usage = new FakeUsage({ calls: 2000, writes: 1 });
    const h = await start({ usage });
    const { body } = await connect(h);
    expect(
      (await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' })).isError,
    ).toBeUndefined();
    const second = await callTool(h, body.access_token, 'atrium_create_board', { name: 'B' });
    expect(second.content[0]!.text).toMatch(
      /^Daily limit reached: 500 writes a day\. Reads still work\./,
    );
    expect(
      (await callTool(h, body.access_token, 'atrium_list_workspaces')).isError,
    ).toBeUndefined();
    expect(usage.seen.filter((entry) => entry.write)).toHaveLength(2);
    expect(usage.writes).toBe(1);
  });

  it('does not count a call the scope check refused', async () => {
    const usage = new FakeUsage();
    const h = await start({ usage });
    const { body } = await connect(h, ['atrium:read']);
    await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
    expect(usage.seen).toHaveLength(0);
  });

  it('does not spend the write budget on a refused write, and spends it on a performed one', async () => {
    const { McpUserError } = await import('@atrium/mcp-core');
    let fail = true;
    const usage = new FakeUsage();
    const h = await start({
      usage,
      service: {
        createBoard: async () => {
          if (fail) throw new McpUserError('Bad name.');
          return { id: 'b-new' };
        },
      },
    });
    const { body } = await connect(h);
    await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
    await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
    expect(usage.writes).toBe(0);
    expect(usage.calls).toBe(2);
    fail = false;
    await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
    expect(usage.writes).toBe(1);
    // A read never spends a write.
    await callTool(h, body.access_token, 'atrium_list_workspaces');
    expect(usage.writes).toBe(1);
  });

  it('lets no more concurrent writes through than the cap allows', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const usage = new FakeUsage({ calls: 2000, writes: 2 });
    const h = await start({
      usage,
      service: {
        createBoard: async () => {
          await gate;
          return { id: 'b-new' };
        },
      },
    });
    const { body } = await connect(h);
    const calls = Array.from({ length: 5 }, () =>
      callTool(h, body.access_token, 'atrium_create_board', { name: 'A' }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    const results = await Promise.all(calls);
    expect(results.filter((r) => r.isError === undefined)).toHaveLength(2);
    expect(results.filter((r) => /^Daily limit reached/.test(r.content[0]!.text))).toHaveLength(3);
    expect(usage.writes).toBe(2);
  });

  it('keeps the write when a mapped error may have written, and refunds a plain refusal', async () => {
    const { McpUserError } = await import('@atrium/mcp-core');
    const usage = new FakeUsage();
    let partial = false;
    const h = await start({
      usage,
      service: {
        createBoard: async () => {
          const error = new McpUserError('Mapped from a callable.');
          if (partial) error.mayHaveWritten = true;
          throw error;
        },
      },
    });
    const { body } = await connect(h);
    await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
    expect(usage.writes).toBe(0);
    partial = true;
    await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
    expect(usage.writes).toBe(1);
  });

  it('shows the hint of a user error to the agent, after the message', async () => {
    const { McpUserError } = await import('@atrium/mcp-core');
    const h = await start({
      service: {
        getBoard: async () => {
          throw new McpUserError(
            'Board "x" was not found.',
            'not_found',
            'Call atrium_list_boards.',
          );
        },
      },
    });
    const { body } = await connect(h);
    const result = await callTool(h, body.access_token, 'atrium_get_board', { boardId: 'x' });
    expect(result.content[0]!.text).toBe('Board "x" was not found. Call atrium_list_boards.');
  });

  it('counts an unexpected failure of a write, because it may have written', async () => {
    const usage = new FakeUsage();
    const h = await start({
      usage,
      service: {
        createBoard: async () => {
          throw new Error('boom');
        },
      },
    });
    const { body } = await connect(h);
    await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
    expect(usage.writes).toBe(1);
  });

  it('a replayed create (same requestId) returns the first result and spends no write', async () => {
    const usage = new FakeUsage();
    const idempotency = new FakeMcpIdempotencyStore();
    const client = createFakeClient({
      'workspaces/w1': { name: 'Home', ownerId: UID, roles: { [UID]: 'owner' }, memberIds: [UID] },
      [`users/${UID}`]: { displayName: 'Avery Quinn' },
    });
    const h = await start({ usage });
    // Swap in a real service over the in-memory Firestore and the API's idempotency store.
    const service = createService({
      client,
      actor: { uid: UID, workspaceFilter: null, source: 'mcp' },
      idempotency,
    });
    h.setService(service as unknown as McpService);
    const { body } = await connect(h);
    const args = { name: 'Plan', workspaceId: 'w1', requestId: 'retry-key-0001' };
    const first = await callTool(h, body.access_token, 'atrium_create_board', args);
    expect(first.isError).toBeUndefined();
    expect(usage.writes).toBe(1);
    const boards = () => [...client.docs.keys()].filter((k) => /^boards\/[^/]+$/.test(k)).length;
    expect(boards()).toBe(1);

    const again = await callTool(h, body.access_token, 'atrium_create_board', args);
    expect(again.isError).toBeUndefined();
    expect(JSON.parse(again.content[0]!.text)).toMatchObject({ replayed: true });
    expect(boards()).toBe(1);
    // The replay is a call, but not a write.
    expect(usage.calls).toBe(2);
    expect(usage.writes).toBe(1);
    expect(idempotency.records.has(`${UID}_mcp:retry-key-0001`)).toBe(true);

    // Same key, other arguments: refused, nothing written, nothing spent.
    const other = await callTool(h, body.access_token, 'atrium_create_board', {
      ...args,
      name: 'Other',
    });
    expect(other.isError).toBe(true);
    expect(other.content[0]!.text).toMatch(/different arguments/);
    expect(boards()).toBe(1);
    expect(usage.writes).toBe(1);
  });

  it('audits a replay as replayed, without the original item ids or count', async () => {
    const idempotency = new FakeMcpIdempotencyStore();
    const client = createFakeClient({
      'workspaces/w1': { name: 'Home', ownerId: UID, roles: { [UID]: 'owner' }, memberIds: [UID] },
      [`users/${UID}`]: { displayName: 'Avery Quinn' },
      'boards/b1': {
        workspaceId: 'w1',
        state: 'active',
        kind: 'private',
        access: { [UID]: 'owner' },
        accessUids: [UID],
        position: 'a0',
        folderId: null,
        name: 'Plan',
        description: '',
        columns: [],
        subitemColumns: [],
        groups: [{ id: 'g1', title: 'Todo', color: '#579bfc', position: 'a0' }],
      },
    });
    const h = await start();
    h.setService(
      createService({
        client,
        actor: { uid: UID, workspaceFilter: null, source: 'mcp' },
        idempotency,
      }) as unknown as McpService,
    );
    const { body } = await connect(h);
    const args = { boardId: 'b1', items: [{ name: 'One' }], requestId: 'audit-key-0001' };
    await callTool(h, body.access_token, 'atrium_create_items', args);
    await callTool(h, body.access_token, 'atrium_create_items', args);
    const calls = h.store.audit.filter(
      (entry) => entry.kind === 'tool_call' && entry.tool === 'atrium_create_items',
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ count: 1, ok: true });
    expect(calls[0]!.itemId).toBeTruthy();
    expect(calls[0]!.replayed).toBeUndefined();
    expect(calls[1]).toMatchObject({ replayed: true, ok: true });
    expect(calls[1]!.itemId).toBeUndefined();
    expect(calls[1]!.count).toBeUndefined();
  });

  it('tells the agent to check first when a create under a requestId failed unexpectedly', async () => {
    const usage = new FakeUsage();
    const h = await start({
      usage,
      service: {
        runIdempotent: async (_tool, _key, _args, fn) => {
          try {
            return await fn();
          } catch (error) {
            (error as { requestIdHeld?: boolean }).requestIdHeld = true;
            throw error;
          }
        },
        createBoard: async () => {
          throw new Error('deadline exceeded');
        },
      },
    });
    const { body } = await connect(h);
    const result = await callTool(h, body.access_token, 'atrium_create_board', {
      name: 'A',
      requestId: 'retry-key-0002',
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('NEW requestId');
    expect(result.content[0]!.text).toContain('atrium_get_board');
    // It may have written, so the reserved write stays.
    expect(usage.writes).toBe(1);
  });

  it('does not spend anything when the connector pauses writes, and reads still work', async () => {
    const usage = new FakeUsage();
    const h = await start({ usage, writesEnabled: async () => false });
    const { body } = await connect(h);
    const paused = await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
    expect(paused.isError).toBe(true);
    expect(paused.content[0]!.text).toBe(WRITES_PAUSED_MESSAGE);
    expect(h.store.audit.at(-1)).toMatchObject({ ok: false, error: 'writes_paused' });
    expect(usage.seen).toHaveLength(0);
    expect(
      (await callTool(h, body.access_token, 'atrium_list_workspaces')).isError,
    ).toBeUndefined();
  });
});

describe('audit entries', () => {
  it('writes one row per minute for repeated read-only refusals, and reports what it left out', async () => {
    const h = await start({ refusalAudit: new RefusalAuditLimiter() });
    const { body } = await connect(h, ['atrium:read']);
    const before = h.store.audit.length;
    for (let i = 0; i < 5; i += 1) {
      const denied = await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
      expect(denied.content[0]!.text).toBe(READ_ONLY_MESSAGE);
    }
    const refusals = () => h.store.audit.slice(before).filter((e) => e.error === 'read_only');
    expect(refusals()).toHaveLength(1);
    h.clock.now += 61_000;
    await callTool(h, body.access_token, 'atrium_create_board', { name: 'A' });
    expect(refusals()).toHaveLength(2);
    expect(refusals()[1]).toMatchObject({ suppressed: 4 });
  });

  it('still audits every other kind of call', async () => {
    const h = await start({ refusalAudit: new RefusalAuditLimiter() });
    const { body } = await connect(h);
    const before = h.store.audit.length;
    for (let i = 0; i < 3; i += 1) await callTool(h, body.access_token, 'atrium_list_workspaces');
    expect(
      h.store.audit.slice(before).filter((e) => e.tool === 'atrium_list_workspaces'),
    ).toHaveLength(3);
  });

  it('records the board id and the item id of an update, and no text of the person', async () => {
    const h = await start({
      service: { updateItem: async () => ({ id: 'item9', updated: ['name'] }) },
    });
    const { body } = await connect(h);
    await callTool(h, body.access_token, 'atrium_update_item', {
      boardId: 'board1',
      itemId: 'item9',
      name: 'Secret title',
    });
    const entry = h.store.audit.at(-1)!;
    expect(entry).toMatchObject({ boardId: 'board1', itemId: 'item9', ok: true });
    expect(JSON.stringify(entry)).not.toContain('Secret title');
  });

  it('records the first created item id and the row count of a create call', async () => {
    const h = await start({
      service: {
        createItems: async () => ({
          created: [
            { id: 'i1', name: 'One', group: 'Todo' },
            { id: 'i2', name: 'Two', group: 'Todo' },
          ],
        }),
      },
    });
    const { body } = await connect(h);
    await callTool(h, body.access_token, 'atrium_create_items', {
      boardId: 'board1',
      items: [{ name: 'One' }, { name: 'Two' }],
    });
    expect(h.store.audit.at(-1)).toMatchObject({ boardId: 'board1', itemId: 'i1', count: 2 });
  });
});

describe('dailyLimitMessage', () => {
  const at = (hour: number, minute: number) => Date.UTC(2026, 10, 30, hour, minute);

  it('rounds the wait to the nearest hour, and uses minutes under two hours', () => {
    expect(dailyLimitMessage('calls', at(18, 36))).toContain('in about 5 hours');
    expect(dailyLimitMessage('calls', at(18, 20))).toContain('in about 6 hours');
    expect(dailyLimitMessage('writes', at(22, 15))).toContain('in about 105 minutes');
    expect(dailyLimitMessage('writes', at(23, 59))).toContain('in about 1 minute.');
  });
});

describe('stripControlChars', () => {
  it('removes C0 controls except tab and newline, deeply', () => {
    expect(
      stripControlChars({ 'a\u0001': ['x\u0000y\tz\nw\r\u001f', 5, null, { k: 'v\u007f' }] }),
    ).toEqual({ a: ['xy\tz\nw', 5, null, { k: 'v\u007f' }] });
  });
});

describe('buildServerFor', () => {
  it('registers every tool of the catalogue', async () => {
    const { defineTools } = await import('@atrium/mcp-core');
    const store = new FakeMcpStore();
    const server = buildServerFor(
      {
        token: 't',
        clientId: 'c',
        scopes: ['atrium:read'],
        extra: { uid: UID, grantId: 'g' },
      },
      {
        createService: () => ({}) as McpService,
        usage: new FakeUsage(),
        limiter: new MinuteLimiter(),
        audit: store,
        now: Date.now,
      },
    );
    const registered = Object.keys(
      (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    );
    expect(registered.sort()).toEqual(
      defineTools({} as McpService)
        .map((tool) => tool.name)
        .sort(),
    );
  });
});

describe('POST /mcp-ai', () => {
  const post = (h: Harness, path: string, token: string | null) =>
    fetch(`${h.base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

  it('challenges with its own metadata document, which names itself', async () => {
    const h = await start();
    const res = await post(h, '/mcp-ai', null);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(
      `${ORIGIN}/.well-known/oauth-protected-resource/mcp-ai`,
    );
    expect(res.headers.get('www-authenticate')).toContain('scope="atrium:read atrium:write"');
    const meta = await fetch(`${h.base}/.well-known/oauth-protected-resource/mcp-ai`);
    expect(await meta.json()).toMatchObject({
      resource: MCP_AI_RESOURCE_URL,
      authorization_servers: [`${ORIGIN}/`],
    });
  });

  it('accepts only tokens issued for it, and its tokens work nowhere else', async () => {
    const h = await start();
    h.store.aiUid = UID;
    const mine = await connect(h);
    const ai = await connect(h, undefined, 'none', MCP_AI_RESOURCE_URL);
    expect(ai.status).toBe(200);
    expect((await post(h, '/mcp-ai', ai.body.access_token)).status).toBe(200);
    expect((await post(h, '/mcp', ai.body.access_token)).status).toBe(401);
    expect((await post(h, '/mcp-ai', mine.body.access_token)).status).toBe(401);
  });

  it('serves a Meta client end to end: authorize, token, refresh, call', async () => {
    const h = await start();
    h.store.aiUid = UID;
    const meta = await connect(h, undefined, 'none', MCP_AI_RESOURCE_URL, META_REDIRECT);
    expect(meta.status).toBe(200);
    expect(meta.body.access_token).toMatch(/^atr_/);
    expect(meta.body.refresh_token).toMatch(/^atr_/);
    const redirected = new URL(meta.redirectUrl);
    expect(`${redirected.origin}${redirected.pathname}`).toBe(META_REDIRECT);
    expect(redirected.searchParams.get('code')).toBeTruthy();
    expect(redirected.searchParams.get('state')).toBe('st');

    const refreshed = await fetch(`${h.base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: meta.body.refresh_token,
        client_id: meta.clientId,
        resource: MCP_AI_RESOURCE_URL,
      }),
    });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string };
    expect(next.access_token).not.toBe(meta.body.access_token);
    expect((await post(h, '/mcp-ai', next.access_token)).status).toBe(200);
  });
});
