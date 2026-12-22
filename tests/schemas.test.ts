import { describe, expect, it } from 'vitest';
import {
  AddToCartInputSchema,
  DietSchema,
  EvalTokenRequestSchema,
  QtySchema,
  TOOL_NAMES,
} from '../src/shared/schemas.js';

describe('schemas', () => {
  it('exposes exactly the 8 MCP tool names', () => {
    expect(TOOL_NAMES).toHaveLength(8);
  });

  it('normalises diet aliases, case, whitespace and NFKC', () => {
    expect(DietSchema.parse('VEG')).toBe('veg');
    expect(DietSchema.parse('  vegetarian ')).toBe('veg');
    expect(DietSchema.parse('non-veg')).toBe('nonveg');
    expect(DietSchema.parse('non_veg')).toBe('nonveg');
    expect(DietSchema.parse('Non Veg')).toBe('nonveg');
    expect(DietSchema.parse('egg')).toBe('eggetarian');
    expect(DietSchema.parse('Ｊａｉｎ')).toBe('jain');
    expect(DietSchema.safeParse('vegan').success).toBe(false);
  });

  it('safely coerces numeric string quantities and enforces 1..10', () => {
    expect(QtySchema.parse('2')).toBe(2);
    expect(QtySchema.parse(10)).toBe(10);
    expect(QtySchema.safeParse('two').success).toBe(false);
    expect(QtySchema.safeParse(0).success).toBe(false);
    expect(QtySchema.safeParse(-1).success).toBe(false);
    expect(QtySchema.safeParse(11).success).toBe(false);
    expect(QtySchema.safeParse('').success).toBe(false);
    expect(QtySchema.safeParse(true).success).toBe(false);
  });

  it('strips unknown fields on tool inputs instead of failing', () => {
    const parsed = AddToCartInputSchema.parse({
      dish_id: 'D0001',
      quantity: '3',
      extra_field: 'ignored',
    });
    expect(parsed).toEqual({ dish_id: 'D0001', quantity: 3 });
  });

  it('validates eval token request', () => {
    expect(
      EvalTokenRequestSchema.parse({ diet: 'non-veg', city: 'Bengaluru', budget: 400 }),
    ).toEqual({ diet: 'nonveg', city: 'Bengaluru', budget: 400 });
    expect(EvalTokenRequestSchema.safeParse({ diet: 'vegan', city: 'Bengaluru' }).success).toBe(
      false,
    );
  });
});
