import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import type { AuthService, UserProfile } from '../../domain/auth.js';
import { AppError } from '../../shared/errors.js';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.header('authorization');
  if (!auth) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  return match?.[1] ?? null;
}

export function getAuthUser(res: Response): UserProfile {
  return res.locals.user as UserProfile;
}

export function requireUserAuth(auth: AuthService): RequestHandler {
  return async (req, res, next) => {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        next(
          new AppError('UNAUTHENTICATED', 'Missing Bearer token', {
            hint: 'Send Authorization: Bearer <token>.',
          }),
        );
        return;
      }
      const profile = await auth.resolveToken(token);
      if (!profile) {
        next(
          new AppError('UNAUTHENTICATED', 'Invalid or expired Bearer token', {
            hint: 'Log in or request a fresh token.',
          }),
        );
        return;
      }
      res.locals.user = profile;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function optionalUserAuth(auth?: AuthService): RequestHandler {
  return async (req, res, next) => {
    try {
      const token = extractBearerToken(req);
      if (token && auth) {
        const profile = await auth.resolveToken(token);
        if (profile) res.locals.user = profile;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireMcpBearer(auth?: AuthService, devToken?: string): RequestHandler {
  return async (req, res, next) => {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        next(
          new AppError('UNAUTHENTICATED', 'Missing or invalid Bearer token', {
            hint: 'Send Authorization: Bearer <token>.',
          }),
        );
        return;
      }

      if (auth) {
        const profile = await auth.resolveToken(token);
        if (profile) {
          res.locals.user = profile;
          next();
          return;
        }
      }

      if (devToken && safeEqual(token, devToken)) {
        next();
        return;
      }

      next(
        new AppError('UNAUTHENTICATED', 'Missing or invalid Bearer token', {
          hint: 'Send Authorization: Bearer <token>.',
        }),
      );
    } catch (err) {
      next(err);
    }
  };
}
