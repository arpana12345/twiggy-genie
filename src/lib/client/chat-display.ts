// Phase 4, Step 6: pure helpers for the chat screen (no React, so the test script can check them).
//
//   toolInfo(part)        -> one tool call as a trace row: icon, label, key inputs, status + short result
//   previewFrom / orderFrom -> the preview_order / place_order results the cards are drawn from
//   storage helpers       -> what is kept in localStorage (decision D3)
import type { UIMessage } from "ai";

export const TOOL_META: Record<string, { icon: string; label: string }> = {
  search_restaurants: { icon: "🔍", label: "Search restaurants" },
  get_menu: { icon: "📖", label: "Read menu" },
  add_to_cart: { icon: "➕", label: "Add to cart" },
  update_cart_item: { icon: "✏️", label: "Change quantity" },
  view_cart: { icon: "🛒", label: "Check cart" },
  clear_cart: { icon: "🧹", label: "Clear cart" },
  preview_order: { icon: "🧾", label: "Order preview" },
  place_order: { icon: "✅", label: "Place order" },
  track_order: { icon: "🛵", label: "Track order" },
  cancel_order: { icon: "✖️", label: "Cancel order" },
  list_orders: { icon: "📋", label: "Recent orders" },
};

/** Tools whose result changes the cart or the orders: the cart panel refreshes after each one. */
export const DATA_TOOLS = new Set(["add_to_cart", "update_cart_item", "clear_cart", "place_order", "cancel_order"]);

/** Window events between the chat and the cart panel (Step 7). */
export const TURN_FINISHED_EVENT = "genie:turn-finished";
export const DATA_CHANGED_EVENT = "genie:data-changed";

/**
 * toolCallIds of cart/order tool calls that have FINISHED and are not in `seen` yet.
 * The chat calls this on every streamed update and fires DATA_CHANGED_EVENT when it is non-empty,
 * so the panel updates the moment "add_to_cart ✓" arrives, not at the end of the turn.
 */
export function newDataChanges(messages: UIMessage[], seen: ReadonlySet<string>): string[] {
  const fresh: string[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const p of m.parts) {
      const part = p as { type: string };
      if (!isToolPart(part) || part.state !== "output-available" || seen.has(part.toolCallId)) continue;
      if (DATA_TOOLS.has(toolNameOf(part)) && !refusalOf(part.output)) fresh.push(part.toolCallId);
    }
  }
  return fresh;
}

/** Plain-English labels for refusal codes, so the user SEES which guardrail fired. */
const REFUSAL_LABEL: Record<string, string> = {
  ALLERGEN_BLOCKED: "blocked: allergen",
  DIET_BLOCKED: "blocked: diet",
  RESTAURANT_CLOSED: "blocked: closed",
  OUT_OF_DELIVERY_AREA: "blocked: other city",
  CART_HAS_OTHER_RESTAURANT: "needs your OK: other restaurant",
  CART_EMPTY: "cart is empty",
  CART_NOT_ORDERABLE: "blocked: cart can't be ordered",
  CART_CHANGED: "cart changed: new preview needed",
  CONFIRMATION_REQUIRED: "blocked: no confirmation",
  INVALID_CONFIRMATION: "blocked: bad confirmation",
  CONFIRMATION_EXPIRED: "confirmation expired",
  CONFIRMATION_USED: "confirmation already used",
  HIGH_VALUE_CONFIRMATION_REQUIRED: "needs amount confirmation",
  NEEDS_USER_YES: "waiting for your yes",
  NEEDS_AMOUNT_CONFIRMATION: "waiting for amount confirmation",
  QUANTITY_LIMIT: "blocked: quantity limit",
  NOT_FOUND: "not found",
  SEARCH_LIMIT: "search limit for this reply",
  NOT_IN_CART: "not in cart",
  CANNOT_CANCEL: "too late to cancel",
  INVALID_INPUT: "bad input",
};

