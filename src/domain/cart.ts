import { type Db } from '../db/client.js';
import { canonicalAllergens } from '../policy/allergens.js';
import { checkDishSafety, findSafeAlternatives, type PolicyProfile } from '../policy/engine.js';
import { AppError } from '../shared/errors.js';
import { QtySchema } from '../shared/schemas.js';
import { isRestaurantOpen, parseOpenHours, type CatalogueIndex } from './catalogue.js';

export interface CartItem {
  dish_id: string;
  name: string;
  unit_price: number;
  quantity: number;
  prep_minutes: number;
}

export interface CartView {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  exclusions: string[];
  subtotal: number;
  item_count: number;
  version: number;
}

export const MAX_QTY_PER_LINE = 10;
export const MAX_CART_LINES = 25;

export function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'string') {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  }
  return [];
}

export function buildCartView(
  catalogue: CatalogueIndex,
  restaurantId: string | null,
  items: CartItem[],
  exclusions: string[],
  version: number,
): CartView {
  const restaurant = restaurantId ? catalogue.getRestaurant(restaurantId) : undefined;
  const subtotal = items.reduce((sum, item) => sum + item.unit_price * item.quantity, 0);
  const item_count = items.reduce((sum, item) => sum + item.quantity, 0);
  return {
    restaurant_id: restaurantId,
    restaurant_name: restaurant?.name ?? null,
    items,
    exclusions,
    subtotal,
    item_count,
    version,
  };
}

export class CartService {
  constructor(
    private readonly db: Db,
    private readonly catalogue: CatalogueIndex,
  ) {}

