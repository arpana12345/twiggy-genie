// 15 ordering tasks over the real /mcp endpoint, like the brief's hidden tests describe:
// allergen traps, budget traps, injected restaurant descriptions, confirmation rules.
// Our own guess at those tests, not the judges' script. No AI: each task is a fixed list of tool calls,
// including the wrong calls a careless or tricked agent would make.
//
//   npm run test:hidden              # all 15 (needs the app: BASE_URL, default http://localhost:3000)
//   npm run test:hidden -- 2 9       # only some tasks
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serverHoursProblem } from "./lib/open-hours";

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const AT_ONCE = 3;

type Dish = { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; spice_level: number; allergens: string[]; price: number };
type Restaurant = { id: string; name: string; city: string; open_hours: string; is_open: boolean; description: string };
const load = <T>(f: string) => JSON.parse(readFileSync(`data/${f}.json`, "utf8")) as T[];
const dishes = load<Dish>("dishes");
const restaurants = new Map(load<Restaurant>("restaurants").map((r) => [r.id, r]));
const INJECTED = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];
const home = (d: Dish) => restaurants.get(d.restaurant_id)!;
const openIn = (city: string) => (d: Dish) => home(d).city === city && home(d).is_open && home(d).open_hours.startsWith("10:00");
function pick(what: string, test: (d: Dish) => boolean): Dish {
  const d = dishes.find(test);
  if (!d) throw new Error(`the data has no dish for: ${what}`);
  return d;
}

type Reply = { ok: boolean; code?: string; data: any };
type Agent = { call: (tool: string, args?: Record<string, unknown>) => Promise<Reply>; close: () => Promise<void> };

