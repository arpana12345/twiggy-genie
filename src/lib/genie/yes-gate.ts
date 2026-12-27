// Phase 4, Step 5: the YES gate (decision D2, rule R5b).
//
// The confirmation id (R5) proves a preview was made for THIS cart. It does not prove the USER
// saw it and agreed: a model could call preview_order and place_order in the same reply, or
// decide "the user obviously wants it". So, for Genie only, place_order is also checked in code:
//
//   1. the preview with this confirmation_id was shown in an EARLIER turn
//      (it is in the chat history, before the user's latest message)
//   2. the user's latest message is a clear yes ("yes", "ok place it", "haan") with nothing that
//      hedges or changes the order ("yes but…", "wait", "no", "yes? how much")
//   3. above ₹2,000: the user said yes twice in a row since the preview, or said yes together
//      with the amount ("yes, 4090")
//
// MCP clients (Claude Desktop, Cursor…) are the user's own assistant, so /mcp keeps R5 only.
// The amount and high-value flag come from the database (the confirmation row), never from the
// chat history the browser sends.
import { and, eq } from "drizzle-orm";
import type { UIMessage } from "ai";
import { db } from "@/lib/db";
import { orderConfirmations } from "@/lib/db/schema";
import type { User } from "@/lib/services/auth";
import { refuse } from "@/lib/services/guard";
import { HIGH_VALUE_THRESHOLD } from "@/lib/services/rules";
import type { ToolName, ToolOutcome } from "@/lib/tools/registry";

// ---------- 1. Is this message a clear yes? (pure) ----------

