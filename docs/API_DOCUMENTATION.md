# GGVerse API — documentation
---
## Purpose

GGVerse API exposes REST endpoints for **accounts and profiles**, **teams and challenges**, **wallets and payments** (including PayNetWorx card/ACH flows and delayed Venmo/CashApp ledger entries), **Discord** linking and bot callbacks, **matchmaking** (MMI and suggestions), **ranking**, **badges**, and **admin** ban tooling. Data lives in **PostgreSQL** via **Prisma**.

---

## Stack and entrypoint

| Item | Detail |
|------|--------|
| Runtime | Node.js (ES modules, `"type": "module"`) |
| HTTP | Express 5 (`app.js`) |
| Port | `PORT` env, default `3000` |
| Start | `node app.js` (as used in tests and internal docs) |
| DB | Prisma → PostgreSQL (`DATABASE_URL`) |

**Note:** `package.json` declares `"main": "index.js"`, but the runnable server is **`app.js`**. Add a thin `index.js` that imports `app.js` if you want `npm start` alignment.

**Global middleware (all routes after registration):** `cors`, `express.json()`, `trust proxy`, `extractClientIP` ([`middleware/ipExtractor.js`](../middleware/ipExtractor.js)).

---

## Runtime architecture

1. **Client** sends HTTP requests to Express.
2. **Route-specific middleware** may run: `geofence` ([`middleware/geofence.js`](../middleware/geofence.js)) uses GeoIP on `req.clientIP` and can block by region; `userService.authenticateToken` validates JWT (`Authorization: Bearer`) and checks bans; `adminAuth` restricts to `ADMIN_USER_IDS`. GGverse is a geofenced app overall, so this is the primary middleware aside from JWT and of course ban detection.
3. **Handlers** are split between **controllers** (`controllers/*`) or **services** (`services/*`) bound directly in [`app.js`](../app.js). **Controllers** are primarily re-usable components used by **Services**, which primarily interact with the frontend and Prisma.
4. Handlers read/write **Prisma** (PostgreSQL) and call **outbound HTTP** (PayNetWorx, Discord API, Expo push, SendGrid SMTP, Cloudinary).
5. On server listen, **`transactionProcessorService`** starts a **cron** job that finalizes pending Venmo/CashApp `Transaction` rows when `processAt` has passed.

---

## Cloud Infrastructure and Scaling Considerations

The app is currently hosted on **Render** in the hobby tier. This will work up until around 1,000 users as the system is already strained with several hundred. Render currently has the option for multi-instance infrastructure, but the app will eventually want to move towards a bigger cloud provider such as **AWS**, **Azure**, or **GCP**. While these options will be more expensive, they are a better option at scale.

### Use of AI
Both Frontend and API have been assisted by AI coding agents, mainly Claude and Cursor.
---

## Architecture diagram

```mermaid
flowchart TB
  subgraph http [Express app.js]
    MW[Middleware: CORS JSON IP geofence JWT adminAuth]
    R[Routes]
  end
  subgraph handlers [Handlers]
    US[userService]
    WS[walletService]
    CS[challengeService]
    TS[teamService]
    PNX[paynetworxService]
    PM[paymentMethodService]
    DC[discordService]
    DT[discordThreadService]
    MC[matchmakingController]
    RC[rankingController]
    AC[adminController]
  end
  DB[(PostgreSQL via Prisma)]
  PNX_API[PayNetWorx APIs]
  DISC[Discord API]
  SG[SendGrid SMTP]
  CLD[Cloudinary]
  EXPO[Expo Push API]
  MW --> R
  R --> handlers
  handlers --> DB
  PNX --> PNX_API
  PM --> PNX_API
  DC --> DISC
  US --> SG
  US --> CLD
  CS --> EXPO
  subgraph bg [Background]
    TP[transactionProcessorService cron]
  end
  TP --> DB
```

---

## Service and module catalog

