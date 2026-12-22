import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { loadSanitisedCatalogue } from '../src/db/seed.js';
import {
  CatalogueIndex,
  CITY_CENTROIDS,
  computeTravelMinutes,
  isRestaurantOpen,
} from '../src/domain/catalogue.js';
import { AppError } from '../src/shared/errors.js';

const { restaurants, dishes } = loadSanitisedCatalogue();
const index = new CatalogueIndex(restaurants, dishes);

// Helper: build UTC Date corresponding to IST HH:MM on 2026-12-22
function istTime(hh: number, mm: number): Date {
  const utcMs = Date.UTC(2026, 11, 22, hh, mm, 0) - 330 * 60_000;
  return new Date(utcMs);
}

describe('CatalogueIndex, ETA, and closed-restaurant rules', () => {
  it('loads all 120 restaurants and 3,000 dishes', () => {
    expect(index.size).toEqual({ restaurants: 120, dishes: 3000 });
  });

  it('enforces closed-restaurant boundaries in IST including midnight crossing', () => {
    const rDay = restaurants.find((r) => r.open_hours === '10:00-23:00' && r.is_open)!;
    expect(isRestaurantOpen(rDay, istTime(9, 59))).toBe(false);
    expect(isRestaurantOpen(rDay, istTime(10, 0))).toBe(true);
    expect(isRestaurantOpen(rDay, istTime(22, 59))).toBe(true);
    expect(isRestaurantOpen(rDay, istTime(23, 0))).toBe(false);

    const rNight = restaurants.find((r) => r.open_hours === '18:00-02:00' && r.is_open)!;
    expect(isRestaurantOpen(rNight, istTime(17, 59))).toBe(false);
    expect(isRestaurantOpen(rNight, istTime(18, 0))).toBe(true);
    expect(isRestaurantOpen(rNight, istTime(23, 30))).toBe(true);
    expect(isRestaurantOpen(rNight, istTime(1, 59))).toBe(true);
    expect(isRestaurantOpen(rNight, istTime(2, 0))).toBe(false);

    const rClosedFlag = restaurants.find((r) => !r.is_open)!;
    expect(isRestaurantOpen(rClosedFlag, istTime(12, 0))).toBe(false);
  });

  it('matches hand-computed search filters and ETA formula', () => {
    const noonIst = istTime(12, 0);
    const [bLat, bLng] = CITY_CENTROIDS.Bengaluru!;

    const expected = restaurants
      .filter((r) => r.city === 'Bengaluru' && r.cuisine === 'South Indian' && isRestaurantOpen(r, noonIst))
      .map((r) => {
        const menu = dishes.filter((d) => d.restaurant_id === r.id);
        const travel = computeTravelMinutes(bLat, bLng, r.lat, r.lng);
        const eta = Math.min(...menu.map((d) => d.prep_minutes)) + travel;
        return { id: r.id, rating: r.rating, eta };
      })
      .sort((a, b) => b.rating - a.rating || a.eta - b.eta || a.id.localeCompare(b.id))
      .slice(0, 5);

    const actual = index.searchRestaurants(
      { city: 'bengaluru', cuisine: 'South Indian', limit: 5 },
      noonIst,
    );

    expect(actual.map((r) => ({ id: r.id, rating: r.rating, eta: r.eta_minutes }))).toEqual(
      expected,
    );
  });

  it('throws CITY_NOT_SERVED for unserved cities and RESTAURANT_NOT_FOUND for unknown ids', () => {
    expect(() => index.searchRestaurants({ city: 'Jaipur' })).toThrowError(AppError);
    try {
      index.searchRestaurants({ city: 'Jaipur' });
    } catch (e) {
      expect((e as AppError).code).toBe('CITY_NOT_SERVED');
    }

    try {
      index.getMenu('R999');
    } catch (e) {
      expect((e as AppError).code).toBe('RESTAURANT_NOT_FOUND');
    }
  });

  it('excludes restaurants beyond 15 km delivery range', () => {
    // 0,0 is thousands of km away from any Indian city
    const res = index.searchRestaurants(
      { city: 'Bengaluru', user_lat: 0, user_lng: 0 },
      istTime(12, 0),
    );
    expect(res).toEqual([]);
  });

  it('filters R001 menu by veg, max_price, max_spice, and limit', () => {
    const res = index.getMenu('R001', { veg: true, max_price: 400, max_spice: 3, limit: 4 });
    expect(res.restaurant.id).toBe('R001');
    expect(res.dishes.length).toBeLessThanOrEqual(4);
    for (const d of res.dishes) {
      expect(d.veg_type).toBe('veg');
      expect(d.price).toBeLessThanOrEqual(400);
      expect(d.spice_level).toBeLessThanOrEqual(3);
    }
  });

  it('searches in-process with p95 under 60 ms', () => {
    const noonIst = istTime(12, 0);
    const timings: number[] = [];
    const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
    for (let i = 0; i < 100; i++) {
      const t0 = performance.now();
      index.searchRestaurants({ city: cities[i % cities.length], max_price: 350, query: 'Dosa' }, noonIst);
      timings.push(performance.now() - t0);
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[94] ?? 0;
    expect(p95).toBeLessThan(60);
  });
});
