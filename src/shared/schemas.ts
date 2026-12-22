import { z } from 'zod';
import { ERROR_CATALOGUE, type ErrorCode } from './errors.js';

export const TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

const DIET_ALIASES: Record<string, string> = {
  veg: 'veg',
  vegetarian: 'veg',
  egg: 'eggetarian',
  eggetarian: 'eggetarian',
  eggitarian: 'eggetarian',
  nonveg: 'nonveg',
  'non-veg': 'nonveg',
  non_veg: 'nonveg',
  'non veg': 'nonveg',
  jain: 'jain',
};

export const DietSchema = z.preprocess((val) => {
  if (typeof val !== 'string') return val;
  const normalized = val.normalize('NFKC').trim().toLowerCase();
  return DIET_ALIASES[normalized] ?? normalized;
}, z.enum(['veg', 'eggetarian', 'nonveg', 'jain']));

export type Diet = z.infer<typeof DietSchema>;

export const VegTypeSchema = z.enum(['veg', 'egg', 'nonveg']);
export type VegType = z.infer<typeof VegTypeSchema>;

export const ALLERGENS = [
  'gluten',
  'dairy',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
] as const;

export const AllergenSchema = z.enum(ALLERGENS);
export type Allergen = z.infer<typeof AllergenSchema>;

export const QtySchema = z.preprocess((val) => {
  if (typeof val === 'string') {
    const trimmed = val.normalize('NFKC').trim();
    if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  }
  return val;
}, z.number().int().min(1).max(10));

export const ExcludeSchema = z.array(z.string().trim().min(1)).default([]);

const errorCodes = Object.keys(ERROR_CATALOGUE) as [ErrorCode, ...ErrorCode[]];

export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.enum(errorCodes),
    message: z.string(),
    hint: z.string(),
    retryable: z.boolean(),
    details: z.record(z.unknown()),
  }),
});

export const EvalTokenRequestSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string().trim().min(1)).optional(),
  city: z.string().trim().min(1),
  budget: z.number().positive().optional(),
});

export const RestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

export type Restaurant = z.infer<typeof RestaurantSchema>;

export const DishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  price: z.number().positive(),
  prep_minutes: z.number().int().min(1),
  rating: z.number().min(0).max(5),
});

export type Dish = z.infer<typeof DishSchema>;

// Draft MCP tool input schemas (unknown keys stripped by default; finalised in Phase 2)
export const SearchRestaurantsInputSchema = z.object({
  city: z.string().trim().min(1).optional(),
  cuisine: z.string().trim().min(1).optional(),
  query: z.string().trim().min(1).optional(),
  max_price: z.number().positive().optional(),
  max_eta_minutes: z.number().int().positive().optional(),
  exclude: ExcludeSchema.optional(),
  include_closed: z.boolean().optional(),
  limit: z.number().int().min(1).max(10).optional(),
});

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().trim().min(1),
  veg: z.boolean().optional(),
  max_price: z.number().positive().optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  query: z.string().trim().min(1).optional(),
  exclude: ExcludeSchema.optional(),
  limit: z.number().int().min(1).max(8).optional(),
});

export const AddToCartInputSchema = z.object({
  dish_id: z.string().trim().min(1),
  quantity: QtySchema.default(1),
  replace_cart: z.boolean().optional(),
  exclude: ExcludeSchema.optional(),
});

export const ViewCartInputSchema = z.object({});

export const PreviewOrderInputSchema = z.object({
  budget: z.number().positive().optional(),
});

export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().trim().optional(),
  acknowledge_high_value: z.boolean().optional(),
});

export const TrackOrderInputSchema = z.object({
  order_id: z.string().trim().min(1),
});

export const CancelOrderInputSchema = z.object({
  order_id: z.string().trim().min(1),
});
