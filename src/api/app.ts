import { createHash, timingSafeEqual } from 'node:crypto';
import express, { type Express, type RequestHandler } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { pingDb, type Db } from '../db/client.js';
import { createMcpServer } from '../mcp/server.js';
import { AppError, errorMiddleware } from '../shared/errors.js';

export interface AppOptions {
  db?: Db;
  devToken?: string;
  originSecret?: string;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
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

function requireBearer(devToken: string | undefined): RequestHandler {
  return (req, _res, next) => {
    // shortcut: Phase 0 checks static MCP_DEV_TOKEN; Phase 1 replaces with SHA-256 DB token lookup
    const auth = req.header('authorization');
    const match = auth ? /^Bearer\s+(\S+)$/i.exec(auth.trim()) : null;
    const token = match?.[1];
    if (!devToken || !token || !safeEqual(token, devToken)) {
      next(
        new AppError('UNAUTHENTICATED', 'Missing or invalid Bearer token', {
          hint: 'Send Authorization: Bearer <token>.',
        }),
      );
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

  app.post(
    '/mcp',
    requireBearer(devToken),
    requireJsonContentType,
    express.json({ limit: '100kb' }),
    async (req, res, next) => {
      const server = createMcpServer();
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

  app.use((_req, _res, next) => {
    next(new AppError('NOT_FOUND', 'Route not found', { hint: 'Check the request path.' }));
  });

  app.use(errorMiddleware);

  return app;
}
