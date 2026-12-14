# Daily Football Match Prediction & Subscription Platform — Project Spec

## 1. Overview
A daily football tips platform for a Myanmar audience. Users register, receive a limited set of free
tips, and unlock all tips plus analysis with a VIP subscription paid manually via KBZPay / WavePay
receipt upload. Admins publish predictions, settle results, approve payments, and view track record.

## 2. Tech Stack
- **Frontend** (later): React (Vite + TypeScript + Tailwind CSS).
- **Backend** (this phase): Node.js + Express + TypeScript, Prisma ORM.
  - SQLite for local development/testing; PostgreSQL for production.
  - Express Validator, CORS, multer, JWT authentication, Jest + Supertest.
- **AI**: provider-agnostic prediction draft adapter (mock fallback, OpenAI, Anthropic Claude),
  including vision extraction for 555Mix odds screenshots.
- **Football data**: football-data.org adapter with a deterministic sample-fixture fallback.

## 3. Roles & Permissions
- **Guest**: may browse free teasers only.
- **Free**: registered user; sees limited/teaser tips and locked analysis.
- **VIP**: active subscription; sees all tips, full analysis and stats.
- **Admin**: full dashboard; users, plans, matches, predictions, payments, results, stats.

Auth: email + password (bcrypt). JWT access token. Role-based middleware.
A `VIP` user is gated by both `role === VIP/ADMIN` and an unexpired `vipExpiresAt`.

## 4. Domain Model
- `User`: email (unique), passwordHash, role (`FREE|VIP|ADMIN`), vipExpiresAt, timestamps.
- `Plan`: name, durationDays, priceMMK, active.
- `Payment`: user, plan, amountMMK, method (`KBZPAY|WAVEPAY`), transactionRef, receiptPath,
  status (`PENDING|APPROVED|REJECTED`), reviewedBy, reviewedAt, rejectionReason, timestamps.
- `Match`: league, homeTeam, awayTeam, kickoff, status (`SCHEDULED|FINISHED|VOID`),
  homeScore, awayScore, timestamps.
- `Prediction`: match, tipType, tip, confidence (0-100), analysis, isFree, isBanker,
  displayOrder (immutable publish order), publishedAt, Myanmar body/goal odds fields,
  resultStatus (`PENDING|WIN|LOSS|PUSH|VOID`), profitUnits, timestamps.
- Banker Pick: every VIP prediction whose final stored confidence is >= 88 at publish time.
  `displayOrder` and the badge are frozen on first publish; settlement/archive/re-upload never
  moves a card or transfers the badge.

## 5. Myanmar Odds (Body Handicap & Goal Total)
Notation is shared by Body (Asian handicap) and Goal Total markets.
The integer before `-`/`+` is the goal line. `-` / `+` is a **percentage modifier applied at the
exact line** (a stake adjustment, NOT a standard Asian quarter-ball line shift).

Normalization: `parseMyanmarOdds(raw) -> { goalLine: number, modifierPct: number }`

| Raw     | goalLine | modifierPct | Meaning |
|---------|----------|-------------|---------|
| `=`     | 0        | 0           | level; draw = push/void |
| `0-50`  | 0        | -0.50       | |
| `1-50`  | 1        | -0.50       | margin = 1 → favorite loses 50% stake |
| `1-90`  | 1        | -0.90       | margin = 1 → favorite loses only 10% stake |
| `1-100` | 1        | -1.00       | margin = 1 → push/void |
| `2+30`  | 2        | +0.30       | total/margin = 2 → over wins 30% stake |
| `3+75`  | 3        | +0.75       | |
| `3-90`  | 3        | -0.90       | exactly 3 goals → Over loses 0.10, Under wins 0.90 |

Rules:
- Percentages are integers 0–100.
- Store the raw string **and** normalized `goalLine` + `modifierPct`.
- Prediction fields: `bodyOddsRaw`, `bodyGoalLine`, `bodyModifierPct`, `bodySelection (HOME|AWAY)`;
  `goalTotalRaw`, `goalGoalLine`, `goalModifierPct`, `goalTotalSide (OVER|UNDER)`.
- Standard tip types (`HOME_WIN`, `DRAW`, `AWAY_WIN`, `OVER`, `UNDER`, `BTTS_YES`, `BTTS_NO`)
  remain and may be combined with Myanmar odds.

### Settlement / ROI
- Signed difference vs line: body uses `selectedScore - goalLine - opponentScore`;
  goal total uses `total - goalLine` (inverted for `UNDER`).
- diff > 0 → WIN (+1 unit); diff < 0 → LOSS (-1 unit); diff == 0 → apply `modifierPct` to stake
  (negative = partial loss, positive = partial win, 0 = push/void).
- ROI = sum(profitUnits) / settled predictions. Win rate = WIN / settled.

## 6. Subscription & Payment Flow
- Plans: 3 MMK tiers (Weekly / Monthly / 3-Month).
- User selects plan → uploads KBZPay/WavePay receipt (multer) + enters transaction ref/amount →
  payment `PENDING`.
- Admin approves or rejects (with reason). Approval activates VIP and notifies in-app.
- **Stacking renewals**: new expiry = `max(now, current vipExpiresAt) + plan.durationDays`.

## 7. Predictions & AI Draft
- Admin CRUD: league, teams, kickoff, tip, confidence, analysis, free/VIP flag, Myanmar body odds +
  selection, goal total odds + side.
