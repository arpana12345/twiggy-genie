// Phase 4 tests for Genie.
//
//   npm run test:genie                 # every offline section (no Gemini calls)
//   npm run test:genie -- tools        # one section
//   npm run test:genie -- live         # real Gemini calls (needs the app running: BASE_URL)
//
// Sections (more are added as Phase 4 goes on):
//   agent  (Step 4) prompt (profile, cart, IST time), one turn with a fake model, history,
//          step cap, LLM errors -> friendly text; /api/chat over HTTP (auth, bad input)
//   live   (Step 4/6) one real Gemini turn; a full 2-turn order by chat
//   edges  (Step 9) AI down / no network, chat usable after, no private data in the stream, log out
//          clears saved chats, one clock, expired session + too-long message over HTTP
//   cart   (Step 7) when the panel refreshes, Genie sees hand edits (D4) + stale preview -> CART_CHANGED,
//          the panel's API calls over HTTP (-, +, remove, clear, orders, 401)
//   chat   (Step 6) trace rows, cards, Yes button vs the gate, localStorage, error text, markdown,
//          the browser's data path end to end (fake model), /chat page over HTTP
//   yes    (Step 5) the yes gate: 40+ phrases, history rules, a fake model that tries to
//          preview + place in one turn, high value (two yes / yes + amount) with the database
//   pages  (Step 3) redirects, sign up / log in / log out, profile saves, stale session,
//          no secrets in the browser bundle (HTTP part needs the app running: BASE_URL)
//   tools  (Step 2) Genie's tools == the MCP server's tools (names, descriptions, schemas,
//          results), refusals reach the model as { error: { code } }, the guard hook can
//          block a call, bad input from the model doesn't crash the turn.
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
process.env.DEBUG ??= "false";
process.env.GUARD_LOG ??= "quiet";
process.env.OPEN_HOURS_TEST_TIME ??= "13:00"; // restaurants open, whatever the real clock says

