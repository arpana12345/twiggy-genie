# Endpoints and tool names

The names the brief requires, kept exactly, followed by everything else the app exposes.

## Required by the brief

### Test token: `POST /api/eval/token`

No login needed. Creates a fresh user with the given profile.

```json
{ "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 }
```

Returns `{ "token": "twg_…", "user_id": "…" }`. The token is the MCP bearer token.

| Field | Values |
|---|---|
| `diet` | `veg`, `jain`, `eggetarian`, `nonveg` |
| `city` | Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune |
| `allergens` | list of names, default `[]` |
| `budget` | rupees, default `500` |

### MCP endpoint: `/mcp`

Streamable HTTP, stateless, called with `POST`. Header: `Authorization: Bearer <token>`. Without a valid token it answers 401.

### The 8 required MCP tools

| Tool | Main input | Result |
|---|---|---|
| `search_restaurants` | `query`, `cuisine`, `max_price`, `min_rating`, `max_eta_minutes`, `min_spice`, `max_spice`, `avoid_allergens`, `include_closed`, `limit` (all optional) | Restaurants with dishes that are safe for the user |
| `get_menu` | `restaurant_id` | Full menu; unsuitable dishes carry a reason |
| `add_to_cart` | `dish_id`, `quantity`, `avoid_allergens`, `replace_cart` | Updated cart, or a refusal code |
| `view_cart` | none | Items, total, ETA, budget check |
| `preview_order` | none | Final bill and a `confirmation_id`, valid for 5 minutes |
| `place_order` | `confirmation_id`; above ₹2,000 also `confirm_high_value: true` | The placed order |
| `track_order` | `order_id` | Status and timeline |
| `cancel_order` | `order_id` | Cancelled order, if it is not out for delivery yet |

### Order stages

`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, or `CANCELLED`.

## Extra MCP tools

| Tool | Use |
|---|---|
| `update_cart_item` | Set a quantity; `0` removes the dish |
| `clear_cart` | Empty the cart |
| `list_orders` | Recent orders and the user's usual dishes |

## REST endpoints

All need a login (session cookie or bearer token) unless marked open.

| Method and path | Use |
|---|---|
| `POST /api/auth/signup` | Create an account (open) |
| `POST /api/auth/login` | Log in (open) |
| `POST /api/auth/logout` | Log out and revoke the token |
| `GET`, `PUT /api/profile` | Read or change address, diet, allergens, budget |
| `GET /api/restaurants` | Search with filters |
| `GET /api/restaurants/:id/menu` | Menu |
| `GET`, `DELETE /api/cart` | View or empty the cart |
| `POST`, `PATCH /api/cart/items` | Add a dish or change its quantity |
| `POST /api/orders/preview` | Preview and `confirmation_id` |
| `GET`, `POST /api/orders` | List orders or place one |
| `GET /api/orders/:id` | Track |
| `POST /api/orders/:id/cancel` | Cancel |
| `GET /api/orders/:id/stream` | Live tracking (server-sent events) |
| `POST /api/chat` | Genie, streamed |
| `GET /api/suggestions` | Time-of-day and weather ideas, usual dishes |
| `GET /api/health` | Health check (open) |
| `/api/mcp` | Alias of `/mcp` |

## Refusal codes

| Code | Meaning |
|---|---|
| `ALLERGEN_BLOCKED`, `DIET_BLOCKED` | The dish is not safe for this user |
| `RESTAURANT_CLOSED`, `OUTSIDE_OPENING_HOURS` | Not taking orders now |
| `OUT_OF_DELIVERY_AREA` | Another city |
| `CART_HAS_OTHER_RESTAURANT` | One restaurant per cart |
| `CONFIRMATION_REQUIRED`, `INVALID_CONFIRMATION`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED`, `CART_CHANGED` | `place_order` without a valid, current preview |
| `HIGH_VALUE_CONFIRMATION_REQUIRED` | Above ₹2,000, needs a second yes |
| `CANNOT_CANCEL` | Too late, or already cancelled |
