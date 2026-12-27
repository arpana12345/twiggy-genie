"use client";
// Phase 4, Step 7: the live cart panel + recent orders (right of the chat; below it on mobile).
//
//   - reads GET /api/cart and GET /api/orders
//   - refreshes the moment Genie's stream returns a cart/order tool result (DATA_CHANGED_EVENT,
//     sent by GenieChat), and after every turn; no timer for the cart
//   - − / + / remove (PATCH /api/cart/items) and Clear (DELETE /api/cart): the user can fix the
//     cart without typing. Genie reads the cart fresh every turn (D4), so it sees these changes.
//   - recent orders refresh every 10 s while one is still on its way
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, goToLogin } from "@/lib/client/api";
import { DATA_CHANGED_EVENT, TURN_FINISHED_EVENT } from "@/lib/client/chat-display";

type CartItem = { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; spice_level: number };
type Cart = {
  restaurant: { id: string; name: string; cuisine: string; city: string } | null;
  items: CartItem[];
  item_count: number;
  total: number;
  eta_minutes: number | null;
  budget: number;
  over_budget: boolean;
  high_value: boolean;
  problems: string[];
};
type Order = { order_id: string; status: string; total: number; restaurant: { name: string }; placed_at: string; items: { quantity: number }[] };

const MAX_QTY = 20; // same as MAX_QUANTITY_PER_ITEM on the server
const ORDER_POLL_MS = 10_000;
const DONE = new Set(["DELIVERED", "CANCELLED"]);
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

const STATUS_STYLE: Record<string, string> = {
  PLACED: "bg-sky-100 text-sky-800",
  ACCEPTED: "bg-sky-100 text-sky-800",
  PREPARING: "bg-amber-100 text-amber-800",
  OUT_FOR_DELIVERY: "bg-orange-100 text-orange-800",
  DELIVERED: "bg-green-100 text-green-800",
  CANCELLED: "bg-zinc-200 text-zinc-600",
};

