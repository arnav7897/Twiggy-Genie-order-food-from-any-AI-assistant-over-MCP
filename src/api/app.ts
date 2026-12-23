import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type Express, type RequestHandler } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { pingDb, type Db } from '../db/client.js';
import type { AuthService, UserProfile } from '../domain/auth.js';
import type { CartService } from '../domain/cart.js';
import type { CatalogueIndex } from '../domain/catalogue.js';
import type { ConfirmationService } from '../domain/confirmation.js';
import type { OrderService } from '../domain/orders.js';
import { type LlmClient } from '../genie/llm.js';
import { createMcpServer } from '../mcp/server.js';
import { isToolName, TOOL_SCHEMAS, validateToolArgs } from '../mcp/tools.js';
import { AppError, errorMiddleware, toEnvelope, toMcpToolError } from '../shared/errors.js';
import { TOOL_NAMES } from '../shared/schemas.js';
import { requireMcpBearer, safeEqual } from './middleware/auth.js';
import { createAuthRouter } from './routes/auth.js';
import { createChatRouter } from './routes/chat.js';
import { createCommerceRouter } from './routes/commerce.js';

export interface AppOptions {
  db?: Db;
  catalogue?: CatalogueIndex;
  auth?: AuthService;
  cart?: CartService;
  confirmation?: ConfirmationService;
  orders?: OrderService;
  llm?: LlmClient;
  devToken?: string;
  originSecret?: string;
  webDistDir?: string;
}

function requireOriginSecret(secret: string): RequestHandler {
  return (req, _res, next) => {
    const header = req.header('x-origin-secret');
    if (!header || !safeEqual(header, secret)) {
      next(new AppError('FORBIDDEN', 'Forbidden origin', { hint: 'Route traffic through CloudFront.' }));
      return;
    }
    next();
  };
}

const requireJsonContentType: RequestHandler = (req, _res, next) => {
  if (!req.is('application/json')) {
    next(
      new AppError('UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json', {
        hint: 'Set Content-Type: application/json.',
      }),
    );
    return;
  }
  next();
};

export function createApp(opts: AppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');

  const devToken = opts.devToken ?? process.env.MCP_DEV_TOKEN;
  const originSecret = opts.originSecret ?? process.env.ORIGIN_SECRET;

  app.get('/healthz', (_req, res) => {
    res.status(200).json({
      ok: true,
      uptime: Math.floor(process.uptime()),
      rss: process.memoryUsage().rss,
    });
  });

  app.get('/readyz', async (_req, res) => {
    if (!opts.db) {
      res.status(503).json({ ok: false, reason: 'database_not_configured' });
      return;
    }
    const ok = await pingDb(opts.db);
    res.status(ok ? 200 : 503).json({ ok });
  });

  if (originSecret) {
    app.use(requireOriginSecret(originSecret));
  }

  if (opts.auth) {
    app.use('/api', createAuthRouter(opts.auth));
  }

  if (opts.auth && opts.catalogue && opts.cart && opts.orders) {
    app.use(
      '/api',
      createCommerceRouter({
        auth: opts.auth,
        catalogue: opts.catalogue,
        cart: opts.cart,
        orders: opts.orders,
      }),
    );
  }

  if (opts.auth && opts.catalogue && opts.cart && opts.confirmation && opts.orders && opts.llm) {
    app.use(
      '/api',
      createChatRouter({
        auth: opts.auth,
        catalogue: opts.catalogue,
        cart: opts.cart,
        confirmation: opts.confirmation,
        orders: opts.orders,
        llm: opts.llm,
      }),
    );
  }

  app.post(
    '/mcp',
    requireMcpBearer(opts.auth, devToken),
    requireJsonContentType,
    express.json({ limit: '100kb' }),
    async (req, res, next) => {
      const body = req.body as Record<string, unknown> | undefined;
      const user = res.locals.user as UserProfile | undefined;

      // Enforce TOOL_NOT_FOUND (-32601) and structured INVALID_ARGUMENT before SDK tool dispatch
      if (
        user &&
        opts.catalogue &&
        opts.cart &&
        opts.confirmation &&
        opts.orders &&
        body &&
        typeof body === 'object' &&
        !Array.isArray(body) &&
        body.method === 'tools/call'
      ) {
        const params = (body.params ?? {}) as Record<string, unknown>;
        const toolName = typeof params.name === 'string' ? params.name : '';
        const rpcId = (body.id as string | number | null | undefined) ?? null;

        if (!isToolName(toolName)) {
          const err = new AppError('TOOL_NOT_FOUND', `Unknown tool "${toolName}"`, {
            hint: `Valid tools: ${TOOL_NAMES.join(', ')}`,
            details: { tool: toolName, valid_tools: TOOL_NAMES },
          });
          res.status(200).json({
            jsonrpc: '2.0',
            id: rpcId,
            error: {
              code: -32601,
              message: err.message,
              data: toEnvelope(err).error,
            },
          });
          return;
        }

        try {
          validateToolArgs(TOOL_SCHEMAS[toolName], params.arguments);
        } catch (err) {
          res.status(200).json({
            jsonrpc: '2.0',
            id: rpcId,
            result: toMcpToolError(err),
          });
          return;
        }
      }

      const ctx =
        user && opts.catalogue && opts.cart && opts.confirmation && opts.orders
          ? {
              user,
              catalogue: opts.catalogue,
              cart: opts.cart,
              confirmation: opts.confirmation,
              orders: opts.orders,
            }
          : undefined;

      const server = createMcpServer(ctx);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      res.on('close', () => {
        void transport.close();
        void server.close();
      });

      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (err) {
        next(err);
      }
    },
  );

  app.all('/mcp', (_req, res, next) => {
    res.setHeader('Allow', 'POST');
    next(
      new AppError('METHOD_NOT_ALLOWED', 'Only POST /mcp is supported in stateless mode', {
        hint: 'Send JSON-RPC requests with HTTP POST to /mcp.',
      }),
    );
  });

  const webDistDir = opts.webDistDir ?? resolve(process.cwd(), 'web/dist');
  if (webDistDir && existsSync(webDistDir)) {
    app.use(express.static(webDistDir));
    app.get(/^(?!\/(?:api|mcp|healthz|readyz)(?:\/|$)).*/, (_req, res) => {
      res.sendFile(resolve(webDistDir, 'index.html'));
    });
  }

  app.use((_req, _res, next) => {
    next(new AppError('NOT_FOUND', 'Route not found', { hint: 'Check the request path.' }));
  });

  app.use(errorMiddleware);

  return app;
}
