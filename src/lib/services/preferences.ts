// G2 "your usual": what this user orders most, worked out from their past orders.
//
// Nothing extra is stored: the orders table already is the memory. Each past dish goes through TODAY's
// rules again, so a dish that no longer fits (a new allergy, another diet, another city) is never offered.
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { orders, type OrderItemSnapshot } from "@/lib/db/schema";
import type { User } from "./auth";
import { getCatalog, searchRestaurants, type Dish, type Restaurant } from "./catalog";
import { clockNow, dishBlockReasons, restaurantOrderable } from "./rules";

const ORDERS_LOOKED_AT = 30;
const MAX_USUALS = 3;

export type Usual = {
  dish_id: string;
  dish: string;
  restaurant_id: string;
  restaurant: string;
  price: number;
  times_ordered: number;
  can_order_now: boolean;
};

/** Pure: past orders (newest first) -> the dishes ordered most. Ties go to the most recent one. */
export function rankUsuals(
  user: User,
  past: { items: Pick<OrderItemSnapshot, "dish_id">[] }[],
  cat: { dishes: Map<string, Dish>; restaurants: Map<string, Restaurant> },
): Usual[] {
  const times = new Map<string, number>(); // keeps insertion order = most recent first
  for (const o of past) for (const id of new Set(o.items.map((i) => i.dish_id))) times.set(id, (times.get(id) ?? 0) + 1);

  const out: Usual[] = [];
  for (const [id, n] of [...times].sort((a, b) => b[1] - a[1])) {
    const d = cat.dishes.get(id);
    const r = d && cat.restaurants.get(d.restaurantId);
    if (!d || !r || r.city !== user.city || dishBlockReasons(user, d).length) continue;
    out.push({
      dish_id: d.id,
      dish: d.name,
      restaurant_id: r.id,
      restaurant: r.name,
      price: d.price,
      times_ordered: n,
      can_order_now: restaurantOrderable(r).ok,
    });
    if (out.length === MAX_USUALS) break;
  }
  return out;
}

export async function getUsuals(user: User): Promise<Usual[]> {
  const [cat, past] = await Promise.all([
    getCatalog(),
    db
      .select({ items: orders.items })
      .from(orders)
      .where(and(eq(orders.userId, user.id), isNull(orders.cancelledAt)))
      .orderBy(desc(orders.placedAt))
      .limit(ORDERS_LOOKED_AT),
  ]);
  return rankUsuals(user, past, cat);
}

// ---------- Suggestions by time of day ----------

export type Meal = "breakfast" | "lunch" | "evening snack" | "dinner" | "late-night bite";

/** Which meal it is in IST. Uses the app's one clock (clockNow), like opening hours do. */
export function mealAt(now: Date = clockNow()): Meal {
  const hour = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "evening snack";
  if (hour >= 19 && hour < 23) return "dinner";
  return "late-night bite";
}

/** Dish names from the catalogue that suit each meal, best first. */
const IDEAS: Record<Meal, string[]> = {
  breakfast: ["Idli Sambar", "Masala Dosa", "Aloo Paratha", "Rava Upma", "Medu Vada", "Fruit Custard"],
  lunch: ["Veg Thali", "Biryani", "Dal Makhani", "Lemon Rice", "Jeera Rice"],
  "evening snack": ["Vada Pav", "Pani Puri", "Bhel Puri", "Pav Bhaji", "Medu Vada"],
  dinner: ["Biryani", "Butter Chicken", "Dal Makhani", "Paneer Butter Masala", "Masala Dosa"],
  "late-night bite": ["Biryani", "Fried Rice", "Kathi Roll", "Gulab Jamun"],
};

/** Up to 2 ideas for this time of day that this user can really order now (safe, open, within budget). */
export async function mealSuggestions(user: User, now: Date = clockNow()): Promise<{ meal: Meal; ideas: string[] }> {
  const meal = mealAt(now);
  const ideas: string[] = [];
  for (const query of IDEAS[meal]) {
    const found = await searchRestaurants(user, { query, max_price: user.budget, limit: 1 });
    if (found.result_count) ideas.push(query);
    if (ideas.length === 2) break;
  }
  return { meal, ideas };
}
