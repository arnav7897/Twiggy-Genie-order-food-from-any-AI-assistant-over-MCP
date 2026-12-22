import { randomUUID } from 'node:crypto';
import { type Db } from '../db/client.js';
import { AppError } from '../shared/errors.js';
import { parseJsonArray, type CartItem } from './cart.js';
import {
  computeTravelMinutes,
  isRestaurantOpen,
  parseOpenHours,
  resolveUserCoords,
  type CatalogueIndex,
} from './catalogue.js';

export type OrderState =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface OrderTiming {
  placed_at: Date;
  sim_speed: number;
  prep_min: number;
  travel_min: number;
  cancelled_at: Date | null;
}

export interface OrderView extends OrderTiming {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string | null;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total_payable: number;
  state: OrderState;
  eta_at: Date;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(id: string): boolean {
  return UUID_RE.test(id);
}

export function computeState(order: OrderTiming, now = new Date()): OrderState {
  if (order.cancelled_at && order.cancelled_at.getTime() <= now.getTime()) {
    return 'CANCELLED';
  }
  const elapsedMin = Math.max(0, (now.getTime() - order.placed_at.getTime()) / 60_000) * order.sim_speed;
  if (elapsedMin < 1) return 'PLACED';
  if (elapsedMin < 2) return 'ACCEPTED';
  if (elapsedMin < 2 + order.prep_min) return 'PREPARING';
  if (elapsedMin < 2 + order.prep_min + order.travel_min) return 'OUT_FOR_DELIVERY';
  return 'DELIVERED';
}

export function computeEta(order: OrderTiming): Date {
  const totalSimMin = 2 + order.prep_min + order.travel_min;
  const realMs = (totalSimMin / order.sim_speed) * 60_000;
  return new Date(order.placed_at.getTime() + realMs);
}

function toOrderTiming(row: Record<string, unknown>): OrderTiming {
  return {
    placed_at: row.placed_at instanceof Date ? row.placed_at : new Date(String(row.placed_at)),
    sim_speed: Number(row.sim_speed),
    prep_min: Number(row.prep_min),
    travel_min: Number(row.travel_min),
    cancelled_at: row.cancelled_at
      ? row.cancelled_at instanceof Date
        ? row.cancelled_at
        : new Date(String(row.cancelled_at))
      : null,
  };
}

function rowToOrderView(
  row: Record<string, unknown>,
  catalogue: CatalogueIndex,
  now: Date,
): OrderView {
  const timing = toOrderTiming(row);
  const restaurantId = String(row.restaurant_id);
  const restaurant = catalogue.getRestaurant(restaurantId);
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    restaurant_id: restaurantId,
    restaurant_name: restaurant?.name ?? null,
    items: parseJsonArray<CartItem>(row.items),
    subtotal: Number(row.subtotal),
    delivery_fee: Number(row.delivery_fee),
    taxes: Number(row.taxes),
    total_payable: Number(row.total_payable),
    ...timing,
    state: computeState(timing, now),
    eta_at: computeEta(timing),
  };
}

export class OrderService {
  constructor(
    private readonly db: Db,
    private readonly catalogue: CatalogueIndex,
    private readonly defaultSimSpeed = 1,
  ) {}

