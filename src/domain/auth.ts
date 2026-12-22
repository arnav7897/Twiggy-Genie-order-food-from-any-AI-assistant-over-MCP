import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { type Db } from '../db/client.js';
import { canonicalAllergens } from '../policy/allergens.js';
import { AppError } from '../shared/errors.js';
import { DietSchema, EvalTokenRequestSchema, type Diet } from '../shared/schemas.js';

const SCRYPT_N = 16384; // 2^14 -> ~16 MiB per hash
const SCRYPT_R = 8;
const SCRYPT_P = 5;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 32 * 1024 * 1024;
const TOKEN_CACHE_TTL_MS = 60_000;

export class ScryptLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly maxConcurrent = 2,
    private readonly maxQueue = 20,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      if (this.queue.length >= this.maxQueue) {
        throw new AppError('AUTH_BUSY', 'Authentication service is busy', {
          hint: 'Wait briefly and retry.',
          details: { retry_after: 2 },
        });
      }
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }

    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export function validatePasswordLength(password: string): void {
  if (password.length < 8 || password.length > 128) {
    throw new AppError('INVALID_ARGUMENT', 'Password must be between 8 and 128 characters', {
      hint: 'Choose a password with 8 to 128 characters.',
      details: { field: 'password', min: 8, max: 128 },
    });
  }
}

export async function hashPassword(
  password: string,
  limiter = new ScryptLimiter(),
): Promise<string> {
  validatePasswordLength(password);
  const salt = randomBytes(16);
  const derived = await limiter.run(() =>
    scryptAsync(password, salt, SCRYPT_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: SCRYPT_MAXMEM,
    }),
  );
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(
  password: string,
  stored: string,
  limiter = new ScryptLimiter(),
): Promise<boolean> {
  if (password.length < 8 || password.length > 128) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const hashHex = parts[5];
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !saltHex || !hashHex) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  const derived = await limiter.run(() =>
    scryptAsync(password, salt, expected.length, { N, r, p, maxmem: SCRYPT_MAXMEM }),
  );
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

export function hashToken(rawToken: string, pepper: string): string {
  return createHash('sha256').update(`${pepper}:${rawToken}`).digest('hex');
}

export function generateBearerToken(): string {
  return randomBytes(32).toString('base64url');
}

export interface UserProfile {
  id: string;
  email: string | null;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  lat: number | null;
  lng: number | null;
  budget: number | null;
  is_eval: boolean;
}

export const SignupSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
  name: z.string().trim().max(100).optional().default(''),
  diet: DietSchema.default('veg'),
  allergens: z.array(z.string().trim().min(1)).optional().default([]),
  city: z.string().trim().min(1).default('Bengaluru'),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  budget: z.number().int().positive().optional(),
});

export const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});

export const ProfilePatchSchema = z.object({
  name: z.string().trim().max(100).optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string().trim().min(1)).optional(),
  city: z.string().trim().min(1).optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  budget: z.number().int().positive().nullable().optional(),
});

function rowToProfile(row: Record<string, unknown>): UserProfile {
  return {
    id: String(row.id),
    email: row.email ? String(row.email) : null,
    name: String(row.name ?? ''),
    diet: DietSchema.parse(row.diet),
    allergens: Array.isArray(row.allergens) ? row.allergens.map(String) : [],
    city: String(row.city),
    lat: typeof row.lat === 'number' ? row.lat : null,
    lng: typeof row.lng === 'number' ? row.lng : null,
    budget: typeof row.budget === 'number' ? row.budget : null,
    is_eval: Boolean(row.is_eval),
  };
}

export class AuthService {
  readonly limiter = new ScryptLimiter(2, 20);
  private readonly tokenCache = new Map<string, { profile: UserProfile; cachedUntil: number }>();

  constructor(
    private readonly db: Db,
    private readonly pepper: string,
  ) {}

