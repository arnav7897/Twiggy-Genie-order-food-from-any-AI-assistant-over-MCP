import { describe, expect, it } from 'vitest';
import { AppError, toEnvelope, toMcpToolError } from '../src/shared/errors.js';
import { ErrorEnvelopeSchema } from '../src/shared/schemas.js';

describe('errors', () => {
  it('formats AppError into the structured envelope without a stack trace', () => {
    const err = new AppError('ALLERGEN_CONFLICT', 'Dish contains peanut', {
      hint: 'Try a safe alternative.',
      details: { allergen: 'peanut', alternatives: ['D0002'] },
    });

    const env = toEnvelope(err);
    expect(ErrorEnvelopeSchema.safeParse(env).success).toBe(true);
    expect(env).toEqual({
      error: {
        code: 'ALLERGEN_CONFLICT',
        message: 'Dish contains peanut',
        hint: 'Try a safe alternative.',
        retryable: false,
        details: { allergen: 'peanut', alternatives: ['D0002'] },
      },
    });
    expect(JSON.stringify(env)).not.toContain('at ');
  });

  it('maps unknown errors to INTERNAL without leaking internals', () => {
    const env = toEnvelope(new Error('secret db password'));
    expect(env.error.code).toBe('INTERNAL');
    expect(env.error.retryable).toBe(true);
    expect(env.error.message).not.toContain('secret');
    expect(env.error.details).toEqual({});
  });

  it('wraps tool errors as MCP isError result', () => {
    const res = toMcpToolError(new AppError('CART_EMPTY', 'Cart has no items'));
    expect(res.isError).toBe(true);
    expect(res.content[0].type).toBe('text');
    const parsed = JSON.parse(res.content[0].text) as unknown;
    expect(ErrorEnvelopeSchema.safeParse(parsed).success).toBe(true);
  });
});