/** At least one of these must appear. Multi-word ones are matched as phrases first. */
const YES_PHRASES = [
  "go ahead", "place it", "place the order", "place order", "order it", "book it", "do it",
  "sounds good", "looks good", "looks fine", "all good", "theek hai", "thik hai", "kar do", "karo",
  "lets go", "let's go", "go for it",
  "kar dijiye", "kar dijiyega", "mangwa do", "manga do", "bhej do", "ठीक है", "कर दो", "कर दीजिए", "मंगवा दो",
];
const YES_WORDS = new Set([
  "yes", "yess", "yesss", "yeah", "yea", "yep", "yup", "ya", "yah", "y", "ok", "okay", "okk", "okey", "k", "kk",
  "sure", "confirm", "confirmed", "confirming", "proceed", "haan", "haa", "han", "ha", "ji", "done", "correct",
  "absolutely", "definitely", "alright", "perfect", "affirmative", "bilkul",
  "हाँ", "हां", "जी", "बिल्कुल", "👍", "✅", "👌",
]);
/** Words that may sit next to a yes without changing it ("yes please, place the order now"). */
const FILLER_WORDS = new Set([
  "please", "pls", "plz", "thanks", "thank", "you", "ty", "go", "ahead", "place", "it", "the", "order", "this",
  "that", "one", "do", "now", "and", "is", "fine", "good", "great", "sounds", "looks", "all", "right", "sir",
  "genie", "book", "lets", "let's", "for", "with", "rs", "inr", "rupees", "₹", "amount", "total", "of", "to",
  "i", "im", "i'm", "am", "a", "an", "hai", "theek", "thik", "kar", "karo", "chalo", "bhai", "ji", "yes,",
  "super", "cool", "awesome", "nice", "go-ahead", "that's", "thats", "me", "we", "us", "agree", "want",
  "pay", "ready", "really", "so", "very", "much", "just", "only", "already", "same", "fire", "away", "on",
  "yaar", "ऑर्डर", "भाई", "यार",
]);
/** Any of these means "not a clear yes" (hedging, changing the order, or saying no). */
const STOP_WORDS = new Set([
  "no", "nope", "nah", "not", "dont", "don't", "do not", "wait", "hold", "stop", "cancel", "change", "instead",
  "but", "except", "without", "remove", "swap", "replace", "actually", "hmm", "hmmm", "later", "maybe", "wrong",
  "add", "more", "less", "nahi", "nahin", "nai", "mat", "नहीं", "मत", "रुको", "ruko", "rukna", "never", "if", "or", "unless", "first", "before",
  "after", "why", "what", "how", "which", "when", "who", "can", "could", "should", "would", "too", "expensive",
  "costly", "?", "reconsider", "rethink", "think", "nevermind", "never mind", "else", "another", "different",
]);

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/(\d),(?=\d)/g, "$1") // 4,090 -> 4090
    .replace(/₹\s*/g, "₹ ")
    .replace(/[!.,;:()"।]+/g, " ")
    .replace(/\?/g, " ? ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * true only for a short, unambiguous yes. Deliberately strict: an unknown word makes it "not a
 * clear yes", and Genie simply asks again. A false "no" costs one extra message; a false "yes"
 * would place an order the user did not want.
 */
export function isClearYes(text: string): boolean {
  const t = normalize(text);
  if (!t || t.length > 120) return false;
  if (t.includes("?")) return false; // "yes? how much is it"
  for (const stop of STOP_WORDS) if (stop.includes(" ") && t.includes(stop)) return false;

  let rest = ` ${t} `;
  let sawYes = false;
  for (const phrase of YES_PHRASES) {
    if (rest.includes(` ${phrase} `)) {
      sawYes = true;
      rest = rest.split(` ${phrase} `).join(" ");
    }
  }
  const words = rest.split(" ").filter(Boolean);
  if (words.length > 12) return false;
  for (const w of words) {
    if (STOP_WORDS.has(w)) return false;
    if (YES_WORDS.has(w)) sawYes = true;
    else if (!FILLER_WORDS.has(w) && !/^\d+$/.test(w)) return false; // unknown word -> not clear
  }
  return sawYes;
}

/** Does the text mention this rupee amount? ("yes, 4090", "confirm ₹4,090", "4090 is fine") */
export function mentionsAmount(text: string, total: number): boolean {
  const nums = normalize(text).match(/\d+/g) ?? [];
  return nums.some((n) => Number(n) === Math.round(total));
}

// ---------- 2. Read the chat history (pure) ----------

function textOf(m: UIMessage): string {
  return m.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("\n");
}

/** confirmation_ids of every preview_order that returned in this message. */
function previewIdsIn(m: UIMessage): string[] {
  const ids: string[] = [];
  for (const part of m.parts as Array<Record<string, unknown>>) {
    const isPreview =
      part.type === "tool-preview_order" || (part.type === "dynamic-tool" && part.toolName === "preview_order");
    if (!isPreview || part.state !== "output-available") continue;
    const out = part.output as { confirmation_id?: unknown } | undefined;
    if (typeof out?.confirmation_id === "string") ids.push(out.confirmation_id);
  }
  return ids;
}

export type YesGateDecision =
  | { ok: true; reason: string }
  | { ok: false; code: "NEEDS_USER_YES" | "NEEDS_AMOUNT_CONFIRMATION"; reason: string; message: string };

/**
 * The decision itself, without the database: history + confirmation id + (trusted) amount.
 * `messages` is the chat history sent with this turn; tool calls made during the current turn are
 * NOT in it, so a preview made in the same reply is "not shown yet" by construction.
 */
export function checkPlaceOrder(
  messages: UIMessage[],
  confirmationId: string,
  confirmation: { total: number; highValue: boolean },
): YesGateDecision {
  const lastUser = messages.findLastIndex((m) => m.role === "user");
  const previewAt = messages.findLastIndex(
    (m, i) => i < lastUser && m.role === "assistant" && previewIdsIn(m).includes(confirmationId),
  );
  if (lastUser < 0 || previewAt < 0)
    return {
      ok: false,
      code: "NEEDS_USER_YES",
      reason: "preview not shown in an earlier turn",
      message:
        "The user has not seen this order preview yet. Show them the preview (items, total, ETA, address) and ask " +
        "whether to place it. Do not call place_order until they reply with a clear yes.",
    };

  const said = messages.slice(previewAt + 1).filter((m) => m.role === "user").map(textOf);
  const latest = said[said.length - 1] ?? "";
  if (!isClearYes(latest))
    return {
      ok: false,
      code: "NEEDS_USER_YES",
      reason: "latest user message is not a clear yes",
      message:
        "The user's latest message is not a clear yes to the order preview. Do not place the order. Answer what " +
        "they said or make the change they asked for; if anything in the cart changes, call preview_order again " +
        "and ask for a fresh yes.",
    };

  if (confirmation.highValue) {
    const twoYes = said.length >= 2 && isClearYes(said[said.length - 2]);
    if (!twoYes && !mentionsAmount(latest, confirmation.total))
      return {
        ok: false,
        code: "NEEDS_AMOUNT_CONFIRMATION",
        reason: `high value ₹${confirmation.total}: one yes without the amount`,
        message:
          `This order is ₹${confirmation.total}, above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to confirm this exact ` +
          `amount once more (e.g. "Yes, ₹${confirmation.total}"), then call place_order with confirm_high_value=true.`,
      };
    return { ok: true, reason: twoYes ? "high value: two yes turns" : "high value: yes with the amount" };
  }
  return { ok: true, reason: "clear yes after the preview" };
}

// ---------- 3. The guard Genie plugs into its tools ----------

/** Guard for genieTools(): checks place_order only, every other tool passes straight through. */
export function yesGate(user: User, messages: UIMessage[]) {
  return async (name: ToolName, args: unknown): Promise<ToolOutcome | null> => {
    if (name !== "place_order") return null;
    const id = (args as { confirmation_id?: unknown } | null)?.confirmation_id;
    if (typeof id !== "string" || !id.trim()) return null; // place_order itself refuses (CONFIRMATION_REQUIRED)

    const [row] = await db
      .select({ total: orderConfirmations.total, highValue: orderConfirmations.highValue })
      .from(orderConfirmations)
      .where(and(eq(orderConfirmations.id, id.trim()), eq(orderConfirmations.userId, user.id)));
    if (!row) return null; // unknown / other user's code: place_order refuses it (INVALID_CONFIRMATION)

    const decision = checkPlaceOrder(messages, id.trim(), row);
    if (decision.ok) return null;
    const err = refuse("R5b", decision.code, decision.message, 422, {
      user_id: user.id,
      reason: decision.reason,
      total: row.total,
    });
    return { ok: false, code: err.code, message: err.message, details: err.details };
  };
}
