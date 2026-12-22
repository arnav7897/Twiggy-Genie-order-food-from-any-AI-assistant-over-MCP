import { type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { type z } from 'zod';
import { type UserProfile } from '../domain/auth.js';
import { type CartService } from '../domain/cart.js';
import { type CatalogueIndex } from '../domain/catalogue.js';
import { type ConfirmationService } from '../domain/confirmation.js';
import { type OrderService } from '../domain/orders.js';
import { canonicalAllergens } from '../policy/allergens.js';
import { filterMenuByPolicy } from '../policy/engine.js';
import { wrapUntrustedText } from '../policy/sanitiser.js';
import { AppError, toMcpToolError } from '../shared/errors.js';
import {
  AddToCartInputSchema,
  CancelOrderInputSchema,
  GetMenuInputSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  SearchRestaurantsInputSchema,
  TOOL_NAMES,
  TrackOrderInputSchema,
  ViewCartInputSchema,
  type ToolName,
} from '../shared/schemas.js';

export interface McpToolContext {
  user: UserProfile;
  catalogue: CatalogueIndex;
  cart: CartService;
  confirmation: ConfirmationService;
  orders: OrderService;
}

export const TOOL_SCHEMAS: Record<ToolName, z.ZodObject<z.ZodRawShape>> = {
  search_restaurants: SearchRestaurantsInputSchema,
  get_menu: GetMenuInputSchema,
  add_to_cart: AddToCartInputSchema,
  view_cart: ViewCartInputSchema,
  preview_order: PreviewOrderInputSchema,
  place_order: PlaceOrderInputSchema,
  track_order: TrackOrderInputSchema,
  cancel_order: CancelOrderInputSchema,
};

export function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

export function validateToolArgs<T>(schema: z.ZodType<T>, rawArgs: unknown): T {
  const parsed = schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const field = first?.path?.join('.') || 'arguments';
    const expected =
      first && 'expected' in first ? String((first as { expected: unknown }).expected) : first?.message;
    throw new AppError('INVALID_ARGUMENT', `Invalid argument for "${field}"`, {
      hint: `Expected valid value for ${field}.`,
      details: {
        field,
        expected: expected ?? 'valid value',
        jsonRpc: -32602,
        issues: parsed.error.issues,
      },
    });
  }
  return parsed.data;
}

function okResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

export function registerTwiggyTools(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    'search_restaurants',
    {
      description: 'Search open restaurants filtered by user diet, profile allergens, and exclude[]',
      inputSchema: SearchRestaurantsInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const args = validateToolArgs(SearchRestaurantsInputSchema, rawArgs);
        const exclusions = canonicalAllergens(args.exclude ?? []);
        const candidates = ctx.catalogue.searchRestaurants(
          {
            city: args.city ?? ctx.user.city,
            cuisine: args.cuisine,
            query: args.query,
            max_price: args.max_price,
            max_eta_minutes: args.max_eta_minutes,
            include_closed: args.include_closed,
            limit: 10,
            user_lat: ctx.user.lat,
            user_lng: ctx.user.lng,
          },
          new Date(),
        );

        const limit = Math.min(Math.max(args.limit ?? 5, 1), 10);
        const restaurants = [];
        for (const r of candidates) {
          const allDishes = ctx.catalogue.getDishesForRestaurant(r.id);
          const { safe, hidden_by_profile } = filterMenuByPolicy(allDishes, ctx.user, exclusions);
          if (safe.length === 0) continue;
          const full = ctx.catalogue.getRestaurant(r.id)!;
          restaurants.push({
            ...r,
            description: wrapUntrustedText(
              full.description,
              `${full.cuisine} in ${full.city}.`,
            ),
            safe_dish_count: safe.length,
            hidden_by_profile,
          });
          if (restaurants.length >= limit) break;
        }
        return okResult({ restaurants });
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'get_menu',
    {
      description: 'Get filtered, policy-safe menu items (limit <= 8) for a restaurant',
      inputSchema: GetMenuInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const args = validateToolArgs(GetMenuInputSchema, rawArgs);
        const menu = ctx.catalogue.getMenu(args.restaurant_id, {
          veg: args.veg,
          max_price: args.max_price,
          max_spice: args.max_spice,
          query: args.query,
          limit: 8,
        });
        const fullRest = ctx.catalogue.getRestaurant(args.restaurant_id)!;
        const activeCart = await ctx.cart.getCart(ctx.user.id);
        const exclusions = canonicalAllergens([
          ...activeCart.exclusions,
          ...(args.exclude ?? []),
        ]);

        // Re-filter the full restaurant dish list for hidden_by_profile, then apply query filters
        const allDishes = ctx.catalogue.getDishesForRestaurant(args.restaurant_id);
        const { hidden_by_profile } = filterMenuByPolicy(allDishes, ctx.user, exclusions);
        const { safe: safeFiltered } = filterMenuByPolicy(menu.dishes, ctx.user, exclusions);
        const limit = Math.min(Math.max(args.limit ?? 8, 1), 8);

        return okResult({
          restaurant: {
            ...menu.restaurant,
            description: wrapUntrustedText(
              fullRest.description,
              `${fullRest.cuisine} in ${fullRest.city}.`,
            ),
          },
          dishes: safeFiltered.slice(0, limit),
          hidden_by_profile,
          total_matching: safeFiltered.length,
        });
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'add_to_cart',
    {
      description: 'Add a dish to the single-restaurant cart with L2 diet/allergen/exclusion checks',
      inputSchema: AddToCartInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const args = validateToolArgs(AddToCartInputSchema, rawArgs);
        const cart = await ctx.cart.addItem(ctx.user.id, args, new Date(), ctx.user);
        return okResult({ cart });
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'view_cart',
    {
      description: 'View current single-restaurant cart, subtotal, and active exclusions',
      inputSchema: ViewCartInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        validateToolArgs(ViewCartInputSchema, rawArgs);
        const cart = await ctx.cart.getCart(ctx.user.id);
        return okResult({ cart });
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'preview_order',
    {
      description: 'Re-validate cart (L3), compute total payable, and issue single-use confirmation_id',
      inputSchema: PreviewOrderInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const args = validateToolArgs(PreviewOrderInputSchema, rawArgs);
        const preview = await ctx.confirmation.previewOrder(ctx.user.id, { budget: args.budget });
        return okResult(preview);
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'place_order',
    {
      description: 'Atomically consume confirmation_id (L4) and place the order',
      inputSchema: PlaceOrderInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const args = validateToolArgs(PlaceOrderInputSchema, rawArgs);
        const order = await ctx.confirmation.placeOrder(ctx.user.id, args);
        return okResult({ order });
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'track_order',
    {
      description: 'Track order state computed from timestamps (R4)',
      inputSchema: TrackOrderInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const args = validateToolArgs(TrackOrderInputSchema, rawArgs);
        const order = await ctx.orders.getOrder(ctx.user.id, args.order_id);
        return okResult({ order });
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );

  server.registerTool(
    'cancel_order',
    {
      description: 'Cancel order if still PLACED or ACCEPTED (idempotent row lock)',
      inputSchema: CancelOrderInputSchema.shape,
    },
    async (rawArgs) => {
      try {
        const args = validateToolArgs(CancelOrderInputSchema, rawArgs);
        const order = await ctx.orders.cancelOrder(ctx.user.id, args.order_id);
        return okResult({ order });
      } catch (err) {
        return toMcpToolError(err);
      }
    },
  );
}