- Admin AI generator: provider-agnostic adapter. Prompt explains Myanmar notation and that
  `modifierPct` is an exact-line stake adjustment. Input: raw strings, normalized values, selections,
  and admin-entered team stats/odds. Output: draft tip type, tip, confidence, analysis for admin review
  before publishing. Mock/local deterministic fallback when no API key is set. Manual stats entry now,
  a football-data API adapter seam later.
- Results: admin records final score; predictions settle to `WIN|LOSS|PUSH|VOID` + `profitUnits`.

### 7.1 Admin match import (time savers)
**Bulk import from screenshot / text**
- Admin uploads a 555Mix odds screenshot and/or pastes raw Myanmar odds text.
- AI vision adapter extracts fixtures (league, teams, kickoff, Body odds, Goal Total odds) when an
  OpenAI/Anthropic key is configured. Without a key, pasted text uses a deterministic local parser
  and screenshots return clearly-labelled sample matches for testing.
- The importer then generates an AI prediction draft per fixture and returns an **editable preview**
  table. Admin edits any field, ticks rows, and publishes them in one request.
- Accepted text line formats (`|`, tab, or comma separated):
  `League | Home vs Away | 2026-12-08 19:00 | 1-50 | 2+30`
  `League, Home, Away, 2026-12-08 19:00, 1-50, 2+30`
  `Home vs Away | 20:00 | 1-50 | 2+30`
  Optional tokens: `Body: 1-50`, `Goal: 2+30`, `HOME`, `AWAY`, `OVER`, `UNDER`.
  Unlabeled odds are read as Body first, then Goal Total. Missing kickoff defaults to +3 hours;
  missing Body/Goal side defaults to `HOME`/`OVER` so results can settle later.

**Auto-fetch today's fixtures**
- Football Data API adapter loads today's upcoming fixtures (football-data.org when
  `FOOTBALL_API_KEY` is set); otherwise labelled sample fixtures are returned.
- Admin types only the Myanmar Body/Goal odds inline on chosen fixtures and clicks
  "AI Predict & Publish". The server generates a draft per fixture and publishes immediately.
- Both flows reuse the same publishing validation/normalization as manual prediction creation
  (including ASIAN_HANDICAP requiring Body odds + selection).

## 8. Track Record
Public historical log plus stats: total tips, wins, losses, pushes/voids, win rate, ROI,
monthly breakdown, per-league breakdown. Myanmar notation displayed raw; math uses normalized values.

## 9. Free vs VIP
- Free: limited/teaser tips (e.g. one free pick per day), analysis locked.
- VIP: all tips, full analysis, full stats/history.

## 10. Admin Dashboard
Full CRUD for users, plans, matches, predictions, payments, results; revenue and stats views.
Includes an Import tab with the two time-saving flows: screenshot/text bulk import and
auto-fetched today's fixtures with inline odds + AI predict & publish.

## 11. i18n & Notifications
English + Burmese UI (later, frontend). In-app notifications only (no email/SMS in v1).
Burmese labels: Body (ဘော) / Goal (ဂိုး).

## 12. Backend API Surface (this phase)
- Auth: `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`.
- Plans: `GET /api/plans`.
- Predictions: `GET /api/predictions` (visibility-gated), `GET /api/predictions/:id`,
  `GET /api/predictions/stats`, admin `POST/PATCH/DELETE /api/predictions`,
  `POST /api/predictions/ai-draft` (admin).
- Import (admin): `POST /api/predictions/import/extract` (multipart `image` +/or `text`) →
  extracted rows with AI drafts; `POST /api/predictions/import/publish` `{ items }` (preview rows);
  `POST /api/predictions/import/auto-publish` `{ items }` (fixtures + inline odds → AI draft+publish).
- Matches/results: admin `GET /api/matches`, `GET /api/matches/today`, `POST /api/matches`,
  `PATCH /api/matches/:id/result`.
- Payments: `POST /api/payments` (multipart receipt), `GET /api/payments/mine`,
  admin `GET /api/payments`, `POST /api/payments/:id/approve`, `POST /api/payments/:id/reject`.
- Users: admin `GET /api/users`, `PATCH /api/users/:id/role`.

## 13. Non-Functional
- zod/Express Validator input validation; bcrypt password hashing; JWT secrets from env.
- Receipt uploads stored under `backend/uploads/receipts` (local; swap for object storage later).
- Rate limiting and security headers recommended for production.

## 14. Environment Variables
`DATABASE_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `PORT`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`,
`AI_PROVIDER` (`mock|openai|anthropic`), `OPENAI_API_KEY`, `OPENAI_MODEL`,
`ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `FOOTBALL_PROVIDER` (`football-data|mock`),
`FOOTBALL_API_KEY`, `FOOTBALL_API_BASE`, `UPLOAD_DIR`.
Mock/fallback behaviour: no AI key → local text parser or labelled sample screenshot matches;
no `FOOTBALL_API_KEY` → labelled sample fixtures.

## 15. Out of Scope / Future
Automated payment gateways, email/SMS notifications, production hosting. Live football data is
supported through the adapter; a real key is only required for live fixtures.

## 16. Milestones
1. Backend scaffold + Prisma + auth/RBAC + seed admin.
2. Myanmar odds parser + settlement/stats.
3. Predictions CRUD + visibility gating + results.
4. AI draft adapter (mock/OpenAI/Claude).
5. Payments upload + admin approval + stacking renewals.
6. Tests (auth, VIP gating, odds, stacking) → frontend.
