import { MCP_SCOPES } from '@atrium/shared';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { metadataHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/metadata.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import { logger } from 'firebase-functions/v2';
import { ATRIUM_ORIGIN, MCP_AI_RESOURCE_URL, MCP_RESOURCE_URL } from './oauth/constants';
import { AtriumOAuthProvider } from './oauth/provider';
import type { McpStore } from './oauth/store';
import { buildServerFor, type ServerDeps } from './server';

/**
 * The Express app behind the `mcp` function (OPS4 section 3): the SDK's OAuth 2.1 router over
 * `AtriumOAuthProvider`, and the stateless Streamable HTTP endpoints `POST /mcp` and `POST /mcp-ai`
 * (the same tools; `oauth/resources.ts` says who may use which). Firebase Hosting rewrites send both,
 * the OAuth endpoints and the three well-known documents here.
 *
 * Nothing in here logs a token, a code or an Authorization header.
 */

export const MCP_RESOURCE_METADATA_URL = `${ATRIUM_ORIGIN}/.well-known/oauth-protected-resource/mcp`;
export const MCP_AI_RESOURCE_METADATA_URL = `${ATRIUM_ORIGIN}/.well-known/oauth-protected-resource/mcp-ai`;

export interface McpAppDeps {
  store: McpStore;
  server: ServerDeps;
  /**
   * The kill switches, read on every request: `MCP_CONNECTOR_ENABLED === 'true'` and the cached
   * Firestore flag (`kill-switch.ts`). May answer asynchronously.
   */
  isEnabled(): boolean | Promise<boolean>;
}

export const connectorEnabled = (): boolean => process.env.MCP_CONNECTOR_ENABLED === 'true';

export function createMcpApp(deps: McpAppDeps): Express {
  const app = express();
  // The SDK's rate limiters key on X-Forwarded-For, which Hosting and Cloud Run set.
  // Trust exactly two hops. The request reaches the container as client -> Firebase Hosting ->
  // Google front end -> container, and each of those two proxies appends one entry to
  // X-Forwarded-For, so the entry two from the right is the real client. `true` would trust the whole
  // header, let anyone spoof it and bypass the IP rate limits (express-rate-limit
  // ERR_ERL_PERMISSIVE_TRUST_PROXY).
  app.set('trust proxy', 2);
  app.disable('x-powered-by');

  // The kill switch comes first: while off, nothing below runs and no Firestore read happens.
  app.use((_req, res, next) => {
    Promise.resolve()
      .then(() => deps.isEnabled())
      .then((enabled) => {
        if (enabled) return next();
        res.set('Cache-Control', 'no-store');
        res.status(503).json({ error: 'connector_disabled' });
      })
      .catch(next);
  });

  // The SDK always advertises `client_secret_post`, but every client here is public (registration
  // forces `none`). Rewrite those two fields so the metadata is honest; everything else is the SDK's.
  app.get('/.well-known/oauth-authorization-server', (_req, res, next) => {
    const json = res.json.bind(res);
    res.json = ((body: unknown) =>
      json(
        body && typeof body === 'object'
          ? {
              ...body,
              token_endpoint_auth_methods_supported: ['none'],
              ...('revocation_endpoint_auth_methods_supported' in body
                ? { revocation_endpoint_auth_methods_supported: ['none'] }
                : {}),
            }
          : body,
      )) as typeof res.json;
    next();
  });

  const provider = new AtriumOAuthProvider(deps.store, { now: deps.server.now });
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: new URL(ATRIUM_ORIGIN),
      resourceServerUrl: new URL(MCP_RESOURCE_URL),
      scopesSupported: [...MCP_SCOPES],
      resourceName: 'Atrium',
    }),
  );

  // The SDK's router describes one resource (`/mcp`); this is the second document.
  app.use(
    '/.well-known/oauth-protected-resource/mcp-ai',
    metadataHandler({
      resource: MCP_AI_RESOURCE_URL,
      authorization_servers: [new URL(ATRIUM_ORIGIN).href],
      scopes_supported: [...MCP_SCOPES],
      resource_name: 'Atrium AI',
    }),
  );

  const endpoints = [
    { path: '/mcp', resource: MCP_RESOURCE_URL, metadata: MCP_RESOURCE_METADATA_URL },
    { path: '/mcp-ai', resource: MCP_AI_RESOURCE_URL, metadata: MCP_AI_RESOURCE_METADATA_URL },
  ];

  for (const endpoint of endpoints) {
    const bearerRead = requireBearerAuth({
      verifier: provider,
      requiredScopes: ['atrium:read'],
      resourceMetadataUrl: endpoint.metadata,
      expectedResource: new URL(endpoint.resource),
    });

    // `requiredScopes` drives both enforcement (atrium:read) and the `scope` hint of the challenge.
    // Claude requests the scopes named in that hint, so the hint must offer Write too (spec 3.2).
    const bearer: RequestHandler = (req, res, next) => {
      const setHeader = res.setHeader.bind(res);
      res.setHeader = ((name: string, value: unknown) =>
        setHeader(
          name,
          name.toLowerCase() === 'www-authenticate' && typeof value === 'string'
            ? value.replace('scope="atrium:read"', `scope="${MCP_SCOPES.join(' ')}"`)
            : (value as string),
        )) as typeof res.setHeader;
      return bearerRead(req, res, next);
    };

    app.post(endpoint.path, bearer, express.json({ limit: '1mb' }), async (req, res) => {
      // A new server and transport per request: stateless, so any instance can answer.
      const server = buildServerFor(req.auth!, deps.server);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });

    app.all(endpoint.path, (_req, res) => {
      res.set('Allow', 'POST');
      res.status(405).json({ error: 'method_not_allowed' });
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status =
      typeof error?.status === 'number' && error.status >= 400 && error.status < 500
        ? error.status
        : 500;
    if (status === 500) logger.error('MCP request failed', { error });
    res.status(status).json({ error: status === 500 ? 'server_error' : 'invalid_request' });
  };
  app.use(onError);

  return app;
}
