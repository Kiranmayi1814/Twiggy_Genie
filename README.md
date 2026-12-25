# Twiggy Genie

Order food from any AI assistant over **MCP (Model Context Protocol)** or through **Genie**, Twiggy's streaming web agent.

## Features
- **Twiggy Commerce API** (`src/commerce.ts`): Seeded with 120 restaurants across 6 cities and 3,000 dishes (`data/twiggy_genie_v1/`), with Haversine distance + prep-time ETA, closed-restaurant enforcement, per-user carts, and a live order-status simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
- **Remote Streamable HTTP MCP Server** (`src/mcp.ts` at `/mcp`): Per-user Bearer auth, typed Zod schemas, and all 8 tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
- **Code-Enforced Guardrails** (`src/guardrails.ts`): Blocks allergen conflicts, diet violations (`veg`, `jain`, `eggetarian`, `nonveg`), closed restaurants, unconfirmed orders (`confirmation_id` required), high-value orders above ₹2,000 without second confirmation, and strips prompt injections from merchant descriptions.
- **Genie Web App** (`web/`): Streaming SSE chat with expandable tool-call traces, live cart & order tracking (SSE), preference memory, Hinglish support, and Web Speech API voice ordering.

## Quick Start

```bash
npm install
npm --prefix web install
npm run build:web
npm start
```

Server runs at `http://localhost:3000`:
- Web UI: `http://localhost:3000`
- MCP Endpoint: `http://localhost:3000/mcp`

Optional LLM configuration (`.env`): set `GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, or `OPENROUTER_API_KEY`. Without an API key, Genie runs in deterministic tool-calling mode.

## Getting a Test Token (Automated Tests & MCP Clients)

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Returns:
```json
{
  "token": "<bearer-token>",
  "user": { "id": "EVAL-...", "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 }
}
```

### Connecting an MCP Client (Claude Desktop / Cursor / MCP Inspector)
Use **Streamable HTTP** transport pointing to `http://localhost:3000/mcp` with header:
```
Authorization: Bearer <token>
```

Example MCP client configuration:
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer <your-eval-or-login-token>"
      }
    }
  }
}
```

## API Reference (Summary)
- `GET /api/health` — Service health check
- `POST /api/eval/token` — Create isolated eval user & return bearer token
- `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` — Auth & session
- `GET/PUT /api/profile`, `GET/POST/DELETE /api/addresses` — Diet, allergens, city, budget & addresses
- `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET /api/dishes` — Catalogue search & filters
- `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:dishId`, `DELETE /api/cart` — Cart management
- `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` — Orders & confirmation flow
- `GET /api/events?token=...` — Live SSE order status updates
- `POST /api/chat`, `POST /api/chat/stream` — Genie AI assistant (JSON & SSE streaming)
- `ALL /mcp` — Authenticated Streamable HTTP MCP server

## Tests & Evals

Run unit + integration tests:
```bash
npm test
```

Run the 40-intent end-to-end eval suite (`evals/run_evals.ts`):
```bash
npm run eval
```

### Eval Results (40/40 Intents, Deterministic Mode)
| Metric | Result |
| --- | --- |
| Total Intents | 40 |
| Task Success Rate | 100% (40/40) |
| Constraint Violations | 0 |
| Avg Tool Calls / Intent | 3.83 |
| Avg Latency | 32 ms |
| Estimated LLM Cost | \$0.00 (deterministic fallback) |

## Production Build & Deployment
```bash
npm install
npm --prefix web install
npm run build
NODE_ENV=production PORT=3000 JWT_SECRET=<strong-secret> npm start
```
Configure optional environment variables in `.env` (see `.env.example`), including `PORT`, `JWT_SECRET`, `MERCHANT_UPI_ID`, `MERCHANT_NAME`, `ORDER_SIM_INTERVAL_MS`, and optional LLM keys (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`).

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system diagram, `confirmation_id` rationale, and guardrail design.
