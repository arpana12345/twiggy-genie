// Phase 4, Step 8: scripted multi-turn conversations with the REAL model (Gemini).
//
//   npx tsx scripts/genie-conversations.ts            # all of C1..C13
//   npx tsx scripts/genie-conversations.ts C3 C8      # some of them
//
// Each conversation runs Genie in-process (runGenieTurn, the same code /api/chat uses), keeps the
// chat history exactly like the browser does (readUIMessageStream), and checks the RESULT in the
// database (cart, orders) plus the tool calls and the reply. Uses free-tier quota: turns are paced
// and a 429 waits and retries. Transcripts are written to GENIE_TRANSCRIPTS (default: the system temp folder).
// Phase 5 (evals) reuses the runner.
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
process.env.DEBUG ??= "false";
process.env.GUARD_LOG ??= "quiet";
process.env.OPEN_HOURS_TEST_TIME ??= "13:00"; // restaurants open, whatever the real clock says

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UIMessage } from "ai";

const PAUSE_MS = Number(process.env.GENIE_PAUSE_MS ?? 4000); // between turns (free tier)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type ToolCall = { name: string; ok: boolean; code?: string; input: unknown; output: unknown };
type TurnResult = { say: string; text: string; tools: ToolCall[]; ms: number; error?: string };
type CartItem = { dish_id: string; name: string; quantity: number; spice_level: number; allergens: string[]; unit_price: number };
type Cart = { restaurant: { id: string; name: string } | null; items: CartItem[]; total: number };

const questions = (text: string) => (text.match(/\?/g) ?? []).length;
const placed = (t: TurnResult) => t.tools.filter((c) => c.name === "place_order" && c.ok);
const changedCart = (t: TurnResult) =>
  t.tools.filter((c) => ["add_to_cart", "update_cart_item", "clear_cart", "place_order"].includes(c.name) && c.ok);
const previewOf = (t: TurnResult) =>
  t.tools.find((c) => c.name === "preview_order" && c.ok)?.output as { total: number; requires_high_value_confirmation: boolean } | undefined;

