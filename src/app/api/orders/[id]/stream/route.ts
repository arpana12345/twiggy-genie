// GET /api/orders/:id/stream - live order tracking (G3), Server-Sent Events.
//
// Sends an "order" event straight away and again each time the status changes, until the order is
// delivered or cancelled. Serverless functions can't stay open for ever, so the stream closes after
// STREAM_MS; the browser's EventSource then reconnects by itself and gets the current status.
import { errorResponse } from "@/lib/api";
import { requireUser } from "@/lib/services/auth";
import { trackOrder } from "@/lib/services/orders";

export const maxDuration = 60;

const STREAM_MS = 50_000;
const CHECK_MS = 2_500;
const FINISHED = new Set(["DELIVERED", "CANCELLED"]);

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser(req);
    const { id } = await params;
    const first = await trackOrder(user, id); // someone else's or unknown order -> 404 before streaming

    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const stop = () => {
      closed = true;
      clearTimeout(timer);
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const started = Date.now();
        let last = "";
        const finish = () => {
          if (closed) return;
          stop();
          controller.close();
        };
        const send = (order: typeof first) => {
          if (order.status !== last) {
            last = order.status;
            controller.enqueue(encoder.encode(`event: order\ndata: ${JSON.stringify(order)}\n\n`));
          } else {
            controller.enqueue(encoder.encode(": still here\n\n"));
          }
        };
        const next = () => {
          if (FINISHED.has(last) || Date.now() - started > STREAM_MS) return finish();
          timer = setTimeout(async () => {
            try {
              const order = await trackOrder(user, id);
              if (closed) return;
              send(order);
              next();
            } catch {
              finish(); // the browser reconnects and tries again
            }
          }, CHECK_MS);
        };
        req.signal.addEventListener("abort", finish, { once: true });
        controller.enqueue(encoder.encode("retry: 1500\n\n"));
        send(first);
        next();
      },
      cancel: stop,
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