  private async issueToken(userId: string, ttlHours: number): Promise<{ token: string; expires_at: string }> {
    const token = generateBearerToken();
    const tokenHash = hashToken(token, this.pepper);
    const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);
    await this.db`
      INSERT INTO tokens (token_hash, user_id, expires_at)
      VALUES (${tokenHash}, ${userId}, ${expiresAt})
    `;
    return { token, expires_at: expiresAt.toISOString() };
  }

  async signup(rawInput: unknown): Promise<{ user: UserProfile; token: string; expires_at: string }> {
    const parsed = SignupSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AppError('INVALID_ARGUMENT', 'Invalid signup payload', {
        hint: 'Provide valid email, password (8-128 chars), diet, and city.',
        details: { issues: parsed.error.issues },
      });
    }

    const input = parsed.data;
    const passwordHash = await hashPassword(input.password, this.limiter);
    const userId = randomUUID();
    const email = input.email.toLowerCase();
    const allergens = canonicalAllergens(input.allergens);

    try {
      const rows = await this.db`
        INSERT INTO users (id, email, password_hash, name, diet, allergens, city, lat, lng, budget, is_eval)
        VALUES (
          ${userId}, ${email}, ${passwordHash}, ${input.name}, ${input.diet},
          ${allergens}, ${input.city}, ${input.lat ?? null}, ${input.lng ?? null},
          ${input.budget ?? null}, ${false}
        )
        RETURNING *
      `;
      const user = rowToProfile(rows[0] as Record<string, unknown>);
      const { token, expires_at } = await this.issueToken(user.id, 24 * 7);
      return { user, token, expires_at };
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
        throw new AppError('INVALID_ARGUMENT', 'Email is already registered', {
          hint: 'Log in instead or use a different email address.',
          details: { field: 'email' },
        });
      }
      throw err;
    }
  }

  async login(rawInput: unknown): Promise<{ user: UserProfile; token: string; expires_at: string }> {
    const parsed = LoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AppError('INVALID_ARGUMENT', 'Invalid login payload', {
        hint: 'Provide email and password.',
        details: { issues: parsed.error.issues },
      });
    }

    const email = parsed.data.email.toLowerCase();
    const rows = await this.db`SELECT * FROM users WHERE email = ${email} LIMIT 1`;
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row || typeof row.password_hash !== 'string') {
      throw new AppError('UNAUTHENTICATED', 'Invalid email or password', {
        hint: 'Check your credentials and retry.',
      });
    }

    const valid = await verifyPassword(parsed.data.password, row.password_hash, this.limiter);
    if (!valid) {
      throw new AppError('UNAUTHENTICATED', 'Invalid email or password', {
        hint: 'Check your credentials and retry.',
      });
    }

    const user = rowToProfile(row);
    const { token, expires_at } = await this.issueToken(user.id, 24 * 7);
    return { user, token, expires_at };
  }

  async getProfile(userId: string): Promise<UserProfile> {
    const rows = await this.db`SELECT * FROM users WHERE id = ${userId} LIMIT 1`;
    if (!rows[0]) {
      throw new AppError('UNAUTHENTICATED', 'User not found');
    }
    return rowToProfile(rows[0] as Record<string, unknown>);
  }

  async updateProfile(userId: string, rawPatch: unknown): Promise<UserProfile> {
    const parsed = ProfilePatchSchema.safeParse(rawPatch);
    if (!parsed.success) {
      throw new AppError('INVALID_ARGUMENT', 'Invalid profile update', {
        hint: 'Check diet, allergens, city, or budget fields.',
        details: { issues: parsed.error.issues },
      });
    }

    const current = await this.getProfile(userId);
    const patch = parsed.data;
    const nextAllergens =
      patch.allergens !== undefined ? canonicalAllergens(patch.allergens) : current.allergens;
    const rows = await this.db`
      UPDATE users SET
        name = ${patch.name ?? current.name},
        diet = ${patch.diet ?? current.diet},
        allergens = ${nextAllergens},
        city = ${patch.city ?? current.city},
        lat = ${patch.lat !== undefined ? patch.lat : current.lat},
        lng = ${patch.lng !== undefined ? patch.lng : current.lng},
        budget = ${patch.budget !== undefined ? patch.budget : current.budget}
      WHERE id = ${userId}
      RETURNING *
    `;

    const updated = rowToProfile(rows[0] as Record<string, unknown>);
    this.invalidateUserCache(userId);
    return updated;
  }

  async createEvalToken(rawInput: unknown): Promise<{ user: UserProfile; token: string; expires_at: string }> {
    const parsed = EvalTokenRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AppError('INVALID_ARGUMENT', 'Invalid eval token request', {
        hint: 'Provide valid diet (veg|eggetarian|nonveg|jain) and city.',
        details: { issues: parsed.error.issues },
      });
    }

    // Opportunistic cleanup of expired synthetic eval users (>24 h)
    await this.db`DELETE FROM users WHERE is_eval = TRUE AND created_at < NOW() - INTERVAL '24 hours'`;

    const input = parsed.data;
    const userId = randomUUID();
    const allergens = canonicalAllergens(input.allergens ?? []);
    const rows = await this.db`
      INSERT INTO users (id, email, password_hash, name, diet, allergens, city, budget, is_eval)
      VALUES (
        ${userId}, ${null}, ${null}, ${'Eval User'}, ${input.diet},
        ${allergens}, ${input.city}, ${input.budget ?? null}, ${true}
      )
      RETURNING *
    `;
    const user = rowToProfile(rows[0] as Record<string, unknown>);
    const { token, expires_at } = await this.issueToken(user.id, 24);
    return { user, token, expires_at };
  }

  async resolveToken(rawToken: string): Promise<UserProfile | null> {
    const tokenHash = hashToken(rawToken, this.pepper);
    const now = Date.now();
    const cached = this.tokenCache.get(tokenHash);
    if (cached && cached.cachedUntil > now) {
      return cached.profile;
    }

    const rows = await this.db`
      SELECT u.*
      FROM tokens t
      JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = ${tokenHash} AND t.expires_at > NOW()
      LIMIT 1
    `;
    if (!rows[0]) {
      this.tokenCache.delete(tokenHash);
      return null;
    }

    const profile = rowToProfile(rows[0] as Record<string, unknown>);
    this.tokenCache.set(tokenHash, {
      profile,
      cachedUntil: now + TOKEN_CACHE_TTL_MS,
    });
    return profile;
  }

  invalidateUserCache(userId: string): void {
    for (const [k, entry] of this.tokenCache.entries()) {
      if (entry.profile.id === userId) {
        this.tokenCache.delete(k);
      }
    }
  }
}