  async getCart(userId: string): Promise<CartView> {
    const rows = await this.db`
      SELECT restaurant_id, items, exclusions, version
      FROM carts
      WHERE user_id = ${userId}
      LIMIT 1
    `;
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      return buildCartView(this.catalogue, null, [], [], 0);
    }
    const restaurantId = typeof row.restaurant_id === 'string' ? row.restaurant_id : null;
    const items = parseJsonArray<CartItem>(row.items);
    const exclusions = Array.isArray(row.exclusions) ? row.exclusions.map(String) : [];
    const version = typeof row.version === 'number' ? row.version : 1;
    return buildCartView(this.catalogue, restaurantId, items, exclusions, version);
  }

  async addItem(
    userId: string,
    input: {
      dish_id: string;
      quantity?: unknown;
      replace_cart?: boolean;
      exclude?: string[];
    },
    now = new Date(),
    profile?: PolicyProfile,
  ): Promise<CartView> {
    const qtyParsed = QtySchema.safeParse(input.quantity ?? 1);
    if (!qtyParsed.success) {
      throw new AppError('INVALID_ARGUMENT', 'Quantity must be an integer between 1 and 10', {
        hint: 'Pass quantity from 1 to 10.',
        details: { field: 'quantity', expected: 'integer 1..10' },
      });
    }
    const qty = qtyParsed.data;

    const dish = this.catalogue.getDish(input.dish_id);
    if (!dish) {
      throw new AppError('DISH_NOT_FOUND', `Dish "${input.dish_id}" not found`, {
        hint: 'Call search_restaurants and get_menu to find valid dish IDs.',
        details: { dish_id: input.dish_id },
      });
    }

    const restaurant = this.catalogue.getRestaurant(dish.restaurant_id);
    if (!restaurant) {
      throw new AppError('RESTAURANT_NOT_FOUND', `Restaurant "${dish.restaurant_id}" not found`, {
        hint: 'Call search_restaurants first.',
      });
    }

    if (!isRestaurantOpen(restaurant, now)) {
      const { opensAt } = parseOpenHours(restaurant.open_hours);
      throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is currently closed`, {
        hint: `Opens at ${opensAt} IST (${restaurant.open_hours}).`,
        details: { restaurant_id: restaurant.id, opens_at: opensAt, open_hours: restaurant.open_hours },
      });
    }

    const extraExclusions = canonicalAllergens(input.exclude ?? []);

    return this.db.begin(async (tx) => {
      await tx`
        INSERT INTO carts (user_id) VALUES (${userId})
        ON CONFLICT (user_id) DO NOTHING
      `;
      const rows = await tx`
        SELECT restaurant_id, items, exclusions, version
        FROM carts
        WHERE user_id = ${userId}
        FOR UPDATE
      `;
      const row = rows[0] as Record<string, unknown>;
      let currentRestId = typeof row.restaurant_id === 'string' ? row.restaurant_id : null;
      let items = parseJsonArray<CartItem>(row.items);
      let exclusions = Array.isArray(row.exclusions) ? row.exclusions.map(String) : [];

      if (currentRestId && currentRestId !== dish.restaurant_id && items.length > 0) {
        if (!input.replace_cart) {
          throw new AppError(
            'CART_RESTAURANT_CONFLICT',
            `Cart already holds items from ${currentRestId}`,
            {
              hint: 'Clear the cart or pass replace_cart=true to switch restaurants.',
              details: {
                current_restaurant_id: currentRestId,
                new_restaurant_id: dish.restaurant_id,
                option: 'replace_cart=true',
              },
            },
          );
        }
        items = [];
        exclusions = [];
      }

      const mergedExclusions = canonicalAllergens([...exclusions, ...extraExclusions]);

      if (profile) {
        const safety = checkDishSafety(dish, profile, mergedExclusions);
        if (!safety.safe) {
          const alternatives = findSafeAlternatives(
            this.catalogue.getDishesForRestaurant(dish.restaurant_id),
            profile,
            mergedExclusions,
            dish.id,
            3,
          );
          if (safety.code === 'DIET_CONFLICT') {
            throw new AppError(
              'DIET_CONFLICT',
              `Dish "${dish.name}" (${safety.dish_veg_type}) is not allowed for ${safety.diet} diet`,
              {
                hint: 'Choose one of the safe alternatives.',
                details: {
                  dish_id: dish.id,
                  diet: safety.diet,
                  dish_veg_type: safety.dish_veg_type,
                  alternatives,
                },
              },
            );
          }
          throw new AppError(
            'ALLERGEN_CONFLICT',
            `Dish "${dish.name}" conflicts with allergen/exclusion: ${safety.allergen}`,
            {
              hint: 'Choose one of the safe alternatives.',
              details: {
                dish_id: dish.id,
                allergen: safety.allergen,
                reason: safety.reason,
                alternatives,
              },
            },
          );
        }
      }

      currentRestId = dish.restaurant_id;
      const existingIdx = items.findIndex((i) => i.dish_id === dish.id);
      if (existingIdx >= 0) {
        const existing = items[existingIdx]!;
        const updatedQty = existing.quantity + qty;
        if (updatedQty > MAX_QTY_PER_LINE) {
          throw new AppError(
            'INVALID_ARGUMENT',
            `Maximum quantity per dish is ${MAX_QTY_PER_LINE}`,
            {
              hint: `Reduce quantity so total for ${dish.name} is <= ${MAX_QTY_PER_LINE}.`,
              details: { field: 'quantity', max: MAX_QTY_PER_LINE, current: existing.quantity },
            },
          );
        }
        items[existingIdx] = { ...existing, unit_price: dish.price, quantity: updatedQty };
      } else {
        if (items.length >= MAX_CART_LINES) {
          throw new AppError('INVALID_ARGUMENT', `Cart cannot exceed ${MAX_CART_LINES} distinct items`, {
            hint: 'Remove an item before adding a new one.',
            details: { max_lines: MAX_CART_LINES },
          });
        }
        items.push({
          dish_id: dish.id,
          name: dish.name,
          unit_price: dish.price,
          quantity: qty,
          prep_minutes: dish.prep_minutes,
        });
      }

      const itemsJson = JSON.stringify(items);

      const updated = await tx`
        UPDATE carts
        SET restaurant_id = ${currentRestId},
            items = ${itemsJson}::jsonb,
            exclusions = ${mergedExclusions},
            version = version + 1,
            updated_at = NOW()
        WHERE user_id = ${userId}
        RETURNING version
      `;
      const newVersion = (updated[0] as { version: number }).version;
      return buildCartView(this.catalogue, currentRestId, items, mergedExclusions, newVersion);
    });
  }

  async setQuantity(userId: string, dishId: string, rawQuantity: unknown): Promise<CartView> {
    if (rawQuantity === 0 || rawQuantity === '0') {
      return this.removeItem(userId, dishId);
    }
    const parsed = QtySchema.safeParse(rawQuantity);
    if (!parsed.success) {
      throw new AppError('INVALID_ARGUMENT', 'Quantity must be an integer between 0 and 10', {
        hint: 'Pass quantity 0 to remove or 1..10 to update.',
        details: { field: 'quantity', expected: 'integer 0..10' },
      });
    }
    const qty = parsed.data;

    return this.db.begin(async (tx) => {
      const rows = await tx`
        SELECT restaurant_id, items, exclusions
        FROM carts
        WHERE user_id = ${userId}
        FOR UPDATE
      `;
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) {
        throw new AppError('DISH_NOT_FOUND', `Dish "${dishId}" is not in the cart`);
      }

      const restaurantId = typeof row.restaurant_id === 'string' ? row.restaurant_id : null;
      const items = parseJsonArray<CartItem>(row.items);
      const exclusions = Array.isArray(row.exclusions) ? row.exclusions.map(String) : [];
      const idx = items.findIndex((i) => i.dish_id === dishId);
      if (idx < 0) {
        throw new AppError('DISH_NOT_FOUND', `Dish "${dishId}" is not in the cart`, {
          hint: 'Call view_cart to inspect current items.',
          details: { dish_id: dishId },
        });
      }

      items[idx] = { ...items[idx]!, quantity: qty };
      const itemsJson = JSON.stringify(items);
      const updated = await tx`
        UPDATE carts
        SET items = ${itemsJson}::jsonb, version = version + 1, updated_at = NOW()
        WHERE user_id = ${userId}
        RETURNING version
      `;
      const newVersion = (updated[0] as { version: number }).version;
      return buildCartView(this.catalogue, restaurantId, items, exclusions, newVersion);
    });
  }

  async removeItem(userId: string, dishId: string): Promise<CartView> {
    return this.db.begin(async (tx) => {
      const rows = await tx`
        SELECT restaurant_id, items, exclusions
        FROM carts
        WHERE user_id = ${userId}
        FOR UPDATE
      `;
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) {
        throw new AppError('DISH_NOT_FOUND', `Dish "${dishId}" is not in the cart`);
      }

      const items = parseJsonArray<CartItem>(row.items);
      const filtered = items.filter((i) => i.dish_id !== dishId);
      if (filtered.length === items.length) {
        throw new AppError('DISH_NOT_FOUND', `Dish "${dishId}" is not in the cart`, {
          details: { dish_id: dishId },
        });
      }

      const nextRestId = filtered.length > 0 && typeof row.restaurant_id === 'string' ? row.restaurant_id : null;
      const nextExclusions =
        filtered.length > 0 && Array.isArray(row.exclusions) ? row.exclusions.map(String) : [];
      const itemsJson = JSON.stringify(filtered);

      const updated = await tx`
        UPDATE carts
        SET restaurant_id = ${nextRestId},
            items = ${itemsJson}::jsonb,
            exclusions = ${nextExclusions},
            version = version + 1,
            updated_at = NOW()
        WHERE user_id = ${userId}
        RETURNING version
      `;
      const newVersion = (updated[0] as { version: number }).version;
      return buildCartView(this.catalogue, nextRestId, filtered, nextExclusions, newVersion);
    });
  }

  async clearCart(userId: string): Promise<CartView> {
    const rows = await this.db`
      UPDATE carts
      SET restaurant_id = NULL, items = '[]'::jsonb, exclusions = '{}', version = version + 1, updated_at = NOW()
      WHERE user_id = ${userId}
      RETURNING version
    `;
    const version = (rows[0] as { version: number } | undefined)?.version ?? 0;
    return buildCartView(this.catalogue, null, [], [], version);
  }
}