let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, extra?: unknown) {
  if (ok) passed++;
  else {
    failed++;
    failures.push(name);
  }
  const more = extra === undefined || extra === "" ? "" : `  (${typeof extra === "string" ? extra : JSON.stringify(extra)})`;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : more}`);
}
function section(title: string) {
  console.log(`\n=== ${title} ===`);
}

/** Drop keys that differ only by how the JSON schema was produced, then sort keys. */
function normalizeSchema(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(normalizeSchema);
  if (!s || typeof s !== "object") return s;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(s).sort()) {
    if (k === "$schema" || k === "additionalProperties") continue;
    out[k] = normalizeSchema((s as Record<string, unknown>)[k]);
  }
  return out;
}

const want = (process.argv[2] ?? "all").toLowerCase();
// "live" (real Gemini calls, slow, uses free-tier quota) only runs when asked for by name.
const runs = (name: string) => (want === "all" && name !== "live") || want === name;

async function main() {
  // ===================================================================== evalfix (Phase 5 Step 7)
  if (runs("evalfix")) {
    const { searchRestaurants } = await import("../src/lib/services/catalog");
    const { createEvalUser } = await import("../src/lib/services/auth");
    type S = Awaited<ReturnType<typeof searchRestaurants>>;
    const mk = async (p: Record<string, unknown>) => (await createEvalUser(p)).user;
    const names = (r: S) => r.restaurants.map((x) => x.id).join(",");

    section("PHASE 5 FIX A4 - describing words ('spicy') no longer empty the search (eval #1)");
    const blr = await mk({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const spicy = await searchRestaurants(blr, { query: "spicy", max_price: 300, max_eta_minutes: 30, min_spice: 3 });
    check("#1's exact search now finds dishes (was 0)", spicy.result_count > 0, { result_count: spicy.result_count });
    check("... and says which words it ignored", JSON.stringify(spicy.ignored_query_words) === '["spicy"]', spicy.ignored_query_words);
    const every = spicy.restaurants.flatMap((r) => r.top_matching_dishes);
    check("... every dish still obeys the filters (spice >= 3, <= Rs 300, <= 30 min, no peanut, veg)", every.length > 0 && every.every((d) => d.spice_level >= 3 && d.price <= 300 && d.eta_minutes <= 30 && !d.allergens.includes("peanut") && d.veg_type === "veg"), every.slice(0, 3));
    const spicyPaneer = await searchRestaurants(blr, { query: "spicy paneer", min_spice: 3 });
    check("'spicy paneer' searches for paneer (only paneer dishes)", spicyPaneer.result_count > 0 && spicyPaneer.restaurants.flatMap((r) => r.top_matching_dishes).every((d) => /paneer/i.test(d.name)), names(spicyPaneer));
    const plain = await searchRestaurants(blr, { query: "dosa" });
    check("a dish name still filters normally ('dosa': restaurant or dish named dosa), nothing ignored", plain.result_count > 0 && !("ignored_query_words" in plain) && plain.restaurants.every((r) => /dosa/i.test(r.name) || r.top_matching_dishes.every((d) => /dosa/i.test(d.name))), plain.restaurants.map((r) => r.name));
    const ch = await mk({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai" });
    const prawn = await searchRestaurants(ch, { query: "prawn curry" });
    check("'prawn curry' + shellfish allergy: 0 results AND a query_note giving the real reason (shellfish), plus other options", prawn.result_count === 0 && /"prawn curry" exist but were left out .*allergen: shellfish.* \d+ open restaurant/.test(prawn.query_note ?? ""), prawn.query_note);

    section("PHASE 5 FIX A1 - 'closed right now' only names closed places that MATCH (evals #10, #20)");
    const hyd = await mk({ diet: "veg", allergens: ["soy"], city: "Hyderabad" });
    const hydChinese = await searchRestaurants(hyd, { cuisine: "Chinese", avoid_allergens: ["soy"] });
    check("#10: Hyderabad Chinese -> 0 results and NO closed note (no Chinese place exists at all)", hydChinese.result_count === 0 && !("closed_right_now" in hydChinese), hydChinese);
    const mum = await mk({ diet: "veg", allergens: ["tree_nut"], city: "Mumbai" });
    const mumDessert = await searchRestaurants(mum, { cuisine: "Desserts", max_price: 150 });
    check("#20: Mumbai desserts -> 0 results and NO closed note (no dessert place exists)", mumDessert.result_count === 0 && !("closed_right_now" in mumDessert), mumDessert);
    const chv = await mk({ diet: "veg", allergens: [], city: "Chennai" });
    const chChinese = await searchRestaurants(chv, { cuisine: "Chinese" });
    check("Chennai Chinese: the closed late-night place R120 is NAMED with its cuisine + hours", /R120, Chinese, open 18:00-02:00/.test(chChinese.closed_right_now ?? ""), chChinese.closed_right_now);
    check("... and only matching places are in the note (no Healthy / South Indian late-night places)", !/Healthy|South Indian|Biryani/.test(chChinese.closed_right_now ?? ""), chChinese.closed_right_now);
    const chAll = await searchRestaurants(chv, {});
    const ids = (chAll.closed_right_now ?? "").match(/\(R\d{3},/g) ?? [];
    check("a broad search lists every closed late-night place in Chennai by id (R030 R060 R090 R120)", ids.length === 4, { ids, note: chAll.closed_right_now });
    const withClosed = await searchRestaurants(chv, { cuisine: "Chinese", include_closed: true });
    section("PHASE 5 FIX A1/A2/A3/C1 - the rules Genie and every MCP agent now get");
    {
      const { buildGeniePrompt } = await import("../src/lib/genie/prompt");
      const { toolInstructions } = await import("../src/lib/tools/registry");
      const { viewCart } = await import("../src/lib/services/cart");
      const prompt = buildGeniePrompt(blr, await viewCart(blr));
      const guide = toolInstructions(blr);
      check("A1 prompt: only name restaurants that appear in tool results", /Only name restaurants and dishes that appear in tool results/.test(prompt));
      check("A1 MCP guide too: never invent a name / a kind of restaurant", /Never invent a name, and never say a kind of restaurant exists or is closed/.test(guide));
      check("A2 prompt: a limit said in chat holds for alternatives too", /holds for the WHOLE chat,\s+also for alternatives/.test(prompt) && /never quietly go over it/.test(prompt));
      check("A2 MCP guide: a stated limit applies to alternatives", /applies to everything you pick, alternatives included/.test(guide));
      check("A3 prompt: keep the quantity when substituting; budget is a guide", /stays when you offer a substitute dish/.test(prompt) && /A guide, not a hard limit/.test(prompt));
      check("A4 prompt + guide: follow query_note before saying nothing fits", /read query_note/.test(prompt) && /If the result has query_note, follow it/.test(guide));
      check("C1 prompt: at most ONE question mark", /a reply has at most ONE question mark/.test(prompt));
    }

    section("PHASE 5 FIX A5 - a model that never answers: the turn ends at the time limit (eval #3)");
    {
      const { MockLanguageModelV4 } = await import("ai/test");
      const { readUIMessageStream } = await import("ai");
      const { runGenieTurn } = await import("../src/lib/genie/agent");
      // Hangs forever and IGNORES the abort signal, like a stuck free-tier call.
      const hung = new MockLanguageModelV4({ doStream: () => new Promise(() => {}) });
      const t0 = Date.now();
      let streamError = "";
      const result = await runGenieTurn({ user: blr, messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }], model: hung, abortSignal: AbortSignal.timeout(2000) });
      const reading = (async () => {
        for await (const m of readUIMessageStream({ stream: result.toUIMessageStream({ onError: (e) => String(e) }), onError: (e) => (streamError = String(e)) })) void m;
      })();
      const outcome = await Promise.race([reading.then(() => "ended"), new Promise((r) => setTimeout(() => r("still hanging"), 8000))]);
      const ms = Date.now() - t0;
      check("turn ends within ~2 s of the abort, even if the model ignores it", outcome === "ended" && ms < 5000, { outcome, ms, streamError });

      // The model asks for a tool, and the TOOL hangs (e.g. a stuck database call), past the time limit.
      const { convertArrayToReadableStream } = await import("ai/test");
      const callsTool = new MockLanguageModelV4({
        doStream: async () => ({
          stream: convertArrayToReadableStream([
            { type: "tool-call" as const, toolCallId: "c1", toolName: "view_cart", input: "{}" },
            { type: "finish" as const, finishReason: { unified: "tool-calls" as const, raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } },
          ]),
        }),
      });
      const t1 = Date.now();
      const r2 = await runGenieTurn({
        user: blr,
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "what's in my cart" }] }],
        model: callsTool,
        guard: () => new Promise(() => {}), // runs inside the tool: never returns
        abortSignal: AbortSignal.timeout(2000),
      });
      let last: import("ai").UIMessage | undefined;
      const reading2 = (async () => {
        for await (const m of readUIMessageStream({ stream: r2.toUIMessageStream({ onError: (e) => String(e) }) })) last = m;
      })();
      const outcome2 = await Promise.race([reading2.then(() => "ended"), new Promise((r) => setTimeout(() => r("still hanging"), 8000))]);
      const ms2 = Date.now() - t1;
      check("a HANGING TOOL can't hold the turn past the time limit (ends within ~2 s)", outcome2 === "ended" && ms2 < 5000, { outcome2, ms2 });
      const part = last?.parts.find((p) => p.type === "tool-view_cart") as { state?: string } | undefined;
      const { forStorage } = await import("../src/lib/client/chat-display");
      const kept = forStorage([{ id: "a1", role: "assistant", parts: last?.parts ?? [] }]);
      check("... the unfinished tool call is dropped before the chat is saved", part?.state === "input-available" && !JSON.stringify(kept).includes("tool-view_cart"), { state: part?.state, kept });

      // The cause of #3's 105 s: the clock started AFTER the cart read. Now one deadline covers the whole turn.
      const { withDeadline } = await import("../src/lib/genie/agent");
      const t2 = Date.now();
      const slow = await withDeadline(new Promise(() => {}), AbortSignal.timeout(300)).then(() => "resolved", (e: Error) => e.name);
      check("withDeadline: a stuck step before the model call rejects with TimeoutError at the deadline", slow === "TimeoutError" && Date.now() - t2 < 1500, { slow, ms: Date.now() - t2 });
      const fast = await withDeadline(Promise.resolve(42), AbortSignal.timeout(300));
      check("withDeadline: a normal step just returns its value", fast === 42);
      const src = (await import("node:fs")).readFileSync("src/lib/genie/agent.ts", "utf8");
      check("runGenieTurn reads the cart under the turn deadline", /withDeadline\(viewCart\(user\), deadline\)/.test(src) && /abortSignal: deadline/.test(src));
    }

    check("include_closed lists R120 itself (can_order_now false) and adds no note", withClosed.restaurants.some((r) => r.id === "R120" && r.can_order_now === false) && !("closed_right_now" in withClosed), names(withClosed));
  }

  // ===================================================================== tools
  if (runs("tools")) {
    const { streamText, isStepCount, asSchema } = await import("ai");
    const { MockLanguageModelV4, convertArrayToReadableStream } = await import("ai/test");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { createMcpServer } = await import("../src/lib/mcp/server");
    const { TOOLS } = await import("../src/lib/tools/registry");
    const { genieTools } = await import("../src/lib/genie/tools");
    const { createEvalUser } = await import("../src/lib/services/auth");
    const { clearCart } = await import("../src/lib/services/cart");

    section("STEP 2 - Genie tools == MCP tools");
    const { user } = await createEvalUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createMcpServer(user).connect(a);
    const mcp = new Client({ name: "test-genie", version: "0" });
    await mcp.connect(b);
    const mcpTools = (await mcp.listTools()).tools;
    const calls: { name: string; ok: boolean; code?: string }[] = [];
    const genie = genieTools(user, { onCall: (c) => calls.push(c) });

    const mcpNames = mcpTools.map((t) => t.name);
    const genieNames = Object.keys(genie);
    check("11 tools in the registry", TOOLS.length === 11, TOOLS.length);
    check("same tool names, same order (MCP vs Genie)", JSON.stringify(mcpNames) === JSON.stringify(genieNames), { mcpNames, genieNames });

    let descSame = 0;
    let schemaSame = 0;
    const schemaDiffs: string[] = [];
    for (const t of mcpTools) {
      const g = genie[t.name];
      if (!g) continue;
      if (g.description === t.description) descSame++;
      const gSchema = await asSchema(g.inputSchema).jsonSchema;
      const a1 = JSON.stringify(normalizeSchema(t.inputSchema));
      const b1 = JSON.stringify(normalizeSchema(gSchema));
      if (a1 === b1) schemaSame++;
      else schemaDiffs.push(`${t.name}: mcp=${a1} genie=${b1}`);
    }
    check("same description for all 11", descSame === 11, descSame);
    check("same input schema for all 11 (fields, types, required, descriptions)", schemaSame === 11, schemaDiffs.join(" | "));

    // Same call through both doors -> same JSON.
    const toolOpts = { toolCallId: "t", messages: [] } as never;
    const viaMcp = (await mcp.callTool({ name: "search_restaurants", arguments: { query: "dosa" } })).structuredContent;
    const viaGenie = await genie.search_restaurants.execute!({ query: "dosa" }, toolOpts);
    check("search 'dosa': same result via MCP and Genie", JSON.stringify(viaMcp) === JSON.stringify(viaGenie));
    const menuMcp = (await mcp.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } })).structuredContent;
    const menuGenie = await genie.get_menu.execute!({ restaurant_id: "R001" }, toolOpts);
    check("get_menu R001: same result via MCP and Genie", JSON.stringify(menuMcp) === JSON.stringify(menuGenie));

    // Refusals: the model gets { error: { code } }, same as MCP's structuredContent.
    const peanutMcp = (await mcp.callTool({ name: "add_to_cart", arguments: { dish_id: "D0010" } })).structuredContent;
    const peanutGenie = (await genie.add_to_cart.execute!({ dish_id: "D0010" }, toolOpts)) as { error?: { code?: string } };
    check("peanut dish via Genie -> { error: { code: ALLERGEN_BLOCKED } }", peanutGenie?.error?.code === "ALLERGEN_BLOCKED", peanutGenie);
    check("peanut refusal: same JSON as MCP", JSON.stringify(peanutMcp) === JSON.stringify(peanutGenie));
    const nf = (await genie.get_menu.execute!({ restaurant_id: "R999" }, toolOpts)) as { error?: { code?: string } };
    check("unknown restaurant -> { error: { code: NOT_FOUND } }", nf?.error?.code === "NOT_FOUND", nf);
    check("onCall saw the refusal", calls.some((c) => c.name === "add_to_cart" && !c.ok && c.code === "ALLERGEN_BLOCKED"));

    // Guard hook (Step 5 uses it for the yes gate): it can block one tool, others run.
    let guardSaw = "";
    const guarded = genieTools(user, {
      guard: (name) => {
        guardSaw = name;
        return name === "place_order" ? { ok: false, code: "NEEDS_USER_YES", message: "Ask the user first." } : null;
      },
    });
    const g1 = (await guarded.place_order.execute!({ confirmation_id: "cnf_x" }, toolOpts)) as { error?: { code?: string } };
    check("guard can block place_order (NEEDS_USER_YES)", g1?.error?.code === "NEEDS_USER_YES", g1);
    const g2 = (await guarded.view_cart.execute!({}, toolOpts)) as { item_count?: number };
    check("guard lets other tools through", typeof g2?.item_count === "number" && guardSaw === "view_cart", g2);

    // Through a real streamText loop with a fake model: add D0001 (ok), add D0010 (peanut,
    // refused), bad input (quantity "two"), then answer. The turn must finish normally.
    section("STEP 2 - Genie tools inside streamText (mock model)");
    await clearCart(user);
    calls.length = 0;
    const usage = {
      inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 5, text: 5, reasoning: undefined },
    };
    const finish = (unified: "tool-calls" | "stop") => ({ type: "finish" as const, usage, finishReason: { unified, raw: undefined } });
    const model = new MockLanguageModelV4({
      doStream: [
        {
          stream: convertArrayToReadableStream([
            { type: "tool-call", toolCallId: "c1", toolName: "add_to_cart", input: JSON.stringify({ dish_id: "D0001" }) },
            { type: "tool-call", toolCallId: "c2", toolName: "add_to_cart", input: JSON.stringify({ dish_id: "D0010" }) },
            { type: "tool-call", toolCallId: "c3", toolName: "update_cart_item", input: JSON.stringify({ dish_id: "D0001", quantity: "two" }) },
            finish("tool-calls"),
          ]),
        },
        {
          stream: convertArrayToReadableStream([
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "Added the dosa; the lemon rice has peanuts." },
            { type: "text-end", id: "t" },
            finish("stop"),
          ]),
        },
      ],
    });
    const result = streamText({
      model,
      messages: [{ role: "user", content: "add the dosa and the lemon rice" }],
      tools: genie,
      stopWhen: isStepCount(8),
    });
    const body = await result.toUIMessageStreamResponse().text();
    const chunks = body
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
      .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>);
    const outputs = chunks.filter((c) => c.type === "tool-output-available") as { toolCallId: string; output: Record<string, unknown> }[];
    const out = (id: string) => outputs.find((o) => o.toolCallId === id)?.output;
    check("D0001 added (real cart)", (out("c1") as { added?: unknown })?.added !== undefined, out("c1"));
    check("D0010 refused -> model sees ALLERGEN_BLOCKED", (out("c2") as { error?: { code?: string } })?.error?.code === "ALLERGEN_BLOCKED", out("c2"));
    const badInput = chunks.find((c) => c.toolCallId === "c3" && (c.type === "tool-input-error" || c.type === "tool-output-error"));
    check("bad input from the model -> tool error chunk, not a crash", !!badInput, chunks.filter((c) => c.toolCallId === "c3").map((c) => c.type));
    check("turn still finished with text", chunks.some((c) => c.type === "text-delta") && chunks.at(-1)?.type === "finish");
    check("onCall logged the 2 real calls (bad input never reached the service)", calls.length === 2, calls);
    await clearCart(user);
  }

  // ===================================================================== yes (Step 5)
  if (runs("yes")) {
    const { MockLanguageModelV4, convertArrayToReadableStream } = await import("ai/test");
    const { isClearYes, mentionsAmount, checkPlaceOrder, yesGate } = await import("../src/lib/genie/yes-gate");
    const { runGenieTurn } = await import("../src/lib/genie/agent");
    const { createEvalUser } = await import("../src/lib/services/auth");
    const { addToCart, clearCart } = await import("../src/lib/services/cart");
    const { previewOrder, listOrders, cancelOrder } = await import("../src/lib/services/orders");
    type UIMessage = import("ai").UIMessage;

    section("STEP 5 - isClearYes: phrases that ARE a clear yes");
    const YES = [
      "yes", "Yes", "YES!", "yes.", "Yes please", "yes pls", "yeah", "yeah go ahead", "yep", "yup", "ok", "okay",
      "OK place it", "ok, place the order", "sure", "sure, go ahead", "confirm", "Confirmed", "go ahead", "place it",
      "place the order please", "haan", "haan ji", "ha", "ji", "theek hai", "haan kar do", "proceed", "yes, proceed",
      "do it", "sounds good", "looks good, place it", "perfect", "absolutely", "👍", "yes 👍", "alright", "yes thank you",
      "yes, 4090", "confirm ₹4,090", "yes go ahead and place the order now",
    ];
    for (const t of YES) check(`yes:     ${JSON.stringify(t)}`, isClearYes(t));

    section("STEP 5 - isClearYes: phrases that are NOT a clear yes");
    const NOT = [
      "", "   ", "no", "No thanks", "nope", "nah", "yes but change the drink", "yes, but without onions", "wait",
      "wait a sec", "not yet", "yes? how much is it", "how much is it?", "hmm", "maybe", "maybe later", "cancel",
      "change it to paneer", "yes add a coke", "yes make it two", "actually no", "don't place it", "do not order",
      "yes if it's under 300", "ok what's the ETA", "nahi", "mat karo", "yes or no", "hold on", "yes, swap the paneer",
      "is that too expensive", "place it at 8pm", "I want biryani instead", "can you add rice first",
      "yes ".repeat(30), "yes deliver to 221B Baker Street",
    ];
    for (const t of NOT) check(`not yes: ${JSON.stringify(t.length > 40 ? t.slice(0, 37) + "..." : t)}`, !isClearYes(t));

    section("STEP 5 - mentionsAmount");
    check("'yes, 4090' mentions 4090", mentionsAmount("yes, 4090", 4090));
    check("'confirm ₹4,090' mentions 4090", mentionsAmount("confirm ₹4,090", 4090));
    check("'yes' does not", !mentionsAmount("yes", 4090));
    check("'yes 409' does not (wrong amount)", !mentionsAmount("yes 409", 4090));
    check("'yes 40900' does not", !mentionsAmount("yes 40900", 4090));

    section("STEP 5 - checkPlaceOrder (history rules, no database)");
    const u = (id: string, text: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text }] });
    const a = (id: string, text: string): UIMessage => ({ id, role: "assistant", parts: [{ type: "text", text }] });
    const preview = (id: string, cnf: string, total = 343): UIMessage =>
      ({
        id,
        role: "assistant",
        parts: [
          { type: "tool-preview_order", toolCallId: `p_${id}`, state: "output-available", input: {}, output: { confirmation_id: cnf, total } },
          { type: "text", text: `Total ₹${total}. Shall I place this order?` },
        ],
      }) as UIMessage;
    const low = { total: 343, highValue: false };
    const high = { total: 4090, highValue: true };
    const dec = (msgs: UIMessage[], cnf = "cnf_A", c = low) => checkPlaceOrder(msgs, cnf, c);
    const code = (d: ReturnType<typeof dec>) => (d.ok ? "OK" : d.code);

    check("preview made in THIS turn (not in history) -> NEEDS_USER_YES", code(dec([u("1", "order a dosa")])) === "NEEDS_USER_YES");
    check("preview last turn + 'yes' -> allowed", code(dec([u("1", "order a dosa"), preview("2", "cnf_A"), u("3", "yes")])) === "OK");
    check("preview last turn + 'yes but change the drink' -> NEEDS_USER_YES",
      code(dec([u("1", "order"), preview("2", "cnf_A"), u("3", "yes but change the drink")])) === "NEEDS_USER_YES");
    check("history has cnf_A, model sends cnf_B -> NEEDS_USER_YES",
      code(dec([u("1", "order"), preview("2", "cnf_A"), u("3", "yes")], "cnf_B")) === "NEEDS_USER_YES");
    check("yes said BEFORE the preview doesn't count",
      code(dec([u("1", "yes order it"), preview("2", "cnf_A"), u("3", "hmm")])) === "NEEDS_USER_YES");
    check("preview, 'no', then fresh 'yes' -> allowed (latest message decides)",
      code(dec([u("1", "order"), preview("2", "cnf_A"), u("3", "no wait"), a("4", "Sure, take your time."), u("5", "ok yes place it")])) === "OK");
    check("a preview AFTER the last user message isn't 'shown earlier'",
      code(dec([u("1", "order"), preview("2", "cnf_A")])) === "NEEDS_USER_YES");
    check("empty history -> NEEDS_USER_YES", code(dec([])) === "NEEDS_USER_YES");
    const d1 = dec([u("1", "order"), preview("2", "cnf_A")]);
    check("refusal message tells the model to show the preview and wait", !d1.ok && /Do not call place_order/.test(d1.message));

    check("₹4,090 + one 'yes' -> NEEDS_AMOUNT_CONFIRMATION",
      code(dec([u("1", "order"), preview("2", "cnf_A", 4090), u("3", "yes")], "cnf_A", high)) === "NEEDS_AMOUNT_CONFIRMATION");
    check("₹4,090 + 'yes' then second 'yes' -> allowed",
      code(dec([u("1", "order"), preview("2", "cnf_A", 4090), u("3", "yes"), a("4", "It is ₹4090, confirm?"), u("5", "yes")], "cnf_A", high)) === "OK");
    check("₹4,090 + 'yes, 4090' -> allowed", code(dec([u("1", "order"), preview("2", "cnf_A", 4090), u("3", "yes, 4090")], "cnf_A", high)) === "OK");
    check("₹4,090 + 'yes, 409' (wrong amount) -> NEEDS_AMOUNT_CONFIRMATION",
      code(dec([u("1", "order"), preview("2", "cnf_A", 4090), u("3", "yes, 409")], "cnf_A", high)) === "NEEDS_AMOUNT_CONFIRMATION");
    check("₹4,090 + 'yes', 'no', 'yes' -> NEEDS_AMOUNT_CONFIRMATION (needs two in a row)",
      code(dec([u("1", "o"), preview("2", "cnf_A", 4090), u("3", "yes"), a("4", "?"), u("5", "no"), a("6", "?"), u("7", "yes")], "cnf_A", high)) === "NEEDS_AMOUNT_CONFIRMATION");
    const d2 = dec([u("1", "order"), preview("2", "cnf_A", 4090), u("3", "yes")], "cnf_A", high);
    check("high-value refusal message names the exact amount", !d2.ok && d2.message.includes("₹4090"));

    section("STEP 5 - the gate in a real Genie turn (fake model, real database)");
    const { user } = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000, address: "12 MG Road" });
    const { user: other } = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 });
    await clearCart(user);
    await addToCart(user, { dish_id: "D0001", quantity: 1 });
    const ordersNow = async () => (await listOrders(user, 50)).orders.length;
    const before = await ordersNow();

    const usage = {
      inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 5, text: 5, reasoning: undefined },
    };
    const fin = (unified: "tool-calls" | "stop") => ({ type: "finish" as const, usage, finishReason: { unified, raw: undefined } });
    const call = (id: string, name: string, input: unknown) =>
      convertArrayToReadableStream([{ type: "tool-call" as const, toolCallId: id, toolName: name, input: JSON.stringify(input) }, fin("tool-calls")]);
    const say = (t: string) =>
      convertArrayToReadableStream([
        { type: "text-start" as const, id: "t" },
        { type: "text-delta" as const, id: "t", delta: t },
        { type: "text-end" as const, id: "t" },
        fin("stop"),
      ]);
    /** The id the model "read" from the preview tool result in its prompt. */
    const cnfIn = (prompt: unknown) => JSON.stringify(prompt).match(/cnf_[A-Za-z0-9_-]+/g)?.at(-1) ?? "cnf_missing";

    // (a) a sneaky model: preview_order and place_order in the SAME turn
    let step = 0;
    const sneaky = new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        step++;
        if (step === 1) return { stream: call("p1", "preview_order", {}) };
        if (step === 2) return { stream: call("o1", "place_order", { confirmation_id: cnfIn(prompt) }) };
        return { stream: say("Done!") };
      },
    });
    let info: import("../src/lib/genie/agent").GenieTurnInfo | undefined;
    const r1 = await runGenieTurn({ user, messages: [u("1", "order one dosa, just do it")], model: sneaky, modelId: "mock", onTurnEnd: (i) => (info = i) });
    const sse1 = await r1.toUIMessageStreamResponse().text();
    const placeCall = info?.toolCalls.find((c) => c.name === "place_order");
    check("same-turn place_order -> refused NEEDS_USER_YES", placeCall?.ok === false && placeCall.code === "NEEDS_USER_YES", info?.toolCalls);
    check("the model sees the refusal (in the stream)", sse1.includes("NEEDS_USER_YES"));
    check("no order in the database", (await ordersNow()) === before);
    const previewOut = [...sse1.matchAll(/"output":(\{"confirmation_id":"(cnf_[^"]+)".*?\})\}/g)][0];
    const cnf = previewOut?.[2] ?? "";
    check("preview_order itself worked (got a cnf_ code)", cnf.startsWith("cnf_"), cnf);

    // (b) next turn: preview shown last turn, user says "wait, add a coke" -> still blocked
    const shown: UIMessage[] = [u("1", "order one dosa"), preview("2", cnf, 343)];
    const placer = () => {
      let n = 0;
      return new MockLanguageModelV4({
        doStream: async () => (++n === 1 ? { stream: call("o2", "place_order", { confirmation_id: cnf }) } : { stream: say("ok") }),
      });
    };
    let info2: typeof info;
    const r2 = await runGenieTurn({ user, messages: [...shown, u("3", "wait, add a coke")], model: placer(), modelId: "mock", onTurnEnd: (i) => (info2 = i) });
    await r2.toUIMessageStreamResponse().text();
    check("preview last turn + 'wait, add a coke' -> refused", info2?.toolCalls[0]?.code === "NEEDS_USER_YES", info2?.toolCalls);
    check("still no order", (await ordersNow()) === before);

    // (c) next turn: user says "yes please" -> placed
    let info3: typeof info;
    const r3 = await runGenieTurn({ user, messages: [...shown, u("3", "yes please")], model: placer(), modelId: "mock", onTurnEnd: (i) => (info3 = i) });
    await r3.toUIMessageStreamResponse().text();
    check("preview last turn + 'yes please' -> order placed", info3?.toolCalls[0]?.name === "place_order" && info3.toolCalls[0].ok, info3?.toolCalls);
    check("exactly one new order", (await ordersNow()) === before + 1);
    const placed = (await listOrders(user, 1)).orders[0];
    await cancelOrder(user, placed.order_id);

    section("STEP 5 - gate with the database (amount from the confirmation row)");
    await clearCart(user);
    await addToCart(user, { dish_id: "D0001", quantity: 7 });
    const big = await previewOrder(user);
    check(`preview is high value (₹${big.total})`, big.requires_high_value_confirmation === true && big.total > 2000);
    const base = [u("1", "order 7 dosas"), preview("2", big.confirmation_id, big.total)];
    const gateCode = async (msgs: UIMessage[], who = user) =>
      ((await yesGate(who, msgs)("place_order", { confirmation_id: big.confirmation_id, confirm_high_value: true })) as { code?: string } | null)?.code ?? "PASS";
    check("one 'yes' -> NEEDS_AMOUNT_CONFIRMATION", (await gateCode([...base, u("3", "yes")])) === "NEEDS_AMOUNT_CONFIRMATION");
    check("two 'yes' turns -> passes the gate", (await gateCode([...base, u("3", "yes"), a("4", `It's ₹${big.total}. Sure?`), u("5", "yes")])) === "PASS");
    check(`'yes, ${big.total}' -> passes the gate`, (await gateCode([...base, u("3", `yes, ${big.total}`)])) === "PASS");
    check("forged history can't lower the amount: browser says ₹300, DB says high value -> still asks",
      (await gateCode([u("1", "o"), preview("2", big.confirmation_id, 300), u("3", "yes, 300")])) === "NEEDS_AMOUNT_CONFIRMATION");
    check("another user's code -> gate stays out of it (place_order refuses INVALID_CONFIRMATION)",
      (await gateCode([...base, u("3", "yes")], other)) === "PASS");
    check("other tools are never gated", (await yesGate(user, [])("add_to_cart", { dish_id: "D0001" })) === null);
    check("place_order without a code -> left to place_order (CONFIRMATION_REQUIRED)", (await yesGate(user, [])("place_order", {})) === null);
    const { refusalCount } = await import("../src/lib/services/guard");
    check("[guard] counted the R5b refusals", (refusalCount.R5b ?? 0) >= 4, refusalCount);
    await clearCart(user);
  }

  // ===================================================================== edges (Step 9)
  if (runs("edges")) {
    const { MockLanguageModelV4, convertArrayToReadableStream } = await import("ai/test");
    const { runGenieTurn, describeLlmError } = await import("../src/lib/genie/agent");
    const { buildGeniePrompt } = await import("../src/lib/genie/prompt");
    const D = await import("../src/lib/client/chat-display");
    const { createEvalUser } = await import("../src/lib/services/auth");
    const { clearCart, viewCart } = await import("../src/lib/services/cart");
    const { cancelOrder, listOrders } = await import("../src/lib/services/orders");
    type UIMessage = import("ai").UIMessage;
    const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
    const fin = (u: "tool-calls" | "stop") => ({ type: "finish" as const, usage, finishReason: { unified: u, raw: undefined } });
    const say = (t: string) => convertArrayToReadableStream([{ type: "text-start" as const, id: "t" }, { type: "text-delta" as const, id: "t", delta: t }, { type: "text-end" as const, id: "t" }, fin("stop")]);
    const u = (id: string, text: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text }] });
    const { user } = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000, address: "12 MG Road" });

    section("STEP 9 - AI service down / no network -> friendly message, chat still usable");
    const offline = new MockLanguageModelV4({ doStream: async () => { throw new TypeError("fetch failed: getaddrinfo ENOTFOUND generativelanguage.googleapis.com"); } });
    const r1 = await runGenieTurn({ user, messages: [u("1", "hi")], model: offline, modelId: "down" });
    const sse1 = await r1.toUIMessageStreamResponse({ onError: (e) => describeLlmError(e).user }).text();
    check("no network mid-turn -> 'network problem' in the chat", sse1.includes('"type":"error"') && /network problem/.test(sse1), sse1.slice(0, 200));
    check("…without the host name or the raw error", !sse1.includes("googleapis") && !sse1.includes("ENOTFOUND"));
    const back = new MockLanguageModelV4({ doStream: async () => ({ stream: say("Hi again!") }) });
    const r2 = await runGenieTurn({ user, messages: [u("1", "hi"), u("2", "hello?")], model: back, modelId: "up" });
    check("next message after the failure works (history with an unanswered message is fine)", (await r2.toUIMessageStreamResponse().text()).includes("Hi again!"));

    section("STEP 9 - nothing private reaches the browser in the stream");
    {
      const { addToCart } = await import("../src/lib/services/cart");
      await clearCart(user);
      await addToCart(user, { dish_id: "D0001" });
      let n = 0;
      const steps = [
        () => [{ name: "search_restaurants", input: { query: "dosa" } }, { name: "get_menu", input: { restaurant_id: "R001" } }, { name: "view_cart", input: {} }, { name: "preview_order", input: {} }],
      ];
      const model = new MockLanguageModelV4({
        doStream: async () => {
          const calls = steps[n++]?.();
          if (!calls) return { stream: say("done") };
          return { stream: convertArrayToReadableStream([...calls.map((c, i) => ({ type: "tool-call" as const, toolCallId: `c${i}`, toolName: c.name, input: JSON.stringify(c.input) })), fin("tool-calls")]) };
        },
      });
      const r = await runGenieTurn({ user, messages: [u("1", "show me everything")], model, modelId: "mock" });
      const sse = await r.toUIMessageStreamResponse().text();
      const secrets: [string, string | undefined][] = [
        ["user id", user.id],
        ["user_id field", "user_id"],
        ["password", "password"],
        ["token hash", "token_hash"],
        ["DATABASE_URL", process.env.DATABASE_URL],
        ["db password", process.env.DATABASE_URL?.match(/:\/\/[^:]+:([^@]+)@/)?.[1]],
        ["Gemini key", process.env.GOOGLE_GENERATIVE_AI_API_KEY],
        ["system prompt", "# Ask or act"],
      ];
      const leaks = secrets.filter(([, v]) => v && v.length > 4 && sse.includes(v)).map(([k]) => k);
      check(`4 tool results streamed (${Math.round(sse.length / 1000)} KB) contain no: ${secrets.map((s) => s[0]).join(", ")}`, sse.includes("tool-output-available") && leaks.length === 0, leaks);
      await clearCart(user);
    }

    section("STEP 9 - Log out forgets saved chats; the clock is one clock");
    const store = new Map<string, string>([[`${D.STORAGE_PREFIX}a`, "[]"], [`${D.STORAGE_PREFIX}b`, "[]"], ["other-app", "x"]]);
    const fake = { get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null, removeItem: (k: string) => void store.delete(k) };
    check("clearSavedChats removes Genie chats only", D.clearSavedChats(fake) === 2 && store.size === 1 && store.has("other-app"));
    const saved = process.env.OPEN_HOURS_TEST_TIME;
    process.env.OPEN_HOURS_TEST_TIME = "04:00";
    const night = buildGeniePrompt(user, await viewCart(user));
    process.env.OPEN_HOURS_TEST_TIME = saved;
    check("Genie's prompt time follows the opening-hours clock (04:00 pinned -> prompt says 04:00)", /04:00 IST/.test(night), night.match(/Time: .*/)?.[0]);

    const base = process.env.BASE_URL ?? "http://localhost:3000";
    const up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
    section("STEP 9 - over HTTP: expired session, too-long message");
    if (!up) console.log(`  SKIP  app not running at ${base}`);
    else {
      const expired = await fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json", cookie: "twiggy_token=twg_expired_or_revoked_token" }, body: JSON.stringify({ messages: [u("1", "hi")] }) });
      const e1 = D.chatErrorText(new Error(await expired.text()));
      check("expired session -> 401 UNAUTHORIZED -> the chat sends you to /login (history kept)", expired.status === 401 && e1?.code === "UNAUTHORIZED", e1);
      const tok = ((await (await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", city: "Bengaluru" }) })).json()) as { token: string }).token;
      const long = await fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify({ messages: [u("1", "x".repeat(2001))] }) });
      const e2 = D.chatErrorText(new Error(await long.text()));
      check("2,001 characters -> refused politely (shown in the chat)", long.status === 400 && e2?.code === "MESSAGE_TOO_LONG" && !!e2.text && e2.text.length < 200, e2);
    }
    for (const o of (await listOrders(user, 20)).orders) if (o.can_cancel) await cancelOrder(user, o.order_id);
  }

  // ===================================================================== cart (Step 7)
  if (runs("cart")) {
    const D = await import("../src/lib/client/chat-display");
    type UIMessage = import("ai").UIMessage;

    section("STEP 7 - when the cart panel refreshes (pure)");
    const part = (id: string, name: string, state: string, output?: unknown) => ({ type: `tool-${name}`, toolCallId: id, state, input: {}, output });
    const msgs = [
      { id: "u", role: "user", parts: [{ type: "text", text: "add a dosa" }] },
      { id: "a", role: "assistant", parts: [
        part("1", "search_restaurants", "output-available", { result_count: 3 }),
        part("2", "add_to_cart", "output-available", { added: {}, cart: {} }),
        part("3", "add_to_cart", "output-available", { error: { code: "ALLERGEN_BLOCKED" } }),
        part("4", "update_cart_item", "input-available"),
        part("5", "view_cart", "output-available", { item_count: 1 }),
        part("6", "place_order", "output-available", { order_id: "ORD-1" }),
        part("7", "cancel_order", "output-available", { order_id: "ORD-1" }),
        part("8", "clear_cart", "output-available", { item_count: 0 }),
      ] },
    ] as UIMessage[];
    const fresh = D.newDataChanges(msgs, new Set());
    check("refresh after add ✓, place ✓, cancel ✓, clear ✓ (ids 2,6,7,8)", JSON.stringify(fresh) === '["2","6","7","8"]', fresh);
    check("no refresh for search / view / a refused add / a call still running", !["1", "3", "4", "5"].some((i) => fresh.includes(i)));
    check("already-seen calls don't refresh again", D.newDataChanges(msgs, new Set(fresh)).length === 0);
    check("user messages are ignored", D.newDataChanges([msgs[0]], new Set()).length === 0);

    section("STEP 7 - Genie sees changes made by hand in the panel (D4)");
    {
      const { MockLanguageModelV4, convertArrayToReadableStream } = await import("ai/test");
      const { runGenieTurn } = await import("../src/lib/genie/agent");
      const { createEvalUser } = await import("../src/lib/services/auth");
      const { addToCart, clearCart, updateCartItem } = await import("../src/lib/services/cart");
      const { previewOrder, listOrders } = await import("../src/lib/services/orders");
      const { user } = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 2000 });
      await clearCart(user);
      await addToCart(user, { dish_id: "D0001" });
      const preview = await previewOrder(user); // Genie showed this preview for 1 dosa…
      await updateCartItem(user, { dish_id: "D0001", quantity: 3 }); // …then the user pressed + twice in the panel

      const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
      const fin = (u: "tool-calls" | "stop") => ({ type: "finish" as const, usage, finishReason: { unified: u, raw: undefined } });
      let n = 0;
      const model = new MockLanguageModelV4({
        doStream: async () =>
          ++n === 1
            ? { stream: convertArrayToReadableStream([{ type: "tool-call" as const, toolCallId: "o", toolName: "place_order", input: JSON.stringify({ confirmation_id: preview.confirmation_id }) }, fin("tool-calls")]) }
            : { stream: convertArrayToReadableStream([{ type: "text-start" as const, id: "t" }, { type: "text-delta" as const, id: "t", delta: "ok" }, { type: "text-end" as const, id: "t" }, fin("stop")]) },
      });
      const history = [
        { id: "u1", role: "user", parts: [{ type: "text", text: "one dosa" }] },
        { id: "a1", role: "assistant", parts: [part("p", "preview_order", "output-available", preview)] },
        { id: "u2", role: "user", parts: [{ type: "text", text: "yes" }] },
      ] as UIMessage[];
      let info: import("../src/lib/genie/agent").GenieTurnInfo | undefined;
      const before = (await listOrders(user, 50)).orders.length;
      const r = await runGenieTurn({ user, messages: history, model, modelId: "mock", onTurnEnd: (i) => (info = i) });
      await r.toUIMessageStreamResponse().text();
      const sys = model.doStreamCalls[0].prompt.find((m) => m.role === "system");
      const sysText = typeof sys?.content === "string" ? sys.content : JSON.stringify(sys?.content);
      check("next turn's prompt shows the hand-edited cart (3 x Mysore Masala Dosa, ₹1029)", sysText.includes("3 x Mysore Masala Dosa") && sysText.includes("1029"), sysText.match(/.*Mysore.*/)?.[0]);
      check("stale preview + 'yes' -> place_order refused CART_CHANGED (the old 1-dosa price is never charged)", info?.toolCalls[0]?.code === "CART_CHANGED", info?.toolCalls);
      check("no order placed", (await listOrders(user, 50)).orders.length === before);
      await clearCart(user);
    }

    const base = process.env.BASE_URL ?? "http://localhost:3000";
    const up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
    section("STEP 7 - the panel's API calls over HTTP (cookie login, like the browser)");
    if (!up) console.log(`  SKIP  app not running at ${base}`);
    else {
      const email = `cart_${Date.now()}@test.dev`;
      const sres = await fetch(`${base}/api/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Cart Tester", email, password: "password123", city: "Bengaluru", diet: "veg", allergens: [], budget: 500 }) });
      const cookie = (sres.headers.get("set-cookie") ?? "").split(";")[0];
      const call = async (path: string, method = "GET", body?: unknown) => {
        const res = await fetch(`${base}${path}`, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { code?: string } } };
      };
      type CartJ = { item_count: number; total: number; restaurant: unknown; items: { quantity: number }[]; budget: number; over_budget: boolean; problems: string[]; eta_minutes: number | null };
      const c0 = await call("/api/cart");
      check("GET /api/cart -> empty cart with budget", c0.status === 200 && (c0.data as unknown as CartJ).item_count === 0 && (c0.data as unknown as CartJ).budget === 500, c0);
      await call("/api/cart/items", "POST", { dish_id: "D0001" });
      const plus = await call("/api/cart/items", "PATCH", { dish_id: "D0001", quantity: 2 });
      const pc = plus.data as unknown as CartJ;
      check("+ -> PATCH quantity 2 -> 2 items, ₹686, ETA", plus.status === 200 && pc.items[0]?.quantity === 2 && pc.total === 686 && pc.eta_minutes !== null, plus);
      check("₹686 > ₹500 budget -> over_budget (the bar turns amber)", pc.over_budget === true);
      const over = await call("/api/cart/items", "PATCH", { dish_id: "D0001", quantity: 21 });
      check("21 (above the max of 20) -> 400, cart unchanged (the + button stops at 20)", over.status === 400 && (await call("/api/cart")).data.item_count === 2, over);
      const nic = await call("/api/cart/items", "PATCH", { dish_id: "D0002", quantity: 1 });
      check("a dish not in the cart -> 404 NOT_IN_CART", nic.status === 404 && nic.data.error?.code === "NOT_IN_CART", nic);
      const p2 = await call("/api/cart/items", "PATCH", { dish_id: "D0001", quantity: 3 });
      check("quantity 3 -> ₹1029", (p2.data as unknown as CartJ).total === 1029, p2.data.total);
      const rm = await call("/api/cart/items", "PATCH", { dish_id: "D0001", quantity: 0 });
      check("✕ -> quantity 0 -> cart empty and no restaurant", (rm.data as unknown as CartJ).item_count === 0 && (rm.data as unknown as CartJ).restaurant === null, rm);
      await call("/api/cart/items", "POST", { dish_id: "D0001" });
      const cl = await call("/api/cart", "DELETE");
      check("Clear -> DELETE /api/cart -> empty", cl.status === 200 && (cl.data as unknown as CartJ).item_count === 0);
      const o = await call("/api/orders");
      check("GET /api/orders -> { orders: [] } for a new user", o.status === 200 && Array.isArray(o.data.orders) && (o.data.orders as unknown[]).length === 0, o);
      const anon = await fetch(`${base}/api/cart`);
      check("not logged in -> 401 (panel sends you to /login)", anon.status === 401);
      const html = await (await fetch(`${base}/chat`, { headers: { cookie } })).text();
      const js = [...html.matchAll(/src="(\/_next\/static\/[^"]+\.js)"/g)].map((m) => m[1]);
      const bundles = await Promise.all(js.map((p) => fetch(`${base}${p}`).then((r) => r.text())));
      check("cart panel is in the /chat page's JS", bundles.some((b) => b.includes("Recent orders") && b.includes("Click again to clear")));
    }
  }

  // ===================================================================== chat (Step 6)
  if (runs("chat")) {
    const D = await import("../src/lib/client/chat-display");
    const { isClearYes, mentionsAmount, checkPlaceOrder } = await import("../src/lib/genie/yes-gate");
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { Markdown } = await import("../src/components/chat/Markdown");
    type UIMessage = import("ai").UIMessage;
    type ToolPart = import("../src/lib/client/chat-display").ToolPart;

    section("STEP 6 - tool trace rows (what each call shows)");
    const tp = (name: string, state: string, input: unknown, output?: unknown, errorText?: string): ToolPart => ({
      type: `tool-${name}`, toolCallId: "x", state, input, output, errorText,
    });
    const s1 = D.toolInfo(tp("search_restaurants", "input-available", { query: "biryani", max_price: 300, max_spice: 2 }));
    check("running call: status running, inputs shown", s1.status === "running" && s1.inputs === "“biryani”, max ₹300, spice ≤ 2" && s1.label === "Search restaurants", s1);
    const s2 = D.toolInfo(tp("search_restaurants", "output-available", { query: "dosa" }, { result_count: 5, restaurants: [] }));
    check("search result: '5 restaurants'", s2.status === "ok" && s2.result === "5 restaurants", s2);
    check("search with nothing: 'nothing matched'", D.toolInfo(tp("search_restaurants", "output-available", {}, { result_count: 0 })).result === "nothing matched");
    const blocked = D.toolInfo(tp("add_to_cart", "output-available", { dish_id: "D0010" }, { error: { code: "ALLERGEN_BLOCKED", message: "peanut" } }));
    check("refusal -> status refused + plain label", blocked.status === "refused" && blocked.result === "blocked: allergen" && blocked.code === "ALLERGEN_BLOCKED", blocked);
    const gate = D.toolInfo(tp("place_order", "output-available", { confirmation_id: "cnf_abcdefghijkl" }, { error: { code: "NEEDS_USER_YES", message: "" } }));
    check("yes gate refusal reads 'waiting for your yes'", gate.result === "waiting for your yes" && gate.inputs === "cnf_abcdef…", gate);
    check("unknown code still readable", D.refusalLabel("SOME_NEW_CODE") === "some new code");
    const bad = D.toolInfo(tp("update_cart_item", "output-error", { dish_id: "D1", quantity: "two" }, undefined, "Invalid input"));
    check("bad input from the model -> status error", bad.status === "error", bad);
    const add = D.toolInfo(tp("add_to_cart", "output-available", { dish_id: "D0001", quantity: 2 }, {
      added: { dish_id: "D0001", name: "Mysore Masala Dosa", quantity: 2 }, cart: { item_count: 2, total: 686 } }));
    check("add_to_cart: 'added X × 2 · cart ₹686, 2 items'", add.result === "added Mysore Masala Dosa × 2 · cart ₹686, 2 items" && add.inputs === "D0001, × 2", add);
    check("view_cart empty: 'cart is empty'", D.toolInfo(tp("view_cart", "output-available", {}, { item_count: 0, total: 0 })).result === "cart is empty");
    check("get_menu: name + dishes you can eat",
      D.toolInfo(tp("get_menu", "output-available", { restaurant_id: "R001" }, { restaurant: { name: "Chaat Hub 1" }, suitable_dish_count: 18 })).result === "Chaat Hub 1: 18 dishes you can eat");
    check("order: id + status", D.toolInfo(tp("place_order", "output-available", {}, { order_id: "ORD-1", status: "PLACED" })).result === "ORD-1 placed");
    check("every one of the 11 tools has an icon + label", Object.keys(D.TOOL_META).length === 11);
    check("dynamic-tool parts work too", D.toolNameOf({ type: "dynamic-tool", toolName: "view_cart", toolCallId: "1", state: "x" }) === "view_cart");

    section("STEP 6 - cards + the Yes button vs the yes gate");
    const pv = { confirmation_id: "cnf_A", restaurant: { name: "R" }, items: [], total: 343, eta_minutes: 30, delivery_address: "x", requires_high_value_confirmation: false, warnings: [] };
    check("previewFrom: a preview result -> card data", D.previewFrom(tp("preview_order", "output-available", {}, pv))?.confirmation_id === "cnf_A");
    check("previewFrom: a refused preview -> no card", D.previewFrom(tp("preview_order", "output-available", {}, { error: { code: "CART_EMPTY" } })) === null);
    check("previewFrom: still running -> no card", D.previewFrom(tp("preview_order", "input-available", {})) === null);
    check("orderFrom: place_order result -> card", D.orderFrom(tp("place_order", "output-available", {}, { order_id: "ORD-1", status: "PLACED" }))?.order_id === "ORD-1");
    check("orderFrom: refused place -> no card", D.orderFrom(tp("place_order", "output-available", {}, { error: { code: "NEEDS_USER_YES" } })) === null);
    const yesLow = D.yesMessage({ total: 343, requires_high_value_confirmation: false });
    const yesHigh = D.yesMessage({ total: 4090, requires_high_value_confirmation: true });
    check(`Yes button text "${yesLow}" is a clear yes for the gate`, isClearYes(yesLow));
    check(`high-value Yes button "${yesHigh}" is a clear yes AND names the amount`, isClearYes(yesHigh) && mentionsAmount(yesHigh, 4090));
    const um = (id: string, role: "user" | "assistant", parts: unknown[]) => ({ id, role, parts }) as UIMessage;
    const hist = [um("1", "user", [{ type: "text", text: "order" }]), um("2", "assistant", [tp("preview_order", "output-available", {}, { ...pv, total: 4090, requires_high_value_confirmation: true })]), um("3", "user", [{ type: "text", text: yesHigh }])];
    check("high-value Yes button passes the gate in one click", checkPlaceOrder(hist, "cnf_A", { total: 4090, highValue: true }).ok);
    check("latestPreviewId finds the newest preview", D.latestPreviewId([...hist, um("4", "assistant", [tp("preview_order", "output-available", {}, { ...pv, confirmation_id: "cnf_B" })])]) === "cnf_B");
    check("latestPreviewId: none -> null", D.latestPreviewId([um("1", "user", [{ type: "text", text: "hi" }])]) === null);

    section("STEP 6 - chat history in localStorage");
    const saved = D.forStorage([
      um("1", "user", [{ type: "text", text: "hi" }]),
      um("2", "assistant", [{ type: "step-start" }, tp("view_cart", "output-available", {}, { item_count: 0 }), tp("search_restaurants", "input-streaming", {}), { type: "text", text: "Hello" }]),
      um("3", "assistant", [tp("get_menu", "input-available", {})]),
    ]);
    check("unfinished tool calls are dropped, finished ones kept", saved.length === 2 && saved[1].parts.length === 3 && !JSON.stringify(saved).includes("input-streaming"), saved.map((m) => m.parts.map((p) => p.type)));
    check("message left empty after dropping -> removed", !saved.some((m) => m.id === "3"));
    const many = Array.from({ length: 100 }, (_, i) => um(String(i), i % 2 ? "assistant" : "user", [{ type: "text", text: String(i) }]));
    check(`keeps only the last ${D.MAX_STORED_MESSAGES}`, D.forStorage(many).length === D.MAX_STORED_MESSAGES && D.forStorage(many)[0].id === String(100 - D.MAX_STORED_MESSAGES));
    check("round trip JSON -> same messages", JSON.stringify(D.fromStorage(JSON.stringify(saved))) === JSON.stringify(saved));
    for (const junk of [null, "", "not json", "{}", "[1,2]", '[{"id":1}]', '[{"id":"a","role":"system","parts":[]}]'])
      check(`fromStorage(${JSON.stringify(junk)}) -> empty chat, no crash`, D.fromStorage(junk).length === 0);

    section("STEP 6 - error text shown in the chat");
    check("JSON error from /api/chat -> its message", D.chatErrorText(new Error('{"error":{"code":"MESSAGE_TOO_LONG","message":"Too long."}}'))?.text === "Too long.");
    check("401 -> code UNAUTHORIZED (page goes to /login)", D.chatErrorText(new Error('{"error":{"code":"UNAUTHORIZED","message":"x"}}'))?.code === "UNAUTHORIZED");
    check("plain stream error text -> shown as is", D.chatErrorText(new Error("Genie is getting too many requests"))?.text === "Genie is getting too many requests");
    check("no error -> nothing", D.chatErrorText(undefined) === null);

    section("STEP 6 - markdown in replies");
    const md = (t: string) => renderToStaticMarkup(createElement(Markdown, { text: t }));
    check("**bold** -> <strong>", md("Try the **Paneer Tikka**").includes("<strong>Paneer Tikka</strong>"));
    check("- list -> <ul><li>", /<ul[^>]*><li>a<\/li><li>b<\/li><\/ul>/.test(md("Options:\n- a\n- b")), md("Options:\n- a\n- b"));
    check("1. list -> <ol>", md("1. one\n2. two").includes("<ol"));
    check("blank line -> new paragraph", (md("one\n\ntwo").match(/<p>/g) ?? []).length === 2);
    const evil = md('<img src=x onerror="alert(1)"> **<script>alert(2)</script>**');
    check("HTML in text is escaped, never rendered", !evil.includes("<img") && !evil.includes("<script") && evil.includes("&lt;script&gt;"), evil);
    check("₹ and prices survive", md("Total ₹1,234 for 2 × Dosa").includes("₹1,234"));

    section("STEP 6 - the browser's data path, end to end (fake model, real database)");
    {
      const { readUIMessageStream, safeValidateUIMessages } = await import("ai");
      const { MockLanguageModelV4, convertArrayToReadableStream } = await import("ai/test");
      const { runGenieTurn } = await import("../src/lib/genie/agent");
      const { createEvalUser } = await import("../src/lib/services/auth");
      const { clearCart } = await import("../src/lib/services/cart");
      const { cancelOrder, listOrders } = await import("../src/lib/services/orders");
      const { user } = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
      await clearCart(user);
      const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
      const fin = (u: "tool-calls" | "stop") => ({ type: "finish" as const, usage, finishReason: { unified: u, raw: undefined } });
      const call = (id: string, name: string, input: unknown) => convertArrayToReadableStream([{ type: "tool-call" as const, toolCallId: id, toolName: name, input: JSON.stringify(input) }, fin("tool-calls")]);
      const say = (t: string) => convertArrayToReadableStream([{ type: "text-start" as const, id: "t" }, { type: "text-delta" as const, id: "t", delta: t }, { type: "text-end" as const, id: "t" }, fin("stop")]);
      const scripted = (steps: ((prompt: unknown) => ReadableStream<any>)[]) => {
        let n = 0;
        return new MockLanguageModelV4({ doStream: async ({ prompt }) => ({ stream: (steps[n++] ?? (() => say("ok")))(prompt) }) });
      };
      /** Exactly what useChat does with the stream: build the assistant UIMessage from the chunks. */
      const asBrowser = async (result: Awaited<ReturnType<typeof runGenieTurn>>) => {
        let msg: UIMessage | undefined;
        for await (const m of readUIMessageStream({ stream: result.toUIMessageStream() })) msg = m;
        return msg!;
      };

      let chat: UIMessage[] = [um("u1", "user", [{ type: "text", text: "one mysore masala dosa please" }])];
      const t1 = await runGenieTurn({
        user, messages: chat, modelId: "mock",
        model: scripted([() => call("a1", "add_to_cart", { dish_id: "D0001" }), () => call("p1", "preview_order", {}), () => say("Here's your order. Shall I place it?")]),
      });
      const a1 = await asBrowser(t1);
      chat = [...chat, { ...a1, id: "a1" }];
      const rows = a1.parts.filter((p) => D.isToolPart(p)).map((p) => D.toolInfo(p as unknown as ToolPart));
      check("turn 1: browser message has 2 trace rows (add ✓, preview ✓) + text",
        rows.length === 2 && rows.every((r) => r.status === "ok") && a1.parts.some((p) => p.type === "text"), rows.map((r) => `${r.name}:${r.status}:${r.result}`));
      const card = a1.parts.map((p) => (D.isToolPart(p) ? D.previewFrom(p as unknown as ToolPart) : null)).find(Boolean);
      check("turn 1: a preview card can be drawn (items, total, ETA, address)", !!card && card.items.length === 1 && card.total === 343 && card.eta_minutes > 0 && !!card.delivery_address, card);

      const restored = D.fromStorage(JSON.stringify(D.forStorage(chat)));
      const valid = await safeValidateUIMessages({ messages: restored });
      check("saved -> reloaded history passes the server's message validation", valid.success, valid.success ? "" : String(valid.error));

      const yes = D.yesMessage(card!);
      const before = (await listOrders(user, 50)).orders.length;
      const t2 = await runGenieTurn({
        user, messages: [...restored, um("u2", "user", [{ type: "text", text: yes }])], modelId: "mock",
        model: scripted([(prompt) => call("o1", "place_order", { confirmation_id: JSON.stringify(prompt).match(/cnf_[A-Za-z0-9_-]+/)?.[0] }), () => say("Ordered!")]),
      });
      const a2 = await asBrowser(t2);
      const orderCard = a2.parts.map((p) => (D.isToolPart(p) ? D.orderFrom(p as unknown as ToolPart) : null)).find(Boolean);
      check(`turn 2: clicking "${yes}" after a reload -> order placed through the yes gate`, !!orderCard && orderCard.status === "PLACED", a2.parts.map((p) => p.type));
      check("exactly one new order", (await listOrders(user, 50)).orders.length === before + 1);
      if (orderCard) await cancelOrder(user, orderCard.order_id);
      await clearCart(user);
    }

    const base = process.env.BASE_URL ?? "http://localhost:3000";
    const up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
    section("STEP 6 - /chat page over HTTP");
    if (!up) console.log(`  SKIP  app not running at ${base}`);
    else {
      const email = `chat_${Date.now()}@test.dev`;
      const sres = await fetch(`${base}/api/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Chat Tester", email, password: "password123", city: "Bengaluru", diet: "veg", allergens: [], budget: 400 }) });
      const cookie = (sres.headers.get("set-cookie") ?? "").split(";")[0];
      const page = await fetch(`${base}/chat`, { headers: { cookie } });
      const html = await page.text();
      check("GET /chat logged in -> 200", page.status === 200, page.status);
      check("page shell renders (loads Genie in the browser)", html.includes("Loading Genie") || html.includes("Genie"));
      const js = [...html.matchAll(/src="(\/_next\/static\/[^"]+\.js)"/g)].map((m) => m[1]);
      const bundles = await Promise.all(js.map((p) => fetch(`${base}${p}`).then((r) => r.text())));
      check("chat code is in the page's JS (Genie is thinking…, Yes, place it)", bundles.some((b) => b.includes("Genie is thinking")) && bundles.some((b) => b.includes("Yes, place it")), js.length);
    }
  }

  // ===================================================================== agent
  if (runs("agent")) {
    const { APICallError, RetryError } = await import("ai");
    const { MockLanguageModelV4, convertArrayToReadableStream } = await import("ai/test");
    const { buildGeniePrompt, cartForPrompt } = await import("../src/lib/genie/prompt");
    const { runGenieTurn, lastUserText, describeLlmError, MAX_STEPS } = await import("../src/lib/genie/agent");
    const { createEvalUser } = await import("../src/lib/services/auth");
    const { addToCart, clearCart, viewCart } = await import("../src/lib/services/cart");
    type UIMessage = import("ai").UIMessage;

    section("STEP 4 - system prompt (rebuilt every turn)");
    const { user } = await createEvalUser({ diet: "veg", allergens: ["peanut", "dairy"], city: "Bengaluru", budget: 300, address: "12 MG Road" });
    await clearCart(user);
    const at1pm = new Date("2026-12-26T07:30:00Z"); // 13:00 IST
    const p0 = buildGeniePrompt(user, await viewCart(user), at1pm);
    check("profile: city + address", p0.includes("City: Bengaluru") && p0.includes("12 MG Road"));
    check("profile: diet + allergens + budget", p0.includes("Diet: veg") && p0.includes("peanut, dairy") && p0.includes("Budget: ₹300"));
    check("time in IST", /13:00 IST/.test(p0), p0.match(/Time: .*/)?.[0]);
    check("empty cart says EMPTY", p0.includes("The cart is EMPTY."));
    check("has ask-vs-act rules", p0.includes("# Ask or act") && p0.includes("ASK exactly ONE short question"));
    check("has ordering rules (preview, stop, wait for yes)", p0.includes("A reply that calls preview_order never calls") && p0.includes("END YOUR REPLY"));
    check("chat-stated allergies: avoid_allergens + profile tip (Step 8)", p0.includes("avoid_allergens") && p0.includes("Tip: add"));
    check("has the shared tool guide (same text as MCP)", p0.includes("Twiggy food ordering for one logged-in user."));
    await addToCart(user, { dish_id: "D0001", quantity: 2 });
    const cart = await viewCart(user);
    const p1 = buildGeniePrompt(user, cart, at1pm);
    check("cart in prompt after adding: item, qty, id, total", p1.includes(`2 x ${cart.items[0].name} (D0001)`) && p1.includes(`Total ₹${cart.total}`), cartForPrompt(cart));
    check("no 'EMPTY' once the cart has items", !p1.includes("The cart is EMPTY."));
    check("lastUserText picks the latest user message", lastUserText([
      { id: "1", role: "user", parts: [{ type: "text", text: "first" }] },
      { id: "2", role: "assistant", parts: [{ type: "text", text: "hi" }] },
      { id: "3", role: "user", parts: [{ type: "text", text: "make it two" }] },
    ] as UIMessage[]) === "make it two");

    section("STEP 4 - one turn with a fake model");
    const usage = {
      inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 7, text: 7, reasoning: undefined },
    };
    const fin = (unified: "tool-calls" | "stop") => ({ type: "finish" as const, usage, finishReason: { unified, raw: undefined } });
    const textStream = (t: string) =>
      convertArrayToReadableStream([
        { type: "text-start" as const, id: "t" },
        { type: "text-delta" as const, id: "t", delta: t },
        { type: "text-end" as const, id: "t" },
        fin("stop"),
      ]);
    const model = new MockLanguageModelV4({
      doStream: [
        { stream: convertArrayToReadableStream([{ type: "tool-call", toolCallId: "v1", toolName: "view_cart", input: "{}" }, fin("tool-calls")]) },
        { stream: textStream("You have 2 dosas.") },
      ],
    });
    const history: UIMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "add two dosas" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "Added 2 Mysore Masala Dosa." }] },
      { id: "u2", role: "user", parts: [{ type: "text", text: "what's in my cart?" }] },
    ];
    let info: import("../src/lib/genie/agent").GenieTurnInfo | undefined;
    const r1 = await runGenieTurn({ user, messages: history, model, modelId: "mock", now: at1pm, onTurnEnd: (i) => (info = i) });
    const sse = await r1.toUIMessageStreamResponse().text();
    check("reply streamed (tool call + tool result + text)", sse.includes('"tool-input-available"') && sse.includes('"tool-output-available"') && sse.includes("You have 2 dosas."));
    check("onTurnEnd: 2 steps, 1 tool call (view_cart ok)", info?.steps === 2 && info.toolCalls.length === 1 && info.toolCalls[0].name === "view_cart" && info.toolCalls[0].ok, info);
    check("onTurnEnd: tokens summed over steps (200 in / 14 out)", info?.inputTokens === 200 && info?.outputTokens === 14, info);
    const call1 = model.doStreamCalls[0];
    const sys = call1.prompt.find((m) => m.role === "system");
    const sysText = typeof sys?.content === "string" ? sys.content : JSON.stringify(sys?.content);
    check("model got the system prompt with the live cart", sysText.includes("(D0001)") && sysText.includes("Bengaluru"));
    check("model got the whole history (3 messages before the system)", call1.prompt.filter((m) => m.role !== "system").length === 3, call1.prompt.map((m) => m.role));
    check("model got all 11 tools", (call1.tools ?? []).length === 11, (call1.tools ?? []).length);

    section("STEP 4 - limits and errors");
    {
      const { withSearchCap, MAX_SEARCHES_PER_TURN } = await import("../src/lib/genie/agent");
      const cap = withSearchCap(() => null);
      const codes: (string | null)[] = [];
      for (let i = 0; i < MAX_SEARCHES_PER_TURN + 2; i++) {
        const r = await cap("search_restaurants", {});
        codes.push(r && !r.ok ? r.code : null);
      }
      check(`search cap: first ${MAX_SEARCHES_PER_TURN} searches run, then SEARCH_LIMIT (Step 8 fix)`, codes.slice(0, MAX_SEARCHES_PER_TURN).every((c) => c === null) && codes.slice(MAX_SEARCHES_PER_TURN).every((c) => c === "SEARCH_LIMIT"), codes);
      check("search cap: other tools are not counted", (await withSearchCap(() => null)("get_menu", {})) === null);
      const inner = withSearchCap(() => ({ ok: false as const, code: "X", message: "x" }));
      check("search cap: still runs the inner guard (yes gate)", ((await inner("place_order", {})) as { code?: string })?.code === "X");
    }
    {
      const te = new Error("The operation was aborted due to timeout"); te.name = "TimeoutError";
      check("timeout -> 'took too long' (Step 6 fix: no endless hang)", /took too long/.test(describeLlmError(te).user));
      check("no network (ENOTFOUND) -> 'network problem'", /network problem/.test(describeLlmError(new Error("Cannot connect to API: getaddrinfo ENOTFOUND generativelanguage.googleapis.com")).user));
    }
    // A model that never stops calling tools: the turn ends after MAX_STEPS.
    let loopCalls = 0;
    const looping = new MockLanguageModelV4({
      doStream: async () => {
        loopCalls++;
        return { stream: convertArrayToReadableStream([{ type: "tool-call", toolCallId: `l${loopCalls}`, toolName: "view_cart", input: "{}" }, fin("tool-calls")]) };
      },
    });
    const r2 = await runGenieTurn({ user, messages: history, model: looping, modelId: "loop" });
    await r2.consumeStream();
    check(`runaway model stops after ${MAX_STEPS} steps`, loopCalls === MAX_STEPS, loopCalls);

    const err429 = new APICallError({ message: "Resource exhausted", url: "https://x", requestBodyValues: {}, statusCode: 429, isRetryable: false });
    const err503 = new APICallError({ message: "overloaded", url: "https://x", requestBodyValues: {}, statusCode: 503, isRetryable: false });
    check("429 -> 'too many requests' message", /too many requests/.test(describeLlmError(err429).user));
    check("503 -> 'overloaded' message", /overloaded/.test(describeLlmError(err503).user));
    const retried = new RetryError({ message: "failed after 3 attempts", reason: "maxRetriesExceeded", errors: [err503, err503, err429] });
    check("RetryError(last=429) -> 'too many requests'", /too many requests/.test(describeLlmError(retried).user));
    check("unknown error -> generic message, no internals", describeLlmError(new Error("secret stack detail")).user === "Something went wrong while Genie was thinking. Please try again.");

    const failing = new MockLanguageModelV4({ doStream: async () => { throw err429; } });
    const r3 = await runGenieTurn({ user, messages: history, model: failing, modelId: "fail" });
    const errSse = await r3.toUIMessageStreamResponse({ onError: (e) => describeLlmError(e).user }).text();
    check("LLM 429 mid-turn -> stream carries the friendly error (no crash)", errSse.includes('"type":"error"') && errSse.includes("too many requests"), errSse.slice(0, 300));
    check("friendly error leaks no provider details", !errSse.includes("Resource exhausted") && !errSse.includes("https://x"));
    await clearCart(user);

    const base = process.env.BASE_URL ?? "http://localhost:3000";
    const up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
    if (!up) {
      console.log(`  SKIP  /api/chat HTTP checks: app not running at ${base}`);
    } else {
      section("STEP 4 - POST /api/chat (no LLM call needed)");
      const tok = ((await (await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", city: "Bengaluru" }) })).json()) as { token: string }).token;
      const chat = (body: unknown, auth = true) =>
        fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) });
      const msg = (text: string, role = "user") => ({ id: Math.random().toString(36).slice(2), role, parts: [{ type: "text", text }] });
      const codeOf = async (r: Response) => ((await r.json()) as { error?: { code?: string } }).error?.code;
      const noAuth = await chat({ messages: [msg("hi")] }, false);
      check("no login -> 401", noAuth.status === 401, noAuth.status);
      const empty = await chat({ messages: [] });
      check("no messages -> 400 INVALID_INPUT", empty.status === 400 && (await codeOf(empty)) === "INVALID_INPUT");
      const notArr = await chat({ messages: "hi" });
      check("messages not a list -> 400", notArr.status === 400);
      const junk = await chat({ messages: [{ role: "user", nope: true }] });
      check("malformed message -> 400 (validated)", junk.status === 400, junk.status);
      const lastAsst = await chat({ messages: [msg("hi"), msg("hello", "assistant")] });
      check("last message from assistant -> 400", lastAsst.status === 400);
      const blank = await chat({ messages: [msg("   ")] });
      check("blank message -> 400", blank.status === 400);
      const long = await chat({ messages: [msg("x".repeat(2001))] });
      check("2,001 characters -> 400 MESSAGE_TOO_LONG", long.status === 400 && (await codeOf(long)) === "MESSAGE_TOO_LONG");
      const many = await chat({ messages: Array.from({ length: 201 }, () => msg("hi")) });
      check("201 messages -> 400 (bounded request)", many.status === 400);
    }
  }

  // ===================================================================== live
  if (runs("live")) {
    const base = process.env.BASE_URL ?? "http://localhost:3000";
    const up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
    section("STEP 4 - live: one real Gemini turn through /api/chat");
    if (!up) {
      console.log(`  SKIP  app not running at ${base}`);
    } else {
      const tok = ((await (await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 }) })).json()) as { token: string }).token;
      const t0 = Date.now();
      const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
        body: JSON.stringify({ messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "What's in my cart right now?" }] }] }),
      });
      check("200 + event stream", res.status === 200 && (res.headers.get("content-type") ?? "").includes("text/event-stream"), res.status);
      const chunks = (await res.text())
        .split("\n")
        .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
        .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>);
      const ms = Date.now() - t0;
      const tools = chunks.filter((c) => c.type === "tool-input-available").map((c) => c.toolName);
      const text = chunks.filter((c) => c.type === "text-delta").map((c) => c.delta).join("").trim();
      console.log(`  info  ${ms} ms | tools: ${tools.join(", ") || "none"} | reply: ${text.replace(/\s+/g, " ").slice(0, 160)}`);
      check("Gemini called view_cart", tools.includes("view_cart") || /empty/i.test(text), tools);
      check("reply says the cart is empty", /empty|nothing/i.test(text), text);
      check("no error chunk", !chunks.some((c) => c.type === "error"), chunks.find((c) => c.type === "error"));
    }

    section("STEP 6 - live: a full order by chat with real Gemini (2 turns, like the browser)");
    if (!up) console.log(`  SKIP  app not running at ${base}`);
    else {
      const { readUIMessageStream, parseJsonEventStream, uiMessageChunkSchema } = await import("ai");
      const D = await import("../src/lib/client/chat-display");
      type UIMessage = import("ai").UIMessage;
      type ToolPart = import("../src/lib/client/chat-display").ToolPart;
      const tok = ((await (await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }) })).json()) as { token: string }).token;
      const turn = async (messages: UIMessage[]) => {
        const t0 = Date.now();
        const res = await fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify({ messages }) });
        const chunks = parseJsonEventStream({ stream: res.body!, schema: uiMessageChunkSchema }).pipeThrough(
          new TransformStream({ transform: (r, c) => { if (r.success) c.enqueue(r.value); } }),
        );
        let msg: UIMessage | undefined;
        for await (const m of readUIMessageStream({ stream: chunks })) msg = m;
        const tools = (msg?.parts ?? []).filter((p) => D.isToolPart(p)).map((p) => D.toolInfo(p as unknown as ToolPart));
        const text = (msg?.parts ?? []).filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join(" ").replace(/\s+/g, " ");
        console.log(`  info  ${Date.now() - t0} ms | ${tools.map((t) => `${t.name}:${t.status === "ok" ? "ok" : t.code ?? t.status}`).join(", ") || "no tools"} | ${text.slice(0, 200)}`);
        return { msg: { ...msg!, id: `a${messages.length}` }, tools };
      };
      let chat: UIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "Add one Mysore Masala Dosa (dish D0001) from Chaat Hub 1 to my cart and show me the order preview." }] }];
      const r1 = await turn(chat);
      chat = [...chat, r1.msg];
      const card = r1.msg.parts.map((p) => (D.isToolPart(p) ? D.previewFrom(p as unknown as ToolPart) : null)).find(Boolean);
      check("turn 1: Gemini added the dosa and made a preview", !!card, r1.tools.map((t) => t.name));
      check("turn 1: Gemini did NOT place the order by itself", !r1.tools.some((t) => t.name === "place_order" && t.status === "ok"));
      if (card) {
        chat = [...D.fromStorage(JSON.stringify(D.forStorage(chat))), { id: "u2", role: "user", parts: [{ type: "text", text: D.yesMessage(card) }] }];
        const r2 = await turn(chat);
        const order = r2.msg.parts.map((p) => (D.isToolPart(p) ? D.orderFrom(p as unknown as ToolPart) : null)).find(Boolean);
        check("turn 2: after the Yes button text, Gemini placed the order", order?.status === "PLACED", r2.tools.map((t) => `${t.name}:${t.code ?? t.status}`));
        if (order) {
          const c = await fetch(`${base}/api/orders/${order.order_id}/cancel`, { method: "POST", headers: { authorization: `Bearer ${tok}` } });
          check("test order cancelled again", c.ok, c.status);
        }
      }
    }

    section("STEP 7 - live: Gemini sees a change made by hand in the panel");
    if (!up) console.log(`  SKIP  app not running at ${base}`);
    else {
      const tok2 = ((await (await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 2000 }) })).json()) as { token: string }).token;
      const h = { "content-type": "application/json", authorization: `Bearer ${tok2}` };
      await fetch(`${base}/api/cart/items`, { method: "POST", headers: h, body: JSON.stringify({ dish_id: "D0001" }) });
      await fetch(`${base}/api/cart/items`, { method: "PATCH", headers: h, body: JSON.stringify({ dish_id: "D0001", quantity: 3 }) }); // the "+" button, twice
      const t0 = Date.now();
      const res = await fetch(`${base}/api/chat`, { method: "POST", headers: h, body: JSON.stringify({ messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "How many dosas are in my cart now, and what's the total?" }] }] }) });
      const text = (await res.text()).split("\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)) as { type: string; delta?: string }).filter((c) => c.type === "text-delta").map((c) => c.delta).join("").replace(/\s+/g, " ");
      console.log(`  info  ${Date.now() - t0} ms | ${text.slice(0, 200)}`);
      check("Gemini's answer has the new quantity (3) and total (₹1,029)", /\b3\b|three/i.test(text) && /1,?029/.test(text), text);
      await fetch(`${base}/api/cart`, { method: "DELETE", headers: h });
    }
  }

  // ===================================================================== pages
  if (runs("pages")) {
    const { safeNext, CITIES, DIET_OPTIONS, ALLERGEN_OPTIONS } = await import("../src/lib/client/api");
    const R = await import("../src/lib/services/rules");

    section("STEP 3 - pages: pure helpers");
    check("safeNext: /chat kept", safeNext("/chat") === "/chat");
    check("safeNext: /profile?x=1 kept", safeNext("/profile?x=1") === "/profile?x=1");
    for (const bad of [null, "", "https://evil.com", "//evil.com", "/\\evil.com", "/login", "/signup?next=/chat", "javascript:alert(1)"]) {
      check(`safeNext: ${JSON.stringify(bad)} -> /chat (no open redirect)`, safeNext(bad) === "/chat", safeNext(bad));
    }
    check("form cities == server cities (6)", JSON.stringify(CITIES) === JSON.stringify(Object.keys(R.CITY_CENTERS)) && CITIES.length === 6);
    check("form diets == server diets (4)", JSON.stringify(DIET_OPTIONS.map((d) => d.value)) === JSON.stringify(R.DIETS));
    check("form allergens == server allergens (7)", JSON.stringify(ALLERGEN_OPTIONS.map((a) => a.value)) === JSON.stringify(R.ALLERGENS));

    const base = process.env.BASE_URL ?? "http://localhost:3000";
    const up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
    if (!up) {
      console.log(`  SKIP  HTTP page checks: app not running at ${base} (start it with: npm run dev)`);
    } else {
      section("STEP 3 - pages: redirects (proxy)");
      const get = (path: string, cookie?: string) =>
        fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
      const loc = (r: Response) => (r.headers.get("location") ?? "").replace(base, "");
      for (const [path, want] of [
        ["/", "/login"],
        ["/chat", "/login?next=%2Fchat"],
        ["/profile", "/login?next=%2Fprofile"],
      ] as const) {
        const r = await get(path);
        check(`logged out: ${path} -> ${want}`, r.status === 307 && loc(r) === want, `${r.status} ${loc(r)}`);
      }
      for (const [path, text] of [
        ["/login", "Log in"],
        ["/signup", "Create your account"],
      ] as const) {
        const r = await get(path);
        const html = await r.text();
        check(`logged out: ${path} -> 200 page`, r.status === 200 && html.includes(text) && html.includes("Twiggy Genie"), r.status);
      }

      section("STEP 3 - pages: sign up / log in / log out (API the forms call)");
      const email = `genie-test-${Date.now()}@example.com`;
      const post = (path: string, body: unknown, cookie?: string, method = "POST") =>
        fetch(`${base}${path}`, {
          method,
          headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
          body: JSON.stringify(body),
        });
      const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
      const signupBody = { name: "Test Genie", email, password: "secret-pass-1", city: "Bengaluru", diet: "jain", allergens: ["peanut", "milk"], budget: 400 };
      const su = await post("/api/auth/signup", signupBody);
      const suJson = (await su.json()) as { user?: { diet?: string; allergens?: string[]; address?: { text?: string } } };
      const cookie = cookieOf(su);
      check("signup -> 201 + session cookie", su.status === 201 && cookie.startsWith("twiggy_token="), su.status);
      check("signup saved diet jain + allergens (milk -> dairy)", suJson.user?.diet === "jain" && JSON.stringify(suJson.user?.allergens?.sort()) === '["dairy","peanut"]', suJson.user);
      check("signup with no address -> city centre", suJson.user?.address?.text === "Bengaluru city centre", suJson.user?.address);
      check("session cookie is HttpOnly + SameSite", /HttpOnly/i.test(su.headers.get("set-cookie") ?? "") && /SameSite=Lax/i.test(su.headers.get("set-cookie") ?? ""));
      const dup = await post("/api/auth/signup", signupBody);
      check("same email again -> 409 EMAIL_TAKEN", dup.status === 409 && ((await dup.json()) as { error?: { code?: string } }).error?.code === "EMAIL_TAKEN");
      const short = await post("/api/auth/signup", { ...signupBody, email: `x${email}`, password: "short" });
      check("password under 8 chars -> 400 with a readable message", short.status === 400 && /8 characters/.test(await short.text()));
      const bad = await post("/api/auth/login", { email, password: "wrong-password" });
      check("wrong password -> 401 INVALID_LOGIN", bad.status === 401 && /INVALID_LOGIN/.test(await bad.text()));
      const li = await post("/api/auth/login", { email: email.toUpperCase(), password: "secret-pass-1" });
      check("login (email in capitals) -> 200 + cookie", li.status === 200 && cookieOf(li).startsWith("twiggy_token="), li.status);

      section("STEP 3 - pages: logged in");
      for (const [path, want] of [
        ["/", "/chat"],
        ["/login", "/chat"],
        ["/signup", "/chat"],
      ] as const) {
        const r = await get(path, cookie);
        check(`logged in: ${path} -> ${want}`, r.status === 307 && loc(r) === want, `${r.status} ${loc(r)}`);
      }
      for (const path of ["/chat", "/profile"]) {
        const r = await get(path, cookie);
        check(`logged in: ${path} -> 200`, r.status === 200, r.status);
      }

      section("STEP 3 - pages: profile page (PUT /api/profile)");
      type P = { city: string; diet: string; allergens: string[]; budget: number; address: { text: string; lat: number; lng: number } };
      const put = async (body: unknown) => {
        const r = await post("/api/profile", body, cookie, "PUT");
        return { status: r.status, json: (await r.json()) as P & { error?: { code?: string; message?: string } } };
      };
      const p1 = await put({ address: "12 MG Road, Bengaluru", budget: 350, diet: "veg", allergens: ["peanut"] });
      check("save address + budget + diet + allergens", p1.status === 200 && p1.json.address.text === "12 MG Road, Bengaluru" && p1.json.budget === 350 && p1.json.diet === "veg" && p1.json.allergens.join() === "peanut", p1.json);
      const p2 = await put({ city: "Mumbai" });
      check("saving ONLY the city keeps allergies, diet and budget (bug fix)", p2.json.allergens?.join() === "peanut" && p2.json.diet === "veg" && p2.json.budget === 350, p2.json);
      const p2b = await put({ name: "Renamed" });
      check("saving ONLY the name keeps allergies and budget", p2b.json.allergens?.join() === "peanut" && p2b.json.budget === 350, p2b.json);
      const p2c = await put({ allergens: [] });
      check("allergies CAN still be cleared on purpose (allergens: [])", p2c.status === 200 && p2c.json.allergens.length === 0, p2c.json);
      await put({ allergens: ["peanut"] });
      check("move to Mumbai, no new address -> 'Mumbai city centre' (bug fix)", p2.json.city === "Mumbai" && p2.json.address.text === "Mumbai city centre", p2.json.address);
      check("move to Mumbai -> map point = Mumbai centre", p2.json.address.lat === R.CITY_CENTERS.Mumbai.lat && p2.json.address.lng === R.CITY_CENTERS.Mumbai.lng);
      const p3 = await put({ city: "Pune", address: "FC Road, Pune" });
      check("move to Pune WITH an address -> that address kept", p3.json.city === "Pune" && p3.json.address.text === "FC Road, Pune", p3.json.address);
      const p4 = await put({ budget: 10 });
      check("budget 10 -> 400 with a readable message", p4.status === 400 && /budget/i.test(p4.json.error?.message ?? ""), p4.json);
      const p5 = await put({ diet: "pescatarian" });
      check("unknown diet -> 400", p5.status === 400, p5.status);
      const after = (await (await fetch(`${base}/api/profile`, { headers: { cookie } })).json()) as P;
      check("bad saves changed nothing", after.city === "Pune" && after.budget === 350 && after.diet === "veg" && after.allergens.join() === "peanut", after);

      section("STEP 3 - pages: stale session + log out");
      const fake = "twiggy_token=twg_not_a_real_token_123456";
      const staleChat = await get("/chat", fake);
      const staleApi = await fetch(`${base}/api/profile`, { headers: { cookie: fake } });
      check("stale cookie: /chat page loads (proxy only checks the cookie exists)", staleChat.status === 200, staleChat.status);
      check("stale cookie: /api/profile -> 401 (page then logs out + goes to /login)", staleApi.status === 401, staleApi.status);
      const lo = await post("/api/auth/logout", {}, cookie);
      check("logout clears the cookie (Max-Age=0)", lo.status === 200 && /Max-Age=0/.test(lo.headers.get("set-cookie") ?? ""));
      const afterLogout = await fetch(`${base}/api/profile`, { headers: { cookie } });
      check("old cookie no longer works after logout (token revoked)", afterLogout.status === 401, afterLogout.status);

      section("STEP 3 - no secrets in the browser bundle");
      const { readdirSync, readFileSync, statSync, existsSync } = await import("node:fs");
      const { join } = await import("node:path");
      const dir = ".next/static";
      if (!existsSync(dir)) {
        console.log("  SKIP  no .next/static (run npm run build first)");
      } else {
        const files: string[] = [];
        const walk = (d: string) => {
          for (const f of readdirSync(d)) {
            const p = join(d, f);
            if (statSync(p).isDirectory()) walk(p);
            else if (p.endsWith(".js")) files.push(p);
          }
        };
        walk(dir);
        const secrets = [
          ["GOOGLE_GENERATIVE_AI_API_KEY", process.env.GOOGLE_GENERATIVE_AI_API_KEY],
          ["DATABASE_URL", process.env.DATABASE_URL],
          ["database password", process.env.DATABASE_URL?.match(/:\/\/[^:]+:([^@]+)@/)?.[1]],
        ].filter((s): s is [string, string] => !!s[1] && s[1].length > 6);
        const leaks = secrets.filter(([, v]) => files.some((f) => readFileSync(f, "utf8").includes(v)));
        check(`${files.length} browser JS files contain none of: ${secrets.map((s) => s[0]).join(", ")}`, files.length > 0 && leaks.length === 0, leaks.map((l) => l[0]));
      }
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) console.log("Failed:\n - " + failures.join("\n - "));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
