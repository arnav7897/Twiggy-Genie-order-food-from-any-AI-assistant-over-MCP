import { type Db } from '../db/client.js';
import { AppError } from '../shared/errors.js';
import { DishSchema, RestaurantSchema, type Dish, type Restaurant } from '../shared/schemas.js';

export const CITY_CENTROIDS: Record<string, readonly [number, number]> = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
};

export const SERVED_CITIES = Object.keys(CITY_CENTROIDS);
const CITY_LOOKUP = new Map<string, string>(
  SERVED_CITIES.map((c) => [c.toLowerCase(), c]),
);

export const MAX_DELIVERY_KM = 15;
const IST_OFFSET_MS = 330 * 60_000;

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function computeTravelMinutes(
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number,
): number {
  const km = haversineKm(userLat, userLng, restLat, restLng);
  return Math.max(5, Math.round(km * 3));
}

export function resolveUserCoords(
  city: string,
  userLat?: number | null,
  userLng?: number | null,
): readonly [number, number] {
  if (typeof userLat === 'number' && typeof userLng === 'number') {
    return [userLat, userLng];
  }
  const canonical = CITY_LOOKUP.get(city.trim().toLowerCase());
  return (canonical ? CITY_CENTROIDS[canonical] : undefined) ?? [12.9716, 77.5946];
}

