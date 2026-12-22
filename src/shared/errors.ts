import type { ErrorRequestHandler } from 'express';

export interface ErrorMeta {
  readonly http: number;
  readonly retryable: boolean;
  readonly jsonRpc?: number;
}

export const ERROR_CATALOGUE = {
  UNAUTHENTICATED: { http: 401, retryable: false },
  FORBIDDEN: { http: 403, retryable: false },
  PARSE_ERROR: { http: 400, retryable: false, jsonRpc: -32700 },
  INVALID_REQUEST: { http: 400, retryable: false, jsonRpc: -32600 },
  UNSUPPORTED_MEDIA_TYPE: { http: 415, retryable: false, jsonRpc: -32600 },
  PAYLOAD_TOO_LARGE: { http: 413, retryable: false, jsonRpc: -32600 },
  METHOD_NOT_ALLOWED: { http: 405, retryable: false },
  NOT_FOUND: { http: 404, retryable: false },
  TOOL_NOT_FOUND: { http: 404, retryable: false, jsonRpc: -32601 },
  INVALID_ARGUMENT: { http: 400, retryable: false, jsonRpc: -32602 },
  DISH_NOT_FOUND: { http: 404, retryable: false },
  RESTAURANT_NOT_FOUND: { http: 404, retryable: false },
  CART_RESTAURANT_CONFLICT: { http: 409, retryable: false },
  ALLERGEN_CONFLICT: { http: 422, retryable: false },
  DIET_CONFLICT: { http: 422, retryable: false },
  RESTAURANT_CLOSED: { http: 422, retryable: false },
  OUT_OF_DELIVERY_RANGE: { http: 422, retryable: false },
  CITY_NOT_SERVED: { http: 422, retryable: false },
  OVER_BUDGET: { http: 422, retryable: false },
  HIGH_VALUE_CONFIRMATION_REQUIRED: { http: 409, retryable: false },
  CONFIRMATION_REQUIRED: { http: 409, retryable: false },
  CONFIRMATION_NOT_FOUND: { http: 404, retryable: false },
  CONFIRMATION_EXPIRED: { http: 409, retryable: true },
  CONFIRMATION_ALREADY_USED: { http: 409, retryable: false },
  CONFIRMATION_STALE: { http: 409, retryable: true },
  CART_EMPTY: { http: 400, retryable: false },
  CANNOT_CANCEL: { http: 409, retryable: false },
  ORDER_NOT_FOUND: { http: 404, retryable: false },
  AUTH_BUSY: { http: 429, retryable: true },
  RATE_LIMITED: { http: 429, retryable: true },
  INTERNAL: { http: 500, retryable: true },
} as const satisfies Record<string, ErrorMeta>;

export type ErrorCode = keyof typeof ERROR_CATALOGUE;

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    hint: string;
    retryable: boolean;
    details: Record<string, unknown>;
  };
}

export interface McpToolErrorResult {
  isError: true;
  content: [{ type: 'text'; text: string }];
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly http: number;
  readonly retryable: boolean;
  readonly jsonRpc?: number;
  readonly hint: string;
  readonly details: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    opts?: { hint?: string; details?: Record<string, unknown>; retryable?: boolean },
  ) {
    super(message);
    this.name = 'AppError';
    const meta: ErrorMeta = ERROR_CATALOGUE[code];
    this.code = code;
    this.http = meta.http;
    this.retryable = opts?.retryable ?? meta.retryable;
    if (meta.jsonRpc !== undefined) {
      this.jsonRpc = meta.jsonRpc;
    }
    this.hint = opts?.hint ?? '';
    this.details = opts?.details ?? {};
  }
}

export function toEnvelope(err: unknown): ErrorEnvelope {
  if (err instanceof AppError) {
    return {
      error: {
        code: err.code,
        message: err.message,
        hint: err.hint,
        retryable: err.retryable,
        details: err.details,
      },
    };
  }
  return {
    error: {
      code: 'INTERNAL',
      message: 'An unexpected error occurred',
      hint: 'Please retry the request.',
      retryable: true,
      details: {},
    },
  };
}

export function toMcpToolError(err: unknown): McpToolErrorResult {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(toEnvelope(err)) }],
  };
}

function fromExpressBodyError(err: unknown): AppError | null {
  if (!err || typeof err !== 'object' || !('type' in err)) return null;
  const type = (err as { type?: unknown }).type;
  if (type === 'entity.parse.failed') {
    return new AppError('PARSE_ERROR', 'Malformed JSON request body', {
      hint: 'Send a valid JSON object with Content-Type: application/json.',
    });
  }
  if (type === 'entity.too.large') {
    return new AppError('PAYLOAD_TOO_LARGE', 'Request body exceeds 100 KB limit', {
      hint: 'Reduce payload size below 100 KB.',
    });
  }
  return null;
}

export const errorMiddleware: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  const mapped = err instanceof AppError ? err : fromExpressBodyError(err);
  if (mapped) {
    if (mapped.code === 'UNAUTHENTICATED') {
      res.setHeader('WWW-Authenticate', 'Bearer');
    }
    if (mapped.code === 'AUTH_BUSY' || mapped.code === 'RATE_LIMITED') {
      const retryAfter =
        typeof mapped.details.retry_after === 'number' ? mapped.details.retry_after : 2;
      res.setHeader('Retry-After', String(retryAfter));
    }
    if (mapped.jsonRpc !== undefined && req.path === '/mcp') {
      res.status(mapped.http).json({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: mapped.jsonRpc,
          message: mapped.message,
          data: toEnvelope(mapped).error,
        },
      });
      return;
    }
    res.status(mapped.http).json(toEnvelope(mapped));
    return;
  }

  res.status(500).json(toEnvelope(err));
};
