import express, { Router } from 'express';
import type { AuthService } from '../../domain/auth.js';
import { getAuthUser, requireUserAuth } from '../middleware/auth.js';

export function createAuthRouter(auth: AuthService): Router {
  const router = Router();
  router.use(express.json({ limit: '100kb' }));

  router.post('/auth/signup', async (req, res, next) => {
    try {
      const result = await auth.signup(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login', async (req, res, next) => {
    try {
      const result = await auth.login(req.body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/profile', requireUserAuth(auth), async (_req, res, next) => {
    try {
      const user = await auth.getProfile(getAuthUser(res).id);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/auth/profile', requireUserAuth(auth), async (req, res, next) => {
    try {
      const user = await auth.updateProfile(getAuthUser(res).id, req.body);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  });

  router.post('/eval/token', async (req, res, next) => {
    try {
      const result = await auth.createEvalToken(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
