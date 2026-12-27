# Architecture

Twiggy Genie is one Next.js app with three parts: a commerce API, an MCP server, and Genie, a web agent that uses the same tools as the MCP server.

## Diagram

```mermaid
flowchart LR
  subgraph Clients
    A[Any MCP client<br/>Claude, Cursor, Inspector]
    B[Browser<br/>chat, voice, cart panel]
  end
  A -- "POST /mcp + Bearer token" --> M[MCP server<br/>stateless]
  B -- "POST /api/chat, streamed" --> G[Genie agent<br/>AI SDK + Gemini]
  B -- "REST: cart, orders, profile" --> R[REST routes]
  B -- "SSE: /api/orders/:id/stream" --> R
  G --> Y[Yes gate<br/>place_order only]
  Y --> T[Tool registry<br/>11 tools, typed input + output]
  M --> T
  T --> S[Services + guardrails<br/>catalog, cart, orders, rules, preferences]
  R --> S
  S --> D[(Postgres on Neon)]
```

Everything that changes a cart or an order goes through the service layer. That is where the safety rules are, so no client can get around them.

## Where things are

| Path | What it does |
|---|---|
| `src/lib/services/rules.ts` | Pure rules: diet, allergens, ETA, opening hours, injection filter, order stages |
| `src/lib/services/{catalog,cart,orders}.ts` | Search, menu, cart, preview, place, track, cancel |
| `src/lib/services/preferences.ts` | The user's usual dishes and time-of-day ideas |
| `src/lib/tools/registry.ts` | The one list of tools, used by `/mcp` and by Genie |
| `src/lib/tools/output-schemas.ts` | Typed output of every tool |
| `src/lib/mcp/` | Bearer auth, Streamable HTTP, adapter from the registry to MCP |
| `src/lib/genie/` | System prompt, agent loop, yes gate |
| `src/app/api/` | REST routes, chat, order stream |
| `scripts/` | Seed, test suites, evals |

## Data model

```mermaid
erDiagram
  users ||--o{ api_tokens : "logs in with"
  users ||--o| carts : has
  users ||--o{ cart_items : has
  users ||--o{ order_confirmations : previews
  users ||--o{ orders : places
  restaurants ||--o{ dishes : serves
  restaurants ||--o{ orders : receives
  dishes ||--o{ cart_items : "is in"
  users { text id PK
    text diet
    text_array allergens
    int budget
    text city
    real lat
    real lng }
  api_tokens { text token_hash PK
    text user_id FK }
  carts { text user_id PK
    text restaurant_id FK }
  cart_items { text user_id PK
    text dish_id PK
    int quantity }
  order_confirmations { text id PK
    text user_id FK
    text cart_hash
    int total
    bool high_value
    timestamp expires_at
    timestamp used_at }
  orders { text id PK
    text user_id FK
    jsonb items
    int total
    text confirmation_id UK
    timestamp placed_at
    timestamp cancelled_at }
```

- **One user owns each cart and order.** Every query filters on the user id taken from the token, never from the request.
- **Tokens** are random. Only their SHA-256 hash is stored. Passwords are hashed with bcrypt.
- **`orders.items` is a snapshot**, so an old order keeps its names and prices.
- **`orders.confirmation_id` is unique**, so the database itself refuses a second order from the same preview.

## How an order is placed

1. `add_to_cart` checks allergens, diet, opening hours and city.
2. `preview_order` checks the whole cart again and stores a confirmation: user, hash of the cart, total, expiry in 5 minutes.
3. The user sees the preview and says yes.
4. In Genie, the yes gate checks that the preview was shown in an earlier turn and that the newest message is a clear yes. Above ₹2,000 it needs a second yes, or a yes that names the amount.
5. `place_order` checks the confirmation (owner, expiry, unused, same cart), runs the rules once more, marks the confirmation used in one atomic update, and creates the order.

## Trade-offs

| Decision | Why | What it costs |
|---|---|---|
| Rules in code, prompt only explains them | On `/mcp` the model and its prompt belong to someone else | More code, and rules must be kept in step with the prompt |
| One tool registry for MCP and Genie | Both always behave the same | Genie can't have private tools without a change there |
| Stateless `/mcp`, JSON replies | Works on serverless, nothing to clean up | No server-to-client messages over MCP |
| Order status computed from `placed_at` | No background job or queue. Status is right after any restart | A demo simulator: stages last a fixed 30 s, with no real kitchen |
| SSE for tracking, not WebSocket | One-way updates, works on Vercel, the browser reconnects by itself | The server closes the stream after 50 s and the client reconnects; it reads the order every 2.5 s |
| Catalogue cached in memory | 3,000 rows that never change, so search is fast | A changed catalogue needs a restart |
| Output schemas leave top-level fields optional and add `error` | Official MCP clients validate refusals against the schema too | The published schema is looser than the real result; tests hold successes to the full shape |
| The usual is worked out from past orders | No extra table, and today's allergies always apply | Only knows dishes, not tastes |
| Voice uses the browser's speech API | No key and no cost | No mic button in browsers without it; some browsers, such as Chrome, send the audio to their own speech service |
| Injection filter removes instruction-like sentences | The model never sees the attack | Pattern-based, so a new wording could slip through. The coded rules still hold then |
| Weather from Open-Meteo, cached 30 minutes per city | No key, and the user's address is never sent | City-level only. If it is slow (2.5 s) or down, the weather idea is left out |
| Gemini free tier | No cost | About 500 requests a day and slow replies (24 s on average in the full eval run) |

## Known limits

- No rate limit on login, sign-up or `/api/eval/token`.
- Tokens don't expire on the server. Logging out revokes them.
- An allergy mentioned only in the chat is checked when a dish is added, but isn't saved to the profile. Genie suggests adding it there.
