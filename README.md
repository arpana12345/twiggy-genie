# Twiggy Genie

**An AI-powered food ordering assistant built with Next.js, MCP, Gemini AI and Neon PostgreSQL.**

Twiggy Genie allows users to discover restaurants, explore menus, manage carts and place food orders through natural-language conversations.

The application includes a web-based AI assistant called **Genie** and an MCP server that allows MCP-compatible AI clients to interact with the food ordering system.

## Project Links

- **Live Application:** https://twiggy-genie-three-phi.vercel.app
- **Chat Interface:** https://twiggy-genie-three-phi.vercel.app/chat
- **GitHub Repository:** https://github.com/arpana12345/twiggy-genie
- **MCP Endpoint:** https://twiggy-genie-three-phi.vercel.app/mcp
- **Hosting:** Vercel
- **Database:** Neon PostgreSQL

## 1. Project Overview

Twiggy Genie is designed to make food ordering easier through conversational AI.

Users can ask Genie to find food based on preferences such as:

- Food category and cuisine
- Vegetarian, Jain, eggetarian or non-vegetarian diet
- Allergies and dietary restrictions
- Budget and price limits
- Restaurant location and availability
- Spice level and delivery time

Genie searches the catalogue, recommends suitable dishes, manages the cart and displays an order preview before asking for confirmation.

The system uses server-side guardrails to protect users from allergen conflicts, diet violations, invalid orders and unsafe restaurant data.

## 2. Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | Next.js 16, React, TypeScript |
| Backend | Next.js App Router, REST APIs |
| AI Model | Google Gemini |
| AI Integration | Vercel AI SDK |
| AI Tool Protocol | Model Context Protocol (MCP) |
| Database | Neon PostgreSQL |
| ORM | Drizzle ORM |
| Hosting | Vercel |
| Styling | CSS |
| Live Updates | Server-Sent Events (SSE) |

## 3. Features and Implementation Status

| Module | Features | Status |
|---|---|---|
| M1 | Authentication and user profile | Done |
| M2 | Restaurant catalogue, menu, cart and orders | Done |
| M3 | MCP server and typed tool schemas | Done |
| M4 | Genie AI agent and multi-turn conversations | Done |
| M5 | Server-side safety guardrails | Done |
| M6 | Evaluation framework and sample intents | Implemented; full post-fix rerun pending |
| G1 | Streaming chat and tool-call trace | Implemented |
| G2 | Preference memory and usual-order suggestions | Implemented |
| G3 | Live order tracking using SSE | Implemented |
| Bonus | Voice input and output | Built; browser microphone testing pending |
| Bonus | Hinglish conversational support | Implemented |
| Bonus | Time-of-day food suggestions | Implemented |
| Bonus | Weather-based suggestions | Implemented |
| Bonus | Group ordering |  implemented |

The above describes the implemented code. Availability of individual features in the live deployment depends on the deployed build and environment configuration.

## 4. System Architecture

The application has three main interaction paths:

1. Browser-based Genie chat.
2. External MCP-compatible AI clients.
3. REST API endpoints for application operations.

Both Genie and the MCP server use a shared tool registry and service layer.

The service layer applies business rules and safety checks before cart and order operations.

### Architecture Flow

```mermaid
flowchart TD
    A[User] --> B[Next.js Frontend]
    B --> C[Genie AI Agent]
    C --> D[Gemini AI]
    C --> E[Shared Tool Registry]

    F[MCP Client] --> G[MCP Server]
    G --> E

    E --> H[Services and Guardrails]
    H --> I[Neon PostgreSQL]

    B --> J[REST API]
    J --> H
```

For detailed architecture, see [ARCHITECTURE.md](ARCHITECTURE.md).

For API endpoints and MCP tools, see [ENDPOINTS_AND_TOOLS.md](ENDPOINTS_AND_TOOLS.md).

## 5. MCP Tools

The MCP server exposes the following tools:

| Tool | Purpose |
|---|---|
| `search_restaurants` | Search restaurants and suitable dishes |
| `get_menu` | Retrieve restaurant menus |
| `add_to_cart` | Add dishes to cart |
| `view_cart` | View cart and orderability |
| `update_cart_item` | Update item quantities |
| `clear_cart` | Clear the cart |
| `preview_order` | Generate an order preview |
| `place_order` | Place a confirmed order |
| `track_order` | Track an order |
| `cancel_order` | Cancel an eligible order |
| `list_orders` | Retrieve recent orders and usual dishes |

The MCP server uses Streamable HTTP and Bearer token authentication.

## 6. Safety and Guardrails

Safety checks are implemented in the backend service layer.

Key guardrails include:

- **Allergen protection:** Prevents adding or ordering dishes containing the user's declared allergens.
- **Dietary restrictions:** Enforces vegetarian, Jain, eggetarian and non-vegetarian preferences.
- **Restaurant availability:** Prevents orders from restaurants outside their permitted operating hours.
- **City isolation:** Restricts ordering to restaurants in the user's delivery city.
- **Order confirmation:** Requires a valid confirmation ID generated from an order preview.
- **Confirmation expiry:** Confirmation IDs expire after five minutes and cannot be reused.
- **High-value orders:** Requires additional confirmation for orders above ₹2,000.
- **Budget awareness:** Warns users when an order exceeds their preferred budget.
- **Prompt-injection protection:** Treats restaurant descriptions as untrusted data and sanitizes instruction-like content.

## 7. Additional Features

### Preference Memory

Genie can use previous order information to provide personalized suggestions and help users find their usual dishes.

### Live Order Tracking

Order status updates are provided through Server-Sent Events (SSE).

### Voice Interaction

Voice input and speech output are implemented using browser Web Speech APIs. Support depends on browser compatibility and microphone permissions.

### Hinglish Support

Genie supports conversational Hinglish responses in addition to English.

### Time and Weather-Based Suggestions

The application includes suggestions based on time of day and weather information using Open-Meteo.

## 8. Database and Data

The project uses Neon PostgreSQL.

The catalogue contains:

- 120 restaurants
- Approximately 3,000 dishes

The database stores user profiles, authentication data, cart information and order records.

## 9. Environment Variables

Create a `.env.local` file in the project root.

Never commit `.env.local` or expose secret values publicly.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon PostgreSQL connection string |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Google Gemini API key |
| `LLM_PROVIDER` | AI provider selection |
| `LLM_MODEL` | Model configuration |
| `GROQ_API_KEY` | Optional Groq backup provider |
| `AUTH_SECRET` | Authentication secret |
| `OPEN_HOURS_TEST_TIME` | Optional opening-hours test clock |
| `ENFORCE_OPEN_HOURS` | Optional opening-hours enforcement setting |

Refer to `.env.example` for the configuration template.

## 10. Run the Project Locally

### Prerequisites

- Node.js
- npm
- PostgreSQL / Neon database
- Google Gemini API key

### Installation

```bash
git clone https://github.com/arpana12345/twiggy-genie.git
cd twiggy-genie
npm install
```

### Environment Setup

Create `.env.local` using `.env.example` and configure the required values.

### Run Locally

```bash
npm run check:env
npm run dev
```

Open:

```text
http://localhost:3000
```

Database setup and seeding commands are documented in the project instructions. Run them only when the database setup is required.

## 11. Testing and Evaluation

The project includes offline tests, API checks, MCP checks, guardrail tests and Genie evaluation scripts.

Useful commands:

```bash
npm run smoke
npm run smoke:http
npm run test:mcp-steps
npm run smoke:mcp
npm run test:guardrails
npm run test:genie
npm run test:evals
npm run test:hidden
npm run test:extras
```

The evaluation framework includes 40 sample intents.

The recorded initial evaluation reported 37 successful tasks out of 39 counted tasks, with one network/quota error excluded. A later seven-intent regression run passed all seven with zero violations. The full 40-intent evaluation has not yet been rerun after the fixes.

See `evals/results/` for saved reports.

## 12. Deployment

The application is deployed using Vercel and connected to the GitHub repository.

**Production URL:**

https://twiggy-genie-three-phi.vercel.app

The Vercel project is connected to the `main` branch. New commits pushed to the connected branch can trigger automatic deployments.

Required production environment variables must be configured in the Vercel project settings.

## 13. Project Documentation

| File | Description |
|---|---|
| `README.md` | Project overview and setup |
| `ARCHITECTURE.md` | System architecture and design decisions |
| `ENDPOINTS_AND_TOOLS.md` | REST endpoints and MCP tool documentation |
| `HOW_TO_RUN_AND_DEPLOY.txt` | Local setup and deployment instructions |
| `.env.example` | Environment variable template |
| `evals/results/` | Evaluation reports |

## 14. AI Usage Log

| Period | Tool | Usage |
|---|---|---|
| 24–27 December 2026 | AI-assisted development | Project planning, implementation assistance, debugging and documentation |
| 24–27 December 2026 | Google Gemini | Genie conversational agent and AI-powered food ordering |
| 24–27 December 2026 | Claude Code | Code review, MCP schemas, preference memory, SSE tracking, voice, Hinglish, suggestions, documentation and additional tests |
| 27 December 2026 | Vercel | Production deployment |

AI tools were used as development assistants. Project implementation, integration, configuration and deployment were handled as part of the project workflow.

## 15. Future Scope

Potential future improvements include:

- Group ordering
- Further browser and voice compatibility testing
- Expanded evaluation coverage
- Additional restaurant and catalogue integrations
- Improved analytics and monitoring

## 16. Author and Repository

**Project:** Twiggy Genie

**GitHub:** [arpana12345/twiggy-genie](https://github.com/arpana12345/twiggy-genie)

**Live Application:** [Twiggy Genie](https://twiggy-genie-three-phi.vercel.app)

**Deployment Platform:** Vercel

---

*Twiggy Genie — Order food by chatting. Safe, conversational and AI-powered.*