import type { Diet, Dish } from '../shared/schemas.js';

export function isDishAllowedForDiet(
  dish: Pick<Dish, 'veg_type' | 'jain_friendly'>,
  diet: Diet,
): boolean {
  switch (diet) {
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'veg':
      return dish.veg_type === 'veg';
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
      return true;
  }
}