export type ToolPart = {
  type: string;
  toolName?: string;
  toolCallId: string;
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

export type ToolStatus = "running" | "ok" | "refused" | "error";

export type ToolInfo = {
  name: string;
  icon: string;
  label: string;
  inputs: string; // key inputs, short ("“dosa”, max ₹300")
  status: ToolStatus;
  result: string; // short result ("5 restaurants", "₹686, 2 items") or the refusal
  code?: string; // refusal code
};

export function isToolPart(part: { type: string }): part is ToolPart {
  return part.type.startsWith("tool-") || part.type === "dynamic-tool";
}

export function toolNameOf(part: ToolPart): string {
  return part.type === "dynamic-tool" ? (part.toolName ?? "tool") : part.type.slice("tool-".length);
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === "object" ? (x as Obj) : {});
const rupees = (n: unknown) => (typeof n === "number" ? `₹${n.toLocaleString("en-IN")}` : "");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The key inputs of a call, in a few words. */
export function describeInputs(name: string, input: unknown): string {
  const i = obj(input);
  const bits: string[] = [];
  switch (name) {
    case "search_restaurants":
      if (i.query) bits.push(`“${String(i.query)}”`);
      if (i.cuisine) bits.push(String(i.cuisine));
      if (i.max_price) bits.push(`max ${rupees(i.max_price)}`);
      if (i.max_spice !== undefined) bits.push(`spice ≤ ${String(i.max_spice)}`);
      if (i.min_spice !== undefined) bits.push(`spice ≥ ${String(i.min_spice)}`);
      if (i.max_eta_minutes) bits.push(`≤ ${String(i.max_eta_minutes)} min`);
      if (i.min_rating) bits.push(`★ ${String(i.min_rating)}+`);
      if (i.include_closed) bits.push("incl. closed");
      break;
    case "get_menu":
      if (i.restaurant_id) bits.push(String(i.restaurant_id));
      break;
    case "add_to_cart":
    case "update_cart_item":
      if (i.dish_id) bits.push(String(i.dish_id));
      if (i.quantity !== undefined) bits.push(`× ${String(i.quantity)}`);
      if (i.replace_cart) bits.push("replace cart");
      break;
    case "place_order":
      if (i.confirmation_id) bits.push(String(i.confirmation_id).slice(0, 10) + "…");
      if (i.confirm_high_value) bits.push("amount confirmed");
      break;
    case "track_order":
    case "cancel_order":
      if (i.order_id) bits.push(String(i.order_id));
      break;
  }
  return bits.join(", ");
}

/** A successful result, in a few words. */
export function describeResult(name: string, output: unknown): string {
  const o = obj(output);
  switch (name) {
    case "search_restaurants": {
      const n = Number(o.result_count ?? 0);
      return n ? plural(n, "restaurant") : "nothing matched";
    }
    case "get_menu": {
      const r = obj(o.restaurant);
      return `${String(r.name ?? r.id ?? "menu")}: ${plural(Number(o.suitable_dish_count ?? 0), "dish", "dishes")} you can eat`;
    }
    case "preview_order":
      return `${rupees(o.total)}, ETA ${String(o.eta_minutes)} min`;
    case "place_order":
    case "track_order":
    case "cancel_order":
      return `${String(o.order_id ?? "")} ${String(o.status ?? "").toLowerCase()}`.trim();
    case "list_orders":
      return plural(Array.isArray(o.orders) ? o.orders.length : 0, "order");
    default: {
      const cart = obj(o.cart ?? o);
      const n = Number(cart.item_count ?? 0);
      const added = obj(o.added);
      const lead = added.name ? `added ${String(added.name)}${Number(added.quantity) > 1 ? ` × ${String(added.quantity)}` : ""} · ` : "";
      return n ? `${lead}cart ${rupees(cart.total)}, ${plural(n, "item")}` : `${lead}cart is empty`;
    }
  }
}

export function refusalOf(output: unknown): { code: string; message: string } | null {
  const e = obj(obj(output).error);
  return typeof e.code === "string" ? { code: e.code, message: String(e.message ?? e.code) } : null;
}

export function refusalLabel(code: string): string {
  return REFUSAL_LABEL[code] ?? code.toLowerCase().replace(/_/g, " ");
}

/** Everything a trace row needs, from one tool part of a message. */
export function toolInfo(part: ToolPart): ToolInfo {
  const name = toolNameOf(part);
  const meta = TOOL_META[name] ?? { icon: "🔧", label: name };
  const base = { name, ...meta, inputs: describeInputs(name, part.input) };
  if (part.state === "output-error") return { ...base, status: "error", result: part.errorText ? "error: bad input" : "error" };
  if (part.state !== "output-available") return { ...base, status: "running", result: "running…" };
  const refusal = refusalOf(part.output);
  if (refusal) return { ...base, status: "refused", result: refusalLabel(refusal.code), code: refusal.code };
  return { ...base, status: "ok", result: describeResult(name, part.output) };
}

// ---------- cards ----------

export type PreviewData = {
  confirmation_id: string;
  restaurant: { name: string };
  items: { dish_id: string; name: string; quantity: number; line_total: number }[];
  total: number;
  eta_minutes: number;
  delivery_address: string;
  requires_high_value_confirmation: boolean;
  warnings: string[];
};

export type OrderData = {
  order_id: string;
  status: string;
  restaurant: { name: string };
  items: { name: string; quantity: number }[];
  total: number;
  eta_minutes: number;
  estimated_delivery_at?: string;
  delivery_address: string;
  can_cancel: boolean;
};

/** A successful preview_order result in this part, or null. */
export function previewFrom(part: ToolPart): PreviewData | null {
  if (toolNameOf(part) !== "preview_order" || part.state !== "output-available") return null;
  const o = obj(part.output);
  return typeof o.confirmation_id === "string" && Array.isArray(o.items) ? (o as unknown as PreviewData) : null;
}

/** A successful place/track/cancel result in this part, or null. */
export function orderFrom(part: ToolPart): OrderData | null {
  const name = toolNameOf(part);
  if (!["place_order", "track_order", "cancel_order"].includes(name) || part.state !== "output-available") return null;
  const o = obj(part.output);
  return typeof o.order_id === "string" ? (o as unknown as OrderData) : null;
}

/** What the preview card's Yes button sends. Above ₹2,000 it repeats the amount (the yes gate's rule). */
export function yesMessage(preview: Pick<PreviewData, "total" | "requires_high_value_confirmation">): string {
  return preview.requires_high_value_confirmation ? `Yes, place it for ₹${preview.total}` : "Yes, place it";
}

/** confirmation_id of the newest preview in the chat (only that card keeps live buttons). */
export function latestPreviewId(messages: UIMessage[]): string | null {
  for (let m = messages.length - 1; m >= 0; m--) {
    const parts = messages[m].parts;
    for (let p = parts.length - 1; p >= 0; p--) {
      const part = parts[p] as { type: string };
      if (!isToolPart(part)) continue;
      const preview = previewFrom(part);
      if (preview) return preview.confirmation_id;
    }
  }
  return null;
}

/** toolCallId of the newest order card in the chat: only that one follows its order live (G3). */
export function latestOrderCallId(messages: UIMessage[]): string | null {
  for (let m = messages.length - 1; m >= 0; m--) {
    const parts = messages[m].parts;
    for (let p = parts.length - 1; p >= 0; p--) {
      const part = parts[p] as { type: string };
      if (isToolPart(part) && orderFrom(part)) return part.toolCallId;
    }
  }
  return null;
}

/** The reply's text parts, for reading aloud. */
export function textOfMessage(m: UIMessage): string {
  return m.parts.map((p) => (p.type === "text" ? p.text : "")).filter(Boolean).join("\n");
}

// ---------- localStorage (D3) ----------

export const STORAGE_PREFIX = "twiggy-genie:chat:";
export const MAX_STORED_MESSAGES = 60;

/**
 * What to save: the last MAX_STORED_MESSAGES messages, without tool calls that never finished
 * (a reload mid-stream would otherwise send a half call back to the server).
 */
export function forStorage(messages: UIMessage[]): UIMessage[] {
  return messages
    .slice(-MAX_STORED_MESSAGES)
    .map((m) => ({
      ...m,
      parts: m.parts.filter((p) => {
        const part = p as { type: string; state?: string };
        return !isToolPart(part) || part.state === "output-available" || part.state === "output-error";
      }),
    }))
    .filter((m) => m.parts.length > 0);
}

/** Removes every saved Genie chat from this browser (used by Log out). */
export function clearSavedChats(storage: Pick<Storage, "length" | "key" | "removeItem">): number {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k?.startsWith(STORAGE_PREFIX)) keys.push(k);
  }
  keys.forEach((k) => storage.removeItem(k));
  return keys.length;
}

/** Read back what forStorage saved. Anything unreadable -> an empty chat, never a crash. */
export function fromStorage(raw: string | null): UIMessage[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as unknown;
    if (!Array.isArray(data)) return [];
    return data.filter(
      (m): m is UIMessage =>
        !!m && typeof m === "object" && typeof m.id === "string" && (m.role === "user" || m.role === "assistant") && Array.isArray(m.parts),
    );
  } catch {
    return [];
  }
}

/** An error from /api/chat ({"error":{"code","message"}} or plain text) -> text for the user. */
export function chatErrorText(error: Error | undefined): { text: string; code?: string } | null {
  if (!error) return null;
  try {
    const e = obj(obj(JSON.parse(error.message)).error);
    if (typeof e.message === "string") return { text: e.message, code: typeof e.code === "string" ? e.code : undefined };
  } catch {
    // not JSON: the stream's own error text (already friendly, see describeLlmError)
  }
  return { text: error.message || "Something went wrong. Please try again." };
}
