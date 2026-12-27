// Tests for the later features: usual order (G2), live tracking over SSE (G3), time-of-day and weather ideas,
// Hinglish yes/no, everyday allergen names. No Gemini calls.
//
//   npm run test:extras               # everything (the http part needs the app: BASE_URL)
//   npm run test:extras -- unit       # pure rules only, no database
//   npm run test:extras -- db | http
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
process.env.DEBUG ??= "false";
process.env.GUARD_LOG ??= "quiet";
process.env.OPEN_HOURS_TEST_TIME ??= "13:00";

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const want = (process.argv[2] ?? "all").toLowerCase();
const runs = (name: string) => want === "all" || want === name;

let passed = 0;
let failed = 0;
function check(name: string, ok: unknown, info?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${!ok && info !== undefined ? `  -> ${JSON.stringify(info).slice(0, 300)}` : ""}`);
}
const section = (t: string) => console.log(`\n=== ${t} ===`);
const ist = (hhmm: string) => new Date(`2026-12-27T${hhmm}:00+05:30`);

async function unit() {
  const { isClearYes } = await import("../src/lib/genie/yes-gate");
  const { normalizeAllergens } = await import("../src/lib/services/rules");
  const { mealAt, rankUsuals } = await import("../src/lib/services/preferences");
  const { speakable } = await import("../src/components/chat/voice");
  const { latestOrderCallId } = await import("../src/lib/client/chat-display");

  section("Hinglish / Hindi: clear yes");
  for (const t of ["haan", "haan bhai kar do", "bilkul", "haan order kar do", "theek hai mangwa do", "ji haan", "haan ji bhej do", "हाँ", "हां कर दो", "ठीक है ऑर्डर कर दो।"])
    check(`yes: "${t}"`, isClearYes(t));
  section("Hinglish / Hindi: NOT a clear yes");
  for (const t of ["nahi", "abhi nahi", "mat karo", "cancel kar do", "change kar do", "kam kar do", "rehne do", "do plate kar do", "haan par paneer hata do", "ruko", "ek aur kar do", "नहीं", "मत करो", "रुको", "हाँ लेकिन कम तीखा", "kya kar do"])
    check(`not yes: "${t}"`, !isClearYes(t));

  section("Everyday allergen names");
  for (const [said, means] of Object.entries({ ghee: "dairy", curd: "dairy", Dahi: "dairy", yogurt: "dairy", maida: "gluten", kaju: "tree_nut", walnuts: "tree_nut", moongphali: "peanut", "peanut butter": "peanut", anda: "egg", jhinga: "shellfish" }))
    check(`${said} -> ${means}`, normalizeAllergens([said]).includes(means), normalizeAllergens([said]));

  section("Meal of the day (IST)");
  for (const [t, meal] of Object.entries({ "05:00": "breakfast", "10:59": "breakfast", "11:00": "lunch", "15:59": "lunch", "16:00": "evening snack", "19:00": "dinner", "22:59": "dinner", "23:00": "late-night bite", "02:00": "late-night bite" }))
    check(`${t} -> ${meal}`, mealAt(ist(t)) === meal, mealAt(ist(t)));

  section("Weather");
  const { weatherIn, weatherKind } = await import("../src/lib/services/weather");
  for (const [temp, rain, code, kind] of [[24, 0.4, 3, "rainy"], [24, 0, 61, "rainy"], [35, 0, 95, "rainy"], [32, 0, 0, "hot"], [18, 0, 1, "cold"], [23, 0, 1, "pleasant"], [23, 0, 45, "pleasant"]] as const)
    check(`${temp} C, ${rain} mm, code ${code} -> ${kind}`, weatherKind(temp, rain, code) === kind, weatherKind(temp, rain, code));
  const realFetch = globalThis.fetch;
  let calls = 0;
  let asked = "";
  try {
    globalThis.fetch = async (u) => (calls++, (asked = String(u)), Response.json({ current: { temperature_2m: 34.6, precipitation: 0, weather_code: 0 } }));
    const hot = await weatherIn("Delhi");
    await weatherIn("Delhi");
    check("reads the service, then uses its cache", hot?.kind === "hot" && hot.temp_c === 35 && calls === 1, { hot, calls });
    check("sends only the city centre", asked.includes("latitude=28.6139&longitude=77.209&"), asked);
    globalThis.fetch = async () => { throw new Error("offline"); };
    check("service down -> no weather, no crash", (await weatherIn("Pune")) === null);
    globalThis.fetch = async () => Response.json({ surprise: true });
    check("unexpected answer -> no weather", (await weatherIn("Chennai")) === null);
  } finally {
    globalThis.fetch = realFetch;
  }

  section("Usual: ranking and safety");
  type Args = Parameters<typeof rankUsuals>;
  const r = (id: string, city: string) => [id, { id, name: `Place ${id}`, city, isOpen: true, openHours: "00:00-23:59" }] as const;
  const d = (id: string, restaurantId: string, allergens: string[] = [], vegType = "veg") => [id, { id, restaurantId, name: `Dish ${id}`, vegType, jainFriendly: false, allergens, price: 100 }] as const;
  const cat = {
    restaurants: new Map([r("R1", "Pune"), r("R2", "Mumbai")]),
    dishes: new Map([d("A", "R1"), d("B", "R1", ["peanut"]), d("C", "R1", [], "nonveg"), d("M", "R2"), d("E", "R1")]),
  } as unknown as Args[2];
  const me = (diet: string, allergens: string[] = []) => ({ city: "Pune", diet, allergens }) as unknown as Args[0];
  const order = (...ids: string[]) => ({ items: ids.map((dish_id) => ({ dish_id })) });
  const ids = (u: { dish_id: string }[]) => u.map((x) => x.dish_id).join();
  const past = [order("E"), order("A", "B"), order("A", "C", "M"), order("B", "C", "M"), order("C")];
  check("most ordered first, other cities left out", ids(rankUsuals(me("nonveg"), past, cat)) === "C,A,B", rankUsuals(me("nonveg"), past, cat));
  check("a NEW peanut allergy removes the old favourite", !ids(rankUsuals(me("nonveg", ["peanut"]), past, cat)).includes("B"));
  check("switching to veg removes the meat dish", !ids(rankUsuals(me("veg"), past, cat)).includes("C"));
  check("no past orders -> no usual", rankUsuals(me("veg"), [], cat).length === 0);
  check("a dish that left the catalogue is skipped", rankUsuals(me("veg"), [order("GONE")], cat).length === 0);

  section("Chat helpers");
  check("read-aloud text has no markdown", speakable("**Total:** ₹1,250\n- Dosa `x2`") === "Total: 1,250 rupees Dosa x2", speakable("**Total:** ₹1,250\n- Dosa `x2`"));
  const part = (id: string, type: string, output: unknown) => ({ id: `m${id}`, role: "assistant", parts: [{ type, toolCallId: id, state: "output-available", output }] });
  const chat = [part("1", "tool-place_order", { order_id: "ORD-1" }), part("2", "tool-track_order", { order_id: "ORD-1" }), part("3", "tool-track_order", { error: { code: "NOT_FOUND" } })];
  check("only the newest real order card is live", latestOrderCallId(chat as never) === "2", latestOrderCallId(chat as never));
}

async function database() {
  const { createEvalUser, updateProfile } = await import("../src/lib/services/auth");
  const { addToCart, viewCart } = await import("../src/lib/services/cart");
  const { previewOrder, placeOrder, cancelOrder } = await import("../src/lib/services/orders");
  const { getUsuals, mealSuggestions } = await import("../src/lib/services/preferences");
  const { searchRestaurants, getCatalog } = await import("../src/lib/services/catalog");
  const { buildGeniePrompt } = await import("../src/lib/genie/prompt");

  section("Usual from real orders");
  const { user } = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
  check("new user: none", (await getUsuals(user)).length === 0);
  const catalog = await getCatalog();
  const found = await searchRestaurants(user, { query: "Chilli Paneer", limit: 1 });
  const id = found.restaurants[0].top_matching_dishes[0].id;
  const buy = async () => {
    await addToCart(user, { dish_id: id });
    return placeOrder(user, { confirmation_id: (await previewOrder(user)).confirmation_id });
  };
  const o1 = await buy();
  const o2 = await buy();
  let u = await getUsuals(user);
  check("ordered twice -> it is the usual (2)", u[0]?.dish_id === id && u[0].times_ordered === 2, u);
  await cancelOrder(user, o1.order_id);
  u = await getUsuals(user);
  check("a cancelled order does not count", u[0]?.times_ordered === 1, u);
  const prompt = buildGeniePrompt(user, await viewCart(user), ist("13:00"), u);
  check("Genie's prompt names the usual", prompt.includes(`(${id}) from`) && prompt.includes("lunch time"));
  const allergic = await updateProfile(user, { allergens: catalog.dishes.get(id)!.allergens });
  check("becoming allergic to it -> no longer offered", !(await getUsuals(allergic)).some((x) => x.dish_id === id));
  await cancelOrder(user, o2.order_id);

  section("Time-of-day ideas can really be ordered");
  for (const diet of ["jain", "nonveg"])
    for (const t of ["08:00", "13:00", "17:00", "20:00"]) {
      const { user: p } = await createEvalUser({ diet, allergens: ["peanut"], city: "Mumbai", budget: 300 });
      const s = await mealSuggestions(p, ist(t));
      const real = await Promise.all(s.ideas.map((q) => searchRestaurants(p, { query: q, max_price: 300 })));
      check(`${diet} at ${t}: ${s.meal} -> ${s.ideas.join(", ") || "(none fit)"}`, real.every((x) => x.result_count > 0), s);
    }
}

async function weatherIdeas() {
  const { createEvalUser } = await import("../src/lib/services/auth");
  const { searchRestaurants } = await import("../src/lib/services/catalog");
  const { weatherIdea } = await import("../src/lib/services/weather");
  section("Weather ideas can really be ordered");
  for (const [diet, allergens] of [["jain", ["peanut"]], ["veg", ["gluten"]]] as const) {
    const { user } = await createEvalUser({ diet, allergens: [...allergens], city: "Bengaluru", budget: 300 });
    for (const kind of ["rainy", "hot", "cold", "pleasant"] as const) {
      const w = await weatherIdea(user, { kind, temp_c: 25 });
      const ok = !w || (await searchRestaurants(user, { query: w.idea, max_price: 300 })).result_count > 0;
      check(`${diet}, no ${allergens}, ${kind} -> ${w?.idea ?? "(none fit)"}`, ok, w);
      if (w) check("  ... an idea already shown is not repeated", (await weatherIdea(user, { kind, temp_c: 25 }, [w.idea]))?.idea !== w.idea);
    }
  }
}

async function http() {
  if (!(await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false))) {
    console.log(`\n  SKIP  http: the app is not running at ${BASE}`);
    return;
  }
  section(`Live tracking over SSE (${BASE})`);
  const newToken = async () =>
    (await (await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }) })).json()).token as string;
  const token = await newToken();
  const call = async (method: string, path: string, body?: unknown, t = token) => {
    const r = await fetch(BASE + path, { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json() };
  };
  const found = await call("GET", "/api/restaurants?query=paneer&limit=1");
  await call("POST", "/api/cart/items", { dish_id: found.json.restaurants[0].top_matching_dishes[0].id });
  const preview = await call("POST", "/api/orders/preview");
  const placed = await call("POST", "/api/orders", { confirmation_id: preview.json.confirmation_id });
  const path = `/api/orders/${placed.json.order_id}/stream`;

  check("no token -> 401", (await fetch(BASE + path)).status === 401);
  check("another user's order -> 404", (await call("GET", path, undefined, await newToken())).status === 404);

  const res = await fetch(BASE + path, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(58_000) });
  check("is an event stream", res.headers.get("content-type")?.startsWith("text/event-stream"));
  const seen: string[] = [];
  let cancelled = false;
  let buffer = "";
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    const events = buffer.split("\n\n");
    buffer = events.pop()!;
    for (const e of events) {
      const data = e.match(/^data: (.*)$/m)?.[1];
      if (data) seen.push(JSON.parse(data).status);
    }
    if (seen.includes("ACCEPTED") && !cancelled) {
      cancelled = true;
      await call("POST", `/api/orders/${placed.json.order_id}/cancel`);
    }
  }
  check("pushes PLACED -> ACCEPTED -> CANCELLED by itself, then closes", seen.join() === "PLACED,ACCEPTED,CANCELLED", seen);

  section("GET /api/suggestions");
  const s = await call("GET", "/api/suggestions");
  check("meal + ideas + usuals", s.status === 200 && typeof s.json.meal === "string" && Array.isArray(s.json.ideas) && Array.isArray(s.json.usuals), s);
  check("weather is an idea or null", s.json.weather === null || typeof s.json.weather?.idea === "string", s.json.weather);
  check("no token -> 401", (await fetch(`${BASE}/api/suggestions`)).status === 401);
}

async function main() {
  if (runs("unit")) await unit();
  if (runs("db")) {
    await database();
    await weatherIdeas();
  }
  if (runs("http")) await http();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
