# AI Gateway

One API for text and media models, with per-customer keys, spending limits and a usage ledger. A React dashboard lets customers issue keys and inspect usage. Operators can manage balances and review requests whose final cost is still unknown.

**TypeScript · NestJS · Fastify · PostgreSQL · Redis · BullMQ · React**

## What happens when a stream stops early?

A client can disconnect after a provider has started generating tokens. Charging the full estimate would overstate usage. Immediately releasing the reservation could allow the same balance to be spent twice.

The gateway reserves funds before forwarding a request. When final usage arrives, it settles the charge. If the stream ends with only provisional usage, the reservation stays open for review.

[Ledger implementation](apps/api/src/core/ledger.service.ts) · [Streaming and billing tests](tests/integration/inference.test.ts) · [Operator actions](apps/api/src/dashboard/admin.controller.ts)

## API surface

| Endpoint | Use |
| --- | --- |
| `GET /v1/models` | List the public model catalog. |
| `POST /v1/chat/completions` | Send a chat request or stream tokens. |
| `POST /v1/responses` | Create a response with tool support. |
| `POST /v1/messages` | Send an Anthropic-style Messages request. |
| `POST /v1/media/jobs` | Submit a media generation job. |
| `GET /v1/media/jobs/:id` | Poll a job before fetching its content. |

## Local dashboard

Use Node.js 24.11 or newer and Docker Compose. Start from a fresh checkout.

```bash
node scripts/setup.mjs
docker compose up --build -d --wait
docker compose exec -T api node dist/apps/api/src/cli.js bootstrap
```

Open the [dashboard](http://127.0.0.1:8080). The first bootstrap writes the owner's credentials to `.local/owner-credentials.txt`. The dashboard is in Russian. Development emails go to [Mailpit](http://127.0.0.1:8025).

Setup generates local secrets and preserves an existing `.env`. Provider keys are optional for exploring the dashboard. For live requests, configure the relevant keys from [.env.example](.env.example), restart the API and worker with `docker compose up -d --force-recreate api worker`, and issue a customer key in the dashboard. Live provider calls may incur charges.

Stop the stack with `docker compose down`. Named volumes keep the database and media files.

## Verification

The tests run against local provider fixtures. Use a dedicated PostgreSQL database with permission to create and drop test schemas. Set `TEST_DATABASE_URL` to its connection string before running the suites.

```bash
npm ci
npm run typecheck
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

Start with [accounting tests](tests/integration/accounts.test.ts) for concurrent reservations, [registration tests](tests/integration/registration.test.ts) for single-use tokens, and [media tests](tests/integration/media.test.ts) for job recovery.
