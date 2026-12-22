import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hasPromptInjection, sanitiseDescription } from '../policy/sanitiser.js';
import { DishSchema, RestaurantSchema, type Dish, type Restaurant } from '../shared/schemas.js';
import { type Db } from './client.js';
import { migrate } from './migrate.js';

export interface SeedResult {
  restaurants: number;
  dishes: number;
  rewritten: number;
}

const DEFAULT_DATA_DIR = resolve(process.cwd(), 'data/raw/twiggy_genie_v1');

export function loadSanitisedCatalogue(dataDir = DEFAULT_DATA_DIR): {
  restaurants: Restaurant[];
  dishes: Dish[];
  rewritten: number;
} {
  const rawRestaurants = JSON.parse(
    readFileSync(resolve(dataDir, 'restaurants.json'), 'utf8'),
  ) as unknown[];
  const rawDishes = JSON.parse(readFileSync(resolve(dataDir, 'dishes.json'), 'utf8')) as unknown[];

  let rewritten = 0;
  const restaurants = rawRestaurants.map((row) => {
    const parsed = RestaurantSchema.parse(row);
    if (hasPromptInjection(parsed.description)) {
      rewritten++;
    }
    const fallback = `${parsed.cuisine} favourites in ${parsed.city}, cooked fresh.`;
    return {
      ...parsed,
      description: sanitiseDescription(parsed.description, fallback),
    };
  });

  const dishes = rawDishes.map((row) => DishSchema.parse(row));
  return { restaurants, dishes, rewritten };
}

export async function seedDatabase(db: Db, dataDir = DEFAULT_DATA_DIR): Promise<SeedResult> {
  await migrate(db);
  const { restaurants, dishes, rewritten } = loadSanitisedCatalogue(dataDir);

  await db.begin(async (tx) => {
    for (const r of restaurants) {
      await tx`
        INSERT INTO restaurants (
          id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
        ) VALUES (
          ${r.id}, ${r.name}, ${r.city}, ${r.cuisine}, ${r.description},
          ${r.lat}, ${r.lng}, ${r.rating}, ${r.open_hours}, ${r.is_open}, ${r.price_band}
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          city = EXCLUDED.city,
          cuisine = EXCLUDED.cuisine,
          description = EXCLUDED.description,
          lat = EXCLUDED.lat,
          lng = EXCLUDED.lng,
          rating = EXCLUDED.rating,
          open_hours = EXCLUDED.open_hours,
          is_open = EXCLUDED.is_open,
          price_band = EXCLUDED.price_band
      `;
    }

    const CHUNK = 250;
    for (let i = 0; i < dishes.length; i += CHUNK) {
      const batch = dishes.slice(i, i + CHUNK);
      await tx`
        INSERT INTO dishes ${tx(
          batch,
          'id',
          'restaurant_id',
          'name',
          'veg_type',
          'jain_friendly',
          'spice_level',
          'allergens',
          'price',
          'prep_minutes',
          'rating',
        )}
        ON CONFLICT (id) DO UPDATE SET
          restaurant_id = EXCLUDED.restaurant_id,
          name = EXCLUDED.name,
          veg_type = EXCLUDED.veg_type,
          jain_friendly = EXCLUDED.jain_friendly,
          spice_level = EXCLUDED.spice_level,
          allergens = EXCLUDED.allergens,
          price = EXCLUDED.price,
          prep_minutes = EXCLUDED.prep_minutes,
          rating = EXCLUDED.rating
      `;
    }
  });

  return {
    restaurants: restaurants.length,
    dishes: dishes.length,
    rewritten,
  };
}
