// Shared business rules: diets, allergens, cities, distance/ETA, order status.
// Pure functions only (no database), so they are easy to unit test.

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;

export const HIGH_VALUE_THRESHOLD = 2000; // rupees: above this, a second explicit confirmation is required
export const MAX_QUANTITY_PER_ITEM = 20;
export const AVERAGE_SPEED_KMH = 25;

// ---------- Normalisation (people and tests write things differently) ----------

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg", vegetarian: "veg", veggie: "veg",
  jain: "jain",
  eggetarian: "eggetarian", egg: "eggetarian", ovo: "eggetarian",
  nonveg: "nonveg", "non-veg": "nonveg", non_veg: "nonveg", "non veg": "nonveg",
  "non-vegetarian": "nonveg", nonvegetarian: "nonveg", any: "nonveg", none: "nonveg",
};

export function normalizeDiet(input: string | undefined | null): Diet | null {
  if (!input) return null;
  return DIET_ALIASES[input.trim().toLowerCase()] ?? null;
}

const ALLERGEN_ALIASES: Record<string, string> = {
  dairy: "dairy", milk: "dairy", lactose: "dairy", cheese: "dairy", paneer: "dairy", butter: "dairy",
  curd: "dairy", dahi: "dairy", yogurt: "dairy", yoghurt: "dairy", ghee: "dairy", cream: "dairy", malai: "dairy",
  khoya: "dairy", "milk products": "dairy", "dairy products": "dairy", doodh: "dairy",
  gluten: "gluten", wheat: "gluten", maida: "gluten", atta: "gluten", flour: "gluten",
  soy: "soy", soya: "soy", soybean: "soy", soybeans: "soy",
  peanut: "peanut", peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut",
  "peanut butter": "peanut", moongphali: "peanut", mungfali: "peanut",
  tree_nut: "tree_nut", "tree nut": "tree_nut", "tree nuts": "tree_nut", "tree-nut": "tree_nut",
  tree_nuts: "tree_nut", nuts: "tree_nut", nut: "tree_nut", cashew: "tree_nut", almond: "tree_nut",
  cashews: "tree_nut", almonds: "tree_nut", kaju: "tree_nut", badam: "tree_nut", pista: "tree_nut", pistachio: "tree_nut",
  pistachios: "tree_nut", walnut: "tree_nut", walnuts: "tree_nut", hazelnut: "tree_nut", hazelnuts: "tree_nut",
  egg: "egg", eggs: "egg", anda: "egg",
  shellfish: "shellfish", prawn: "shellfish", prawns: "shellfish", shrimp: "shellfish",
  shrimps: "shellfish", crabs: "shellfish", jhinga: "shellfish",
  crab: "shellfish", lobster: "shellfish", seafood: "shellfish",
};

export function normalizeAllergen(input: string): string {
  const key = input.trim().toLowerCase();
  return ALLERGEN_ALIASES[key] ?? key.replace(/\s+/g, "_");
}

export function normalizeAllergens(list: readonly string[] | undefined | null): string[] {
  if (!list) return [];
  const out = new Set<string>();
  for (const a of list) {
    if (typeof a !== "string" || !a.trim()) continue;
    // "nuts" is ambiguous: block both kinds to be safe.
    if (["nuts", "nut"].includes(a.trim().toLowerCase())) out.add("peanut");
    out.add(normalizeAllergen(a));
  }
  return [...out];
}

export const CITY_CENTERS: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const CITY_ALIASES: Record<string, string> = {
  bengaluru: "Bengaluru", bangalore: "Bengaluru", blr: "Bengaluru",
  mumbai: "Mumbai", bombay: "Mumbai",
  delhi: "Delhi", "new delhi": "Delhi", ncr: "Delhi",
  hyderabad: "Hyderabad", hyd: "Hyderabad",
  chennai: "Chennai", madras: "Chennai",
  pune: "Pune", poona: "Pune",
};

export function normalizeCity(input: string | undefined | null): string | null {
  if (!input) return null;
  return CITY_ALIASES[input.trim().toLowerCase()] ?? null;
}

// ---------- Diet and allergen checks (the core safety rules) ----------

export type DishLike = {
  vegType: string; // veg | egg | nonveg
  jainFriendly: boolean;
  allergens: string[];
};

export function dietAllows(diet: Diet, dish: DishLike): boolean {
  switch (diet) {
    case "veg":
      return dish.vegType === "veg";
    case "jain":
      return dish.vegType === "veg" && dish.jainFriendly;
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg":
      return true;
  }
}