export function getIstMinutes(now: Date): number {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

export function parseOpenHours(openHours: string): {
  openMin: number;
  closeMin: number;
  opensAt: string;
} {
  const [openStr = '10:00', closeStr = '23:00'] = openHours.split('-');
  const [oh = 10, om = 0] = openStr.split(':').map(Number);
  const [ch = 23, cm = 0] = closeStr.split(':').map(Number);
  return {
    openMin: oh * 60 + om,
    closeMin: ch * 60 + cm,
    opensAt: openStr,
  };
}

export function isRestaurantOpen(restaurant: Restaurant, now = new Date()): boolean {
  if (!restaurant.is_open) return false;
  const nowMin = getIstMinutes(now);
  const { openMin, closeMin } = parseOpenHours(restaurant.open_hours);
  if (openMin < closeMin) {
    return nowMin >= openMin && nowMin < closeMin;
  }
  // Midnight-crossing schedule (e.g. 18:00-02:00)
  return nowMin >= openMin || nowMin < closeMin;
}

export interface SearchRestaurantsFilter {
  city?: string;
  cuisine?: string;
  query?: string;
  max_price?: number;
  max_eta_minutes?: number;
  include_closed?: boolean;
  limit?: number;
  user_lat?: number | null;
  user_lng?: number | null;
}

export interface RestaurantSummary {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  price_band: number;
  open_hours: string;
  is_open_now: boolean;
  travel_minutes: number;
  eta_minutes: number;
  min_price: number;
}

export interface MenuFilter {
  veg?: boolean;
  max_price?: number;
  max_spice?: number;
  query?: string;
  limit?: number;
}

const QUERY_SYNONYMS: Record<string, string[]> = {
  meetha: ['sweet', 'dessert', 'gulab', 'rasmalai', 'halwa', 'cake', 'ice cream', 'custard'],
  sweet: ['sweet', 'dessert', 'gulab', 'rasmalai', 'halwa', 'cake', 'custard'],
  dessert: ['dessert', 'sweet', 'gulab', 'rasmalai', 'halwa', 'cake', 'custard'],
  desserts: ['dessert', 'sweet', 'gulab', 'rasmalai', 'halwa', 'cake', 'custard'],
  protein: ['healthy', 'chicken', 'paneer', 'egg', 'dal', 'fish', 'seafood', 'tikka', 'biryani'],
  protien: ['healthy', 'chicken', 'paneer', 'egg', 'dal', 'fish', 'seafood', 'tikka', 'biryani'],
  filling: ['biryani', 'thali', 'bowl', 'combo', 'meal', 'north indian', 'south indian', 'healthy'],
  healthy: ['healthy', 'salad', 'bowl', 'idli', 'grilled'],
};

function expandQueryTokens(queryLower: string): string[] {
  const rawTokens = queryLower
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  const expanded = new Set<string>(rawTokens);
  for (const tok of rawTokens) {
    const syns = QUERY_SYNONYMS[tok];
    if (syns) for (const s of syns) expanded.add(s);
  }
  return [...expanded];
}

export class CatalogueIndex {
  private readonly restaurantsById = new Map<string, Restaurant>();
  private readonly dishesById = new Map<string, Dish>();
  private readonly dishesByRestaurant = new Map<string, Dish[]>();
  private readonly restaurants: Restaurant[];

  constructor(restaurants: Restaurant[], dishes: Dish[]) {
    this.restaurants = [...restaurants];
    for (const r of restaurants) {
      this.restaurantsById.set(r.id, r);
      this.dishesByRestaurant.set(r.id, []);
    }
    for (const d of dishes) {
      this.dishesById.set(d.id, d);
      const list = this.dishesByRestaurant.get(d.restaurant_id);
      if (list) list.push(d);
    }
  }

  static async fromDb(db: Db): Promise<CatalogueIndex> {
    const restRows = await db`SELECT * FROM restaurants ORDER BY id`;
    const dishRows = await db`SELECT * FROM dishes ORDER BY id`;
    const restaurants = restRows.map((r) => RestaurantSchema.parse(r));
    const dishes = dishRows.map((d) => DishSchema.parse(d));
    return new CatalogueIndex(restaurants, dishes);
  }

  get size(): { restaurants: number; dishes: number } {
    return { restaurants: this.restaurants.length, dishes: this.dishesById.size };
  }

  getRestaurant(id: string): Restaurant | undefined {
    return this.restaurantsById.get(id);
  }

  getDish(id: string): Dish | undefined {
    return this.dishesById.get(id);
  }

  getDishesForRestaurant(restaurantId: string): Dish[] {
    return this.dishesByRestaurant.get(restaurantId) ?? [];
  }

  searchRestaurants(
    filters: SearchRestaurantsFilter = {},
    now = new Date(),
  ): RestaurantSummary[] {
    let canonicalCity: string | undefined;
    if (filters.city !== undefined) {
      canonicalCity = CITY_LOOKUP.get(filters.city.trim().toLowerCase());
      if (!canonicalCity) {
        throw new AppError('CITY_NOT_SERVED', `Twiggy does not serve "${filters.city}" yet`, {
          hint: `Choose one of: ${SERVED_CITIES.join(', ')}.`,
          details: { city: filters.city, served_cities: SERVED_CITIES },
        });
      }
    }

    const cuisineLower = filters.cuisine?.trim().toLowerCase();
    const queryLower = filters.query?.trim().toLowerCase();
    const queryTokens = queryLower ? expandQueryTokens(queryLower) : [];
    const limit = Math.min(Math.max(filters.limit ?? 5, 1), 10);
    const results: RestaurantSummary[] = [];

    for (const r of this.restaurants) {
      if (canonicalCity && r.city !== canonicalCity) continue;
      if (cuisineLower && r.cuisine.toLowerCase() !== cuisineLower) continue;

      const openNow = isRestaurantOpen(r, now);
      if (!filters.include_closed && !openNow) continue;

      const [uLat, uLng] = resolveUserCoords(r.city, filters.user_lat, filters.user_lng);
      const distKm = haversineKm(uLat, uLng, r.lat, r.lng);
      if (distKm > MAX_DELIVERY_KM) continue;

      const travelMin = computeTravelMinutes(uLat, uLng, r.lat, r.lng);
      const menu = this.getDishesForRestaurant(r.id);
      if (menu.length === 0) continue;

      if (queryLower) {
        const restHaystack = `${r.name} ${r.cuisine} ${r.description}`.toLowerCase();
        const exactRest = restHaystack.includes(queryLower);
        const exactDish = menu.some((d) => d.name.toLowerCase().includes(queryLower));
        if (!exactRest && !exactDish) {
          const tokenRest = queryTokens.some((tok) => restHaystack.includes(tok));
          const tokenDish = menu.some((d) => {
            const dn = d.name.toLowerCase();
            return queryTokens.some((tok) => dn.includes(tok));
          });
          if (!tokenRest && !tokenDish) continue;
        }
      }

      if (filters.max_price !== undefined && !menu.some((d) => d.price <= filters.max_price!)) {
        continue;
      }

      const minPrep = Math.min(...menu.map((d) => d.prep_minutes));
      const etaMin = minPrep + travelMin;
      if (filters.max_eta_minutes !== undefined && etaMin > filters.max_eta_minutes) {
        continue;
      }

      const minPrice = Math.min(...menu.map((d) => d.price));
      results.push({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        rating: r.rating,
        price_band: r.price_band,
        open_hours: r.open_hours,
        is_open_now: openNow,
        travel_minutes: travelMin,
        eta_minutes: etaMin,
        min_price: minPrice,
      });
    }

    results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.id.localeCompare(b.id));
    return results.slice(0, limit);
  }

  getMenu(restaurantId: string, filters: MenuFilter = {}, now = new Date()): {
    restaurant: {
      id: string;
      name: string;
      city: string;
      cuisine: string;
      open_hours: string;
      is_open_now: boolean;
    };
    dishes: Dish[];
    total_matching: number;
  } {
    const restaurant = this.restaurantsById.get(restaurantId);
    if (!restaurant) {
      throw new AppError('RESTAURANT_NOT_FOUND', `Restaurant "${restaurantId}" not found`, {
        hint: 'Call search_restaurants first to find valid restaurant IDs.',
        details: { restaurant_id: restaurantId },
      });
    }

    const queryLower = filters.query?.trim().toLowerCase();
    const limit = Math.min(Math.max(filters.limit ?? 8, 1), 8);

    const matching = this.getDishesForRestaurant(restaurantId)
      .filter((d) => {
        if (filters.veg && d.veg_type !== 'veg') return false;
        if (filters.max_price !== undefined && d.price > filters.max_price) return false;
        if (filters.max_spice !== undefined && d.spice_level > filters.max_spice) return false;
        if (queryLower && !d.name.toLowerCase().includes(queryLower)) return false;
        return true;
      })
      .sort((a, b) => b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id));

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        open_hours: restaurant.open_hours,
        is_open_now: isRestaurantOpen(restaurant, now),
      },
      dishes: matching.slice(0, limit),
      total_matching: matching.length,
    };
  }
}
