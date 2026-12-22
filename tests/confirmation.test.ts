import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import { AuthService } from '../src/domain/auth.js';
import { CartService } from '../src/domain/cart.js';
import { CatalogueIndex } from '../src/domain/catalogue.js';
import { ConfirmationService } from '../src/domain/confirmation.js';
import { loadEnv } from '../src/shared/env.js';

loadEnv();

const DATABASE_URL = process.env.DATABASE_URL;
const runIntegration = Boolean(DATABASE_URL);

describe.skipIf(!runIntegration)('Atomic confirmation gate (L3/L4)', () => {
  let db: Db;
  let catalogue: CatalogueIndex;
  let auth: AuthService;
  let cart: CartService;
  let confirmation: ConfirmationService;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    db = createDb(DATABASE_URL!);
    await migrate(db);
    catalogue = await CatalogueIndex.fromDb(db);
    auth = new AuthService(db, process.env.TOKEN_PEPPER ?? 'test-pepper');
    cart = new CartService(db, catalogue);
    confirmation = new ConfirmationService(db, catalogue, auth, cart, 1);
  }, 30_000);

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db`DELETE FROM users WHERE id = ANY(${createdUserIds})`;
    }
    await db.end();
  }, 15_000);

  async function newEvalUser(diet: 'veg' | 'nonveg' | 'jain' = 'veg', budget?: number) {
    const res = await auth.createEvalToken({ diet, city: 'Bengaluru', budget });
    createdUserIds.push(res.user.id);
    return res.user;
  }

  function findOpenVegDish(minPrice = 0) {
    const rests = catalogue.searchRestaurants({ city: 'Bengaluru', limit: 10 });
    for (const r of rests) {
      const dishes = catalogue.getDishesForRestaurant(r.id);
      const match = dishes.find((d) => d.veg_type === 'veg' && d.price >= minPrice);
      if (match) return { restaurantId: r.id, dish: match };
    }
    throw new Error('No open veg dish found');
  }

  it('covers CONFIRMATION_REQUIRED, _NOT_FOUND, _EXPIRED, _STALE, and _ALREADY_USED', async () => {
    const userA = await newEvalUser('veg', 100);
    const userB = await newEvalUser('veg');
    const { dish } = findOpenVegDish();

    await cart.addItem(userA.id, { dish_id: dish.id, quantity: 1 }, new Date(), userA);
    const preview = await confirmation.previewOrder(userA.id);
    expect(preview.confirmation_id.startsWith('cnf_')).toBe(true);
    expect(preview.warnings[0]?.code).toBe('OVER_BUDGET');

    // Missing confirmation_id
    await expect(confirmation.placeOrder(userA.id, {})).rejects.toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
    });

    // Forged confirmation_id
    await expect(
      confirmation.placeOrder(userA.id, { confirmation_id: 'cnf_forged' }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_NOT_FOUND' });

    // Other user's confirmation_id
    await expect(
      confirmation.placeOrder(userB.id, { confirmation_id: preview.confirmation_id }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_NOT_FOUND' });

    // Expired confirmation (6 min later)
    await expect(
      confirmation.placeOrder(userA.id, {
        confirmation_id: preview.confirmation_id,
        now: new Date(Date.now() + 6 * 60_000),
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });

    // Stale confirmation (cart edited after preview)
    await cart.addItem(userA.id, { dish_id: dish.id, quantity: 1 }, new Date(), userA);
    await expect(
      confirmation.placeOrder(userA.id, { confirmation_id: preview.confirmation_id }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_STALE' });

    // Fresh preview -> place -> reuse fails with CONFIRMATION_ALREADY_USED (+order_id)
    const fresh = await confirmation.previewOrder(userA.id);
    const placed = await confirmation.placeOrder(userA.id, {
      confirmation_id: fresh.confirmation_id,
    });
    expect(placed.state).toBe('PLACED');

    await expect(
      confirmation.placeOrder(userA.id, { confirmation_id: fresh.confirmation_id }),
    ).rejects.toMatchObject({
      code: 'CONFIRMATION_ALREADY_USED',
      details: { order_id: placed.id },
    });
  }, 25_000);

  it('requires second ack above ₹2,000 and re-checks profile changes at preview', async () => {
    const user = await newEvalUser('nonveg');
    const { dish } = findOpenVegDish(250);

    // Qty 9 * >=250 = >=2,250 (> ₹2,000)
    await cart.addItem(user.id, { dish_id: dish.id, quantity: 9 }, new Date(), user);
    const preview = await confirmation.previewOrder(user.id);
    expect(preview.requires_high_value_ack).toBe(true);
    expect(preview.total_payable).toBeGreaterThan(2000);

    await expect(
      confirmation.placeOrder(user.id, { confirmation_id: preview.confirmation_id }),
    ).rejects.toMatchObject({ code: 'HIGH_VALUE_CONFIRMATION_REQUIRED' });

    // Succeeds with acknowledge_high_value: true
    const order = await confirmation.placeOrder(user.id, {
      confirmation_id: preview.confirmation_id,
      acknowledge_high_value: true,
    });
    expect(order.total_payable).toBe(preview.total_payable);

    // Profile changed between add and preview -> blocked at preview
    const nonVegRest = catalogue.searchRestaurants({ city: 'Bengaluru', limit: 20 });
    let nonVegDishId = '';
    for (const r of nonVegRest) {
      const found = catalogue
        .getDishesForRestaurant(r.id)
        .find((d) => d.veg_type === 'nonveg');
      if (found) {
        nonVegDishId = found.id;
        break;
      }
    }
    expect(nonVegDishId).not.toBe('');

    await cart.addItem(user.id, { dish_id: nonVegDishId, quantity: 1 }, new Date(), user);
    await auth.updateProfile(user.id, { diet: 'veg' });
    await expect(confirmation.previewOrder(user.id)).rejects.toMatchObject({
      code: 'DIET_CONFLICT',
    });
  }, 25_000);
});
