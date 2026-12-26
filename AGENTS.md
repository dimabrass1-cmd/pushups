# Pushup Battle — Agent Rules

## Runtime & Build
- Node `>=22.18.0` (`.nvmrc` pins `22`).
- `npm run build` = ESLint + `tsc --noEmit` + all `node --test tests/*.test.mjs` + Vite single-file build (`scripts/build-copy.mjs`, copies artifacts to repo root and runs `smokeBuild`).
- `npm run build` and CI (`.github/workflows/ci.yml`) must pass before commit. Never commit or push unless explicitly asked.

## Database & ACLs (hard invariants)
- Schema changes ONLY via NEW files in `supabase/migrations/`. NEVER edit an already-applied migration file. NEVER create/alter tables manually via Dashboard SQL Editor.
- All tables are accessed ONLY via `service_role` from Edge Functions; browsers never call PostgREST directly.
- Every new table MUST:
  - `ENABLE ROW LEVEL SECURITY` and have NO public/`anon`/`authenticated` policies (ideally zero policies at all).
  - `REVOKE ALL` from `PUBLIC, anon, authenticated` and `GRANT` only to `service_role`.
- Every new function MUST `REVOKE EXECUTE` from `PUBLIC, anon, authenticated` and `GRANT EXECUTE` to `service_role`.
- `tests/sql-acl-gate.test.mjs` applies all migrations to fresh PGlite and enforces RLS, zero policies, zero public/anon/authenticated grants on tables/sequences/functions, and `service_role` EXECUTE on every function. It runs automatically in `npm test`.
- Edge Functions and migrations must tolerate roles/defaults guarded via `pg_roles` where needed; never assume non-Supabase roles (e.g. `supabase_admin`) exist.
- NEVER print secrets from `public.app_secrets` in SQL results or logs.

## Edge Functions & Auth
- Deployed with `verify_jwt: false` intentionally: functions authenticate callers themselves via Telegram `initData` HMAC (`verifyInitData`), `x-dev-key` (dev only), Telegram `secret_token` header (webhook), or `x-cron-secret` (cron).
- NEVER expose a mutating Edge Function without one of these checks.
- `pb-bot` webhook MUST return 503 when `webhook_secret` is missing, 403 on bad secret, and 500 on RPC/Telegram failure (so Telegram retries).
- Payments are idempotent by `telegram_payment_charge_id` / `payload`.

## Release Order (strict)
1. Apply SQL migration to production FIRST.
2. Deploy changed Edge Functions (`--no-verify-jwt`), then verify remote `get_edge_function` `sha256` against local esbuild bundle (`bundle:true, format:'esm', platform:'neutral', target:'es2022', charset:'ascii'`, `external:['https://*']`).
3. Commit/push static build to `main`. GitHub Pages serves repo root: `index1-arena.html` (single-file app), plus `img/`, `models/`, `wasm/` (`index.html` redirects to `./index1-arena.html`).

## Anti-Cheat & Pose Invariants
- Pushup side-view mode is intentional: `pushView = 'side'` and `setViewMode('side')` in `src/pages/TrainPage.tsx`.
- Do NOT change exercise recognition thresholds or view modes without an explicit user request.
- Squat depth is gated by absolute bottom knee interior angle `maxKneeBottomDeg: 105` (~90° parallel squat + sensor allowance), NOT by relative `kneeRef - depthDropDeg` alone (relative 38° drop allowed ~130° quarter-squats). Hip-only fallback (ankles out of frame) requires `maxHipBottomDeg: 110` plus hip drop.
- ELO is per exercise: `pb_apply_duel_player` uses `p_ex` (push/squat/situp ratings are separate).
- Bot duel scores are computed server-side from `bot_schedule` — never trust client-supplied bot results.
- Bot personas (`chloe`, `david`, `moisha`) are chosen randomly on the server per new bot session and persisted in `duel_sessions.bot_persona` (reused `sessionId` never re-rolls); persona pace is baked into `bot_schedule` via `pb_bot_persona_schedule` (keep multipliers so an average athlete can win, and keep `>=10` reps and `>=900` ms gaps). Persona names are localized in all 8 locales (`bot.name.*`), avatars live at `public/img/bots/*.jpg` and are allowlisted in `allowedAvatarImgSrc` (never import them into TS or widen `sanitizePeerAvatarUrl`).
- Profile nickname (`profiles.nickname`) and custom photo (`profiles.custom_avatar_url`) are set only via `pb_set_nickname` / `pb_set_custom_avatar` (service_role-only RPCs from authenticated `pb-api` actions `set_nickname` and `upload_avatar`, both rate-limited per uid). `pb_ensure_profile` never overwrites a non-null `nickname` into `display_name` (while still refreshing Telegram `avatar_url`); `pb_set_avatar` clears `custom_avatar_url` so presets/`null` switch cleanly away from custom photo. Custom avatars live in public Storage bucket `avatars` at `<uid>/<file>` (service-role upload only, magic-byte checked, max 512 KB; NO `storage.objects` public write policies); rendered avatar URLs must pass `sanitizePeerAvatarUrl` (`resolveAvatarSrc`/`resolveAvatarPhotoUrl`).
- League competition/promotion/demotion stays strictly inside own weekly `cohort_id`; matchmaking never filters by `league_tier`. `get_league` accepts optional integer `tier` 0–4 and `cohortId` ONLY for read-only browsing (server verifies `cohortId` belongs to requested tier and current UTC week), and LeaguePage hides zone/my-fallback UI on non-own cohorts.
- Home-screen install guide is sent to Telegram users ONCE per user from `pb-api` `bootstrap` via `pb_claim_home_guide` / `pb_mark_home_guide_sent` (`home_guide_sent_at` set only on Telegram `ok:true`; `bot_started=false` throttles retries 6h, `bot_started=true` 30s). NEVER append extra `sendMessage` calls to `/start` in `pb-bot` — `/start` greeting must stay a single message so webhook retries never duplicate it (or mark delivery on 403 before the user started the bot). Bot guide copy lives in `supabase/functions/_shared/homeGuideMessages.ts` (8 locales, `<b>` tags only, <3500 chars); in-app native prompt uses `tg.addToHomeScreen()` (Bot API 8.0+).
- Offline workouts are idempotent by `(user_id, client_id)` UUID (`clientId`).
- Economy daily buckets (`duel_tickets_day`, `duel_coins_day`, challenge reward day) use the **UTC day**, never user-editable `profiles.timezone`; free daily bot window is rolling 24h. Do not tie paid-currency caps to editable timezone.
- Started or opponent-joined PvP matches are NEVER cancelled/refunded by `pb_refund_duel_ticket` (`match_already_started`); refund is only for unjoined `waiting` lobbies, fresh (<45s) paid bot starts, or `pb_cleanup_stale_duels()` (cron-called). One-sided timeout after 65s when opponent never reported settles at the reporter's stored validated pair (`m.p*_self : m.p*_opp`) — NEVER fabricate `1:0` or flip a reported loss into a forfeit win (`forfeit: true` returned, score never changes after round end); `stake=false` friendly matches never award ELO/XP/coins/streak. Ranked `queueHost` must attach `setupConn` (`data` listener) synchronously in `onIncoming` before channel open, and `hi` is self-healing (re-sent on `n`/`ready` while opponent profile unknown and on `hi` reply).
- One `workout_id` per challenge; max 3 paid challenge bonuses per UTC day per opponent; `challengeEvent` carries granted `coins`/`xp`.
- Relay rooms allow at most 2 active participants (`room_relay_participants` + advisory lock); clients verify `mid` on relay control messages.
