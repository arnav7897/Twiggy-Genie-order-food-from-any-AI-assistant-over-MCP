import { describe, expect, it } from 'vitest';
import { computeEta, computeState, type OrderState, type OrderTiming } from '../src/domain/orders.js';

const ORDER_RANK: Record<Exclude<OrderState, 'CANCELLED'>, number> = {
  PLACED: 0,
  ACCEPTED: 1,
  PREPARING: 2,
  OUT_FOR_DELIVERY: 3,
  DELIVERED: 4,
};

describe('Stateless lazy order simulator (R4)', () => {
  const basePlaced = new Date('2026-12-22T12:00:00.000Z');
  const order: OrderTiming = {
    placed_at: basePlaced,
    sim_speed: 1,
    prep_min: 10,
    travel_min: 15,
    cancelled_at: null,
  };

  const boundaries: Array<{ offsetMs: number; expected: OrderState }> = [
    { offsetMs: 0, expected: 'PLACED' },
    { offsetMs: 60_000 - 1, expected: 'PLACED' },
    { offsetMs: 60_000, expected: 'ACCEPTED' },
    { offsetMs: 120_000 - 1, expected: 'ACCEPTED' },
    { offsetMs: 120_000, expected: 'PREPARING' },
    { offsetMs: (2 + 10) * 60_000 - 1, expected: 'PREPARING' },
    { offsetMs: (2 + 10) * 60_000, expected: 'OUT_FOR_DELIVERY' },
    { offsetMs: (2 + 10 + 15) * 60_000 - 1, expected: 'OUT_FOR_DELIVERY' },
    { offsetMs: (2 + 10 + 15) * 60_000, expected: 'DELIVERED' },
    { offsetMs: 60 * 60_000, expected: 'DELIVERED' },
  ];

  it.each(boundaries)('boundary at +$offsetMs ms -> $expected', ({ offsetMs, expected }) => {
    const now = new Date(basePlaced.getTime() + offsetMs);
    expect(computeState(order, now)).toBe(expected);
  });

  it('never moves backwards across monotonically increasing timestamps', () => {
    let lastRank = -1;
    for (let sec = -5; sec <= 2000; sec += 15) {
      const now = new Date(basePlaced.getTime() + sec * 1000);
      const state = computeState(order, now);
      expect(state).not.toBe('CANCELLED');
      const rank = ORDER_RANK[state as Exclude<OrderState, 'CANCELLED'>];
      expect(rank).toBeGreaterThanOrEqual(lastRank);
      lastRank = rank;
    }
  });

  it('scales elapsed time by per-order sim_speed (60x)', () => {
    const fastOrder: OrderTiming = { ...order, sim_speed: 60 };
    // At 60x: 1 sim min = 1 real sec; 27 sim min = 27 real sec
    expect(computeState(fastOrder, new Date(basePlaced.getTime() + 500))).toBe('PLACED');
    expect(computeState(fastOrder, new Date(basePlaced.getTime() + 1_500))).toBe('ACCEPTED');
    expect(computeState(fastOrder, new Date(basePlaced.getTime() + 2_500))).toBe('PREPARING');
    expect(computeState(fastOrder, new Date(basePlaced.getTime() + 12_500))).toBe('OUT_FOR_DELIVERY');
    expect(computeState(fastOrder, new Date(basePlaced.getTime() + 27_500))).toBe('DELIVERED');
    expect(computeEta(fastOrder).getTime() - basePlaced.getTime()).toBe(27_000);
  });

  it('returns CANCELLED once cancelled_at <= now', () => {
    const cancelled: OrderTiming = {
      ...order,
      cancelled_at: new Date(basePlaced.getTime() + 90_000),
    };
    expect(computeState(cancelled, new Date(basePlaced.getTime() + 89_999))).toBe('ACCEPTED');
    expect(computeState(cancelled, new Date(basePlaced.getTime() + 90_000))).toBe('CANCELLED');
    expect(computeState(cancelled, new Date(basePlaced.getTime() + 3_600_000))).toBe('CANCELLED');
  });
});
