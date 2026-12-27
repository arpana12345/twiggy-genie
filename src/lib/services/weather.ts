// Bonus: one idea that suits the weather in the user's city.
//
// Open-Meteo needs no key. Only the CITY CENTRE is sent, never the user's address or id.
// Weather is a nice-to-have: if the service is slow or down, there is simply no weather idea.
import type { User } from "./auth";
import { searchRestaurants } from "./catalog";
import { CITY_CENTERS } from "./rules";

export type WeatherKind = "rainy" | "hot" | "cold" | "pleasant";
export type Weather = { kind: WeatherKind; temp_c: number };

const TIMEOUT_MS = 2_500;
const FRESH_MS = 30 * 60_000;
const RETRY_MS = 60_000; // after a failure, don't make every page load wait again

/** Pure: a reading -> the kind of weather. Codes are WMO: 51-67 drizzle/rain, 80-82 showers, 95-99 storms. */
export function weatherKind(tempC: number, precipitationMm: number, code: number): WeatherKind {
  if (precipitationMm > 0 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return "rainy";
  if (tempC >= 32) return "hot";
  if (tempC <= 18) return "cold";
  return "pleasant";
}

const cache = new Map<string, { until: number; weather: Weather | null }>();

export async function weatherIn(city: string): Promise<Weather | null> {
  const hit = cache.get(city);
  if (hit && hit.until > Date.now()) return hit.weather;
  const at = CITY_CENTERS[city];
  if (!at) return null;
  let weather: Weather | null = null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${at.lat}&longitude=${at.lng}&current=temperature_2m,precipitation,weather_code`;
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const now = res.ok ? ((await res.json()) as { current?: Record<string, unknown> }).current : undefined;
    const [temp, rain, code] = [now?.temperature_2m, now?.precipitation, now?.weather_code];
    if (typeof temp === "number" && typeof rain === "number" && typeof code === "number")
      weather = { kind: weatherKind(temp, rain, code), temp_c: Math.round(temp) };
  } catch {
    // timeout or no network: no weather idea this time
  }
  cache.set(city, { until: Date.now() + (weather ? FRESH_MS : RETRY_MS), weather });
  return weather;
}

/** Dish names from the catalogue that suit each kind of weather, best first. */
const IDEAS: Record<WeatherKind, string[]> = {
  rainy: ["Vada Pav", "Pav Bhaji", "Medu Vada", "Veg Manchurian", "Millet Khichdi", "Masala Dosa"],
  hot: ["Fruit Custard", "Sprouts Chaat", "Quinoa Salad", "Bhel Puri", "Lemon Rice", "Idli Sambar"],
  cold: ["Dal Makhani", "Rogan Josh", "Millet Khichdi", "Gulab Jamun", "Aloo Paratha", "Masala Dosa"],
  pleasant: ["Pav Bhaji", "Pani Puri", "Chilli Paneer", "Masala Dosa", "Veg Hakka Noodles", "Millet Khichdi"],
};

/** The first idea for this weather that the user can really order now (safe, open, within budget). */
export async function weatherIdea(user: User, weather: Weather | null, skip: string[] = []): Promise<(Weather & { idea: string }) | null> {
  if (!weather) return null;
  for (const query of IDEAS[weather.kind]) {
    if (skip.includes(query)) continue;
    const found = await searchRestaurants(user, { query, max_price: user.budget, limit: 1 });
    if (found.result_count) return { ...weather, idea: query };
  }
  return null;
}