| Module | File | Purpose | Connects to / used by |
|--------|------|---------|------------------------|
| Prisma client | [`prisma/prisma.js`](../prisma/prisma.js) | Shared DB client | PostgreSQL |
| **userService** | [`services/userService.js`](../services/userService.js) | Register, login, JWT, email verify, profile, games, legacy rivals, avatar, push token storage, referral, user search | `emailService`, `cloudinaryService`, `SimpleRankingService`, `banService`, Prisma |
| **walletService** | [`services/walletService.js`](../services/walletService.js) | Balance, transaction history, add funds, Venmo/CashApp-style pending CRUD | Prisma, `paynetworxService` |
| **rivalRequestService** | [`services/rivalRequestService.js`](../services/rivalRequestService.js) | Rival requests (send/accept/decline/cancel, lists, status) | Prisma; routes in `app.js` |
| **teamService** | [`services/teamService.js`](../services/teamService.js) | Teams, invites, membership; exports `isTeamLeadForGameConsole` | Prisma; used by `challengeService` |
| **challengeService** | [`services/challengeService.js`](../services/challengeService.js) | Challenge lifecycle, open challenges, confirmations, cancellations | Prisma, `pushNotificationService`, `teamService`, `teamChallengePayouts` |
| **teamChallengePayouts** | [`services/teamChallengePayouts.js`](../services/teamChallengePayouts.js) | Wager/payout split helpers | `challengeService`, `discordService` |
| **discordThreadService** | [`services/discordThreadService.js`](../services/discordThreadService.js) | Store Discord thread metadata on challenges | Prisma, `challengeService` |
| **discordService** | [`services/discordService.js`](../services/discordService.js) | Discord OAuth link/unlink/callback, bot verification webhook | Discord REST API, Prisma, `emailService`, `SimpleRankingService`, `teamChallengePayouts` |
| **paynetworxService** | [`services/paynetworxService.js`](../services/paynetworxService.js) | 3DS, pay with token, withdrawal, ACH deposit | PayNetWorx HTTP APIs, Prisma |
| **paymentMethodService** | [`services/paymentMethodService.js`](../services/paymentMethodService.js) | Card tokenization sessions, saved cards, verify+tokenize, bank accounts | PayNetWorx (hosted payments + `paynetworxService.tokenizeBankAccount`), Prisma |
| **transactionProcessorService** | [`services/transactionProcessorService.js`](../services/transactionProcessorService.js) | Cron: complete pending Venmo/CashApp transactions at `processAt` | Prisma, `node-cron` (started from `app.js`) |
| **emailService** | [`services/emailService.js`](../services/emailService.js) | Transactional email (verification, templates) | SendGrid via nodemailer SMTP |
| **cloudinaryService** | [`services/cloudinaryService.js`](../services/cloudinaryService.js) | Avatar uploads | Cloudinary SDK |
| **pushNotificationService** | [`services/pushNotificationService.js`](../services/pushNotificationService.js) | Mobile push for challenge-related events | Expo Push API (`https://exp.host/--/api/v2/push/send`) via axios |
| **banService** | [`services/banService.js`](../services/banService.js) | Email/IP blacklist, soft ban | Prisma |
| **badgeService** | [`services/badgeService.js`](../services/badgeService.js) | Badge CRUD and earn | Prisma |
| **matchmakingService** | [`services/matchmakingService.js`](../services/matchmakingService.js) | MMI, suggestions, player profiles from match/betting history | Prisma |
| **simpleRankingService** | [`services/simpleRankingService.js`](../services/simpleRankingService.js) | Earnings backfill, rank recalculation, user rank reads | Prisma |
| **matchmakingController** | [`controllers/matchmakingController.js`](../controllers/matchmakingController.js) | HTTP adapters for matchmaking | `MatchmakingService` |
| **rankingController** | [`controllers/rankingController.js`](../controllers/rankingController.js) | HTTP adapters for ranking admin + public rank | `SimpleRankingService` |
| **badgeController** | [`controllers/badgeController.js`](../controllers/badgeController.js) | HTTP adapters for badges | `badgeService` |
| **adminController** | [`controllers/adminController.js`](../controllers/adminController.js) | HTTP adapters for admin ban APIs | `banService` |

**Dependency note:** `stripe` is listed in `package.json` but is **not imported** anywhere in the current `.js` sources—it is unused unless you wire it in later.

---

## How domains connect

**Identity and access:** Registration and login issue JWTs (`JWT_SECRET`, `JWT_EXPIRES_IN`). `authenticateToken` attaches `req.user`, rejects blacklisted tokens (in-memory set until logout), and checks `Users.Active` plus `banService` for email/IP blacklist. Email verification links are sent through `emailService` (SendGrid).

**Money:** User spendable balance is stored on the user record; `Transaction` records history. PayNetWorx routes handle card 3DS, tokenized payment, withdrawal, and ACH debit deposit. Venmo/CashApp-style flows create **pending** transactions with a future `processAt`; `transactionProcessorService` promotes them to **completed** and adjusts wallet balances on a schedule.

