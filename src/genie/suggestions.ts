import { CITY_CENTROIDS } from '../domain/catalogue.js';

export type MealSlot = 'breakfast' | 'lunch' | 'snacks' | 'dinner' | 'late_night';

export interface WeatherHint {
  condition: 'rainy' | 'hot' | 'mild';
  temperatureC: number;
  label: string;
  query: string | null;
}

export interface Suggestion {
  slot: MealSlot;
  query: string;
  reason: string;
  weather: WeatherHint | null;
}

const IST_OFFSET_MS = 330 * 60_000;
const WEATHER_CACHE_TTL_MS = 30 * 60_000;

const OPEN_PROMPT_RE =
  /^(?:kuch\s+bhi|kuch\s+accha|anything|hungry|bhook\s+lagi(?:\s+hai)?|surprise\s+me|recommend(?:\s+something)?|kya\s+khaye|kya\s+mangwaun|what\s+should\s+i\s+eat)[.!?]*$/i;

const SLOT_QUERIES: Record<MealSlot, { query: string; label: string }> = {
  breakfast: { query: 'dosa', label: 'breakfast time' },
  lunch: { query: 'thali', label: 'lunch time' },
  snacks: { query: 'chaat', label: 'evening snack time' },
  dinner: { query: 'paneer', label: 'dinner time' },
  late_night: { query: 'biryani', label: 'late-night cravings' },
};

const weatherCache = new Map<string, { value: WeatherHint; expiresAt: number }>();

export function isOpenPrompt(text: string): boolean {
  return OPEN_PROMPT_RE.test(text.normalize('NFKC').trim());
}

export function getIstMealSlot(now = new Date()): MealSlot {
  const istHour = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  if (istHour >= 5 && istHour < 11) return 'breakfast';
  if (istHour >= 11 && istHour < 16) return 'lunch';
  if (istHour >= 16 && istHour < 19) return 'snacks';
  if (istHour >= 19 && istHour < 23) return 'dinner';
  return 'late_night';
}

export function clearWeatherCache(): void {
  weatherCache.clear();
}

export async function fetchWeatherHint(
  city: string,
  fetchFn: typeof fetch = fetch,
  now = Date.now(),
): Promise<WeatherHint | null> {
  const key = city.trim().toLowerCase();
  const cached = weatherCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const coords = Object.entries(CITY_CENTROIDS).find(([c]) => c.toLowerCase() === key)?.[1];
  if (!coords) return null;

  try {
    const [lat, lng] = coords;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation,weather_code`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      current?: { temperature_2m?: number; precipitation?: number; weather_code?: number };
    };
    const temp = Number(data.current?.temperature_2m ?? 25);
    const precip = Number(data.current?.precipitation ?? 0);
    const code = Number(data.current?.weather_code ?? 0);

    let hint: WeatherHint;
    if (precip > 0 || code >= 51) {
      hint = { condition: 'rainy', temperatureC: temp, label: 'rainy weather', query: 'chai' };
    } else if (temp >= 32) {
      hint = { condition: 'hot', temperatureC: temp, label: 'warm weather', query: 'healthy' };
    } else {
      hint = { condition: 'mild', temperatureC: temp, label: 'pleasant weather', query: null };
    }

    weatherCache.set(key, { value: hint, expiresAt: now + WEATHER_CACHE_TTL_MS });
    return hint;
  } catch {
    return null;
  }
}

export async function buildTimeWeatherSuggestion(
  city: string,
  opts: { now?: Date; fetchFn?: typeof fetch } = {},
): Promise<Suggestion> {
  const slot = getIstMealSlot(opts.now);
  const slotMeta = SLOT_QUERIES[slot];
  const weather = await fetchWeatherHint(city, opts.fetchFn);

  if (weather?.query) {
    return {
      slot,
      query: weather.query,
      reason: `${slotMeta.label} + ${weather.label} (${Math.round(weather.temperatureC)}°C)`,
      weather,
    };
  }
  return {
    slot,
    query: slotMeta.query,
    reason: slotMeta.label,
    weather,
  };
}
