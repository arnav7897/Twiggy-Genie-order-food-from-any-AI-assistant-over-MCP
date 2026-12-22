import { describe, expect, it } from 'vitest';
import {
  generateBearerToken,
  hashPassword,
  hashToken,
  ScryptLimiter,
  verifyPassword,
} from '../src/domain/auth.js';
import { AppError } from '../src/shared/errors.js';

describe('Auth scrypt, concurrency limiter, and token hashing (R3)', () => {
  it('hashes and verifies passwords in scrypt$N$r$p$salt$hash format', async () => {
    const stored = await hashPassword('correct-horse-battery');
    expect(stored.startsWith('scrypt$16384$8$5$')).toBe(true);
    expect(await verifyPassword('correct-horse-battery', stored)).toBe(true);
    expect(await verifyPassword('wrong-password-123', stored)).toBe(false);
  });

  it('rejects passwords outside 8..128 chars', async () => {
    await expect(hashPassword('short')).rejects.toThrow(AppError);
    await expect(hashPassword('a'.repeat(129))).rejects.toThrow(AppError);
  });

  it('runs 6 concurrent scrypt hashes within max-2 concurrency without OOM or errors', async () => {
    const limiter = new ScryptLimiter(2, 20);
    const hashes = await Promise.all(
      Array.from({ length: 6 }, (_, i) => hashPassword(`password-${i}-secure`, limiter)),
    );
    expect(hashes).toHaveLength(6);
    expect(new Set(hashes).size).toBe(6);
  });

  it('rejects with 429 AUTH_BUSY once queue cap is exceeded', async () => {
    const limiter = new ScryptLimiter(1, 1);
    let releaseFirst!: () => void;
    const first = limiter.run(
      () =>
        new Promise<string>((resolve) => {
          releaseFirst = () => resolve('done');
        }),
    );
    const queued = limiter.run(async () => 'second');

    await expect(limiter.run(async () => 'overflow')).rejects.toMatchObject({
      code: 'AUTH_BUSY',
      http: 429,
    });

    releaseFirst();
    await expect(first).resolves.toBe('done');
    await expect(queued).resolves.toBe('second');
  });

  it('generates 256-bit tokens hashed with SHA-256 + pepper (never scrypt)', () => {
    const t1 = generateBearerToken();
    const t2 = generateBearerToken();
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(40);
    const h1 = hashToken(t1, 'pepper-a');
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t1, 'pepper-b')).not.toBe(h1);
  });
});
