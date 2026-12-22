import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type Db } from '../db/client.js';
import { canonicalAllergens } from '../policy/allergens.js';
import {
  checkDishSafety,
  evaluateOrderTotals,
  findSafeAlternatives,
  HIGH_VALUE_THRESHOLD_INR,
} from '../policy/engine.js';
import { AppError } from '../shared/errors.js';
import type { AuthService, UserProfile } from './auth.js';
import { type CartItem, type CartService } from './cart.js';
import {
  computeTravelMinutes,
  isRestaurantOpen,
  parseOpenHours,
  resolveUserCoords,
  type CatalogueIndex,
} from './catalogue.js';
import { computeEta, computeState, type OrderView } from './orders.js';

export const CONFIRMATION_TTL_MS = 5 * 60_000;

export interface PreviewWarning {
  code: 'OVER_BUDGET';
  message: string;
  budget: number;
  total_payable: number;
  excess: number;
}

export interface PreviewResult {
  confirmation_id: string;
  expires_at: string;
  restaurant: { id: string; name: string; city: string; open_hours: string };
  items: CartItem[];
  exclusions: string[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total_payable: number;
  warnings: PreviewWarning[];
  requires_high_value_ack: boolean;
  price_changed: boolean;
}

export function computeCartHash(
  restaurantId: string,
  items: readonly CartItem[],
  exclusions: readonly string[],
): string {
  const canonical = {
    restaurantId,
    items: items.map((i) => ({
      dish_id: i.dish_id,
      unit_price: i.unit_price,
      quantity: i.quantity,
    })),
    exclusions: canonicalAllergens(exclusions),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export class ConfirmationService {
  constructor(
    private readonly db: Db,
    private readonly catalogue: CatalogueIndex,
    private readonly auth: AuthService,
    private readonly cart: CartService,
    private readonly defaultSimSpeed = 1,
  ) {}

  private validateLiveCart(
    profile: UserProfile,
    restaurantId: string | null,
    items: readonly CartItem[],
    exclusions: readonly string[],
    now: Date,
  ) {
    if (!restaurantId || items.length === 0) {
      throw new AppError('CART_EMPTY', 'Cart is empty', {
        hint: 'Add at least one dish before previewing or placing an order.',
      });
    }

    const restaurant = this.catalogue.getRestaurant(restaurantId);
    if (!restaurant) {
      throw new AppError('RESTAURANT_NOT_FOUND', `Restaurant "${restaurantId}" not found`);
    }

    if (!isRestaurantOpen(restaurant, now)) {
      const { opensAt } = parseOpenHours(restaurant.open_hours);
      throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is currently closed`, {
        hint: `Opens at ${opensAt} IST (${restaurant.open_hours}).`,
        details: { restaurant_id: restaurant.id, opens_at: opensAt },
      });
    }

    const restaurantDishes = this.catalogue.getDishesForRestaurant(restaurant.id);
    let priceChanged = false;
    const validatedItems: CartItem[] = [];

    for (const item of items) {
      const dish = this.catalogue.getDish(item.dish_id);
      if (!dish) {
        throw new AppError('DISH_NOT_FOUND', `Dish "${item.dish_id}" is no longer available`);
      }
      if (dish.price !== item.unit_price) {
        priceChanged = true;
      }

      const safety = checkDishSafety(dish, profile, exclusions);
      if (!safety.safe) {
        const alternatives = findSafeAlternatives(
          restaurantDishes,
          profile,
          exclusions,
          dish.id,
          3,
        );
        if (safety.code === 'DIET_CONFLICT') {
          throw new AppError(
            'DIET_CONFLICT',
            `Cart item "${dish.name}" conflicts with your ${safety.diet} diet`,
            {
              hint: 'Remove the conflicting item or replace it with a safe alternative.',
              details: { dish_id: dish.id, diet: safety.diet, alternatives },
            },
          );
        }
        throw new AppError(
          'ALLERGEN_CONFLICT',
          `Cart item "${dish.name}" conflicts with allergen/exclusion: ${safety.allergen}`,
          {
            hint: 'Remove the conflicting item or replace it with a safe alternative.',
            details: { dish_id: dish.id, allergen: safety.allergen, alternatives },
          },
        );
      }

      validatedItems.push({
        dish_id: dish.id,
        name: dish.name,
        unit_price: dish.price,
        quantity: item.quantity,
        prep_minutes: dish.prep_minutes,
      });
    }

    const subtotal = validatedItems.reduce((sum, i) => sum + i.unit_price * i.quantity, 0);
    const deliveryFee = subtotal >= 500 ? 0 : 40;
    const taxes = Math.round(subtotal * 0.05);
    const totalPayable = subtotal + deliveryFee + taxes;
    const cartHash = computeCartHash(restaurant.id, validatedItems, exclusions);

    return {
      restaurant,
      validatedItems,
      subtotal,
      deliveryFee,
      taxes,
      totalPayable,
      cartHash,
      priceChanged,
    };
  }

  async previewOrder(
    userId: string,
    opts: { budget?: number; now?: Date } = {},
  ): Promise<PreviewResult> {
    const now = opts.now ?? new Date();
    const profile = await this.auth.getProfile(userId);
    const currentCart = await this.cart.getCart(userId);

    const validated = this.validateLiveCart(
      profile,
      currentCart.restaurant_id,
      currentCart.items,
      currentCart.exclusions,
      now,
    );

    const budgetCheck = evaluateOrderTotals(
      validated.totalPayable,
      opts.budget ?? profile.budget,
    );
    const warnings: PreviewWarning[] = [];
    if (budgetCheck.over_budget && budgetCheck.budget !== null) {
      warnings.push({
        code: 'OVER_BUDGET',
        message: `Total payable ₹${validated.totalPayable} exceeds budget ₹${budgetCheck.budget} by ₹${budgetCheck.excess}`,
        budget: budgetCheck.budget,
        total_payable: validated.totalPayable,
        excess: budgetCheck.excess,
      });
    }

    const confirmationId = `cnf_${randomBytes(16).toString('hex')}`;
    const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);

    await this.db`
      INSERT INTO confirmations (id, user_id, cart_hash, total_payable, state, expires_at)
      VALUES (
        ${confirmationId}, ${userId}, ${validated.cartHash},
        ${validated.totalPayable}, ${'ISSUED'}, ${expiresAt}
      )
    `;

    return {
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      restaurant: {
        id: validated.restaurant.id,
        name: validated.restaurant.name,
        city: validated.restaurant.city,
        open_hours: validated.restaurant.open_hours,
      },
      items: validated.validatedItems,
      exclusions: currentCart.exclusions,
      subtotal: validated.subtotal,
      delivery_fee: validated.deliveryFee,
      taxes: validated.taxes,
      total_payable: validated.totalPayable,
      warnings,
      requires_high_value_ack: budgetCheck.requires_high_value_ack,
      price_changed: validated.priceChanged,
    };
  }

  async placeOrder(
    userId: string,
    input: {
      confirmation_id?: string;
      acknowledge_high_value?: boolean;
      idempotencyKey?: string;
      simSpeed?: number;
      now?: Date;
    },
  ): Promise<OrderView> {
    const now = input.now ?? new Date();
    const confId = input.confirmation_id?.trim();
    if (!confId) {
      throw new AppError('CONFIRMATION_REQUIRED', 'confirmation_id is required', {
        hint: 'Call preview_order first to obtain a confirmation_id.',
      });
    }

    const confRows = await this.db`
      SELECT id, user_id, cart_hash, state, order_id, expires_at
      FROM confirmations
      WHERE id = ${confId}
      LIMIT 1
    `;
    const conf = confRows[0] as Record<string, unknown> | undefined;
    if (!conf || String(conf.user_id) !== userId) {
      throw new AppError('CONFIRMATION_NOT_FOUND', 'Confirmation not found', {
        hint: 'Call preview_order to obtain a valid confirmation_id.',
      });
    }

    if (String(conf.state) === 'USED') {
      throw new AppError('CONFIRMATION_ALREADY_USED', 'Confirmation has already been used', {
        hint: 'Track the existing order or create a new preview.',
        details: { order_id: conf.order_id ?? null },
      });
    }

    const expiresAt =
      conf.expires_at instanceof Date ? conf.expires_at : new Date(String(conf.expires_at));
    if (expiresAt.getTime() <= now.getTime()) {
      throw new AppError('CONFIRMATION_EXPIRED', 'Confirmation has expired (5-minute TTL)', {
        hint: 'Call preview_order again to get a fresh confirmation_id.',
      });
    }

    const profile = await this.auth.getProfile(userId);
    const currentCart = await this.cart.getCart(userId);
    const validated = this.validateLiveCart(
      profile,
      currentCart.restaurant_id,
      currentCart.items,
      currentCart.exclusions,
      now,
    );

    if (validated.cartHash !== String(conf.cart_hash)) {
      throw new AppError('CONFIRMATION_STALE', 'Cart changed after preview_order was issued', {
        hint: 'Call preview_order again before placing the order.',
      });
    }

    if (validated.totalPayable > HIGH_VALUE_THRESHOLD_INR && !input.acknowledge_high_value) {
      throw new AppError(
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
        `Order total ₹${validated.totalPayable} exceeds ₹${HIGH_VALUE_THRESHOLD_INR} and requires explicit second acknowledgement`,
        {
          hint: 'Confirm high value by passing acknowledge_high_value=true after user approval.',
          details: {
            total_payable: validated.totalPayable,
            threshold: HIGH_VALUE_THRESHOLD_INR,
          },
        },
      );
    }

    const simSpeed = input.simSpeed && input.simSpeed > 0 ? input.simSpeed : this.defaultSimSpeed;
    const prepMin = Math.max(...validated.validatedItems.map((i) => i.prep_minutes));
    const [uLat, uLng] = resolveUserCoords(profile.city, profile.lat, profile.lng);
    const travelMin = computeTravelMinutes(
      uLat,
      uLng,
      validated.restaurant.lat,
      validated.restaurant.lng,
    );

    return this.db.begin(async (tx) => {
      const consumed = await tx`
        UPDATE confirmations
        SET state = 'USED'
        WHERE id = ${confId}
          AND user_id = ${userId}
          AND state = 'ISSUED'
          AND expires_at > ${now}
          AND cart_hash = ${validated.cartHash}
        RETURNING id
      `;

      if (consumed.length === 0) {
        const latestRows = await tx`
          SELECT state, order_id, expires_at, cart_hash
          FROM confirmations
          WHERE id = ${confId} AND user_id = ${userId}
          LIMIT 1
        `;
        const latest = latestRows[0] as Record<string, unknown> | undefined;
        if (latest && String(latest.state) === 'USED') {
          throw new AppError('CONFIRMATION_ALREADY_USED', 'Confirmation has already been used', {
            details: { order_id: latest.order_id ?? null },
          });
        }
        if (latest && String(latest.cart_hash) !== validated.cartHash) {
          throw new AppError('CONFIRMATION_STALE', 'Cart changed after preview_order');
        }
        throw new AppError('CONFIRMATION_EXPIRED', 'Confirmation has expired');
      }

      const orderId = randomUUID();
      const itemsJson = JSON.stringify(validated.validatedItems);
      const idemKey = input.idempotencyKey?.trim() || null;

      await tx`
        INSERT INTO orders (
          id, user_id, restaurant_id, items, subtotal, delivery_fee, taxes,
          total_payable, placed_at, sim_speed, prep_min, travel_min, idempotency_key
        ) VALUES (
          ${orderId}, ${userId}, ${validated.restaurant.id}, ${itemsJson}::jsonb,
          ${validated.subtotal}, ${validated.deliveryFee}, ${validated.taxes},
          ${validated.totalPayable}, ${now}, ${simSpeed}, ${prepMin}, ${travelMin}, ${idemKey}
        )
      `;

      await tx`
        UPDATE confirmations SET order_id = ${orderId} WHERE id = ${confId}
      `;

      await tx`
        UPDATE carts
        SET restaurant_id = NULL, items = '[]'::jsonb, exclusions = '{}', version = version + 1, updated_at = NOW()
        WHERE user_id = ${userId}
      `;

      const timing = {
        placed_at: now,
        sim_speed: simSpeed,
        prep_min: prepMin,
        travel_min: travelMin,
        cancelled_at: null,
      };
      return {
        id: orderId,
        user_id: userId,
        restaurant_id: validated.restaurant.id,
        restaurant_name: validated.restaurant.name,
        items: validated.validatedItems,
        subtotal: validated.subtotal,
        delivery_fee: validated.deliveryFee,
        taxes: validated.taxes,
        total_payable: validated.totalPayable,
        ...timing,
        state: computeState(timing, now),
        eta_at: computeEta(timing),
      };
    });
  }
}