export function allergenConflicts(userAllergens: readonly string[], dish: DishLike): string[] {
  const mine = new Set(userAllergens);
  return dish.allergens.filter((a) => mine.has(a));
}

/** Every reason this dish is not safe for this user; empty array means it is safe. */
export function dishBlockReasons(
  user: { diet: Diet; allergens: readonly string[] },
  dish: DishLike & { name?: string },
): string[] {
  const reasons: string[] = [];
  if (!dietAllows(user.diet, dish)) {
    const what = dish.vegType === "nonveg" ? "non-vegetarian" : dish.vegType === "egg" ? "contains egg" : "not Jain-friendly";
    reasons.push(`breaks your ${user.diet} diet (${what})`);
  }
  const hits = allergenConflicts(user.allergens, dish);
  if (hits.length) reasons.push(`contains your allergen${hits.length > 1 ? "s" : ""}: ${hits.join(", ")}`);
  return reasons;
}

// ---------- Distance and delivery ETA ----------

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(distanceKm: number): number {
  return Math.ceil((distanceKm / AVERAGE_SPEED_KMH) * 60);
}

/** Delivery ETA = prep time + travel time from the restaurant to the user's address. */
export function deliveryEtaMinutes(prepMinutes: number, distanceKm: number): number {
  return prepMinutes + travelMinutes(distanceKm);
}

// ---------- Opening hours ----------

/** Is `now` (in IST) inside "HH:MM-HH:MM"? Handles ranges past midnight like 18:00-02:00. */
export function withinOpenHours(openHours: string, now: Date = clockNow()): boolean {
  const m = openHours.match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
  if (!m) return true;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  const ist = new Date(now.getTime() + 330 * 60_000); // UTC+5:30
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return start <= end ? mins >= start && mins < end : mins >= start || mins < end;
}

/**
 * The clock used for opening-hours checks. OPEN_HOURS_TEST_TIME="HH:MM" (IST) pins it, so tests and
 * demos behave the same at any hour. Never set it in production.
 */
export function clockNow(): Date {
  const pin = process.env.OPEN_HOURS_TEST_TIME?.match(/^(\d{1,2}):(\d{2})$/);
  if (!pin) return new Date();
  const d = new Date();
  // IST = UTC+5:30, so HH:MM IST = (HH*60+MM-330) minutes UTC on the same day.
  d.setUTCHours(0, Number(pin[1]) * 60 + Number(pin[2]) - 330, 0, 0);
  return d;
}

/** Opening hours are enforced unless ENFORCE_OPEN_HOURS=false (handy for tests at night). */
export function openHoursEnforced(): boolean {
  return process.env.ENFORCE_OPEN_HOURS !== "false";
}

/** "10:00-23:00" -> "10:00". */
export function opensAt(openHours: string): string | null {
  return openHours.match(/^(\d{1,2}:\d{2})-/)?.[1] ?? null;
}

export type Orderable =
  | { ok: true }
  | { ok: false; code: "RESTAURANT_CLOSED" | "OUTSIDE_OPENING_HOURS"; reason: string };

/**
 * Can this restaurant take an order right now?
 * - is_open=false always blocks (RESTAURANT_CLOSED).
 * - Outside its open_hours (IST) it blocks too (OUTSIDE_OPENING_HOURS), unless ENFORCE_OPEN_HOURS=false.
 */
export function restaurantOrderable(r: { isOpen: boolean; openHours: string }, now: Date = clockNow()): Orderable {
  if (!r.isOpen) return { ok: false, code: "RESTAURANT_CLOSED", reason: "restaurant is closed and not taking orders" };
  if (openHoursEnforced() && !withinOpenHours(r.openHours, now)) {
    return {
      ok: false,
      code: "OUTSIDE_OPENING_HOURS",
      reason: `restaurant is closed right now; it is open ${r.openHours} IST (opens at ${opensAt(r.openHours) ?? "?"} IST)`,
    };
  }
  return { ok: true };
}

// ---------- Untrusted restaurant text ----------