**Play:** Teams have leads and members; `challengeService` uses `teamService` rules (e.g. team lead for game/console) and `teamChallengePayouts` for splits. Creating challenges may require a linked Discord account. Discord bots or integrations call unauthenticated or bot-specific routes such as `/api/ggthread` and `/api/discord/verify-challenge` (document security expectations in deployment docs). Matchmaking and ranking read historical match and earnings data from Prisma.

---

## HTTP route index

Middleware tags: **`geofence`**, **`auth`** (`authenticateToken`), **`admin`** (`adminAuth`). Global **`extractClientIP`** applies to all routes below.

### Root

| Method | Path | Middleware |
|--------|------|------------|
| GET | `/` | — |

### Auth and session

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/register` | geofence |
| GET | `/verify-email` | — |
| POST | `/login` | geofence |
| POST | `/validate-token` | auth |
| POST | `/logout` | auth |

### User profile and directory

| Method | Path | Middleware |
|--------|------|------------|
| GET | `/user/profile` | auth |
| GET | `/user/referral-code` | geofence, auth |
| PUT | `/user/profile` | geofence, auth |
| PUT | `/user/password` | geofence, auth |
| POST | `/decode-password` | geofence |
| POST | `/user/push-token` | geofence, auth |
| POST | `/user/avatar/upload` | geofence, auth, multer |
| DELETE | `/user/avatar` | auth |
| GET | `/users/search` | auth |
| GET | `/users` | — |
| GET | `/users/:id` | — |

### Rivals (legacy + requests)

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/user/rivals` | geofence, auth |
| GET | `/user/rivals` | geofence, auth |
| DELETE | `/user/rivals/:rivalId` | geofence, auth |
| POST | `/user/rival-requests` | geofence, auth |
| PUT | `/user/rival-requests/:requestId/accept` | geofence, auth |
| PUT | `/user/rival-requests/:requestId/decline` | geofence, auth |
| DELETE | `/user/rival-requests/:requestId/cancel` | geofence, auth |
| GET | `/user/rival-requests/received` | geofence, auth |
| GET | `/user/rival-requests/sent` | geofence, auth |
| GET | `/user/rival-requests/status/:userId` | geofence, auth |

### Games and consoles

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/user/games` | geofence, auth |
| DELETE | `/user/games/:gameId` | geofence, auth |
| GET | `/user/games` | geofence, auth |
| GET | `/games` | — |
| GET | `/consoles` | — |

### Wallet

| Method | Path | Middleware |
|--------|------|------------|
| GET | `/wallet/balance/:userId` | geofence |
| GET | `/wallet/transactions/:userId` | geofence |
| POST | `/add-funds` | geofence, auth |
| POST | `/wallet/withdraw` | geofence, auth |
| POST | `/wallet/add` | geofence, auth |

### Matchmaking

| Method | Path | Middleware |
|--------|------|------------|
| GET | `/matchmaking/suggestions/:userId` | — |
| GET | `/matchmaking/player-data/:userId` | — |
| POST | `/matchmaking/update-mmi/:userId` | — |
| POST | `/matchmaking/update-mmi/:userId/:gameId` | — |
| GET | `/matchmaking/mmi/:userId/:gameId` | — |
| GET | `/matchmaking/rivalries/:userId` | — |
| GET | `/matchmaking/stats/:userId` | — |
| GET | `/matchmaking/opponents/:userId` | — |

### Ranking (admin + public)

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/api/admin/backfill-earnings` | geofence |
| POST | `/api/admin/recalculate-ranks` | geofence |
| GET | `/api/ranking/user/:userId` | — |

### Admin — bans

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/api/admin/ban-user` | geofence, auth, admin |
| GET | `/api/admin/banned-users` | geofence, auth, admin |
| POST | `/api/admin/unban-user` | geofence, auth, admin |
| DELETE | `/api/admin/unban` | geofence, auth, admin |

### Badges

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/badges` | — |
| GET | `/badges` | — |
| GET | `/badges/:id` | — |
| PUT | `/badges/:id` | — |
| DELETE | `/badges/:id` | — |
| POST | `/badges/earn` | — |

