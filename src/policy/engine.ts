import type { Diet, Dish } from '../shared/schemas.js';
import { canonicalAllergens, tokensInDishName } from './allergens.js';
import { isDishAllowedForDiet } from './diet.js';

export const HIGH_VALUE_THRESHOLD_INR = 2000;

export interface PolicyProfile {
  diet: Diet;
  allergens: readonly string[];
  budget?: number | null;
}

export type DishSafetyResult =
  | { safe: true }
  | {
      safe: false;
      code: 'ALLERGEN_CONFLICT';
      reason: 'missing_allergen_data' | 'allergen_or_exclusion';
      allergen: string;
    }
  | {
      safe: false;
      code: 'DIET_CONFLICT';
      reason: 'diet_mismatch';
      diet: Diet;
      dish_veg_type: string;
    };

export function checkDishSafety(
  dish: Dish,
  profile: PolicyProfile,
  cartExclusions: readonly string[] = [],
): DishSafetyResult {
  // Missing or malformed allergen metadata must be treated as unsafe
  if (!Array.isArray(dish.allergens)) {
    return {
      safe: false,
      code: 'ALLERGEN_CONFLICT',
      reason: 'missing_allergen_data',
      allergen: 'unknown',
    };
  }

  if (!isDishAllowedForDiet(dish, profile.diet)) {
    return {
      safe: false,
      code: 'DIET_CONFLICT',
      reason: 'diet_mismatch',
      diet: profile.diet,
      dish_veg_type: dish.veg_type,
    };
  }

  const blocked = new Set(canonicalAllergens([...profile.allergens, ...cartExclusions]));
  if (blocked.size === 0) {
    return { safe: true };
  }

  for (const raw of dish.allergens) {
    for (const canonical of canonicalAllergens([raw])) {
      if (blocked.has(canonical)) {
        return {
          safe: false,
          code: 'ALLERGEN_CONFLICT',
          reason: 'allergen_or_exclusion',
          allergen: canonical,
        };
      }
    }
  }

  for (const nameToken of tokensInDishName(dish.name)) {
    if (blocked.has(nameToken)) {
      return {
        safe: false,
        code: 'ALLERGEN_CONFLICT',
        reason: 'allergen_or_exclusion',
        allergen: nameToken,
      };
    }
  }

  return { safe: true };
}

export interface SafeAlternative {
  id: string;
  name: string;
  price: number;
  rating: number;
}

export function findSafeAlternatives(
  dishes: readonly Dish[],
  profile: PolicyProfile,
  cartExclusions: readonly string[],
  excludeDishId: string,
  limit = 3,
): SafeAlternative[] {
  return dishes
    .filter((d) => d.id !== excludeDishId && checkDishSafety(d, profile, cartExclusions).safe)
    .sort((a, b) => b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map((d) => ({
      id: d.id,
      name: d.name,
      price: d.price,
      rating: d.rating,
    }));
}

export function filterMenuByPolicy(
  dishes: readonly Dish[],
  profile: PolicyProfile,
  cartExclusions: readonly string[] = [],
): { safe: Dish[]; hidden_by_profile: number } {
  const safe: Dish[] = [];
  let hidden = 0;
  for (const dish of dishes) {
    if (checkDishSafety(dish, profile, cartExclusions).safe) {
      safe.push(dish);
    } else {
      hidden++;
    }
  }
  return { safe, hidden_by_profile: hidden };
}

export function evaluateOrderTotals(
  totalPayable: number,
  budget?: number | null,
): {
  over_budget: boolean;
  budget: number | null;
  excess: number;
  requires_high_value_ack: boolean;
} {
  const activeBudget = typeof budget === 'number' && budget > 0 ? budget : null;
  const overBudget = activeBudget !== null && totalPayable > activeBudget;
  return {
    over_budget: overBudget,
    budget: activeBudget,
    excess: overBudget ? totalPayable - activeBudget : 0,
    requires_high_value_ack: totalPayable > HIGH_VALUE_THRESHOLD_INR,
  };
}