  async placeFromCart(
    userId: string,
    userLocation: { city: string; lat?: number | null; lng?: number | null },
    opts: { idempotencyKey?: string; simSpeed?: number; now?: Date } = {},
  ): Promise<OrderView> {
    const now = opts.now ?? new Date();
    const idempotencyKey = opts.idempotencyKey?.trim() || null;

    if (idempotencyKey) {
      const existing = await this.db`
        SELECT * FROM orders
        WHERE user_id = ${userId} AND idempotency_key = ${idempotencyKey}
        LIMIT 1
      `;
      if (existing[0]) {
        return rowToOrderView(existing[0] as Record<string, unknown>, this.catalogue, now);
      }
    }

    const simSpeed = opts.simSpeed && opts.simSpeed > 0 ? opts.simSpeed : this.defaultSimSpeed;

    try {
      return await this.db.begin(async (tx) => {
        const cartRows = await tx`
          SELECT restaurant_id, items
          FROM carts
          WHERE user_id = ${userId}
          FOR UPDATE
        `;
        const cart = cartRows[0] as Record<string, unknown> | undefined;
        const restaurantId = typeof cart?.restaurant_id === 'string' ? cart.restaurant_id : null;
        const items = cart ? parseJsonArray<CartItem>(cart.items) : [];

        if (!restaurantId || items.length === 0) {
          throw new AppError('CART_EMPTY', 'Cannot place an order with an empty cart', {
            hint: 'Add at least one item before placing an order.',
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

        const subtotal = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
        const deliveryFee = subtotal >= 500 ? 0 : 40;
        const taxes = Math.round(subtotal * 0.05);
        const totalPayable = subtotal + deliveryFee + taxes;
        const prepMin = Math.max(...items.map((i) => i.prep_minutes));
        const [uLat, uLng] = resolveUserCoords(
          userLocation.city,
          userLocation.lat,
          userLocation.lng,
        );
        const travelMin = computeTravelMinutes(uLat, uLng, restaurant.lat, restaurant.lng);

        const orderId = randomUUID();
        const itemsJson = JSON.stringify(items);

        const inserted = await tx`
          INSERT INTO orders (
            id, user_id, restaurant_id, items, subtotal, delivery_fee, taxes,
            total_payable, placed_at, sim_speed, prep_min, travel_min, idempotency_key
          ) VALUES (
            ${orderId}, ${userId}, ${restaurantId}, ${itemsJson}::jsonb,
            ${subtotal}, ${deliveryFee}, ${taxes}, ${totalPayable},
            ${now}, ${simSpeed}, ${prepMin}, ${travelMin}, ${idempotencyKey}
          )
          RETURNING *
        `;

        await tx`
          UPDATE carts
          SET restaurant_id = NULL, items = '[]'::jsonb, exclusions = '{}', version = version + 1, updated_at = NOW()
          WHERE user_id = ${userId}
        `;

        return rowToOrderView(inserted[0] as Record<string, unknown>, this.catalogue, now);
      });
    } catch (err) {
      if (idempotencyKey && err && typeof err === 'object' && 'code' in err && err.code === '23505') {
        const existing = await this.db`
          SELECT * FROM orders
          WHERE user_id = ${userId} AND idempotency_key = ${idempotencyKey}
          LIMIT 1
        `;
        if (existing[0]) {
          return rowToOrderView(existing[0] as Record<string, unknown>, this.catalogue, now);
        }
      }
      throw err;
    }
  }

  async getOrder(userId: string, orderId: string, now = new Date()): Promise<OrderView> {
    if (!isValidUuid(orderId)) {
      throw new AppError('ORDER_NOT_FOUND', 'Order not found', {
        hint: 'Check the order ID.',
      });
    }
    const rows = await this.db`
      SELECT * FROM orders WHERE id = ${orderId} AND user_id = ${userId} LIMIT 1
    `;
    if (!rows[0]) {
      throw new AppError('ORDER_NOT_FOUND', 'Order not found', {
        hint: 'Check the order ID.',
      });
    }
    return rowToOrderView(rows[0] as Record<string, unknown>, this.catalogue, now);
  }

  async listOrders(userId: string, now = new Date()): Promise<OrderView[]> {
    const rows = await this.db`
      SELECT * FROM orders WHERE user_id = ${userId} ORDER BY placed_at DESC LIMIT 50
    `;
    return rows.map((r) => rowToOrderView(r as Record<string, unknown>, this.catalogue, now));
  }

  async cancelOrder(userId: string, orderId: string, now = new Date()): Promise<OrderView> {
    if (!isValidUuid(orderId)) {
      throw new AppError('ORDER_NOT_FOUND', 'Order not found');
    }

    return this.db.begin(async (tx) => {
      const rows = await tx`
        SELECT * FROM orders WHERE id = ${orderId} AND user_id = ${userId} FOR UPDATE
      `;
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) {
        throw new AppError('ORDER_NOT_FOUND', 'Order not found', {
          hint: 'Check the order ID.',
        });
      }

      const currentState = computeState(toOrderTiming(row), now);
      if (currentState === 'CANCELLED') {
        return rowToOrderView(row, this.catalogue, now);
      }

      if (currentState !== 'PLACED' && currentState !== 'ACCEPTED') {
        throw new AppError(
          'CANNOT_CANCEL',
          `Order cannot be cancelled while ${currentState}`,
          {
            hint: 'Orders can only be cancelled during PLACED or ACCEPTED.',
            details: { state: currentState },
          },
        );
      }

      const updated = await tx`
        UPDATE orders SET cancelled_at = ${now} WHERE id = ${orderId} RETURNING *
      `;
      return rowToOrderView(updated[0] as Record<string, unknown>, this.catalogue, now);
    });
  }
}
