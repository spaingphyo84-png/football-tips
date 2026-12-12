# Football Tips Backend

Express + TypeScript + Prisma API for the daily football tips platform.

- Local development and tests use SQLite (`prisma/schema.prisma`).
- Production uses PostgreSQL (`prisma/postgres/schema.prisma` + committed migrations).
- The daily 12:00 PM MMT archive job and the 15-minute auto result sync start with the API. Results come from football-data.org with a free ESPN scoreboard fallback.

## Requirements

- Node.js **20+** (uses native `fetch` / `AbortSignal.timeout`)
- PostgreSQL **14+** for production
- A [football-data.org](https://www.football-data.org/) API key for live fixtures/results. The result sync also falls back to ESPN's public scoreboard when the key is missing or a minor league is not covered.
- A Groq API key for AI prediction drafts (or another supported provider)

## Required production environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string, e.g. `postgresql://user:pass@host:5432/football_tips?schema=public` |
| `JWT_SECRET` | Yes | Long random secret used to sign auth tokens. Never reuse the development default. |
| `GROQ_API_KEY` | Yes | Groq API key for the AI prediction/vision adapter. |
| `FOOTBALL_DATA_API_KEY` | Yes | football-data.org v4 key for fixtures and automatic result settlement. |
| `ADMIN_EMAIL` | Yes | Email for the seeded admin account. |
| `ADMIN_PASSWORD` | Yes | Strong password for the seeded admin account. |

Common optional variables: `PORT` (default `4000`), `NODE_ENV=production`,
`JWT_EXPIRES_IN` (default `7d`), `AI_PROVIDER` (`groq|openai|anthropic|mock`),
`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `FOOTBALL_API_BASE`,
`ESPN_API_BASE`, `FOOTBALL_FINISHED_LOOKBACK_DAYS` (default `10`),
`RESULT_CHECK_INTERVAL_MINUTES` (default `15`), `UPLOAD_DIR` (default `uploads/receipts`).

See `.env.example` for the full list. Never commit a real `.env`.

## Production deployment

From `backend/`:

```bash
npm ci
export DATABASE_URL="postgresql://user:pass@host:5432/football_tips?schema=public"
export JWT_SECRET="$(openssl rand -hex 32)"
export GROQ_API_KEY="..."
export FOOTBALL_DATA_API_KEY="..."
export ADMIN_EMAIL="admin@example.com"
export ADMIN_PASSWORD="a-strong-unique-password"

# Generate the PostgreSQL Prisma client and compile TypeScript.
npm run build:prod

# Apply committed PostgreSQL migrations. `npm start` also does this automatically
# before booting the API, so a fresh deploy migrates cleanly on startup.
npm run prisma:migrate:deploy

# First deploy only: create the admin and default VIP plans.
npm run seed:prod

npm start
```

`npm start` runs:

```bash
prisma migrate deploy --schema prisma/postgres/schema.prisma && node dist/server.js
```

The API refuses to run against a PostgreSQL database until the migrations in
`prisma/postgres/migrations` have been applied.

## Local development (SQLite)

```bash
npm install
cp .env.example .env
npm run prisma:generate
npm run prisma:push
npm run seed
npm run dev
```

## Tests

```bash
npm test
```

Tests use `prisma/test.db`, reset it automatically, and mock external AI/football APIs.

## Security notes

- `.env`, SQLite/PostgreSQL local database files, and uploaded receipts are ignored by Git.
- In production the API refuses to boot unless `DATABASE_URL` is a `postgresql://`/`postgres://` URL and `JWT_SECRET` is a unique value of at least 32 characters.
- VIP-only fields (`tip`, `analysis`, `predictedScore`, `recommendedPick`, `confidence`)
  are stripped server-side for guests and Free users on every prediction endpoint,
  including the public Track Record history.
- Receipt uploads are limited to image files up to 5 MB and stored under `UPLOAD_DIR`.
  Use object storage and a suitable reverse proxy/rate limiter in production.
- Serve the API behind HTTPS and restrict CORS to your frontend origin before going live.