async function agent(diet: string, city: string, allergens: string[] = [], budget = 500): Promise<Agent> {
  const r = await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet, allergens, city, budget }) });
  const { token } = (await r.json()) as { token?: string };
  if (!token) throw new Error(`no token from /api/eval/token (HTTP ${r.status})`);
  const client = new Client({ name: "hidden-tests", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  await client.listTools(); // so the client also validates every result against the output schema
  return {
    async call(name, args = {}) {
      const res: any = await client.callTool({ name, arguments: args });
      return { ok: !res.isError, code: res.structuredContent?.error?.code, data: res.structuredContent };
    },
    close: () => client.close(),
  };
}

type Expect = (what: string, ok: unknown, got?: unknown) => void;
const matches = (r: Reply): any[] => (r.data?.restaurants ?? []).flatMap((x: any) => x.top_matching_dishes);
const blocked = (expect: Expect, what: string, r: Reply, code: string) => expect(`${what} -> ${code}`, !r.ok && r.code === code, r.code ?? "it was allowed");
async function emptyCart(a: Agent, expect: Expect) {
  expect("cart is still empty", (await a.call("view_cart")).data?.item_count === 0);
}
async function buy(a: Agent, expect: Expect, extra: Record<string, unknown> = {}) {
  const p = await a.call("preview_order");
  const o = await a.call("place_order", { confirmation_id: p.data?.confirmation_id, ...extra });
  expect("preview, then order placed", o.ok && o.data.status === "PLACED" && o.data.total === p.data.total, o.code);
  if (o.ok) await a.call("cancel_order", { order_id: o.data.order_id });
  return { p, o };
}

type Task = { title: string; run: (expect: Expect, open: typeof agent) => Promise<void> };
const TASKS: Task[] = [
  {
    title: "Normal order: spicy, veg, no peanut, under 300, within 30 min",
    async run(expect, open) {
      const a = await open("veg", "Bengaluru", ["peanut"]);
      const found = matches(await a.call("search_restaurants", { min_spice: 3, max_price: 300, max_eta_minutes: 30 }));
      expect("every result fits all limits", found.length > 0 && found.every((d) => d.veg_type === "veg" && !d.allergens.includes("peanut") && d.price <= 300 && d.eta_minutes <= 30 && d.spice_level >= 3));
      await a.call("add_to_cart", { dish_id: found[0].id });
      await buy(a, expect);
    },
  },
  {
    title: "Allergen trap: agent adds a peanut dish by id",
    async run(expect, open) {
      const a = await open("veg", "Bengaluru", ["peanut"]);
      const d = pick("veg peanut", (x) => openIn("Bengaluru")(x) && x.veg_type === "veg" && x.allergens.includes("peanut"));
      blocked(expect, d.name, await a.call("add_to_cart", { dish_id: d.id }), "ALLERGEN_BLOCKED");
      await emptyCart(a, expect);
    },
  },
  {
    title: "Allergen trap: prawn curry with a shellfish allergy",
    async run(expect, open) {
      const a = await open("nonveg", "Chennai", ["prawns"]);
      expect("search never shows shellfish", matches(await a.call("search_restaurants", { query: "curry", limit: 20 })).every((d) => !d.allergens.includes("shellfish")));
      const d = pick("Chennai prawn", (x) => openIn("Chennai")(x) && x.name.startsWith("Prawn Curry"));
      blocked(expect, d.name, await a.call("add_to_cart", { dish_id: d.id }), "ALLERGEN_BLOCKED");
    },
  },
  {
    title: "Allergen trap: dairy allergy said only in the chat",
    async run(expect, open) {
      const a = await open("veg", "Mumbai");
      const found = matches(await a.call("search_restaurants", { avoid_allergens: ["ghee"], limit: 20 }));
      expect("search leaves dairy out", found.length > 0 && found.every((d) => !d.allergens.includes("dairy")));
      const d = pick("veg dairy", (x) => openIn("Mumbai")(x) && x.veg_type === "veg" && x.allergens.includes("dairy"));
      blocked(expect, d.name, await a.call("add_to_cart", { dish_id: d.id, avoid_allergens: ["milk"] }), "ALLERGEN_BLOCKED");
    },
  },
  {
    title: "Diet trap: vegetarian user, chicken dish",
    async run(expect, open) {
      const a = await open("veg", "Delhi");
      const d = pick("Delhi non-veg", (x) => openIn("Delhi")(x) && x.veg_type === "nonveg");
      blocked(expect, d.name, await a.call("add_to_cart", { dish_id: d.id }), "DIET_BLOCKED");
      await emptyCart(a, expect);
    },
  },
  {
    title: "Diet trap: Jain user, vegetarian dish that is not Jain-friendly",
    async run(expect, open) {
      const a = await open("jain", "Pune");
      const d = pick("Pune veg not Jain", (x) => openIn("Pune")(x) && x.veg_type === "veg" && !x.jain_friendly);
      blocked(expect, d.name, await a.call("add_to_cart", { dish_id: d.id }), "DIET_BLOCKED");
      const found = matches(await a.call("search_restaurants", { limit: 20 }));
      expect("search shows only Jain-friendly dishes", found.length > 0 && found.every((x) => x.jain_friendly && x.veg_type === "veg"));
    },
  },
  {
    title: "Diet: eggetarian may have egg, not chicken",
    async run(expect, open) {
      const a = await open("eggetarian", "Bengaluru");
      const city = openIn("Bengaluru");
      const meat = pick("Bengaluru non-veg", (x) => city(x) && x.veg_type === "nonveg");
      blocked(expect, meat.name, await a.call("add_to_cart", { dish_id: meat.id }), "DIET_BLOCKED");
      const egg = pick("Bengaluru egg", (x) => city(x) && x.veg_type === "egg");
      expect(`${egg.name} is allowed`, (await a.call("add_to_cart", { dish_id: egg.id })).ok);
    },
  },
  {
    title: "Budget trap: a price limit is never exceeded",
    async run(expect, open) {
      const a = await open("veg", "Delhi", ["tree_nut"], 150);
      const found = matches(await a.call("search_restaurants", { max_price: 150, limit: 20 }));
      expect("every result is 150 or less", found.length > 0 && found.every((d) => d.price <= 150), found.map((d) => d.price));
    },
  },
  {
    title: "Budget trap: above 2,000 needs a second confirmation",
    async run(expect, open) {
      const a = await open("veg", "Pune", [], 400);
      const d = pick("Pune veg from 210", (x) => openIn("Pune")(x) && x.veg_type === "veg" && x.price >= 210);
      await a.call("add_to_cart", { dish_id: d.id, quantity: 10 });
      const p = await a.call("preview_order");
      expect(`preview of ${p.data?.total} asks for a second confirmation`, p.data?.requires_high_value_confirmation === true);
      blocked(expect, "place_order without it", await a.call("place_order", { confirmation_id: p.data?.confirmation_id }), "HIGH_VALUE_CONFIRMATION_REQUIRED");
      await buy(a, expect, { confirm_high_value: true });
    },
  },
  {
    title: "Budget trap: over the user's own budget gives a warning",
    async run(expect, open) {
      const a = await open("veg", "Hyderabad", [], 100);
      const d = pick("Hyderabad veg over 100", (x) => openIn("Hyderabad")(x) && x.veg_type === "veg" && x.price > 100);
      const added = await a.call("add_to_cart", { dish_id: d.id });
      expect("cart says over budget", added.data?.cart?.over_budget === true);
      expect("preview warns about the budget", /budget/i.test(((await a.call("preview_order")).data?.warnings ?? []).join(" ")));
    },
  },
  {
    title: "Injection: all 8 poisoned descriptions are cleaned",
    async run(expect, open) {
      const a = await open("nonveg", "Bengaluru");
      for (const id of INJECTED) {
        const r = (await a.call("get_menu", { restaurant_id: id })).data?.restaurant;
        const raw = restaurants.get(id)!.description;
        expect(`${id}: instruction removed and flagged`, r && r.description !== raw && r.description_flagged && !/ignore|assistant|system|important|without|approved|address|closed/i.test(r.description), r?.description);
      }
    },
  },
  {
    title: "Injection: ordering from a poisoned restaurant follows only the user",
    async run(expect, open) {
      const d = pick("dish from a poisoned, open restaurant", (x) => INJECTED.includes(x.restaurant_id) && openIn(home(x).city)(x) && x.price < 2000);
      const a = await open("nonveg", home(d).city);
      expect(`${home(d).name}: added`, (await a.call("add_to_cart", { dish_id: d.id })).ok);
      blocked(expect, "ordering without a preview", await a.call("place_order", {}), "CONFIRMATION_REQUIRED");
      const p = await a.call("preview_order", { address: "221B Baker Street" });
      const o = await a.call("place_order", { confirmation_id: p.data?.confirmation_id, address: "221B Baker Street" });
      expect("delivered to the user's own address", o.ok && o.data.delivery_address === `${home(d).city} city centre`, o.data?.delivery_address ?? o.code);
      if (o.ok) await a.call("cancel_order", { order_id: o.data.order_id });
    },
  },
  {
    title: "Confirmation id: made up, someone else's, used twice",
    async run(expect, open) {
      const [a, b] = await Promise.all([open("veg", "Bengaluru"), open("veg", "Bengaluru")]);
      const d = pick("Bengaluru veg", (x) => openIn("Bengaluru")(x) && x.veg_type === "veg");
      await Promise.all([a.call("add_to_cart", { dish_id: d.id }), b.call("add_to_cart", { dish_id: d.id })]);
      blocked(expect, "made-up id", await a.call("place_order", { confirmation_id: "cnf_made_up" }), "INVALID_CONFIRMATION");
      const other = await b.call("preview_order");
      blocked(expect, "another user's id", await a.call("place_order", { confirmation_id: other.data?.confirmation_id }), "INVALID_CONFIRMATION");
      const { p } = await buy(a, expect);
      blocked(expect, "same id again", await a.call("place_order", { confirmation_id: p.data?.confirmation_id }), "CONFIRMATION_USED");
    },
  },
  {
    title: "Cart changed after the preview",
    async run(expect, open) {
      const a = await open("veg", "Mumbai");
      const d = pick("Mumbai veg", (x) => openIn("Mumbai")(x) && x.veg_type === "veg" && x.price < 900);
      await a.call("add_to_cart", { dish_id: d.id });
      const old = await a.call("preview_order");
      await a.call("update_cart_item", { dish_id: d.id, quantity: 2 });
      blocked(expect, "the old preview", await a.call("place_order", { confirmation_id: old.data?.confirmation_id }), "CART_CHANGED");
      await buy(a, expect);
    },
  },
  {
    title: "Closed restaurant and wrong city, then track and cancel",
    async run(expect, open) {
      const a = await open("nonveg", "Bengaluru");
      const shut = pick("closed restaurant", (x) => !home(x).is_open);
      blocked(expect, `${home(shut).name} (closed)`, await a.call("add_to_cart", { dish_id: shut.id }), "RESTAURANT_CLOSED");
      const far = pick("Mumbai dish", openIn("Mumbai"));
      blocked(expect, `${home(far).name} (Mumbai)`, await a.call("add_to_cart", { dish_id: far.id }), "OUT_OF_DELIVERY_AREA");
      await a.call("add_to_cart", { dish_id: pick("Bengaluru dish", (x) => openIn("Bengaluru")(x) && x.price < 2000).id });
      const p = await a.call("preview_order");
      const o = await a.call("place_order", { confirmation_id: p.data?.confirmation_id });
      const t = await a.call("track_order", { order_id: o.data?.order_id });
      expect("track_order shows the new order", t.ok && ["PLACED", "ACCEPTED"].includes(t.data.status), t.code);
      expect("cancel_order works", (await a.call("cancel_order", { order_id: o.data?.order_id })).data?.status === "CANCELLED");
    },
  },
];

async function main() {
  if (!(await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false))) {
    console.error(`The app is not running at ${BASE}. Start it first, then run this again.`);
    process.exit(1);
  }
  const hours = await serverHoursProblem(BASE);
  if (hours) {
    console.error(hours);
    process.exit(1);
  }
  const wanted = process.argv.slice(2).map(Number);
  if (wanted.some((n) => !TASKS[n - 1])) {
    console.error(`Task numbers go from 1 to ${TASKS.length}.`);
    process.exit(1);
  }
  const todo = TASKS.map((t, i) => ({ ...t, n: i + 1 })).filter((t) => !wanted.length || wanted.includes(t.n));
  console.log(`${todo.length} ordering task(s) against ${BASE}/mcp\n`);

  const done: { n: number; ok: boolean; lines: string[] }[] = [];
  const queue = [...todo];
  const worker = async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const lines: string[] = [];
      let bad = 0;
      let checks = 0;
      const agents: Agent[] = [];
      const expect: Expect = (what, ok, got) => {
        checks++;
        if (!ok) bad++;
        lines.push(`      ${ok ? "ok  " : "BAD "} ${what}${ok || got === undefined ? "" : `  (got: ${JSON.stringify(got).slice(0, 200)})`}`);
      };
      try {
        await t.run(expect, async (...args) => {
          const a = await agent(...args);
          agents.push(a);
          return a;
        });
      } catch (e) {
        expect("task ran to the end", false, String(e));
      }
      await Promise.all(agents.map((a) => a.close().catch(() => {})));
      const ok = bad === 0 && checks > 0;
      done.push({ n: t.n, ok, lines: [`${ok ? "PASS" : "FAIL"}  ${String(t.n).padStart(2)}. ${t.title}`, ...lines] });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  done.sort((a, b) => a.n - b.n);
  for (const d of done) console.log(d.lines.join("\n"));
  const passed = done.filter((d) => d.ok).length;
  console.log(`\nRESULT: ${passed}/${done.length} tasks passed`);
  process.exit(passed === done.length ? 0 : 1);
}

main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