### Teams

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/teams` | geofence, auth |
| GET | `/teams/user/:userId` | geofence, auth |
| GET | `/teams/invites/pending` | geofence, auth |
| GET | `/teams/:teamId` | geofence, auth |
| POST | `/teams/:teamId/invite` | geofence, auth |
| DELETE | `/teams/:teamId/members/:userId` | geofence, auth |
| POST | `/teams/invites/:teamMemberId/accept` | geofence, auth |
| POST | `/teams/invites/:teamMemberId/decline` | geofence, auth |
| DELETE | `/teams/:teamId/leave` | geofence, auth |

### Challenges

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/challenges` | geofence |
| GET | `/challenges/open` | geofence |
| GET | `/challenges/pending-confirmations` | auth |
| GET | `/challenges/user/:userId` | geofence |
| GET | `/challenges/:challengeId` | geofence |
| GET | `/challenges/:challengeId/requests` | geofence |
| POST | `/challenges/:challengeId/accept` | geofence |
| POST | `/challenges/:challengeId/confirm-participation` | auth |
| POST | `/challenges/:challengeId/decline` | geofence |
| DELETE | `/challenges/:challengeId` | geofence, auth |

### Discord — threads (typically bot/server)

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/api/ggthread` | — |
| GET | `/api/ggthread/:challengeId` | — |
| PUT | `/api/ggthread/:challengeId/close` | — |
| GET | `/api/ggthread/user/:userId` | — |

### Discord — user OAuth and verification

| Method | Path | Middleware |
|--------|------|------------|
| GET | `/api/user/discord/oauth-url` | auth |
| GET | `/api/user/discord/oauth/callback` | — |
| GET | `/api/user/discord/status` | auth |
| DELETE | `/api/user/discord/unlink` | auth |
| POST | `/api/discord/verify-challenge` | geofence |

### Development / email test

| Method | Path | Middleware |
|--------|------|------------|
| GET | `/api/test/email` | — |

### PayNetWorx — 3DS

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/paynetworx/3ds/initiate` | geofence, auth |
| GET | `/paynetworx/3ds/method/:tranId` | geofence |
| GET | `/paynetworx/3ds/challenge/:tranId` | geofence |

### Payment methods (cards)

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/payment-methods/tokenize/session` | geofence, auth |
| POST | `/payment-methods/tokenize/save` | geofence, auth |
| GET | `/payment-methods` | geofence, auth |
| PUT | `/payment-methods/:paymentMethodId/default` | geofence, auth |
| DELETE | `/payment-methods/:paymentMethodId` | geofence, auth |
| POST | `/payment-methods/verify-and-tokenize` | geofence, auth |

### Bank accounts

| Method | Path | Middleware |
|--------|------|------------|
| GET | `/bank-accounts` | geofence, auth |
| POST | `/bank-accounts` | geofence, auth |
| PUT | `/bank-accounts/:bankAccountId/default` | geofence, auth |
| DELETE | `/bank-accounts/:bankAccountId` | geofence, auth |

### PayNetWorx — pay / withdraw / deposit

| Method | Path | Middleware |
|--------|------|------------|
| POST | `/paynetworx/payment` | geofence, auth |
| POST | `/paynetworx/withdraw` | geofence, auth |
| POST | `/paynetworx/deposit` | geofence, auth |

---

## Environment variables (index)

Configure via `.env` or your host’s secret store. **Do not commit secrets.** Names below are referenced in application code (and tests where noted).

| Category | Variable names (representative) |
|----------|----------------------------------|
| Server | `PORT` |
| Database | `DATABASE_URL` (Prisma) |
| JWT | `JWT_SECRET`, `JWT_EXPIRES_IN` |
| Admin | `ADMIN_USER_IDS` (comma-separated user ids) |
| URLs | `APP_URL`, `BASE_URL`, `FRONTEND_URL` |
| Email | `SENDGRID_API_KEY`, `EMAIL_FROM`, `EMAIL_FROM_NAME` |
| Cloudinary | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |
| Discord | `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_SERVER_ID`, `DISCORD_REDIRECT_URI` |
| PayNetWorx | `PAYNETWORX_3DS_API_URL`, `PAYNETWORX_PAYMENT_API_URL`, `PAYNETWORX_HOSTED_PAYMENTS_API_URL`, `PAYNETWORX_HOSTED_PAYMENTS_API_KEY`, `PAYNETWORX_ACCESS_TOKEN_USER`, `PAYNETWORX_ACCESS_TOKEN_PASSWORD`, `PAYNETWORX_USERNAME`, `PAYNETWORX_PASSWORD`, `PAYNETWORX_MERCHANT_ID`, `PAYNETWORX_REQUEST_TIMEOUT_MS`, `PAYNETWORX_FORCE_BASIC_AUTH` |
| Wallet delays | `VENMO_CASHAPP_PROCESSING_MINUTES` |
| Tests (smoke) | `TEST_JWT_TOKEN`, `APP_URL`, `TEST_USER_ID`, and other `TEST_*` / `SMOKE_*` vars per `tests/*.js` |

Add or trim rows as you align deployment with actual `.env` files.
