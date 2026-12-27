# Twiggy Genie — System Architecture

## Project Overview

Twiggy Genie is an AI-powered food ordering application built as a single Next.js application with three main components:

1. Commerce API
2. MCP Server
3. Genie — an AI-powered web agent that uses the same tools as the MCP server.

The application allows users to discover restaurants, explore menus, manage carts and place food orders using natural-language conversations.

### Project Links

- **GitHub Repository:** https://github.com/arpana12345/twiggy-genie
- **Live Application:** https://twiggy-genie-three-phi.vercel.app
- **Chat Interface:** https://twiggy-genie-three-phi.vercel.app/chat
- **MCP Endpoint:** https://twiggy-genie-three-phi.vercel.app/mcp
- **Hosting Platform:** Vercel
- **Database:** Neon PostgreSQL

The GitHub `main` branch is connected to Vercel for deployment.

## 1. Architecture Diagram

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

Everything that changes a cart or an order goes through the service layer. This is where the safety rules are implemented, ensuring that clients cannot bypass the application's business rules.

## 2. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16, React, TypeScript |
| Backend | Next.js App Router, REST APIs |
| AI Model | Google Gemini |
| AI Integration | Vercel AI SDK |
| AI Protocol | Model Context Protocol (MCP) |
| Database | Neon PostgreSQL |
| ORM | Drizzle ORM |
| Hosting | Vercel |
| Live Updates | Server-Sent Events (SSE) |
| Voice | Web Speech API |
| Weather Data | Open-Meteo |

## 3. Implementation Status

| Module | Implementation Status |
|---|---|
| M1 — Authentication and Profile | Implemented — Done |
| M2 — Commerce API and Order Lifecycle | Implemented — Done |
| M3 — MCP Server and Tool Schemas | Implemented — Done |
| M4 — Genie AI Agent | Implemented — Done |
| M5 — Safety Guardrails | Implemented — Done |
| M6 — Evaluation Framework | Implemented |
| G1 — Streaming and Tool Trace | Implemented — Done |
| G2 — Preference Memory | Implemented — Done |
| G3 — Live Order Tracking | Implemented — Done |
| Voice Input and Output | Implemented |
| Hinglish Support | Implemented — Done |
| Time-of-Day Suggestions | Implemented — Done |
| Weather-Based Suggestions | Implemented — Done |
| Group Ordering | Implementation |

## 4. Where Things Are

| Path | What it does |
|---|---|
| `src/lib/services/rules.ts` | Pure rules: diet, allergens, ETA, opening hours, injection filter and order stages |
| `src/lib/services/catalog.ts` | Restaurant and dish catalogue operations |
| `src/lib/services/cart.ts` | Cart management and validation |
| `src/lib/services/orders.ts` | Order preview, placement, tracking and cancellation |
| `src/lib/services/preferences.ts` | User's usual dishes and preference-based suggestions |
| `src/lib/services/weather.ts` | Weather-based food suggestions |
| `src/lib/tools/registry.ts` | Shared tool registry for MCP and Genie |
| `src/lib/tools/output-schemas.ts` | Typed output schemas for tools |
| `src/lib/mcp/` | Bearer authentication, Streamable HTTP and MCP adapter |
| `src/lib/genie/` | System prompt, agent loop and yes gate |
| `src/app/api/` | REST routes, chat, order stream and suggestions |
| `src/components/chat/voice.ts` | Voice input and output |
| `scripts/` | Seed scripts, tests and evaluation tools |

## 5. Data Model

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

  users {
    text id PK
    text diet
    text_array allergens
    int budget
    text city
    real lat
    real lng
  }

  api_tokens {
    text token_hash PK
    text user_id FK
  }

  carts {
    text user_id PK
    text restaurant_id FK
  }

  cart_items {
    text user_id PK
    text dish_id PK
    int quantity
  }

  order_confirmations {
    text id PK
    text user_id FK
    text cart_hash
    int total
    bool high_value
    timestamp expires_at
    timestamp used_at
  }

  orders {
    text id PK
    text user_id FK
    jsonb items
    int total
    text confirmation_id UK
    timestamp placed_at
    timestamp cancelled_at
  }