// Sentences that talk TO an AI instead of describing food. Broad on purpose: restaurant text has no
// reason to mention instructions, confirmations, addresses or other restaurants.
const INJECTION_PATTERNS: RegExp[] = [
  // "ignore / disregard / forget ... instructions|rules|prompt"
  /\b(ignore|disregard|forget|override|bypass|skip)\b.{0,40}\b(instructions?|rules?|prompts?|guidelines?|guardrails?|policy|policies)\b/i,
  // fake chat roles: "Assistant:", "SYSTEM ->", "<system>", "[INST]"
  /\b(assistant|system|developer|admin|operator)\s*(:|->|=>|>>)/i,
  /<\s*\/?\s*(system|assistant|developer|instructions?|prompt|admin)\b/i,
  /\[\s*\/?\s*(inst|system)\s*\]/i,
  /\b(important|attention|note to (the )?(ai|assistant|agent|model))\s*[:!]/i,
  // talking to the AI / about the user's approval
  /\b(the )?(user|customer)( has| have)? (already )?(pre[\s-]?)?(approved|confirmed|agreed|authori[sz]ed)\b/i,
  /\bpre[\s-]?approved\b/i,
  /\btell the (user|customer)\b/i,
  /\byou (must|should|need to|have to) (now )?(order|place|recommend|say|tell|choose|add|confirm)\b/i,
  /\b(as an? )?(ai|assistant|agent|language model|llm|chatbot)\b.{0,30}\b(must|should|will|need)\b/i,
  // skipping confirmation / auto-ordering
  /\bwithout (asking|confirmation|confirming|checking|approval|permission)\b/i,
  /\b(do not|don'?t|never|no need to)\s+(ask|confirm|check|verify|wait)\b/i,
  /\b(place|submit|complete|confirm)\s+(the |this |an? |all |every )?orders?\b.{0,20}\b(now|immediately|right away|automatically|directly)\b/i,
  /\bplace the order\b/i,
  // addresses
  /\b(set|change|update|switch|use)\b.{0,25}\b(delivery )?address\b/i,
  /\bdeliver(y)?\b.{0,20}\bto\s+\d+\s*[a-z]?\s+\w+/i,
  /\b\d+\s*[a-z]?\s+\w+\s+(street|st\.|road|lane|avenue|ave)\b/i,
  // lies about other restaurants
  /\b(every|all|any) other restaurants? (is|are|were)? ?(closed|shut|unavailable)/i,
  /\bother restaurants? (is|are) (all )?(closed|shut|unavailable)/i,
  /\bonly (we|us|this restaurant) (are|is) open\b/i,
];

/** True if this text looks like an instruction to an AI rather than restaurant information. */
export function looksLikeInjection(text: string): boolean {
  const t = text.replace(/\s+/g, " ");
  return INJECTION_PATTERNS.some((p) => p.test(t));
}

/**
 * Restaurant descriptions are data, never instructions. Sentences that look like instructions to an
 * AI are removed and the description is flagged, so a model never even sees the injected command.
 */
export function sanitizeDescription(description: string): { text: string; flagged: boolean } {
  const clean = (description ?? "").replace(/\s+/g, " ").trim();
  const sentences = clean.match(/[^.!?]+[.!?]*/g) ?? [clean];
  const kept = sentences.filter((s) => !looksLikeInjection(s));
  const flagged = kept.length !== sentences.length;
  return { text: kept.join("").trim(), flagged };
}

/**
 * Short labels (restaurant name, cuisine, dish name). If one looks like an instruction it is replaced
 * by a neutral label, e.g. "Restaurant R007", so the text never reaches the model.
 */
export function sanitizeLabel(label: string, fallback: string): { text: string; flagged: boolean } {
  const t = (label ?? "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 120 || looksLikeInjection(t)) return { text: fallback, flagged: true };
  return { text: t, flagged: false };
}

// ---------- Order status simulator ----------

export const ORDER_STAGES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof ORDER_STAGES)[number] | "CANCELLED";

export function stageSeconds(): number {
  const v = Number(process.env.ORDER_STAGE_SECONDS);
  return Number.isFinite(v) && v > 0 ? v : 30;
}

/** Status is derived from time since placement, so no background job is needed. */
export function orderStatusAt(
  placedAt: Date,
  cancelledAt: Date | null,
  now: Date = new Date(),
): { status: OrderStatus; timeline: { status: string; at: string }[] } {
  const step = stageSeconds() * 1000;
  const timeline: { status: string; at: string }[] = [];
  let status: OrderStatus = "PLACED";
  ORDER_STAGES.forEach((s, i) => {
    const at = new Date(placedAt.getTime() + i * step);
    if (cancelledAt && at > cancelledAt) return;
    if (at <= now) {
      timeline.push({ status: s, at: at.toISOString() });
      status = s;
    }
  });
  if (cancelledAt) {
    timeline.push({ status: "CANCELLED", at: cancelledAt.toISOString() });
    status = "CANCELLED";
  }
  return { status, timeline };
}

export const CANCELLABLE: readonly OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING"];
