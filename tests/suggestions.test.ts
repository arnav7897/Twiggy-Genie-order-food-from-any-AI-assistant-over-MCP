import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildTimeWeatherSuggestion,
  clearWeatherCache,
  fetchWeatherHint,
  getIstMealSlot,
  isOpenPrompt,
} from '../src/genie/suggestions.js';

function istDate(hour: number): Date {
  return new Date(Date.UTC(2026, 11, 24, hour, 0, 0) - 330 * 60_000);
}

describe('Time-of-day and weather suggestions (Bonus 2)', () => {
  beforeEach(() => {
    clearWeatherCache();
  });

  it('detects open/undecided prompts in English and Hinglish', () => {
    expect(isOpenPrompt('kuch bhi')).toBe(true);
    expect(isOpenPrompt('  Hungry! ')).toBe(true);
    expect(isOpenPrompt('bhook lagi hai')).toBe(true);
    expect(isOpenPrompt('kya khaye')).toBe(true);
    expect(isOpenPrompt('something nice')).toBe(false);
    expect(isOpenPrompt('add 2 butter naan')).toBe(false);
    expect(isOpenPrompt('bina moongphali')).toBe(false);
  });

  it('maps IST hours to meal slots accurately', () => {
    expect(getIstMealSlot(istDate(8))).toBe('breakfast');
    expect(getIstMealSlot(istDate(13))).toBe('lunch');
    expect(getIstMealSlot(istDate(17))).toBe('snacks');
    expect(getIstMealSlot(istDate(21))).toBe('dinner');
    expect(getIstMealSlot(istDate(1))).toBe('late_night');
  });

  it('suggests rainy picks and caches Open-Meteo for 30 min per city', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ current: { temperature_2m: 22, precipitation: 2.5, weather_code: 61 } }),
    }) as unknown as typeof fetch;

    const first = await fetchWeatherHint('Bengaluru', mockFetch, 1000);
    const second = await fetchWeatherHint('Bengaluru', mockFetch, 1000 + 60_000);
    expect(first?.condition).toBe('rainy');
    expect(first?.query).toBe('chai');
    expect(second).toEqual(first);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('falls back cleanly to time-of-day when Open-Meteo fails', async () => {
    const failingFetch = vi.fn().mockRejectedValue(new Error('network down')) as unknown as typeof fetch;
    const suggestion = await buildTimeWeatherSuggestion('Mumbai', {
      now: istDate(13),
      fetchFn: failingFetch,
    });
    expect(suggestion.slot).toBe('lunch');
    expect(suggestion.weather).toBeNull();
    expect(suggestion.query).toBe('thali');
  });
});