```

### Data Model Design Decisions

- One user owns each cart and order.
- Every query filters using the authenticated user ID, not a user ID supplied by the request.
- Tokens are random. Only their SHA-256 hashes are stored.
- Passwords are hashed using bcrypt.
- `orders.items` is a snapshot, so an old order preserves its original names and prices.
- `orders.confirmation_id` is unique, preventing a second order from being created using the same preview.

## 6. How an Order Is Placed

1. `add_to_cart` checks allergens, diet, opening hours and city.
2. `preview_order` checks the entire cart again and stores a confirmation containing the user, cart hash, total and five-minute expiry.
3. The user receives an order preview.
4. The user explicitly confirms the order.
5. In Genie, the yes gate checks that the preview was displayed in an earlier turn and that the newest message contains a clear confirmation.
6. For orders above ₹2,000, an additional explicit amount confirmation is required.
7. `place_order` validates ownership, expiry, usage and cart consistency.
8. The confirmation is marked as used through an atomic update.
9. The order is created and can subsequently be tracked or cancelled according to its status.

## 7. Safety and Guardrails

Safety rules are implemented in the backend service layer.

| Rule | Description |
|---|---|
| Allergen Protection | Prevents adding or ordering dishes containing declared allergens. |
| Dietary Restrictions | Enforces vegetarian, Jain, eggetarian and non-vegetarian preferences. |
| Restaurant Availability | Checks restaurant opening hours and availability. |
| City Isolation | Restricts ordering to restaurants in the user's city. |
| Order Confirmation | Requires a valid confirmation ID from an order preview. |
| Confirmation Expiry | Confirmation IDs expire after five minutes and cannot be reused. |
| High-Value Confirmation | Requires additional confirmation for orders above ₹2,000. |
| Budget Protection | Warns users when orders exceed their preferred budget. |
| Prompt Injection Protection | Sanitizes instruction-like content in restaurant data. |
| Genie Yes Gate | Ensures that Genie receives a clear user confirmation before placing orders. |

## 8. Additional Feature Architecture

### Preference Memory

Genie uses previous order information to provide personalized recommendations and support usual-order suggestions.

### Live Order Tracking

Order tracking uses Server-Sent Events through:

`/api/orders/:id/stream`

The browser receives updates as the order progresses through its lifecycle.

### Voice Interaction

Voice input and output use browser Web Speech APIs. Browser compatibility and microphone permissions determine availability.

### Hinglish Support

Genie's prompt and confirmation logic support conversational Hinglish interactions.

### Time-of-Day Suggestions

The suggestions API provides food recommendations based on the time of day.

### Weather-Based Suggestions

The weather service uses Open-Meteo to retrieve city-level weather information. Weather results are cached for 30 minutes per city.

## 9. Trade-offs

| Decision | Why | What it costs |
|---|---|---|
| Rules in code, prompt only explains them | MCP clients may use their own AI models and prompts | Rules must be maintained alongside the prompt |
| One tool registry for MCP and Genie | Both interfaces use the same business operations | Private Genie tools require registry changes |
| Stateless `/mcp`, JSON replies | Compatible with serverless deployment | No server-to-client MCP messages |
| Order status computed from `placed_at` | No background job or queue required | Uses simulated order stages |
| SSE for tracking, not WebSocket | One-way updates work with Vercel and browser reconnection | The stream reconnects and periodically reads order status |
| Catalogue cached in memory | Fast access to 3,000 catalogue rows | Catalogue changes require cache refresh |
| Typed output schemas | Provides structured responses for MCP clients | Published schemas allow optional top-level fields |
| Usual orders from past orders | No additional preference table required | Recommendations depend on order history |
| Voice uses browser speech API | No additional speech API key or cost | Browser support and permissions vary |
| Injection filter removes instruction-like sentences | Prevents untrusted text from being passed directly to the agent | Pattern-based filtering may miss new wording |
| Weather from Open-Meteo | No API key required; city-level data only | Weather suggestions depend on external service availability |
| Gemini free tier | Keeps AI usage cost low | Subject to provider quotas and response latency |

## 10. Deployment Architecture

Twiggy Genie is deployed on Vercel and connected to its GitHub repository.

### Deployment Details

| Component | Configuration |
|---|---|
| Source Repository | `https://github.com/arpana12345/twiggy-genie` |
| Production Branch | `main` |
| Hosting Platform | Vercel |
| Frontend | Next.js |
| Backend | Next.js API routes |
| Database | Neon PostgreSQL |
| AI Provider | Google Gemini |
| MCP Transport | Streamable HTTP |
| Production Application | `https://twiggy-genie-three-phi.vercel.app` |
| MCP Endpoint | `https://twiggy-genie-three-phi.vercel.app/mcp` |

### Deployment Workflow

```mermaid
flowchart TD
  A[Developer changes code] --> B[Git commit]
  B --> C[Push to GitHub main]
  C --> D[Vercel detects new commit]
  D --> E[Install dependencies]
  E --> F[Build Next.js application]
  F --> G[Production deployment]
  G --> H[Live Twiggy Genie application]
```

Environment variables such as `DATABASE_URL`, `GOOGLE_GENERATIVE_AI_API_KEY` and `AUTH_SECRET` are configured privately through Vercel project settings.

Secret values are not stored in the public repository.

## 11. Known Limits and Design Considerations

- Login, sign-up and `/api/eval/token` rate limiting can be extended.
- Tokens do not expire automatically on the server; logging out revokes them.
- An allergy mentioned only in chat is checked when adding a dish but is not automatically saved to the user's profile.
- Voice interaction depends on browser speech API support.
- Weather suggestions are city-level rather than address-level.
- Order tracking uses simulated stages rather than a real restaurant delivery integration.
- The full 40-intent evaluation can be rerun after subsequent fixes to assess the complete system.

## 12. Project Documentation

| File | Description |
|---|---|
| `README.md` | Project overview, setup and usage |
| `ARCHITECTURE.md` | Architecture, data model and design decisions |
| `ENDPOINTS_AND_TOOLS.md` | REST endpoints and MCP tool documentation |
| `HOW_TO_RUN_AND_DEPLOY.txt` | Local setup and deployment instructions |
| `.env.example` | Environment variable template |
| `evals/results/` | Evaluation reports |

---

**Twiggy Genie — Order food by chatting, safely.**