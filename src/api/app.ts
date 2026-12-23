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

export type ServiceMode = 'all' | 'api' | 'mcp';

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
  corsOrigin?: string;
  mode?: ServiceMode;
}

function isOriginAllowed(origin: string, patterns: readonly string[]): boolean {
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    if (pattern === '*' || pattern === origin) return true;
    if (pattern.includes('*.')) {
      const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replaceAll('*', '[^.]+');
      if (new RegExp(`^${escaped}$`).test(origin)) return true;
    }
  }
  return false;
}

function corsMiddleware(allowedCsv: string): RequestHandler {
  const patterns = allowedCsv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return (req, res, next) => {
    const origin = req.header('origin');
    if (origin && isOriginAllowed(origin, patterns)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Accept, Idempotency-Key',
      );
      res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Retry-After');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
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
  const corsOrigin =
    opts.corsOrigin ?? process.env.CORS_ORIGIN ?? 'http://localhost:5173,https://*.vercel.app';
  const rawMode = opts.mode ?? (process.env.SERVICE_MODE as ServiceMode | undefined) ?? 'all';
  const mode: ServiceMode = rawMode === 'api' || rawMode === 'mcp' ? rawMode : 'all';

  app.use((req, res, next) => {
    if (req.path === '/healthz') {
      next();
      return;
    }
    const t0 = Date.now();
    res.on('finish', () => {
      console.log(`[http:${mode}] ${req.method} ${req.path} ${res.statusCode} ${Date.now() - t0}ms`);
    });
    next();
  });

  app.use(corsMiddleware(corsOrigin));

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

  if (mode !== 'mcp' && opts.auth) {
    app.use('/api', createAuthRouter(opts.auth));
  }

  if (mode !== 'mcp' && opts.auth && opts.catalogue && opts.cart && opts.orders) {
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

  if (mode !== 'mcp' && opts.auth && opts.catalogue && opts.cart && opts.confirmation && opts.orders && opts.llm) {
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

  if (mode !== 'api') {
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
  }

  app.use((_req, _res, next) => {
    next(new AppError('NOT_FOUND', 'Route not found', { hint: 'Check the request path.' }));
  });

  app.use(errorMiddleware);

  return app;
}