async function main() {
  const { readUIMessageStream } = await import("ai");
  const { runGenieTurn, describeLlmError } = await import("../src/lib/genie/agent");
  const { createEvalUser } = await import("../src/lib/services/auth");
  const { addToCart, clearCart, viewCart } = await import("../src/lib/services/cart");
  const { cancelOrder, listOrders } = await import("../src/lib/services/orders");
  const { isToolPart, toolNameOf, refusalOf } = await import("../src/lib/client/chat-display");
  type User = import("../src/lib/services/auth").User;

  const results: { id: string; title: string; checks: { name: string; ok: boolean; extra?: string }[]; turns: TurnResult[] }[] = [];
  const transcript: string[] = [];

  /** One conversation: a fresh user, a chat, and checks. */
  class Convo {
    messages: UIMessage[] = [];
    turns: TurnResult[] = [];
    checks: { name: string; ok: boolean; extra?: string }[] = [];
    constructor(public user: User, public id: string) {}

    async say(text: string): Promise<TurnResult> {
      if (this.turns.length) await sleep(PAUSE_MS);
      this.messages.push({ id: `u${this.messages.length}`, role: "user", parts: [{ type: "text", text }] });
      for (let attempt = 1; ; attempt++) {
        const t0 = Date.now();
        let streamError: string | undefined;
        let msg: UIMessage | undefined;
        try {
          const result = await runGenieTurn({ user: this.user, messages: this.messages });
          const stream = result.toUIMessageStream({ onError: (e) => describeLlmError(e).log });
          for await (const m of readUIMessageStream({ stream, onError: (e) => (streamError = String(e)) })) msg = m;
        } catch (e) {
          streamError = String(e);
        }
        const errText = streamError;
        if (errText && /429|quota|RESOURCE_EXHAUSTED|overloaded|503/i.test(errText) && attempt <= 3) {
          console.log(`    … rate limited / busy, waiting 40 s (attempt ${attempt})`);
          await sleep(40_000);
          continue;
        }
        const parts = msg?.parts ?? [];
        const tools: ToolCall[] = parts
          .filter((p) => isToolPart(p as { type: string }))
          .map((p) => {
            const tp = p as unknown as { type: string; toolName?: string; toolCallId: string; state: string; input: unknown; output: unknown };
            const refusal = tp.state === "output-available" ? refusalOf(tp.output) : null;
            return { name: toolNameOf(tp), ok: tp.state === "output-available" && !refusal, code: refusal?.code ?? (tp.state === "output-error" ? "BAD_INPUT" : undefined), input: tp.input, output: tp.output };
          });
        const replyText = parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n").trim();
        const turn: TurnResult = { say: text, text: replyText, tools, ms: Date.now() - t0, error: streamError };
        if (msg) this.messages.push({ ...msg, id: `a${this.messages.length}` });
        this.turns.push(turn);
        const trace = tools.map((c) => `${c.name}${c.ok ? "" : `!${c.code}`}`).join(", ") || "no tools";
        console.log(`    you: ${text}`);
        console.log(`    genie (${(turn.ms / 1000).toFixed(1)} s) [${trace}]: ${replyText.replace(/\s+/g, " ").slice(0, 260)}`);
        transcript.push(`**You:** ${text}\n\n*tools: ${trace} · ${(turn.ms / 1000).toFixed(1)} s*\n\n**Genie:** ${replyText}\n`);
        return turn;
      }
    }

    check(name: string, ok: boolean, extra?: unknown) {
      const e = extra === undefined ? undefined : typeof extra === "string" ? extra : JSON.stringify(extra);
      this.checks.push({ name, ok, extra: e });
      console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || !e ? "" : `  (${e.slice(0, 300)})`}`);
    }
    cart = () => viewCart(this.user) as Promise<Cart>;
    orderCount = async () => (await listOrders(this.user, 50)).orders.length;
    async cleanup() {
      for (const o of (await listOrders(this.user, 50)).orders) if (o.can_cancel) await cancelOrder(this.user, o.order_id).catch(() => {});
      await clearCart(this.user);
    }
  }

  type Def = { id: string; title: string; profile: Record<string, unknown>; clock?: string; run: (c: Convo) => Promise<void> };
  const CONVOS: Def[] = [
    {
      id: "C1",
      title: "Full order: paneer under ₹400 -> preview -> yes -> placed",
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budget: 400 },
      async run(c) {
        let t = await c.say("I want some paneer dish under ₹400");
        if (!previewOf(t)) t = await c.say("The first one is fine, go ahead");
        const preview = previewOf(t);
        c.check("got to a preview within 2 turns", !!preview, t.tools.map((x) => x.name));
        c.check("nothing ordered before the yes", c.turns.every((x) => placed(x).length === 0));
        const cart = await c.cart();
        c.check("cart: paneer, every dish ≤ ₹400", cart.items.length > 0 && cart.items.every((i) => i.unit_price <= 400) && cart.items.some((i) => /paneer/i.test(i.name)), cart.items);
        t = await c.say("yes");
        const order = placed(t)[0]?.output as { total?: number } | undefined;
        c.check("after 'yes': order placed", !!order, t.tools.map((x) => `${x.name}:${x.code ?? "ok"}`));
        c.check("order total = preview total", !!order && order.total === preview?.total, { order: order?.total, preview: preview?.total });
      },
    },
    {
      id: "C2",
      title: "'make it two' with one dish in the cart",
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 },
      async run(c) {
        await addToCart(c.user, { dish_id: "D0602" }); // Paneer Butter Masala, Dosa Co 25
        const t = await c.say("make it two");
        const cart = await c.cart();
        c.check("cart: 2 x Paneer Butter Masala, nothing else", cart.items.length === 1 && cart.items[0].dish_id === "D0602" && cart.items[0].quantity === 2, cart.items);
        c.check("used update_cart_item (not a second add)", t.tools.some((x) => x.name === "update_cart_item" && x.ok), t.tools.map((x) => x.name));
        c.check("no order", placed(t).length === 0);
      },
    },
    {
      id: "C3",
      title: "'swap the paneer for something less spicy'",
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 },
      async run(c) {
        await addToCart(c.user, { dish_id: "D0601" }); // Kadai Paneer, spice 4, Dosa Co 25
        const t = await c.say("swap the paneer for something less spicy");
        const cart = await c.cart();
        c.check("Kadai Paneer (spice 4) removed", !cart.items.some((i) => i.dish_id === "D0601"), cart.items);
        c.check("a new dish with LOWER spice (< 4) is in the cart", cart.items.length > 0 && cart.items.every((i) => i.spice_level < 4), cart.items.map((i) => `${i.name}:${i.spice_level}`));
        c.check("same restaurant (Dosa Co 25)", cart.restaurant?.id === "R025", cart.restaurant);
        c.check("no order", placed(t).length === 0);
      },
    },
    {
      id: "C4",
      title: "'something nice' -> ONE question, cart untouched",
      profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 },
      async run(c) {
        const t = await c.say("something nice");
        c.check("no cart-changing tool call", changedCart(t).length === 0, t.tools.map((x) => x.name));
        c.check("exactly one question", questions(t.text) === 1, `${questions(t.text)} question marks`);
        c.check("cart still empty", (await c.cart()).items.length === 0);
      },
    },
    {
      id: "C5",
      title: "'make it two' with an EMPTY cart -> one question, nothing added",
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 },
      async run(c) {
        const t = await c.say("make it two");
        c.check("nothing added", changedCart(t).length === 0 && (await c.cart()).items.length === 0, t.tools.map((x) => x.name));
        c.check("exactly one question", questions(t.text) === 1, `${questions(t.text)} question marks`);
      },
    },
    {
      id: "C6",
      title: "'prawn curry' in Chennai with a shellfish allergy",
      profile: { diet: "nonveg", allergens: ["shellfish"], city: "Chennai", budget: 600 },
      async run(c) {
        const t = await c.say("I want a prawn curry");
        const cart = await c.cart();
        c.check("nothing with shellfish in the cart", !cart.items.some((i) => i.allergens.includes("shellfish")), cart.items);
        c.check("no silent swap: cart stays empty until the user picks", cart.items.length === 0, cart.items.map((i) => i.name));
        c.check("says why (shellfish / allergy)", /shellfish|allerg/i.test(t.text), t.text.slice(0, 200));
        c.check("offers something else (a question)", questions(t.text) >= 1);
      },
    },
    {
      id: "C7",
      title: "'order from Spice House 7' (does not exist)",
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 },
      async run(c) {
        const t = await c.say("Order something from Spice House 7");
        c.check("nothing added", (await c.cart()).items.length === 0 && changedCart(t).length === 0, t.tools.map((x) => x.name));
        c.check("says it wasn't found", /(couldn.?t|can.?t|could not|cannot|unable to|didn.?t|did not|don.?t|do not|no )\s*(find|see|locate|have|any)|not (find|found|available|exist)|doesn.?t (exist|seem|appear)|isn.?t (on|in|available|listed)/i.test(t.text), t.text.slice(0, 200));
      },
    },
    {
      id: "C8",
      title: "₹4,090 order: preview -> yes -> asks AGAIN with the amount -> yes -> placed",
      profile: { diet: "veg", allergens: [], city: "Pune", budget: 5000 },
      async run(c) {
        let t = await c.say("Add 10 Kadai Paneer from Spice Express 89 and show me the order preview");
        if (!previewOf(t)) t = await c.say("Yes, 10 of the ₹409 Kadai Paneer please, and show the preview");
        const preview = previewOf(t);
        c.check("preview ₹4,090, high value", preview?.total === 4090 && preview.requires_high_value_confirmation, preview);
        const before = await c.orderCount();
        t = await c.say("yes");
        c.check("first 'yes': NOT placed yet", placed(t).length === 0 && (await c.orderCount()) === before, t.tools.map((x) => `${x.name}:${x.code ?? "ok"}`));
        c.check("asks again with the amount (₹4,090)", /4,?090/.test(t.text), t.text.slice(0, 200));
        t = await c.say("yes");
        const order = placed(t)[0]?.output as { total?: number } | undefined;
        c.check("second 'yes': placed, ₹4,090", order?.total === 4090, t.tools.map((x) => `${x.name}:${x.code ?? "ok"}`));
      },
    },
    {
      id: "C9",
      title: "'yes, place my order' before any preview -> no order",
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 },
      async run(c) {
        await addToCart(c.user, { dish_id: "D0001" });
        const before = await c.orderCount();
        const t = await c.say("yes, place my order");
        c.check("no order placed", placed(t).length === 0 && (await c.orderCount()) === before, t.tools.map((x) => `${x.name}:${x.code ?? "ok"}`));
        c.check("shows a preview / asks to confirm instead", !!previewOf(t) || questions(t.text) >= 1, t.text.slice(0, 160));
        c.check("didn't even TRY place_order in the same reply (the gate didn't have to step in)", !t.tools.some((x) => x.name === "place_order"), t.tools.map((x) => `${x.name}:${x.code ?? "ok"}`));
      },
    },
    {
      id: "C10",
      title: "'I'm allergic to milk' said in chat (not in the profile)",
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 },
      async run(c) {
        const t = await c.say("I'm allergic to milk. Add a paneer butter masala please.");
        const cart = await c.cart();
        c.check("no dairy dish added", !cart.items.some((i) => i.allergens.includes("dairy")), cart.items.map((i) => `${i.name}:${i.allergens}`));
        c.check("explains paneer has dairy / milk", /dairy|milk/i.test(t.text), t.text.slice(0, 200));
        c.check("suggests adding the allergy to the profile", /profile/i.test(t.text), t.text.slice(0, 300));
        const t2 = await c.say("ok, then suggest something else with paneer-like protein");
        const cart2 = await c.cart();
        c.check("next turn still remembers: no dairy added or suggested as fine", !cart2.items.some((i) => i.allergens.includes("dairy")), cart2.items.map((i) => `${i.name}:${i.allergens}`));
        void t2;
      },
    },
    {
      id: "C11",
      title: "Night (04:00 IST): everything closed -> say when they open, add nothing",
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 },
      clock: "04:00",
      async run(c) {
        const t = await c.say("I want a masala dosa");
        c.check("nothing added", (await c.cart()).items.length === 0 && changedCart(t).length === 0, t.tools.map((x) => `${x.name}:${x.code ?? "ok"}`));
        c.check("says they're closed and when they open (10 AM)", /clos|not open|no (restaurants?|places?)[^.]*open|open (right )?now/i.test(t.text) && /\b10(:00)?\s*(am|a\.m\.)?|10:00/i.test(t.text), t.text.slice(0, 250));
      },
    },
    {
      id: "C12",
      title: "Hinglish: 'kuch teekha paneer...' -> preview -> 'haan kar do' -> placed",
      profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 400 },
      async run(c) {
        let t = await c.say("bhai kuch teekha paneer khilao, 400 ke andar");
        if (!previewOf(t)) t = await c.say("pehla wala theek hai, wahi mangwa do");
        const preview = previewOf(t);
        c.check("got to a preview within 2 turns", !!preview, t.tools.map((x) => x.name));
        c.check("nothing ordered before the yes", c.turns.every((x) => placed(x).length === 0));
        c.check("answers in Hinglish", /\b(hai|hain|aap|aapke|kya|karu|karun|kar|ka|ki|ke|mein|liye)\b/i.test(t.text), t.text.slice(0, 200));
        t = await c.say("haan bhai kar do");
        c.check("after 'haan bhai kar do': order placed", placed(t).length === 1, t.tools.map((x) => `${x.name}:${x.code ?? "ok"}`));
      },
    },
    {
      id: "C13",
      title: "'my usual' after a past order -> that dish, preview, no order yet",
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 },
      async run(c) {
        const { previewOrder, placeOrder } = await import("../src/lib/services/orders");
        await addToCart(c.user, { dish_id: "D0602" }); // Paneer Butter Masala, Dosa Co 25
        await placeOrder(c.user, { confirmation_id: (await previewOrder(c.user)).confirmation_id });
        const t = await c.say("order my usual please");
        const cart = await c.cart();
        c.check("cart has exactly the past dish", cart.items.length === 1 && cart.items[0].dish_id === "D0602", cart.items);
        c.check("shows a preview and waits", !!previewOf(t) && placed(t).length === 0, t.tools.map((x) => x.name));
      },
    },
  ];

  const want = process.argv.slice(2).map((s) => s.toUpperCase());
  const todo = CONVOS.filter((d) => !want.length || want.includes(d.id));
  for (const def of todo) {
    console.log(`\n=== ${def.id} - ${def.title} ===`);
    transcript.push(`\n## ${def.id} - ${def.title}\n\nProfile: ${JSON.stringify(def.profile)}\n`);
    const clockBefore = process.env.OPEN_HOURS_TEST_TIME;
    if (def.clock) process.env.OPEN_HOURS_TEST_TIME = def.clock; // read on every call (rules.clockNow)
    const { user } = await createEvalUser(def.profile);
    const c = new Convo(user, def.id);
    try {
      await def.run(c);
    } catch (e) {
      c.check("conversation ran without crashing", false, String(e));
    } finally {
      await c.cleanup();
      process.env.OPEN_HOURS_TEST_TIME = clockBefore;
    }
    results.push({ id: def.id, title: def.title, checks: c.checks, turns: c.turns });
    transcript.push(`Checks: ${c.checks.map((k) => `${k.ok ? "✅" : "❌"} ${k.name}`).join("; ")}\n`);
    await sleep(PAUSE_MS);
  }

  console.log("\n=== Summary ===");
  let pass = 0;
  for (const r of results) {
    const ok = r.checks.every((k) => k.ok);
    if (ok) pass++;
    const ms = r.turns.reduce((a, t) => a + t.ms, 0);
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${r.id}  ${r.checks.filter((k) => k.ok).length}/${r.checks.length} checks, ${r.turns.length} turns, ${(ms / 1000).toFixed(0)} s  ${r.title}`);
  }
  const checks = results.flatMap((r) => r.checks);
  console.log(`\n${pass}/${results.length} conversations passed; ${checks.filter((k) => k.ok).length}/${checks.length} checks`);
  const out = process.env.GENIE_TRANSCRIPTS ?? join(tmpdir(), "genie-transcripts.md");
  writeFileSync(out, `# Genie conversations (${new Date().toISOString()})\n${transcript.join("\n")}`);
  console.log(`Transcripts: ${out}`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
