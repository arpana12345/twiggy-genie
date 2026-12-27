"use client";
// Cards drawn from tool results:
//   PreviewCard - from preview_order: what will be ordered, with [Yes, place it] [Change something].
//                 The Yes button only SENDS a message; the yes gate on the server still checks it.
//   OrderCard   - from place_order / track_order / cancel_order: id, status, ETA, [Track] [Cancel].
import { useEffect, useState } from "react";
import { DATA_CHANGED_EVENT, yesMessage, type OrderData, type PreviewData } from "@/lib/client/chat-display";
import { Button } from "../ui";

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function PreviewCard({
  preview,
  live,
  onSend,
  onChange,
}: {
  preview: PreviewData;
  /** Only the newest preview, while Genie is idle, has working buttons. */
  live: boolean;
  onSend: (text: string) => void;
  onChange: () => void;
}) {
  const high = preview.requires_high_value_confirmation;
  return (
    <div className="overflow-hidden rounded-xl border border-orange-200 bg-white shadow-sm" data-card="preview">
      <div className="flex items-center justify-between bg-orange-50 px-4 py-2 text-sm">
        <span className="font-semibold text-orange-900">🧾 Order preview</span>
        <span className="text-orange-800">{preview.restaurant.name}</span>
      </div>
      <div className="space-y-3 px-4 py-3 text-sm">
        <ul className="space-y-1">
          {preview.items.map((it) => (
            <li key={it.dish_id} className="flex justify-between gap-3">
              <span>
                {it.quantity} × {it.name}
              </span>
              <span className="tabular-nums text-zinc-600">{inr(it.line_total)}</span>
            </li>
          ))}
        </ul>
        <div className="flex justify-between border-t border-zinc-100 pt-2 font-semibold">
          <span>Total</span>
          <span className="tabular-nums">{inr(preview.total)}</span>
        </div>
        <div className="grid gap-1 text-zinc-600">
          <span>🛵 Arrives in about {preview.eta_minutes} min</span>
          <span>📍 {preview.delivery_address}</span>
        </div>
        {preview.warnings.map((w) => (
          <div key={w} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            ⚠ {w}
          </div>
        ))}
        {live ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button onClick={() => onSend(yesMessage(preview))}>{high ? `Yes, place it for ${inr(preview.total)}` : "Yes, place it"}</Button>
            <Button variant="secondary" onClick={onChange}>
              Change something
            </Button>
          </div>
        ) : (
          <p className="text-xs text-zinc-400">This preview is no longer the latest one.</p>
        )}
      </div>
    </div>
  );
}

const STATUS_STYLE: Record<string, string> = {
  PLACED: "bg-sky-100 text-sky-800",
  ACCEPTED: "bg-sky-100 text-sky-800",
  PREPARING: "bg-amber-100 text-amber-800",
  OUT_FOR_DELIVERY: "bg-orange-100 text-orange-800",
  DELIVERED: "bg-green-100 text-green-800",
  CANCELLED: "bg-zinc-200 text-zinc-700",
};

const STAGES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const isOver = (status: string) => status === "DELIVERED" || status === "CANCELLED";

/** Follows an order over Server-Sent Events until it is delivered or cancelled. EventSource reconnects by itself. */
function useLiveOrder(order: OrderData, follow: boolean): OrderData {
  const [pushed, setPushed] = useState<OrderData | null>(null);
  const over = isOver(order.status);
  useEffect(() => {
    if (!follow || over) return;
    const source = new EventSource(`/api/orders/${encodeURIComponent(order.order_id)}/stream`);
    source.addEventListener("order", (e) => {
      const next = JSON.parse((e as MessageEvent<string>).data) as OrderData;
      setPushed(next);
      window.dispatchEvent(new Event(DATA_CHANGED_EVENT)); // the orders panel follows along
      if (isOver(next.status)) source.close();
    });
    return () => source.close();
  }, [follow, over, order.order_id]);
  return over ? order : (pushed ?? order);
}

export function OrderCard({
  order: shown,
  live,
  follow,
  onSend,
}: {
  order: OrderData;
  live: boolean;
  /** Only the newest order card in the chat keeps a live connection. */
  follow: boolean;
  onSend: (text: string) => void;
}) {
  const order = useLiveOrder(shown, follow);
  const stage = STAGES.indexOf(order.status);
  const eta = order.estimated_delivery_at
    ? new Date(order.estimated_delivery_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })
    : null;
  return (
    <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm shadow-sm" data-card="order">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-zinc-900">
          {order.status === "CANCELLED" ? "✖️" : "✅"} Order {order.order_id}
        </span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[order.status] ?? "bg-zinc-100 text-zinc-700"}`}>
          {order.status.replace(/_/g, " ").toLowerCase()}
        </span>
      </div>
      <p className="mt-1 text-zinc-600">
        {order.restaurant.name} · {order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")} · {inr(order.total)}
      </p>
      {order.status !== "CANCELLED" && order.status !== "DELIVERED" && eta && (
        <p className="mt-0.5 text-zinc-600">🛵 Expected around {eta} IST</p>
      )}
      {stage >= 0 && (
        <div className="mt-2" role="status" aria-label={`Order status: ${order.status.replace(/_/g, " ").toLowerCase()}`}>
          <div className="flex gap-1" aria-hidden>
            {STAGES.map((s, i) => (
              <span key={s} className={`h-1.5 flex-1 rounded-full ${i <= stage ? "bg-green-500" : "bg-zinc-200"}`} />
            ))}
          </div>
          {follow && !isOver(order.status) && <p className="mt-1 text-[11px] text-zinc-400">Live: updates by itself.</p>}
        </div>
      )}
      {live && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="secondary" className="px-3 py-1 text-xs" onClick={() => onSend(`Track order ${order.order_id}`)}>
            Track
          </Button>
          {order.can_cancel && (
            <Button variant="ghost" className="px-3 py-1 text-xs text-red-700" onClick={() => onSend(`Cancel order ${order.order_id}`)}>
              Cancel order
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