export function CartPanel() {
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // dish_id being changed, or "clear"
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) return goToLogin();
    setError(e instanceof Error ? e.message : "Something went wrong.");
  }, []);

  const loadCart = useCallback(async () => {
    try {
      setCart(await api<Cart>("/api/cart"));
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  const loadOrders = useCallback(async () => {
    try {
      setOrders((await api<{ orders: Order[] }>("/api/orders")).orders);
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  // First load, then refresh whenever the chat says something changed.
  useEffect(() => {
    const refresh = () => {
      void loadCart();
      void loadOrders();
    };
    refresh();
    window.addEventListener(DATA_CHANGED_EVENT, refresh);
    window.addEventListener(TURN_FINISHED_EVENT, refresh);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, refresh);
      window.removeEventListener(TURN_FINISHED_EVENT, refresh);
    };
  }, [loadCart, loadOrders]);

  // While an order is on its way, follow its status.
  const moving = !!orders?.some((o) => !DONE.has(o.status));
  useEffect(() => {
    if (!moving) return;
    const t = window.setInterval(() => void loadOrders(), ORDER_POLL_MS);
    return () => window.clearInterval(t);
  }, [moving, loadOrders]);

  async function setQuantity(item: CartItem, quantity: number) {
    setBusy(item.dish_id);
    setError(null);
    try {
      setCart(await api<Cart>("/api/cart/items", { method: "PATCH", body: { dish_id: item.dish_id, quantity } }));
    } catch (e) {
      fail(e);
      void loadCart();
    } finally {
      setBusy(null);
    }
  }

  async function clear() {
    if (!confirmClear) {
      setConfirmClear(true);
      window.setTimeout(() => setConfirmClear(false), 4000);
      return;
    }
    setConfirmClear(false);
    setBusy("clear");
    setError(null);
    try {
      setCart(await api<Cart>("/api/cart", { method: "DELETE" }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  const pct = cart && cart.budget ? Math.min(100, Math.round((cart.total / cart.budget) * 100)) : 0;

  return (
    <aside id="cart" className="flex min-w-0 scroll-mt-4 flex-col gap-4" aria-label="Your cart and orders">
      <section className="rounded-2xl border border-zinc-200 bg-white p-4" data-panel="cart">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-900">🛒 Your cart</h2>
          {cart && cart.item_count > 0 && (
            <button
              type="button"
              onClick={() => void clear()}
              disabled={!!busy}
              className={`text-xs font-medium ${confirmClear ? "text-red-700" : "text-zinc-500 hover:text-zinc-800"}`}
            >
              {confirmClear ? "Click again to clear" : "Clear"}
            </button>
          )}
        </div>

        {!cart && <p className="mt-3 text-sm text-zinc-400">Loading…</p>}

        {cart && cart.item_count === 0 && (
          <p className="mt-3 text-sm text-zinc-500">Empty. Ask Genie for something, and it will show up here.</p>
        )}

        {cart && cart.item_count > 0 && (
          <div className="mt-2 space-y-3 text-sm">
            <p className="text-xs text-zinc-500">
              From <span className="font-medium text-zinc-800">{cart.restaurant?.name}</span>
              {cart.restaurant?.cuisine ? ` · ${cart.restaurant.cuisine}` : ""}
            </p>
            <ul className="space-y-2">
              {cart.items.map((it) => (
                <li key={it.dish_id} className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-zinc-900" title={it.name}>
                      {it.name}
                    </div>
                    <div className="text-xs text-zinc-500">
                      {inr(it.unit_price)} each · {"🌶".repeat(Math.max(0, Math.min(5, it.spice_level)))}
                    </div>
                  </div>
                  <div className="flex items-center rounded-lg border border-zinc-200">
                    <QtyButton label={`One less ${it.name}`} onClick={() => void setQuantity(it, it.quantity - 1)} disabled={!!busy}>
                      −
                    </QtyButton>
                    <span className="w-6 text-center tabular-nums" aria-label="quantity">
                      {busy === it.dish_id ? "…" : it.quantity}
                    </span>
                    <QtyButton
                      label={`One more ${it.name}`}
                      onClick={() => void setQuantity(it, it.quantity + 1)}
                      disabled={!!busy || it.quantity >= MAX_QTY}
                    >
                      +
                    </QtyButton>
                  </div>
                  <span className="w-16 text-right tabular-nums text-zinc-700">{inr(it.line_total)}</span>
                  <button
                    type="button"
                    onClick={() => void setQuantity(it, 0)}
                    disabled={!!busy}
                    aria-label={`Remove ${it.name}`}
                    className="text-zinc-400 hover:text-red-600 disabled:opacity-40"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>

            <div className="border-t border-zinc-100 pt-2">
              <div className="flex justify-between font-semibold text-zinc-900">
                <span>Total</span>
                <span className="tabular-nums">{inr(cart.total)}</span>
              </div>
              {cart.eta_minutes !== null && <p className="text-xs text-zinc-500">🛵 About {cart.eta_minutes} min to deliver</p>}
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs text-zinc-500">
                <span>Budget {inr(cart.budget)}</span>
                <span className={cart.over_budget ? "font-medium text-amber-700" : ""}>
                  {cart.over_budget ? `${inr(cart.total - cart.budget)} over` : `${inr(cart.budget - cart.total)} left`}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <div className={`h-full ${cart.over_budget ? "bg-amber-500" : "bg-green-500"}`} style={{ width: `${pct}%` }} />
              </div>
            </div>

            {cart.high_value && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                Above ₹2,000: Genie will ask you to confirm the amount before ordering.
              </p>
            )}
            {cart.problems.map((p) => (
              <p key={p} className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800" role="alert">
                ⚠ {p}
              </p>
            ))}
            <p className="text-[11px] text-zinc-400">Changes here are seen by Genie on your next message.</p>
          </div>
        )}
        {error && (
          <p className="mt-2 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs text-red-800" role="alert">
            {error}
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-zinc-200 bg-white p-4" data-panel="orders">
        <h2 className="text-sm font-semibold text-zinc-900">📋 Recent orders</h2>
        {!orders && <p className="mt-3 text-sm text-zinc-400">Loading…</p>}
        {orders && orders.length === 0 && <p className="mt-3 text-sm text-zinc-500">No orders yet.</p>}
        {orders && orders.length > 0 && (
          <ul className="mt-2 divide-y divide-zinc-100 text-sm">
            {orders.slice(0, 5).map((o) => (
              <li key={o.order_id} className="flex items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-xs text-zinc-800">{o.order_id}</div>
                  <div className="truncate text-xs text-zinc-500">
                    {o.restaurant.name} · {new Date(o.placed_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}
                  </div>
                </div>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[o.status] ?? "bg-zinc-100 text-zinc-700"}`}>
                  {o.status.replace(/_/g, " ").toLowerCase()}
                </span>
                <span className="w-14 text-right text-xs tabular-nums text-zinc-700">{inr(o.total)}</span>
              </li>
            ))}
          </ul>
        )}
        {moving && <p className="mt-1 text-[11px] text-zinc-400">Updating every 10 s while an order is on its way.</p>}
      </section>
    </aside>
  );
}

function QtyButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="h-7 w-7 text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}
