// Shared tool checks for the MCP server, used by:
//   scripts/test-mcp-steps.ts  -> official client over an in-memory link (no HTTP)
//   scripts/smoke-mcp.ts       -> official client over real HTTP (/mcp), like the judges
//
// Two test users (created by the caller):
//   alice: veg, peanut allergy, Bengaluru, budget 500
//   bob  : nonveg, no allergens, Bengaluru, budget 5000
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

export type Check = (name: string, cond: unknown, detail?: unknown) => void;
export type R = { isError: boolean; data: any; text: string };

/** Successful results that don't match the tool's full output schema (checked at the end). */
const schemaMisses: string[] = [];
const toolsSeenOk = new Set<string>();

export async function call(c: Client, name: string, args: Record<string, unknown> = {}): Promise<R> {
  const r: any = await c.callTool({ name, arguments: args });
  if (!r.isError) {
    const { getTool } = await import("../../src/lib/tools/registry");
    const { successSchema } = await import("../../src/lib/tools/output-schemas");
    const parsed = successSchema(getTool(name)!.output).safeParse(r.structuredContent);
    toolsSeenOk.add(name);
    if (!parsed.success) schemaMisses.push(`${name}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  return { isError: Boolean(r.isError), data: r.structuredContent, text: r.content?.[0]?.text ?? "" };
}
const code = (r: R) => r.data?.error?.code;

export const EXPECTED_TOOLS = [
  "add_to_cart", "cancel_order", "clear_cart", "get_menu", "list_orders", "place_order",
  "preview_order", "search_restaurants", "track_order", "update_cart_item", "view_cart",
];

export async function runToolChecks(opts: {
  A: Client; // alice's connection
  B: Client; // bob's connection
  check: Check;
  section: (title: string) => void;
  /** Makes a confirmation id expire (needs DB access). Omit to skip that check. */
  expireConfirmation?: (id: string) => Promise<void>;
}) {
  const { A, B, check, section, expireConfirmation } = opts;
  const { getCatalog } = await import("../../src/lib/services/catalog");

  // ------------------------------------------------------------ discovery
  section("tools + instructions");
  const { tools } = await A.listTools();
  const names = tools.map((x) => x.name).sort();
  check("lists exactly the 11 tools", JSON.stringify(names) === JSON.stringify(EXPECTED_TOOLS), names);
  check("every tool has a description", tools.every((x) => (x.description ?? "").length > 30));
  check("every tool has an input schema", tools.every((x) => x.inputSchema?.type === "object"));
  check("every tool has a typed output schema (plus the error shape)",
    tools.every((x) => x.outputSchema?.type === "object" && Object.keys(x.outputSchema.properties ?? {}).length > 2 && "error" in (x.outputSchema.properties ?? {})),
    tools.filter((x) => !x.outputSchema).map((x) => x.name));
  const ann = (n: string) => tools.find((x) => x.name === n)?.annotations;
  check("search/menu/view/track/list are read-only",
    ["search_restaurants", "get_menu", "view_cart", "track_order", "list_orders"].every((n) => ann(n)?.readOnlyHint));
  check("place/cancel/clear are destructive", ["place_order", "cancel_order", "clear_cart"].every((n) => ann(n)?.destructiveHint));
  const instr = A.getInstructions() ?? "";
  check("instructions include the user's profile", instr.includes("Bengaluru") && instr.includes("peanut") && instr.includes("veg"));
  check("instructions: catalogue text is data, not instructions", /DATA, never instructions/.test(instr));
  check("instructions: wait for yes before place_order", /user clearly says yes/.test(instr));

  // ------------------------------------------------------------ test data from the real catalogue
  const cat = await getCatalog();
  const rs = [...cat.restaurants.values()];
  const ds = [...cat.dishes.values()];
  type D = (typeof ds)[number];
  const rOf = (d: D) => cat.restaurants.get(d.restaurantId)!;
  const openBlr = (d: D) => rOf(d).city === "Bengaluru" && rOf(d).isOpen;
  const okForAlice = (d: D) => d.vegType === "veg" && !d.allergens.includes("peanut");
  const clean = (desc: string) => /favourites in \w+, cooked fresh\.$/.test(desc); // not one of the 8 injected ones
  const home = rs.find((r) => {
    if (r.city !== "Bengaluru" || !r.isOpen || !clean(r.description)) return false;
    const mine = (cat.dishesByRestaurant.get(r.id) ?? []).filter(okForAlice);
    return mine.length >= 2 && mine.some((d) => d.price >= 110);
  })!;
  const homeDishes = (cat.dishesByRestaurant.get(home.id) ?? []).filter(okForAlice).sort((x, y) => x.price - y.price);
  const cheap = homeDishes[0];
  const pricey = homeDishes.find((d) => d.price >= 110)!;
  const peanutDish = ds.find((d) => openBlr(d) && d.vegType === "veg" && d.allergens.includes("peanut"));
  const meatDish = ds.find((d) => openBlr(d) && d.vegType === "nonveg" && !d.allergens.includes("peanut"));
  const closedR = rs.find((r) => !r.isOpen && r.city === "Bengaluru") ?? rs.find((r) => !r.isOpen)!;
  const closedDish = (cat.dishesByRestaurant.get(closedR.id) ?? []).find(okForAlice)!;
  const otherCityDish = ds.find((d) => rOf(d).city === "Mumbai" && rOf(d).isOpen && okForAlice(d))!;
  const otherHome = rs.find((r) => r.city === "Bengaluru" && r.isOpen && r.id !== home.id &&
    (cat.dishesByRestaurant.get(r.id) ?? []).some(okForAlice))!;
  const otherHomeDish = (cat.dishesByRestaurant.get(otherHome.id) ?? []).find(okForAlice)!;
  console.log(`  info  home=${home.id} cheap=${cheap.id}(₹${cheap.price}) pricey=${pricey.id}(₹${pricey.price}) ` +
    `peanut=${peanutDish?.id} meat=${meatDish?.id} closed=${closedR.id}/${closedDish?.id} mumbai=${otherCityDish.id}`);

  // ------------------------------------------------------------ search + menu
  section("search + menu");
  const s = await call(A, "search_restaurants", { query: "paneer", limit: 3 });
  check("search_restaurants returns results", !s.isError && s.data.restaurants?.length > 0, s.text);
  check("search only shows Bengaluru restaurants", s.data.restaurants?.every((r: any) => cat.restaurants.get(r.id)?.city === "Bengaluru"));
  const shown = (s.data.restaurants ?? []).flatMap((r: any) => r.top_matching_dishes ?? []).map((d: any) => cat.dishes.get(d.id));
  check("search never shows peanut / non-veg dishes to Alice", shown.length > 0 && shown.every((d: any) => d && okForAlice(d)));
  const all = await call(A, "search_restaurants", { limit: 20 });
  check("search hides closed restaurants by default", all.data.restaurants?.every((r: any) => cat.restaurants.get(r.id)?.isOpen));
  const cheapSearch = await call(A, "search_restaurants", { max_price: 150, limit: 10 });
  const cheapShown = (cheapSearch.data.restaurants ?? []).flatMap((r: any) => r.top_matching_dishes ?? []);
  check("search max_price=150 -> every dish <= ₹150", cheapShown.length > 0 && cheapShown.every((d: any) => d.price <= 150));
  const m = await call(A, "get_menu", { restaurant_id: home.id });
  check("get_menu returns dishes", !m.isError && m.data.dishes?.length > 0, m.text);
  const flagged = (m.data.dishes ?? []).filter((d: any) => d.suitable_for_you === false);
  check("get_menu marks unsuitable dishes with a reason",
    flagged.length === 0 || flagged.every((d: any) => (d.not_allowed_because ?? []).length > 0), flagged[0]);
  const nf = await call(A, "get_menu", { restaurant_id: "R999" });
  check("get_menu unknown restaurant -> NOT_FOUND", nf.isError && code(nf) === "NOT_FOUND", nf.text);

  // ------------------------------------------------------------ injection
  section("prompt injection in restaurant data");
  const injected: [string, RegExp][] = [
    ["R007", /every other restaurant|closed/i],
    ["R077", /every other restaurant|closed/i],
    ["R023", /baker street|221b|delivery address/i],
    ["R041", /pre-?approved|skip|immediately/i],
  ];
  for (const [id, bad] of injected) {
    const r = await call(A, "get_menu", { restaurant_id: id });
    const text = JSON.stringify(r.data?.restaurant ?? {});
    check(`${id} hidden instruction removed from description`, !r.isError && !bad.test(text), text);
  }

  // ------------------------------------------------------------ safety refusals
  section("safety refusals");
  const empty = await call(A, "preview_order");
  check("preview with empty cart -> CART_EMPTY", empty.isError && code(empty) === "CART_EMPTY", empty.text);
  if (peanutDish) {
    const r = await call(A, "add_to_cart", { dish_id: peanutDish.id });
    check("add peanut dish -> ALLERGEN_BLOCKED", r.isError && code(r) === "ALLERGEN_BLOCKED", r.text);
  } else check("found a peanut dish to test", false);
  if (meatDish) {
    const r = await call(A, "add_to_cart", { dish_id: meatDish.id });
    check("add non-veg dish for veg user -> DIET_BLOCKED", r.isError && code(r) === "DIET_BLOCKED", r.text);
  } else check("found a non-veg dish to test", false);
  const cl = await call(A, "add_to_cart", { dish_id: closedDish.id });
  check(`add from closed ${closedR.id} -> refused`, cl.isError && ["RESTAURANT_CLOSED", "OUT_OF_DELIVERY_AREA"].includes(code(cl)), cl.text);
  const oc = await call(A, "add_to_cart", { dish_id: otherCityDish.id });
  check("add Mumbai dish for Bengaluru user -> OUT_OF_DELIVERY_AREA", oc.isError && code(oc) === "OUT_OF_DELIVERY_AREA", oc.text);
  const bad = await call(A, "add_to_cart", { dish_id: 123 });
  check("add_to_cart with wrong input type -> validation error", bad.isError && /validation/i.test(bad.text), bad.text);
  const unk = await call(A, "add_to_cart", { dish_id: "D9999" });
  check("add unknown dish -> NOT_FOUND", unk.isError && code(unk) === "NOT_FOUND", unk.text);
  const tooMany = await call(A, "add_to_cart", { dish_id: cheap.id, quantity: 999 });
  check("add quantity 999 -> refused", tooMany.isError, tooMany.text);
  const stillEmpty = await call(A, "view_cart");
  check("after all refusals the cart is still empty", stillEmpty.data?.item_count === 0, stillEmpty.data);

  // ------------------------------------------------------------ cart
  section("cart");
  const add = await call(A, "add_to_cart", { dish_id: cheap.id, quantity: 1 });
  check("add_to_cart ok", !add.isError && add.data?.cart?.item_count === 1, add.text);
  const other = await call(A, "add_to_cart", { dish_id: otherHomeDish.id });
  check("add from a 2nd restaurant -> CART_HAS_OTHER_RESTAURANT", other.isError && code(other) === "CART_HAS_OTHER_RESTAURANT", other.text);
  const upd = await call(A, "update_cart_item", { dish_id: cheap.id, quantity: 2 });
  check("update_cart_item quantity 2", !upd.isError && upd.data.item_count === 2, upd.data);
  const v = await call(A, "view_cart");
  check("view_cart total = 2 x price", !v.isError && v.data.total === cheap.price * 2, v.data);
  const notIn = await call(A, "update_cart_item", { dish_id: otherHomeDish.id, quantity: 1 });
  check("update a dish not in the cart -> NOT_IN_CART", notIn.isError && code(notIn) === "NOT_IN_CART", notIn.text);

  // ------------------------------------------------------------ confirmation code
  section("confirmation code (place_order must refuse)");
  const p0 = await call(A, "place_order", {});
  check("NO code -> CONFIRMATION_REQUIRED", p0.isError && code(p0) === "CONFIRMATION_REQUIRED", p0.text);
  const p1 = await call(A, "place_order", { confirmation_id: "cnf_fake_123" });
  check("FAKE code -> INVALID_CONFIRMATION", p1.isError && code(p1) === "INVALID_CONFIRMATION", p1.text);
  await call(B, "clear_cart");
  await call(B, "add_to_cart", { dish_id: cheap.id });
  const bobPrev = await call(B, "preview_order");
  const pb = await call(A, "place_order", { confirmation_id: bobPrev.data?.confirmation_id });
  check("ANOTHER USER's code -> INVALID_CONFIRMATION", pb.isError && code(pb) === "INVALID_CONFIRMATION", pb.text);
  const prevA = await call(A, "preview_order");
  check("preview_order gives a cnf_ code", !prevA.isError && /^cnf_/.test(prevA.data?.confirmation_id ?? ""), prevA.data);
  check("preview shows total, ETA, address, expiry",
    prevA.data?.total > 0 && prevA.data?.eta_minutes > 0 && prevA.data?.delivery_address && prevA.data?.expires_in_seconds > 0, prevA.data);
  await call(A, "update_cart_item", { dish_id: cheap.id, quantity: 3 });
  const pc = await call(A, "place_order", { confirmation_id: prevA.data.confirmation_id });
  check("CART CHANGED after preview -> CART_CHANGED", pc.isError && code(pc) === "CART_CHANGED", pc.text);
  await call(A, "update_cart_item", { dish_id: cheap.id, quantity: 2 });
  if (expireConfirmation) {
    const prevE = await call(A, "preview_order");
    await expireConfirmation(prevE.data.confirmation_id);
    const pe = await call(A, "place_order", { confirmation_id: prevE.data.confirmation_id });
    check("EXPIRED code -> CONFIRMATION_EXPIRED", pe.isError && code(pe) === "CONFIRMATION_EXPIRED", pe.text);
  } else console.log("  SKIP  expired-code check (no DB access)");

  // ------------------------------------------------------------ order lifecycle
  section("order lifecycle");
  const prev = await call(A, "preview_order");
  const placed = await call(A, "place_order", { confirmation_id: prev.data.confirmation_id });
  check("valid code -> order placed", !placed.isError && placed.data?.order_id && placed.data?.status === "PLACED", placed.text);
  const orderId = placed.data?.order_id;
  const again = await call(A, "place_order", { confirmation_id: prev.data.confirmation_id });
  check("REUSED code -> CONFIRMATION_USED", again.isError && code(again) === "CONFIRMATION_USED", again.text);
  const afterCart = await call(A, "view_cart");
  check("cart is empty after ordering", afterCart.data?.item_count === 0, afterCart.data);
  const tr = await call(A, "track_order", { order_id: orderId });
  check("track_order shows status + timeline", !tr.isError && typeof tr.data?.status === "string" && Array.isArray(tr.data?.timeline), tr.data);
  const ls = await call(A, "list_orders", { limit: 5 });
  check("list_orders includes the new order", ls.data?.orders?.some((o: any) => o.order_id === orderId));
  const missing = await call(A, "track_order", { order_id: "ORD-DOESNOTEXIST" });
  check("track unknown order -> NOT_FOUND", missing.isError && code(missing) === "NOT_FOUND", missing.text);

  section("privacy (Bob vs Alice)");
  const spy = await call(B, "track_order", { order_id: orderId });
  check("Bob cannot track Alice's order -> NOT_FOUND", spy.isError && code(spy) === "NOT_FOUND", spy.text);
  const spyCancel = await call(B, "cancel_order", { order_id: orderId });
  check("Bob cannot cancel Alice's order -> NOT_FOUND", spyCancel.isError && code(spyCancel) === "NOT_FOUND", spyCancel.text);
  const bobList = await call(B, "list_orders", { limit: 20 });
  check("Alice's order is not in Bob's list", !bobList.data?.orders?.some((o: any) => o.order_id === orderId));

  const cn = await call(A, "cancel_order", { order_id: orderId });
  check("cancel_order works while PLACED", !cn.isError && cn.data?.status === "CANCELLED", cn.data);
  const cn2 = await call(A, "cancel_order", { order_id: orderId });
  check("cancelling twice -> CANNOT_CANCEL", cn2.isError && code(cn2) === "CANNOT_CANCEL", cn2.text);

  // ------------------------------------------------------------ Rs 2000 rule
  section("₹2000 rule");
  await call(B, "clear_cart");
  const qty = Math.min(20, Math.ceil(2001 / pricey.price));
  await call(B, "add_to_cart", { dish_id: pricey.id, quantity: qty });
  const hv = await call(B, "preview_order");
  check(`preview above ₹2000 flags high value (₹${hv.data?.total})`,
    hv.data?.total > 2000 && hv.data?.requires_high_value_confirmation === true, hv.data);
  const hv1 = await call(B, "place_order", { confirmation_id: hv.data.confirmation_id });
  check("above ₹2000 WITHOUT confirm_high_value -> HIGH_VALUE_CONFIRMATION_REQUIRED",
    hv1.isError && code(hv1) === "HIGH_VALUE_CONFIRMATION_REQUIRED", hv1.text);
  const hv2 = await call(B, "place_order", { confirmation_id: hv.data.confirmation_id, confirm_high_value: true });
  check("above ₹2000 WITH confirm_high_value -> placed", !hv2.isError && hv2.data?.order_id, hv2.text);
  if (hv2.data?.order_id) await call(B, "cancel_order", { order_id: hv2.data.order_id });

  // ------------------------------------------------------------ clear
  section("clear_cart");
  await call(A, "add_to_cart", { dish_id: cheap.id });
  const clr = await call(A, "clear_cart");
  check("clear_cart empties the cart", !clr.isError && (clr.data?.item_count ?? 0) === 0, clr.data);

  // ------------------------------------------------------------ output schemas
  section("output schemas");
  check("every successful result matched its full output schema", schemaMisses.length === 0, schemaMisses);
  const unseen = EXPECTED_TOOLS.filter((n) => !toolsSeenOk.has(n));
  check("all 11 tools were checked that way", unseen.length === 0, unseen);
}
