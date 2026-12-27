// /chat: the Genie chat (Step 6) + the live cart panel and recent orders (Step 7).
// Side by side on wide screens; the panel goes below the chat on phones.
import { CartPanel } from "@/components/CartPanel";
import { GenieChat } from "@/components/chat/GenieChat";

export default function ChatPage() {
  return (
    <div className="grid flex-1 grid-cols-1 items-start gap-6 lg:grid-cols-[1fr_340px]">
      <GenieChat />
      <CartPanel />
    </div>
  );
}
