-- Baseline schema snapshot for public tables, constraints, indexes, functions, triggers, and RLS.
-- Idempotent object DDL so applying this out-of-order migration on an existing pre-baseline DB is safe.
-- Schema only: intentionally contains no INSERT statements or production data (in particular app_secrets stays empty).
-- Runs before 202612240001_duel_streak.sql and 202612240002_daily_duel_bot.sql.

SET check_function_bodies = off;

CREATE SCHEMA IF NOT EXISTS public;
CREATE SCHEMA IF NOT EXISTS extensions;

DO $$
BEGIN
  EXECUTE 'CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions';
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'pgcrypto extension unavailable: %', SQLERRM;
END $$;

DO $$
BEGIN
  EXECUTE 'CREATE EXTENSION IF NOT EXISTS "uuid-ossp" SCHEMA extensions';
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'uuid-ossp extension unavailable: %', SQLERRM;
END $$;

-- Tables
CREATE TABLE IF NOT EXISTS public.app_secrets (
  key text NOT NULL,
  value text NOT NULL
);

CREATE TABLE IF NOT EXISTS public.challenges (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code text NOT NULL,
  creator_id uuid NOT NULL,
  opponent_id uuid,
  exercise text NOT NULL,
  creator_reps integer NOT NULL,
  best_opp_reps integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'open'::text,
  winner_id uuid,
  result text,
  reward_paid boolean NOT NULL DEFAULT false,
  workout_id uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL DEFAULT (now() + '7 days'::interval)
);

CREATE TABLE IF NOT EXISTS public.daily_active (
  user_id uuid NOT NULL,
  day date NOT NULL,
  source text
);

CREATE TABLE IF NOT EXISTS public.daily_quests (
  user_id uuid NOT NULL,
  day date NOT NULL,
  code text NOT NULL,
  kind text NOT NULL DEFAULT 'normal'::text,
  exercise text NOT NULL DEFAULT 'push'::text,
  target integer NOT NULL,
  progress integer NOT NULL DEFAULT 0,
  xp_reward integer NOT NULL DEFAULT 0,
  coin_reward integer NOT NULL DEFAULT 0,
  league_pts integer NOT NULL DEFAULT 0,
  claimed boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.duel_invoices (
  payload text NOT NULL,
  user_id uuid NOT NULL,
  tickets integer NOT NULL,
  stars integer NOT NULL,
  paid_at timestamp with time zone,
  charge_id text,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.duel_sessions (
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  ex text NOT NULL,
  is_bot boolean NOT NULL DEFAULT false,
  bot_elo integer NOT NULL DEFAULT 1000,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  settled_at timestamp with time zone,
  result text,
  ticket_delta integer NOT NULL DEFAULT 0,
  free_daily_bot boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.events (
  id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  user_id uuid,
  name text NOT NULL,
  props jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.item_catalog (
  id text NOT NULL,
  slot text NOT NULL,
  title text NOT NULL,
  price integer NOT NULL DEFAULT 0,
  rarity text NOT NULL DEFAULT 'common'::text,
  unlock_ach text,
  sort integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.league_members (
  cohort_id text NOT NULL,
  week_start date NOT NULL,
  user_id uuid NOT NULL,
  tier integer NOT NULL DEFAULT 0,
  bucket integer NOT NULL DEFAULT 0,
  points integer NOT NULL DEFAULT 0,
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.league_results (
  user_id uuid NOT NULL,
  week_start date NOT NULL,
  cohort_id text NOT NULL,
  rank integer NOT NULL,
  cohort_size integer NOT NULL,
  tier_before integer NOT NULL,
  tier_after integer NOT NULL,
  coins_awarded integer NOT NULL DEFAULT 0,
  notified boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.league_settlements (
  cohort_id text NOT NULL,
  settled_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.match_queue (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  elo_rating integer NOT NULL,
  status text NOT NULL DEFAULT 'waiting'::text,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  opponent_id uuid
);

CREATE TABLE IF NOT EXISTS public.matches (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  player1_id uuid NOT NULL,
  player2_id uuid,
  winner_id uuid,
  status text NOT NULL DEFAULT 'pending'::text,
  score1 integer DEFAULT 0,
  score2 integer DEFAULT 0,
  started_at timestamp with time zone,
  finished_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  room text,
  p1_s1 integer,
  p1_s2 integer,
  p2_s1 integer,
  p2_s2 integer,
  elo_applied boolean NOT NULL DEFAULT false,
  ex text NOT NULL DEFAULT 'push'::text,
  is_bot boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid NOT NULL,
  username text NOT NULL,
  display_name text,
  avatar_url text,
  elo_rating integer NOT NULL DEFAULT 1000,
  games_played integer NOT NULL DEFAULT 0,
  wins integer NOT NULL DEFAULT 0,
  losses integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  telegram_id bigint,
  xp bigint NOT NULL DEFAULT 0,
  coins integer NOT NULL DEFAULT 150,
  level integer NOT NULL DEFAULT 1,
  total_reps integer NOT NULL DEFAULT 0,
  push_best integer NOT NULL DEFAULT 0,
  squat_best integer NOT NULL DEFAULT 0,
  situp_best integer NOT NULL DEFAULT 0,
  workouts_count integer NOT NULL DEFAULT 0,
  baselines jsonb NOT NULL DEFAULT '{"push": 8, "situp": 10, "squat": 10}'::jsonb,
  onboarded boolean NOT NULL DEFAULT false,
  streak_current integer NOT NULL DEFAULT 0,
  streak_best integer NOT NULL DEFAULT 0,
  last_streak_day date,
  streak_freezes integer NOT NULL DEFAULT 1,
  equipped jsonb NOT NULL DEFAULT '{"pet": null, "aura": null, "eyes": null, "hand": null, "head": null, "neck": null}'::jsonb,
  timezone text NOT NULL DEFAULT 'Europe/Moscow'::text,
  push_enabled boolean NOT NULL DEFAULT true,
  push_hour integer NOT NULL DEFAULT 19,
  bot_started boolean NOT NULL DEFAULT false,
  last_habit_push_date date,
  streak_risk_push_date date,
  league_tier integer NOT NULL DEFAULT 0,
  elo_push integer NOT NULL DEFAULT 1000,
  elo_squat integer NOT NULL DEFAULT 1000,
  elo_situp integer NOT NULL DEFAULT 1000,
  week_chest_claimed text,
  duel_coins_day date,
  duel_coins_count integer NOT NULL DEFAULT 0,
  duel_tickets integer NOT NULL DEFAULT 3,
  duel_tickets_day date,
  acq_source text
);

CREATE TABLE IF NOT EXISTS public.push_log (
  id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  user_id uuid NOT NULL,
  kind text NOT NULL,
  sent_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.streak_days (
  user_id uuid NOT NULL,
  day date NOT NULL,
  kind text NOT NULL DEFAULT 'active'::text,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_achievements (
  user_id uuid NOT NULL,
  code text NOT NULL,
  unlocked_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_items (
  user_id uuid NOT NULL,
  item_id text NOT NULL,
  unlocked_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.workouts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  day date NOT NULL,
  exercise text NOT NULL,
  reps integer NOT NULL,
  duration_sec numeric NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'camera'::text,
  context text NOT NULL DEFAULT 'free'::text,
  best_set integer NOT NULL DEFAULT 0,
  xp_gained integer NOT NULL DEFAULT 0,
  coins_gained integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Constraints: primary keys and unique constraints first, then checks, then foreign keys
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_secrets_pkey' AND conrelid = 'public.app_secrets'::regclass) THEN ALTER TABLE public.app_secrets ADD CONSTRAINT app_secrets_pkey PRIMARY KEY (key); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenges_pkey' AND conrelid = 'public.challenges'::regclass) THEN ALTER TABLE public.challenges ADD CONSTRAINT challenges_pkey PRIMARY KEY (id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenges_code_key' AND conrelid = 'public.challenges'::regclass) THEN ALTER TABLE public.challenges ADD CONSTRAINT challenges_code_key UNIQUE (code); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'daily_active_pkey' AND conrelid = 'public.daily_active'::regclass) THEN ALTER TABLE public.daily_active ADD CONSTRAINT daily_active_pkey PRIMARY KEY (user_id, day); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'daily_quests_pkey' AND conrelid = 'public.daily_quests'::regclass) THEN ALTER TABLE public.daily_quests ADD CONSTRAINT daily_quests_pkey PRIMARY KEY (user_id, day, code); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'duel_invoices_pkey' AND conrelid = 'public.duel_invoices'::regclass) THEN ALTER TABLE public.duel_invoices ADD CONSTRAINT duel_invoices_pkey PRIMARY KEY (payload); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'duel_invoices_charge_id_key' AND conrelid = 'public.duel_invoices'::regclass) THEN ALTER TABLE public.duel_invoices ADD CONSTRAINT duel_invoices_charge_id_key UNIQUE (charge_id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'duel_sessions_pkey' AND conrelid = 'public.duel_sessions'::regclass) THEN ALTER TABLE public.duel_sessions ADD CONSTRAINT duel_sessions_pkey PRIMARY KEY (id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'events_pkey' AND conrelid = 'public.events'::regclass) THEN ALTER TABLE public.events ADD CONSTRAINT events_pkey PRIMARY KEY (id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'item_catalog_pkey' AND conrelid = 'public.item_catalog'::regclass) THEN ALTER TABLE public.item_catalog ADD CONSTRAINT item_catalog_pkey PRIMARY KEY (id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'league_members_pkey' AND conrelid = 'public.league_members'::regclass) THEN ALTER TABLE public.league_members ADD CONSTRAINT league_members_pkey PRIMARY KEY (user_id, week_start); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'league_results_pkey' AND conrelid = 'public.league_results'::regclass) THEN ALTER TABLE public.league_results ADD CONSTRAINT league_results_pkey PRIMARY KEY (user_id, week_start); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'league_settlements_pkey' AND conrelid = 'public.league_settlements'::regclass) THEN ALTER TABLE public.league_settlements ADD CONSTRAINT league_settlements_pkey PRIMARY KEY (cohort_id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'match_queue_pkey' AND conrelid = 'public.match_queue'::regclass) THEN ALTER TABLE public.match_queue ADD CONSTRAINT match_queue_pkey PRIMARY KEY (id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'match_queue_user_id_key' AND conrelid = 'public.match_queue'::regclass) THEN ALTER TABLE public.match_queue ADD CONSTRAINT match_queue_user_id_key UNIQUE (user_id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'matches_pkey' AND conrelid = 'public.matches'::regclass) THEN ALTER TABLE public.matches ADD CONSTRAINT matches_pkey PRIMARY KEY (id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_pkey' AND conrelid = 'public.profiles'::regclass) THEN ALTER TABLE public.profiles ADD CONSTRAINT profiles_pkey PRIMARY KEY (id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_telegram_id_key' AND conrelid = 'public.profiles'::regclass) THEN ALTER TABLE public.profiles ADD CONSTRAINT profiles_telegram_id_key UNIQUE (telegram_id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_username_key' AND conrelid = 'public.profiles'::regclass) THEN ALTER TABLE public.profiles ADD CONSTRAINT profiles_username_key UNIQUE (username); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'push_log_pkey' AND conrelid = 'public.push_log'::regclass) THEN ALTER TABLE public.push_log ADD CONSTRAINT push_log_pkey PRIMARY KEY (id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'streak_days_pkey' AND conrelid = 'public.streak_days'::regclass) THEN ALTER TABLE public.streak_days ADD CONSTRAINT streak_days_pkey PRIMARY KEY (user_id, day); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_achievements_pkey' AND conrelid = 'public.user_achievements'::regclass) THEN ALTER TABLE public.user_achievements ADD CONSTRAINT user_achievements_pkey PRIMARY KEY (user_id, code); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_items_pkey' AND conrelid = 'public.user_items'::regclass) THEN ALTER TABLE public.user_items ADD CONSTRAINT user_items_pkey PRIMARY KEY (user_id, item_id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workouts_pkey' AND conrelid = 'public.workouts'::regclass) THEN ALTER TABLE public.workouts ADD CONSTRAINT workouts_pkey PRIMARY KEY (id); END IF; END $c$;

DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenges_creator_reps_check' AND conrelid = 'public.challenges'::regclass) THEN ALTER TABLE public.challenges ADD CONSTRAINT challenges_creator_reps_check CHECK ((creator_reps > 0)); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenges_exercise_check' AND conrelid = 'public.challenges'::regclass) THEN ALTER TABLE public.challenges ADD CONSTRAINT challenges_exercise_check CHECK ((exercise = ANY (ARRAY['push'::text, 'squat'::text, 'situp'::text]))); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenges_status_check' AND conrelid = 'public.challenges'::regclass) THEN ALTER TABLE public.challenges ADD CONSTRAINT challenges_status_check CHECK ((status = ANY (ARRAY['open'::text, 'completed'::text]))); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'daily_quests_code_check' AND conrelid = 'public.daily_quests'::regclass) THEN ALTER TABLE public.daily_quests ADD CONSTRAINT daily_quests_code_check CHECK ((code = ANY (ARRAY['easy'::text, 'main'::text, 'bonus'::text]))); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'item_catalog_rarity_check' AND conrelid = 'public.item_catalog'::regclass) THEN ALTER TABLE public.item_catalog ADD CONSTRAINT item_catalog_rarity_check CHECK ((rarity = ANY (ARRAY['common'::text, 'rare'::text, 'epic'::text, 'legendary'::text]))); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'item_catalog_slot_check' AND conrelid = 'public.item_catalog'::regclass) THEN ALTER TABLE public.item_catalog ADD CONSTRAINT item_catalog_slot_check CHECK ((slot = ANY (ARRAY['head'::text, 'eyes'::text, 'neck'::text, 'hand'::text, 'aura'::text, 'pet'::text]))); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'streak_days_kind_check' AND conrelid = 'public.streak_days'::regclass) THEN ALTER TABLE public.streak_days ADD CONSTRAINT streak_days_kind_check CHECK ((kind = ANY (ARRAY['active'::text, 'recovery'::text, 'frozen'::text]))); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workouts_exercise_check' AND conrelid = 'public.workouts'::regclass) THEN ALTER TABLE public.workouts ADD CONSTRAINT workouts_exercise_check CHECK ((exercise = ANY (ARRAY['push'::text, 'squat'::text, 'situp'::text]))); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workouts_reps_check' AND conrelid = 'public.workouts'::regclass) THEN ALTER TABLE public.workouts ADD CONSTRAINT workouts_reps_check CHECK ((reps >= 0)); END IF; END $c$;

DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenges_creator_id_fkey' AND conrelid = 'public.challenges'::regclass) THEN ALTER TABLE public.challenges ADD CONSTRAINT challenges_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenges_opponent_id_fkey' AND conrelid = 'public.challenges'::regclass) THEN ALTER TABLE public.challenges ADD CONSTRAINT challenges_opponent_id_fkey FOREIGN KEY (opponent_id) REFERENCES public.profiles(id) ON DELETE SET NULL; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenges_winner_id_fkey' AND conrelid = 'public.challenges'::regclass) THEN ALTER TABLE public.challenges ADD CONSTRAINT challenges_winner_id_fkey FOREIGN KEY (winner_id) REFERENCES public.profiles(id) ON DELETE SET NULL; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenges_workout_id_fkey' AND conrelid = 'public.challenges'::regclass) THEN ALTER TABLE public.challenges ADD CONSTRAINT challenges_workout_id_fkey FOREIGN KEY (workout_id) REFERENCES public.workouts(id) ON DELETE SET NULL; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'daily_active_user_id_fkey' AND conrelid = 'public.daily_active'::regclass) THEN ALTER TABLE public.daily_active ADD CONSTRAINT daily_active_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'daily_quests_user_id_fkey' AND conrelid = 'public.daily_quests'::regclass) THEN ALTER TABLE public.daily_quests ADD CONSTRAINT daily_quests_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'duel_invoices_user_id_fkey' AND conrelid = 'public.duel_invoices'::regclass) THEN ALTER TABLE public.duel_invoices ADD CONSTRAINT duel_invoices_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'duel_sessions_user_id_fkey' AND conrelid = 'public.duel_sessions'::regclass) THEN ALTER TABLE public.duel_sessions ADD CONSTRAINT duel_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'league_members_user_id_fkey' AND conrelid = 'public.league_members'::regclass) THEN ALTER TABLE public.league_members ADD CONSTRAINT league_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'league_results_user_id_fkey' AND conrelid = 'public.league_results'::regclass) THEN ALTER TABLE public.league_results ADD CONSTRAINT league_results_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'match_queue_opponent_id_fkey' AND conrelid = 'public.match_queue'::regclass) THEN ALTER TABLE public.match_queue ADD CONSTRAINT match_queue_opponent_id_fkey FOREIGN KEY (opponent_id) REFERENCES public.profiles(id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'match_queue_user_id_fkey' AND conrelid = 'public.match_queue'::regclass) THEN ALTER TABLE public.match_queue ADD CONSTRAINT match_queue_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'matches_player1_id_fkey' AND conrelid = 'public.matches'::regclass) THEN ALTER TABLE public.matches ADD CONSTRAINT matches_player1_id_fkey FOREIGN KEY (player1_id) REFERENCES public.profiles(id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'matches_player2_id_fkey' AND conrelid = 'public.matches'::regclass) THEN ALTER TABLE public.matches ADD CONSTRAINT matches_player2_id_fkey FOREIGN KEY (player2_id) REFERENCES public.profiles(id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'matches_winner_id_fkey' AND conrelid = 'public.matches'::regclass) THEN ALTER TABLE public.matches ADD CONSTRAINT matches_winner_id_fkey FOREIGN KEY (winner_id) REFERENCES public.profiles(id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'streak_days_user_id_fkey' AND conrelid = 'public.streak_days'::regclass) THEN ALTER TABLE public.streak_days ADD CONSTRAINT streak_days_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_achievements_user_id_fkey' AND conrelid = 'public.user_achievements'::regclass) THEN ALTER TABLE public.user_achievements ADD CONSTRAINT user_achievements_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_items_item_id_fkey' AND conrelid = 'public.user_items'::regclass) THEN ALTER TABLE public.user_items ADD CONSTRAINT user_items_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.item_catalog(id); END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_items_user_id_fkey' AND conrelid = 'public.user_items'::regclass) THEN ALTER TABLE public.user_items ADD CONSTRAINT user_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;
DO $c$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workouts_user_id_fkey' AND conrelid = 'public.workouts'::regclass) THEN ALTER TABLE public.workouts ADD CONSTRAINT workouts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE; END IF; END $c$;

-- Indexes (non-constraint)
CREATE INDEX IF NOT EXISTS challenges_creator_idx ON public.challenges USING btree (creator_id, created_at DESC);
CREATE INDEX IF NOT EXISTS challenges_opponent_idx ON public.challenges USING btree (opponent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS daily_active_day_idx ON public.daily_active USING btree (day);
CREATE INDEX IF NOT EXISTS events_user_idx ON public.events USING btree (user_id, created_at);
CREATE INDEX IF NOT EXISTS league_cohort_idx ON public.league_members USING btree (cohort_id, points DESC);
CREATE INDEX IF NOT EXISTS idx_match_queue_status ON public.match_queue USING btree (status);
CREATE INDEX IF NOT EXISTS idx_match_queue_user_id ON public.match_queue USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_matches_room ON public.matches USING btree (room);
CREATE UNIQUE INDEX IF NOT EXISTS matches_room_uniq ON public.matches USING btree (room) WHERE (room IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_profiles_telegram_id ON public.profiles USING btree (telegram_id);
CREATE INDEX IF NOT EXISTS push_log_user_idx ON public.push_log USING btree (user_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS workouts_created_idx ON public.workouts USING btree (created_at);
CREATE INDEX IF NOT EXISTS workouts_user_day_idx ON public.workouts USING btree (user_id, day);

-- Functions
CREATE OR REPLACE FUNCTION public.pb_apply_duel_player(p_uid uuid, p_ex text, p_delta integer, p_res text, p_reward_ok boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_coins int := 0; v_xp int := 15;
BEGIN
  IF p_reward_ok THEN
    IF p_res = 'win' THEN v_coins := 25; v_xp := 30; ELSIF p_res = 'draw' THEN v_coins := 15; v_xp := 20; ELSE v_coins := 10; v_xp := 15; END IF;
  END IF;
  UPDATE public.profiles p SET
    elo_rating = greatest(100, p.elo_rating + p_delta),
    elo_push = greatest(100, p.elo_rating + p_delta),
    elo_squat = greatest(100, p.elo_rating + p_delta),
    elo_situp = greatest(100, p.elo_rating + p_delta),
    games_played = p.games_played + 1,
    wins = p.wins + CASE WHEN p_res = 'win' THEN 1 ELSE 0 END,
    losses = p.losses + CASE WHEN p_res = 'lose' THEN 1 ELSE 0 END,
    xp = p.xp + v_xp,
    level = public.pb_level_for_xp(p.xp + v_xp),
    coins = p.coins + v_coins,
    duel_coins_day = public.pb_local_today(p_uid),
    duel_coins_count = CASE WHEN p.duel_coins_day = public.pb_local_today(p_uid) THEN p.duel_coins_count + 1 ELSE 1 END
  WHERE p.id = p_uid;

  PERFORM public.pb_mark_duel_streak(p_uid);
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_bootstrap_prep(p_uid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
begin
  perform public.pb_ensure_duel_tickets(p_uid);
  perform public.pb_reconcile_streak(p_uid);
  perform public.pb_ensure_daily_quests(p_uid);
  perform public.pb_sync_quest_progress(p_uid);
  perform public.pb_ensure_league(p_uid);
  perform public.pb_refresh_league_points(p_uid);
end $function$;

CREATE OR REPLACE FUNCTION public.pb_buy_freeze(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_coins int; v_frz int;
begin
  select p.coins, p.streak_freezes into v_coins, v_frz from public.profiles p where p.id = p_user for update;
  if v_frz >= 2 then raise exception 'freeze_full'; end if;
  if v_coins < 150 then raise exception 'not_enough_coins'; end if;
  update public.profiles p set coins = p.coins - 150, streak_freezes = p.streak_freezes + 1 where p.id = p_user;
  return jsonb_build_object('ok', true, 'profile', public.pb_profile_json(p_user));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_buy_item(p_user uuid, p_item text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare it record; v_coins int; v_eq jsonb;
begin
  select p.coins, p.equipped into v_coins, v_eq from public.profiles p where p.id = p_user for update;
  select * into it from public.item_catalog ic where ic.id = p_item;
  if not found then raise exception 'item not found'; end if;
  if it.price <= 0 or it.unlock_ach is not null then raise exception 'not_for_sale'; end if;
  if exists(select 1 from public.user_items ui where ui.user_id = p_user and ui.item_id = p_item) then raise exception 'already_owned'; end if;
  if v_coins < it.price then raise exception 'not_enough_coins'; end if;
  v_eq := jsonb_set(coalesce(v_eq, '{}'::jsonb), array[it.slot], to_jsonb(it.id));
  update public.profiles p set coins = p.coins - it.price, equipped = v_eq where p.id = p_user;
  insert into public.user_items (user_id, item_id) values (p_user, p_item);
  return jsonb_build_object('ok', true, 'profile', public.pb_profile_json(p_user),
    'ownedIds', (select coalesce(jsonb_agg(ui.item_id), '[]'::jsonb) from public.user_items ui where ui.user_id = p_user));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_calibrate(p_user uuid, p_push integer, p_squat integer, p_situp integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_day date := public.pb_local_today(p_user);
begin
  p_push := least(150, greatest(1, coalesce(p_push, 8)));
  p_squat := least(200, greatest(1, coalesce(p_squat, 10)));
  p_situp := least(200, greatest(1, coalesce(p_situp, 10)));
  update public.profiles p set baselines = jsonb_build_object('push', p_push, 'squat', p_squat, 'situp', p_situp), onboarded = true where p.id = p_user;
  perform public.pb_ensure_daily_quests(p_user);
  update public.daily_quests dq set target = case
    when dq.code = 'easy' then public.pb_round_target(0.30 * p_push)
    when dq.code = 'main' then public.pb_round_target(0.65 * p_push)
    else public.pb_round_target(0.50 * case when dq.exercise = 'squat' then p_squat else p_situp end) end
  where dq.user_id = p_user and dq.day = v_day and dq.progress = 0 and dq.claimed = false and not (dq.code = 'main' and dq.kind = 'recovery');
  perform public.pb_sync_quest_progress(p_user);
  return jsonb_build_object('ok', true, 'profile', public.pb_profile_json(p_user),
    'quests', (select jsonb_agg(to_jsonb(qq) - 'user_id' - 'day' order by case qq.code when 'main' then 1 when 'easy' then 2 else 3 end) from public.daily_quests qq where qq.user_id = p_user and qq.day = v_day));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_check_achievements(p_uid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare p record; r record; v_out jsonb := '[]'::jsonb; v_league1 int; v_league3 int; v_chal int;
begin
  select * into p from public.profiles where id = p_uid;
  select count(*) into v_league1 from public.league_results lr where lr.user_id = p_uid and lr.rank = 1;
  select count(*) into v_league3 from public.league_results lr where lr.user_id = p_uid and lr.rank <= 3;
  select count(*) into v_chal from public.challenges c where c.winner_id = p_uid and c.status = 'completed';
  for r in
    select v.code, v.title, v.cond, v.coins from (values
      ('first_workout', 'Первые шаги', p.workouts_count >= 1, 50),
      ('reps_100', 'Сотня', p.total_reps >= 100, 60),
      ('reps_1000', 'Тысяча силой', p.total_reps >= 1000, 260),
      ('reps_5000', 'Огурчик-машина', p.total_reps >= 5000, 300),
      ('streak_7', 'Упорный: 7 дней', p.streak_best >= 7, 120),
      ('streak_14', 'Две недели силы', p.streak_best >= 14, 260),
      ('streak_30', 'Месяц характера', p.streak_best >= 30, 500),
      ('workouts_30', 'Железный характер', p.workouts_count >= 30, 150),
      ('wins_5', 'Соперник', p.wins >= 5, 120),
      ('wins_20', 'Гроза дуэлей', p.wins >= 20, 250),
      ('level_10', 'Десятый уровень', p.level >= 10, 320),
      ('league_win', 'Победитель лиги', v_league1 >= 1, 260),
      ('league_top3', 'Призёр лиги', v_league3 >= 1, 160),
      ('challenger', 'Вызов принят', v_chal >= 1, 80)
    ) as v(code, title, cond, coins)
    where v.cond
  loop
    insert into public.user_achievements (user_id, code) values (p_uid, r.code) on conflict do nothing;
    if found then
      update public.profiles pr set coins = pr.coins + r.coins where pr.id = p_uid;
      v_out := v_out || jsonb_build_object('code', r.code, 'title', r.title, 'coins', r.coins);
    end if;
  end loop;
  return v_out;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_check_pre_checkout(p_payload text, p_amount bigint, p_currency text, p_tg_id bigint)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  select coalesce(p_currency = 'XTR' and p_tg_id is not null and exists (
    select 1 from public.duel_invoices i
    join public.profiles p on p.id = i.user_id
    where i.payload = p_payload and i.stars = p_amount and i.paid_at is null
      and i.created_at > now() - interval '7 days' and p.telegram_id = p_tg_id
  ), false);
$function$;

CREATE OR REPLACE FUNCTION public.pb_claim_quest(p_user uuid, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_day date := public.pb_local_today(p_user); q record; v_unlocked jsonb;
begin
  perform public.pb_sync_quest_progress(p_user);
  select * into q from public.daily_quests dq where dq.user_id = p_user and dq.day = v_day and dq.code = p_code for update;
  if not found then raise exception 'quest not found'; end if;
  if q.claimed then raise exception 'already claimed'; end if;
  if q.progress < q.target then raise exception 'quest not complete'; end if;
  update public.daily_quests dq set claimed = true where dq.user_id = p_user and dq.day = v_day and dq.code = p_code;
  update public.profiles pr set xp = pr.xp + q.xp_reward, coins = pr.coins + q.coin_reward, level = public.pb_level_for_xp(pr.xp + q.xp_reward) where pr.id = p_user;
  perform public.pb_refresh_league_points(p_user);
  v_unlocked := public.pb_check_achievements(p_user);
  return jsonb_build_object(
    'ok', true, 'claimedCode', p_code, 'xpGained', q.xp_reward, 'coinsGained', q.coin_reward,
    'profile', public.pb_profile_json(p_user),
    'quests', coalesce((select jsonb_agg(to_jsonb(qq) - 'user_id' - 'day' order by case qq.code when 'main' then 1 when 'easy' then 2 else 3 end) from public.daily_quests qq where qq.user_id = p_user and qq.day = v_day), '[]'::jsonb),
    'unlocked', v_unlocked
  );
end $function$;

CREATE OR REPLACE FUNCTION public.pb_create_challenge(p_user uuid, p_workout_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare w record; c record; v_code text; v_cnt int; i int := 0;
begin
  select * into w from public.workouts where id = p_workout_id and user_id = p_user;
  if not found then raise exception 'workout not found'; end if;
  if w.reps < 1 or w.reps > 250 then raise exception 'bad workout reps'; end if;
  select count(*) into v_cnt from public.challenges ch where ch.creator_id = p_user and ch.created_at > now() - interval '24 hours';
  if v_cnt >= 12 then raise exception 'challenge_limit'; end if;
  loop
    v_code := 'ch_' || left(encode(gen_random_bytes(6), 'hex'), 10);
    exit when not exists(select 1 from public.challenges ch where ch.code = v_code);
    i := i + 1; exit when i > 20;
  end loop;
  insert into public.challenges (code, creator_id, exercise, creator_reps, workout_id)
  values (v_code, p_user, w.exercise, w.reps, w.id) returning * into c;
  return jsonb_build_object('ok', true, 'challenge', to_jsonb(c));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_credit_duel_payment(p_payload text, p_charge_id text, p_tg_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare inv record; v_left int; v_tg bigint;
begin
  select * into inv from public.duel_invoices where payload = p_payload for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'invoice_not_found'); end if;
  if inv.paid_at is not null then
    return jsonb_build_object('ok', true, 'already', true, 'tickets', inv.tickets,
      'duelTickets', (select coalesce(duel_tickets, 0) from public.profiles where id = inv.user_id));
  end if;
  if p_charge_id is null or length(p_charge_id) < 4 then
    return jsonb_build_object('ok', false, 'error', 'bad_charge');
  end if;
  select telegram_id into v_tg from public.profiles where id = inv.user_id;
  if v_tg is null or p_tg_id is null or v_tg <> p_tg_id then
    return jsonb_build_object('ok', false, 'error', 'wrong_payer');
  end if;
  if exists (select 1 from public.duel_invoices where charge_id = p_charge_id) then
    return jsonb_build_object('ok', false, 'error', 'charge_used');
  end if;
  perform public.pb_ensure_duel_tickets(inv.user_id);
  update public.profiles set duel_tickets = least(999, coalesce(duel_tickets, 0) + inv.tickets)
    where id = inv.user_id returning duel_tickets into v_left;
  update public.duel_invoices set paid_at = now(), charge_id = p_charge_id where payload = inv.payload;
  return jsonb_build_object('ok', true, 'tickets', inv.tickets, 'duelTickets', v_left);
end $function$;

CREATE OR REPLACE FUNCTION public.pb_daily_bot_start(p_user uuid, p_session_id uuid, p_ex text, p_bot_elo integer DEFAULT 1000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  s record; v_t int; v_sid uuid; v_day date := public.pb_local_today(p_user);
  v_tz text; v_cnt int;
BEGIN
  IF p_ex NOT IN ('push', 'squat', 'situp') THEN raise exception 'bad ex'; END IF;

  IF p_session_id IS NOT NULL THEN
    SELECT id, user_id INTO s FROM public.duel_sessions WHERE id = p_session_id;
    IF FOUND THEN
      IF s.user_id <> p_user THEN raise exception 'bad session'; END IF;
      v_t := public.pb_ensure_duel_tickets(p_user);
      RETURN jsonb_build_object('ok', true, 'sessionId', s.id, 'duelTickets', v_t, 'isBot', true, 'dailyFree', true);
    END IF;
  END IF;

  SELECT coalesce((SELECT t.name FROM pg_timezone_names t WHERE t.name = p.timezone LIMIT 1), 'Europe/Moscow')
    INTO v_tz FROM public.profiles p WHERE p.id = p_user;
  v_tz := coalesce(v_tz, 'Europe/Moscow');

  SELECT count(*) INTO v_cnt FROM public.duel_sessions ds
   WHERE ds.user_id = p_user AND ds.free_daily_bot AND (ds.created_at AT TIME ZONE v_tz)::date = v_day;
  IF v_cnt >= 5 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'daily_bot_limit');
  END IF;

  v_t := public.pb_ensure_duel_tickets(p_user);
  v_sid := coalesce(p_session_id, gen_random_uuid());
  INSERT INTO public.duel_sessions (id, user_id, ex, is_bot, bot_elo, free_daily_bot)
  VALUES (v_sid, p_user, p_ex, true, least(2600, greatest(400, coalesce(p_bot_elo, 1000))), true);

  RETURN jsonb_build_object('ok', true, 'sessionId', v_sid, 'duelTickets', v_t, 'isBot', true, 'dailyFree', true);
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_duel_start(p_user uuid, p_session_id uuid, p_ex text, p_is_bot boolean DEFAULT false, p_bot_elo integer DEFAULT 1000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare s record; v_t int; v_left int; v_sid uuid;
begin
  if p_ex not in ('push', 'squat', 'situp') then raise exception 'bad ex'; end if;
  if p_session_id is not null then
    select id, user_id, is_bot into s from public.duel_sessions where id = p_session_id;
    if found then
      if s.user_id <> p_user then raise exception 'bad session'; end if;
      v_t := public.pb_ensure_duel_tickets(p_user);
      return jsonb_build_object('ok', true, 'sessionId', s.id, 'duelTickets', v_t, 'isBot', s.is_bot);
    end if;
  end if;
  v_t := public.pb_ensure_duel_tickets(p_user);
  if coalesce(v_t, 0) < 1 then
    return jsonb_build_object('ok', false, 'error', 'no_duel_tickets', 'duelTickets', 0);
  end if;
  update public.profiles set duel_tickets = duel_tickets - 1 where id = p_user returning duel_tickets into v_left;
  v_sid := coalesce(p_session_id, gen_random_uuid());
  insert into public.duel_sessions (id, user_id, ex, is_bot, bot_elo)
    values (v_sid, p_user, p_ex, coalesce(p_is_bot, false), least(2600, greatest(400, coalesce(p_bot_elo, 1000))));
  return jsonb_build_object('ok', true, 'sessionId', v_sid, 'duelTickets', v_left, 'isBot', coalesce(p_is_bot, false));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_elo_delta(r integer, opp integer, res text, games integer)
 RETURNS integer
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
declare k int := case when games < 10 then 40 else 24 end; ex numeric; sc numeric; d int;
begin
  ex := 1.0 / (1.0 + power(10.0, (coalesce(opp,1000) - r)::numeric / 400.0));
  sc := case res when 'win' then 1.0 when 'draw' then 0.5 else 0.0 end;
  d := round(k * (sc - ex));
  if sc = 1 and d < 1 then d := 1; end if;
  if sc = 0 and d > -1 then d := -1; end if;
  return greatest(-60, least(60, d));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_ensure_daily_quests(p_uid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_day date := public.pb_local_today(p_uid); b jsonb;
  m numeric; s numeric; st numeric; mt int; et int; be text; bt int;
begin
  select p.baselines into b from public.profiles p where p.id = p_uid;
  m := greatest(2, least(150, coalesce((b->>'push')::numeric, 8)));
  s := greatest(2, least(200, coalesce((b->>'squat')::numeric, 10)));
  st := greatest(2, least(200, coalesce((b->>'situp')::numeric, 10)));
  mt := public.pb_round_target(0.65 * m);
  et := public.pb_round_target(0.30 * m);
  be := case when mod(extract(doy from v_day)::int, 2) = 0 then 'squat' else 'situp' end;
  bt := public.pb_round_target(0.50 * case when be = 'squat' then s else st end);
  insert into public.daily_quests (user_id, day, code, kind, exercise, target, xp_reward, coin_reward, league_pts)
  values
    (p_uid, v_day, 'easy', 'normal', 'push', et, 10, 5, 20),
    (p_uid, v_day, 'main', 'normal', 'push', mt, 30, 20, 60),
    (p_uid, v_day, 'bonus', 'normal', be, bt, 15, 15, 25)
  on conflict (user_id, day, code) do nothing;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_ensure_duel_tickets(p_uid uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_today date := public.pb_local_today(p_uid); v_t int; v_day date;
begin
  select duel_tickets, duel_tickets_day into v_t, v_day from public.profiles where id = p_uid for update;
  if not found then return 0; end if;
  if v_day is distinct from v_today then
    v_t := greatest(3, least(coalesce(v_t, 0), 50));
    update public.profiles set duel_tickets = v_t, duel_tickets_day = v_today where id = p_uid;
  end if;
  return coalesce(v_t, 0);
end $function$;

CREATE OR REPLACE FUNCTION public.pb_ensure_league(p_uid uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_w date := date_trunc('week', timezone('utc', now()))::date; v_cohort text; v_tier int; v_bucket int;
begin
  select lm.cohort_id into v_cohort from public.league_members lm where lm.user_id = p_uid and lm.week_start = v_w limit 1;
  if v_cohort is not null then return v_cohort; end if;
  select p.league_tier, least(3, floor(greatest(2, coalesce((p.baselines->>'push')::int, 8)) / 15.0)::int)
    into v_tier, v_bucket from public.profiles p where p.id = p_uid;
  select lm.cohort_id into v_cohort
    from public.league_members lm
    where lm.week_start = v_w and lm.tier = v_tier and lm.bucket = v_bucket
    group by lm.cohort_id having count(*) < 25
    order by random() limit 1;
  if v_cohort is null then
    v_cohort := 'lg_' || to_char(v_w, 'YYYYMMDD') || '_' || v_tier || '_' || v_bucket || '_' || left(gen_random_uuid()::text, 8);
  end if;
  insert into public.league_members (cohort_id, week_start, user_id, tier, bucket, points)
  values (v_cohort, v_w, p_uid, v_tier, v_bucket, 0)
  on conflict (user_id, week_start) do nothing;
  return (select lm.cohort_id from public.league_members lm where lm.user_id = p_uid and lm.week_start = v_w);
end $function$;

CREATE OR REPLACE FUNCTION public.pb_ensure_profile(p_tg_id bigint, p_username text, p_first_name text, p_photo_url text, p_tz text DEFAULT 'Europe/Moscow'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_id uuid; v_base text; v_cand text; v_i int := 0; v_tz text;
begin
  v_tz := case when p_tz in (select name from pg_timezone_names) then p_tz else 'Europe/Moscow' end;
  select p.id into v_id from public.profiles p where p.telegram_id = p_tg_id limit 1;
  if v_id is not null then
    update public.profiles p set
      display_name = coalesce(nullif(trim(p_first_name), ''), p.display_name),
      avatar_url = coalesce(nullif(p_photo_url, ''), p.avatar_url),
      timezone = v_tz,
      updated_at = now()
    where p.id = v_id;
    return v_id;
  end if;
  v_base := lower(regexp_replace(coalesce(nullif(p_username,''), 'ogurchik'), '[^a-zA-Z0-9_]', '', 'g'));
  if length(v_base) < 3 then v_base := 'ogurchik'; end if;
  v_base := left(v_base, 20);
  v_cand := v_base;
  while exists(select 1 from public.profiles p where p.username = v_cand) loop
    v_i := v_i + 1;
    v_cand := v_base || '_' || right(abs(p_tg_id)::text, 4) || case when v_i > 1 then v_i::text else '' end;
    exit when v_i > 50;
  end loop;
  begin
    insert into public.profiles (id, username, display_name, avatar_url, telegram_id, timezone, coins, xp, level, streak_freezes)
    values (gen_random_uuid(), v_cand, coalesce(nullif(trim(p_first_name), ''), v_base), nullif(p_photo_url, ''), p_tg_id, v_tz, 150, 0, 1, 1)
    returning id into v_id;
  exception when unique_violation then
    select p.id into v_id from public.profiles p where p.telegram_id = p_tg_id limit 1;
    if v_id is null then
      v_cand := v_base || '_' || encode(gen_random_bytes(3), 'hex');
      insert into public.profiles (id, username, display_name, avatar_url, telegram_id, timezone, coins, xp, level, streak_freezes)
      values (gen_random_uuid(), v_cand, coalesce(nullif(trim(p_first_name), ''), v_base), nullif(p_photo_url, ''), p_tg_id, v_tz, 150, 0, 1, 1)
      returning id into v_id;
    end if;
  end;
  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_equip_item(p_user uuid, p_slot text, p_item text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_eq jsonb;
begin
  if p_slot not in ('head','eyes','neck','hand','aura','pet') then raise exception 'bad slot'; end if;
  select p.equipped into v_eq from public.profiles p where p.id = p_user for update;
  if p_item is null or p_item = '' then
    v_eq := jsonb_set(coalesce(v_eq, '{}'::jsonb), array[p_slot], 'null'::jsonb);
  else
    if not exists(select 1 from public.user_items ui join public.item_catalog ic on ic.id = ui.item_id where ui.user_id = p_user and ui.item_id = p_item and ic.slot = p_slot) then
      raise exception 'not_owned';
    end if;
    v_eq := jsonb_set(coalesce(v_eq, '{}'::jsonb), array[p_slot], to_jsonb(p_item));
  end if;
  update public.profiles p set equipped = v_eq where p.id = p_user;
  return jsonb_build_object('ok', true, 'profile', public.pb_profile_json(p_user));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_finish_bot_duel(p_user uuid, p_session_id uuid, p_ex text, p_my_score integer, p_opp_score integer, p_duration_sec numeric, p_surrender boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  s record; m record; v_my int; v_opp int; v_res text; r1 int; g1 int; d1 int;
  v_rw boolean; v_new_elo int; v_ti jsonb; v_age numeric;
begin
  if p_ex not in ('push', 'squat', 'situp') then raise exception 'bad ex'; end if;
  select * into s from public.duel_sessions where id = p_session_id and user_id = p_user for update;
  if not found or not s.is_bot then raise exception 'bad session'; end if;

  if s.settled_at is not null then
    select * into m from public.matches where room = 'bot_' || p_session_id::text limit 1;
    v_my := coalesce(m.score1, 0); v_opp := coalesce(m.score2, 0);
    v_res := case when v_my > v_opp then 'win' when v_my < v_opp then 'lose' else 'draw' end;
    select elo_rating into v_new_elo from public.profiles where id = p_user;
    return jsonb_build_object(
      'ok', true, 'applied', true, 'myScore', v_my, 'oppScore', v_opp, 'myResult', v_res,
      'delta', 0, 'newElo', v_new_elo, 'ticketsDelta', s.ticket_delta,
      'duelTickets', (select coalesce(duel_tickets, 0) from public.profiles where id = p_user),
      'alreadySettled', true
    );
  end if;

  v_age := extract(epoch from (now() - s.created_at));
  v_my := greatest(0, least(150, coalesce(p_my_score, 0)));
  v_opp := greatest(0, least(120, coalesce(p_opp_score, 0)));
  if coalesce(p_surrender, false) then
    if v_age < 0 then raise exception 'bad duration'; end if;
  else
    if v_age < 40 or p_duration_sec < 40 or p_duration_sec > 300 then raise exception 'bad duration'; end if;
    if v_my > greatest(10, p_duration_sec * 2.5) then raise exception 'bad result'; end if;
  end if;

  v_res := case when v_my > v_opp then 'win' when v_my < v_opp then 'lose' else 'draw' end;
  select elo_rating, games_played into r1, g1 from public.profiles where id = p_user;
  d1 := public.pb_elo_delta(r1, s.bot_elo, v_res, g1);

  select (p.duel_coins_day is distinct from public.pb_local_today(p.id) or p.duel_coins_count < 10) into v_rw
    from public.profiles p where p.id = p_user;
  perform public.pb_apply_duel_player(p_user, p_ex, d1, v_res, coalesce(v_rw, false));
  v_ti := public.pb_settle_duel_session(p_session_id, p_user, v_res, false);

  insert into public.matches (room, player1_id, player2_id, status, ex, score1, score2, p1_s1, p1_s2, winner_id, started_at, finished_at, elo_applied, is_bot)
    values ('bot_' || p_session_id::text, p_user, null, 'finished', p_ex, v_my, v_opp, v_my, v_opp,
      case when v_my > v_opp then p_user else null end, s.created_at, now(), true, true);

  select elo_rating into v_new_elo from public.profiles where id = p_user;
  return jsonb_build_object(
    'ok', true, 'applied', true, 'myScore', v_my, 'oppScore', v_opp, 'myResult', v_res,
    'delta', d1, 'newElo', v_new_elo,
    'duelTickets', (v_ti->>'duelTickets')::int, 'ticketsDelta', (v_ti->>'ticketsDelta')::int,
    'profile', public.pb_profile_json(p_user)
  );
end $function$;

CREATE OR REPLACE FUNCTION public.pb_level_for_xp(p_xp bigint)
 RETURNS integer
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_lvl integer := 1; v_rem bigint := greatest(0, coalesce(p_xp,0)); v_need integer := 100;
begin
  while v_rem >= v_need and v_lvl < 100 loop
    v_rem := v_rem - v_need; v_lvl := v_lvl + 1; v_need := 100 + (v_lvl - 1) * 35;
  end loop;
  return v_lvl;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_local_today(p_uid uuid)
 RETURNS date
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_tz text; begin
  select case when p.timezone in (select name from pg_timezone_names) then p.timezone else 'Europe/Moscow' end into v_tz
  from public.profiles p where p.id = p_uid;
  return (timezone(coalesce(v_tz,'Europe/Moscow'), now()))::date;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_mark_duel_streak(p_uid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_day date := public.pb_local_today(p_uid);
BEGIN
  INSERT INTO public.streak_days (user_id, day, kind)
  VALUES (p_uid, v_day, 'active')
  ON CONFLICT (user_id, day) DO NOTHING;

  PERFORM public.pb_recompute_streak(p_uid);
  PERFORM public.pb_check_achievements(p_uid);
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_profile_json(p_uid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_build_object(
    'id', p.id, 'username', p.username, 'displayName', coalesce(p.display_name, p.username),
    'avatarUrl', p.avatar_url, 'telegramId', p.telegram_id,
    'xp', p.xp, 'level', p.level, 'coins', p.coins,
    'totalReps', p.total_reps, 'pushBest', p.push_best, 'squatBest', p.squat_best, 'situpBest', p.situp_best,
    'workoutsCount', p.workouts_count, 'elo', p.elo_rating, 'eloPush', p.elo_push, 'eloSquat', p.elo_squat, 'eloSitup', p.elo_situp,
    'gamesPlayed', p.games_played, 'wins', p.wins, 'losses', p.losses,
    'baselines', p.baselines, 'onboarded', p.onboarded,
    'streakCurrent', p.streak_current, 'streakBest', p.streak_best, 'streakFreezes', p.streak_freezes,
    'streakToday', EXISTS (
      SELECT 1 FROM public.streak_days sd
      WHERE sd.user_id = p.id AND sd.day = public.pb_local_today(p.id)
    ),
    'weekDuels', (
      SELECT count(*)::int FROM public.matches m
      WHERE m.status = 'finished' AND m.finished_at IS NOT NULL
        AND (m.player1_id = p.id OR m.player2_id = p.id)
        AND (m.finished_at AT TIME ZONE coalesce((SELECT t.name FROM pg_timezone_names t WHERE t.name = p.timezone LIMIT 1), 'Europe/Moscow'))::date
            >= (date_trunc('week', public.pb_local_today(p.id)::timestamp))::date
    ),
    'equipped', p.equipped, 'timezone', p.timezone,
    'pushEnabled', p.push_enabled, 'pushHour', p.push_hour, 'botStarted', p.bot_started,
    'leagueTier', p.league_tier, 'weekChestClaimed', p.week_chest_claimed,
    'duelTickets', coalesce(p.duel_tickets, 3)
  ) FROM public.profiles p WHERE p.id = p_uid;
$function$;

CREATE OR REPLACE FUNCTION public.pb_recompute_streak(p_uid uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_today date := public.pb_local_today(p_uid); v_cur date; v_c int := 0;
begin
  v_cur := case when exists(select 1 from public.streak_days sd where sd.user_id = p_uid and sd.day = v_today) then v_today else v_today - 1 end;
  while exists(select 1 from public.streak_days sd where sd.user_id = p_uid and sd.day = v_cur) loop
    v_c := v_c + 1; v_cur := v_cur - 1;
    exit when v_c > 4000;
  end loop;
  update public.profiles p set
    streak_current = v_c,
    streak_best = greatest(p.streak_best, v_c),
    last_streak_day = case when v_c > 0 then v_cur + 1 else p.last_streak_day end
  where p.id = p_uid;
  return v_c;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_reconcile_streak(p_uid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_today date := public.pb_local_today(p_uid); v_last date; v_d date; v_frz int;
begin
  select max(sd.day) into v_last from public.streak_days sd where sd.user_id = p_uid and sd.day < v_today;
  select p.streak_freezes into v_frz from public.profiles p where p.id = p_uid for update;
  if v_last is not null and v_last < v_today - 1 then
    v_d := v_last + 1;
    while v_d <= v_today - 1 loop
      if coalesce(v_frz, 0) > 0 then
        insert into public.streak_days (user_id, day, kind) values (p_uid, v_d, 'frozen') on conflict (user_id, day) do nothing;
        if found then
          update public.profiles p set streak_freezes = p.streak_freezes - 1 where p.id = p_uid and p.streak_freezes > 0;
          v_frz := v_frz - 1;
        end if;
      end if;
      v_d := v_d + 1;
    end loop;
  end if;
  perform public.pb_recompute_streak(p_uid);
end $function$;

CREATE OR REPLACE FUNCTION public.pb_record_workout(p_user uuid, p_ex text, p_reps integer, p_dur numeric, p_source text, p_context text, p_best_set integer, p_challenge_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_day date; v_prior int := 0; v_eff int; v_xp int; v_best int; wid uuid; v_created_at timestamptz;
  b jsonb; v_cur_b int; v_new_b int; v_old_streak int; v_new_streak int; v_unlocked jsonb;
  ch record; v_ch_event jsonb := null; v_old_opp int; v_new_status text; v_new_result text; v_winner uuid;
  v_ch_old_completed boolean; v_bonus_xp int := 0; v_bonus_coins int := 0;
  v_ws date; v_week_days int := 0; v_week_chest_claimed_bool boolean := false;
begin
  if p_ex not in ('push','squat','situp') then raise exception 'bad exercise'; end if;
  if p_reps is null or p_reps < 1 or p_reps > 250 then raise exception 'bad reps'; end if;
  if coalesce(p_dur, 0) < p_reps * 0.30 or p_dur > 7200 then raise exception 'bad duration'; end if;
  v_day := public.pb_local_today(p_user);
  perform public.pb_ensure_daily_quests(p_user);
  select coalesce(sum(w.reps),0)::int into v_prior from public.workouts w where w.user_id = p_user and w.day = v_day;
  v_eff := greatest(0, least(p_reps, 400 - v_prior));
  v_xp := 5 + floor(v_eff / 5.0)::int;
  v_best := greatest(1, least(coalesce(p_best_set, p_reps), p_reps));
  select p.streak_current into v_old_streak from public.profiles p where p.id = p_user;

  insert into public.workouts (user_id, day, exercise, reps, duration_sec, source, context, best_set, xp_gained)
  values (p_user, v_day, p_ex, p_reps, p_dur, coalesce(p_source,'camera'), coalesce(p_context,'free'), v_best, v_xp)
  returning id, created_at into wid, v_created_at;

  select p.baselines into b from public.profiles p where p.id = p_user;
  v_cur_b := greatest(2, coalesce((b->>p_ex)::int, 10));
  v_new_b := v_cur_b;
  if v_best > v_cur_b then v_new_b := least(200, greatest(v_cur_b + 1, round(v_cur_b * 0.8 + v_best * 0.2)::int)); end if;

  update public.profiles p set
    total_reps = p.total_reps + p_reps,
    workouts_count = p.workouts_count + 1,
    push_best = case when p_ex = 'push' then greatest(p.push_best, v_best) else p.push_best end,
    squat_best = case when p_ex = 'squat' then greatest(p.squat_best, v_best) else p.squat_best end,
    situp_best = case when p_ex = 'situp' then greatest(p.situp_best, v_best) else p.situp_best end,
    xp = p.xp + v_xp,
    level = public.pb_level_for_xp(p.xp + v_xp),
    baselines = jsonb_set(p.baselines, array[p_ex], to_jsonb(v_new_b)),
    timezone = p.timezone
  where p.id = p_user;

  perform public.pb_sync_quest_progress(p_user);
  select p.streak_current into v_new_streak from public.profiles p where p.id = p_user;

  -- Async challenge progress (only verified opponent via server action)
  if p_challenge_code is not null and p_challenge_code <> '' then
    select * into ch from public.challenges c where c.code = p_challenge_code and c.expires_at > now() for update;
    if found and ch.creator_id <> p_user then
      v_old_opp := ch.best_opp_reps;
      v_ch_old_completed := (ch.status = 'completed');
      if ch.opponent_id is null or ch.opponent_id = p_user then
        if ch.best_opp_reps < p_reps then
          v_new_result := case when p_reps > ch.creator_reps then 'opponent_win' when p_reps = ch.creator_reps and not v_ch_old_completed then 'draw' else 'attempt' end;
          if v_new_result in ('opponent_win','draw') then
            update public.challenges c set
              opponent_id = p_user, best_opp_reps = p_reps, status = 'completed',
              result = v_new_result, winner_id = case when v_new_result = 'opponent_win' then p_user else null end
            where c.id = ch.id;
            v_winner := case when v_new_result = 'opponent_win' then p_user else null end;
            if not ch.reward_paid then
              update public.profiles pr set coins = pr.coins + 60, xp = pr.xp + 50, level = public.pb_level_for_xp(pr.xp + 50) where pr.id = p_user;
              update public.challenges c set reward_paid = true where c.id = ch.id;
            end if;
            if not exists(select 1 from public.app_secrets s where s.key = 'noop') then null; end if;
            v_ch_event := jsonb_build_object('type', v_new_result, 'creatorId', ch.creator_id, 'oppReps', p_reps, 'creatorReps', ch.creator_reps, 'exercise', ch.exercise, 'code', ch.code);
          else
            update public.challenges c set opponent_id = p_user, best_opp_reps = greatest(c.best_opp_reps, p_reps) where c.id = ch.id;
            v_ch_event := jsonb_build_object('type', 'attempt', 'creatorId', ch.creator_id, 'oppReps', p_reps, 'creatorReps', ch.creator_reps, 'exercise', ch.exercise, 'code', ch.code, 'notify', (ch.opponent_id is null));
          end if;
        end if;
      end if;
    end if;
  end if;

  perform public.pb_refresh_league_points(p_user);
  v_unlocked := public.pb_check_achievements(p_user);

  v_ws := v_day - (extract(isodow from v_day)::int - 1);
  select count(distinct w.day)::int into v_week_days from public.workouts w where w.user_id = p_user and w.day between v_ws and v_ws + 6;
  select coalesce(p.week_chest_claimed = to_char(v_ws, 'IYYY-"W"IW'), false) into v_week_chest_claimed_bool from public.profiles p where p.id = p_user;

  return jsonb_build_object(
    'ok', true, 'workoutId', wid, 'xpGained', v_xp, 'coinsGained', 0,
    'profile', public.pb_profile_json(p_user),
    'quests', coalesce((select jsonb_agg(to_jsonb(q) - 'user_id' - 'day' order by case q.code when 'main' then 1 when 'easy' then 2 else 3 end) from public.daily_quests q where q.user_id = p_user and q.day = v_day), '[]'::jsonb),
    'unlocked', v_unlocked,
    'streakDelta', v_new_streak - v_old_streak,
    'streakToday', exists(select 1 from public.streak_days sd where sd.user_id = p_user and sd.day = v_day),
    'challengeEvent', v_ch_event,
    'weekActiveDays', v_week_days,
    'weekChestClaimed', v_week_chest_claimed_bool,
    'weekChestReady', (v_week_days >= 4 and not v_week_chest_claimed_bool),
    'workout', jsonb_build_object('id', wid, 'exercise', p_ex, 'reps', p_reps, 'best_set', v_best, 'duration_sec', p_dur, 'created_at', v_created_at)
  );
end $function$;

CREATE OR REPLACE FUNCTION public.pb_refresh_league_points(p_uid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_w date := date_trunc('week', timezone('utc', now()))::date; v_today date := public.pb_local_today(p_uid);
  d date; q record; pts int := 0;
begin
  perform public.pb_ensure_league(p_uid);
  for d in select gs::date as day from generate_series(v_w, least(v_w + 6, v_today), interval '1 day') gs loop
    if exists(select 1 from public.workouts w where w.user_id = p_uid and w.day = d) then
      pts := pts + 20;
    end if;
    for q in select * from public.daily_quests dq where dq.user_id = p_uid and dq.day = d loop
      if q.progress >= q.target then pts := pts + q.league_pts; end if;
      if q.code = 'main' and q.target > 0 then
        pts := pts + least(20, floor(20.0 * q.progress / q.target)::int);
      end if;
    end loop;
  end loop;
  update public.league_members lm set points = pts, updated_at = now()
  where lm.user_id = p_uid and lm.week_start = v_w;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_refund_duel_ticket(p_session_id uuid, p_uid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_ti jsonb;
begin
  v_ti := public.pb_settle_duel_session(p_session_id, p_uid, 'refund', true);
  if v_ti = '{}'::jsonb then
    return jsonb_build_object('ok', true, 'duelTickets', (select coalesce(duel_tickets, 0) from public.profiles where id = p_uid), 'ticketsDelta', 0);
  end if;
  return jsonb_build_object('ok', true) || v_ti;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_report_duel(p_user uuid, p_room text, p_ex text, p_my_score integer, p_opp_score integer, p_opp_pid uuid, p_submit boolean DEFAULT true, p_session_id uuid DEFAULT NULL::uuid, p_settle_timeout boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  m record; v_slot int; s1 int; s2 int; res1 text; res2 text; d1 int := 0; d2 int := 0;
  r1 int; r2 int; g1 int; g2 int; v_capped boolean := false; v_opp uuid; v_same_opp_matches int := 0;
  v_my_score int; v_opp_score int; v_my_res text; v_delta int; v_prof jsonb; v_new_elo int;
  v_rw1 boolean; v_rw2 boolean; v_disputed boolean := false;
  v_out jsonb; v_ti jsonb := null;
begin
  p_room := left(regexp_replace(lower(coalesce(p_room,'')), '[^a-z0-9_-]', '', 'g'), 40);
  if length(p_room) < 3 then raise exception 'bad room'; end if;
  if p_ex not in ('push','squat','situp') then raise exception 'bad ex'; end if;

  select * into m from public.matches mm where mm.room = p_room for update;
  if not found then
    if not p_submit then return jsonb_build_object('ok', true, 'applied', false, 'waiting', false) || coalesce(case when p_session_id is not null and p_settle_timeout then public.pb_settle_duel_session(p_session_id, p_user, 'refund', true) else '{}'::jsonb end, '{}'::jsonb); end if;
    insert into public.matches (room, player1_id, player2_id, status, ex, started_at)
    values (p_room, p_user, case when p_opp_pid is distinct from p_user then p_opp_pid else null end, 'active', p_ex, now())
    returning * into m;
  end if;

  if m.player1_id = p_user then v_slot := 1;
  elsif m.player2_id = p_user then v_slot := 2;
  elsif m.player2_id is null and (p_opp_pid is null or p_opp_pid = m.player1_id) then
    update public.matches mm set player2_id = p_user where mm.id = m.id;
    v_slot := 2;
  else
    raise exception 'not_a_participant';
  end if;

  if m.elo_applied or m.status = 'disputed' then
    v_disputed := (m.status = 'disputed');
  else
    if p_submit then
      if v_slot = 1 then
        update public.matches mm set p1_s1 = greatest(0, least(300, coalesce(p_my_score,0))), p1_s2 = greatest(0, least(300, coalesce(p_opp_score,0))) where mm.id = m.id;
      else
        update public.matches mm set p2_s1 = greatest(0, least(300, coalesce(p_opp_score,0))), p2_s2 = greatest(0, least(300, coalesce(p_my_score,0))) where mm.id = m.id;
      end if;
    end if;
    select * into m from public.matches mm where mm.id = m.id;

    if m.p1_s1 is not null and m.p1_s2 is not null and m.p2_s1 is not null and m.p2_s2 is not null then
      if abs(m.p1_s1 - m.p2_s1) > 2 or abs(m.p1_s2 - m.p2_s2) > 2 then
        v_disputed := true;
        update public.matches mm set status = 'disputed' where mm.id = m.id;
      else
        s1 := round((m.p1_s1 + m.p2_s1) / 2.0)::int;
        s2 := round((m.p2_s2 + m.p1_s2) / 2.0)::int;
        res1 := case when s1 > s2 then 'win' when s1 < s2 then 'lose' else 'draw' end;
        res2 := case when s1 > s2 then 'lose' when s1 < s2 then 'win' else 'draw' end;

        select p.elo_rating, p.games_played into r1, g1 from public.profiles p where p.id = m.player1_id;
        select p.elo_rating, p.games_played into r2, g2 from public.profiles p where p.id = m.player2_id;

        v_opp := case when v_slot = 1 then m.player2_id else m.player1_id end;
        select count(*) into v_same_opp_matches from public.matches mm
          where mm.elo_applied and mm.finished_at > now() - interval '24 hours'
            and ((mm.player1_id = p_user and mm.player2_id = v_opp) or (mm.player1_id = v_opp and mm.player2_id = p_user));
        v_capped := v_same_opp_matches >= 5;
        if not v_capped then
          d1 := public.pb_elo_delta(r1, r2, res1, g1);
          d2 := public.pb_elo_delta(r2, r1, res2, g2);
        end if;

        select (p.duel_coins_day is distinct from public.pb_local_today(p.id) or p.duel_coins_count < 10) into v_rw1 from public.profiles p where p.id = m.player1_id;
        select (p.duel_coins_day is distinct from public.pb_local_today(p.id) or p.duel_coins_count < 10) into v_rw2 from public.profiles p where p.id = m.player2_id;
        perform public.pb_apply_duel_player(m.player1_id, p_ex, d1, res1, coalesce(v_rw1, false));
        perform public.pb_apply_duel_player(m.player2_id, p_ex, d2, res2, coalesce(v_rw2, false));

        update public.matches mm set
          score1 = s1, score2 = s2,
          winner_id = case when s1 > s2 then m.player1_id when s2 > s1 then m.player2_id else null end,
          status = 'finished', finished_at = now(), elo_applied = true
        where mm.id = m.id;
      end if;
    end if;
  end if;

  select * into m from public.matches mm where mm.id = m.id;
  if m.elo_applied then
    v_my_score := case when v_slot = 1 then m.score1 else m.score2 end;
    v_opp_score := case when v_slot = 1 then m.score2 else m.score1 end;
    v_my_res := case when v_my_score > v_opp_score then 'win' when v_my_score < v_opp_score then 'lose' else 'draw' end;
    v_delta := case when v_slot = 1 then d1 else d2 end;
  else
    v_my_score := case when v_slot = 1 then m.p1_s1 else m.p2_s2 end;
    v_opp_score := case when v_slot = 1 then m.p1_s2 else m.p2_s1 end;
    v_my_res := null; v_delta := 0;
  end if;
  if p_submit then
    v_prof := public.pb_profile_json(p_user);
  end if;
  if v_prof is not null then
    v_new_elo := (v_prof->>'elo')::int;
  else
    select p.elo_rating into v_new_elo from public.profiles p where p.id = p_user;
  end if;

  v_out := jsonb_build_object(
    'ok', true, 'applied', m.elo_applied, 'waiting', (not m.elo_applied and not v_disputed and m.status <> 'disputed'),
    'disputed', (v_disputed or m.status = 'disputed'),
    'myScore', coalesce(v_my_score, 0), 'oppScore', coalesce(v_opp_score, 0),
    'myResult', v_my_res, 'delta', v_delta,
    'newElo', v_new_elo, 'capped', v_capped, 'profile', v_prof
  );
  if p_session_id is not null then
    if m.elo_applied and v_my_res is not null then
      v_ti := public.pb_settle_duel_session(p_session_id, p_user, v_my_res, false);
    elsif not m.elo_applied and p_settle_timeout then
      v_ti := public.pb_settle_duel_session(p_session_id, p_user, 'refund', true);
    end if;
    if v_ti is not null and v_ti <> '{}'::jsonb then v_out := v_out || v_ti; end if;
  end if;
  return v_out;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_round_target(v numeric)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  select case when v <= 12 then greatest(2, round(v)::int) else greatest(5, (round(v/5.0)*5)::int) end;
$function$;

CREATE OR REPLACE FUNCTION public.pb_save_settings(p_user uuid, p_tz text, p_push_enabled boolean, p_push_hour integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
begin
  update public.profiles p set
    timezone = case when p_tz in (select name from pg_timezone_names) then p_tz else p.timezone end,
    push_enabled = coalesce(p_push_enabled, p.push_enabled),
    push_hour = case when p_push_hour between 8 and 21 then p_push_hour else p.push_hour end,
    updated_at = now()
  where p.id = p_user;
  return jsonb_build_object('ok', true, 'profile', public.pb_profile_json(p_user));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_settle_duel_session(p_session_id uuid, p_uid uuid, p_res text, p_is_refund boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE s record; v_delta int := 0; v_left int := 0;
BEGIN
  IF p_session_id IS NULL THEN return '{}'::jsonb; END IF;
  SELECT * INTO s FROM public.duel_sessions WHERE id = p_session_id AND user_id = p_uid FOR UPDATE;
  IF NOT FOUND THEN return '{}'::jsonb; END IF;
  SELECT coalesce(duel_tickets, 0) INTO v_left FROM public.profiles WHERE id = p_uid;
  IF s.settled_at IS NOT NULL THEN
    RETURN jsonb_build_object('duelTickets', v_left, 'ticketsDelta', s.ticket_delta, 'alreadySettled', true);
  END IF;
  IF s.free_daily_bot THEN
    UPDATE public.duel_sessions SET settled_at = now(), result = p_res, ticket_delta = 0 WHERE id = s.id;
    RETURN jsonb_build_object('duelTickets', v_left, 'ticketsDelta', 0);
  END IF;
  IF p_is_refund AND (s.is_bot OR p_res <> 'refund') THEN
    RETURN '{}'::jsonb;
  END IF;
  IF p_res = 'win' THEN v_delta := 2;
  ELSIF p_res = 'draw' OR p_res = 'refund' THEN v_delta := 1;
  ELSE v_delta := 0; END IF;
  UPDATE public.profiles SET duel_tickets = least(999, coalesce(duel_tickets, 0) + v_delta)
    WHERE id = p_uid RETURNING duel_tickets INTO v_left;
  UPDATE public.duel_sessions SET settled_at = now(), result = p_res, ticket_delta = v_delta WHERE id = s.id;
  RETURN jsonb_build_object('duelTickets', v_left, 'ticketsDelta', v_delta);
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_settle_leagues()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare c record; m record; v_size int; v_ws date; rnk int; new_tier int; coins_aw int; n_settled int := 0;
begin
  for c in
    select lm.cohort_id from public.league_members lm
    group by lm.cohort_id
    having max(lm.week_start) < date_trunc('week', timezone('utc', now()))::date
    loop
    insert into public.league_settlements (cohort_id) values (c.cohort_id) on conflict do nothing;
    if not found then continue; end if;
    select count(*)::int, max(lm.week_start) into v_size, v_ws from public.league_members lm where lm.cohort_id = c.cohort_id;
    rnk := 0;
    for m in select lm.user_id, lm.tier, lm.points from public.league_members lm where lm.cohort_id = c.cohort_id order by lm.points desc, lm.updated_at asc loop
      rnk := rnk + 1;
      new_tier := m.tier;
      if m.points > 0 then
        if rnk <= 7 then new_tier := least(4, m.tier + 1);
        elsif v_size >= 10 and rnk > v_size - 4 then new_tier := greatest(0, m.tier - 1);
        end if;
      end if;
      coins_aw := case when m.points <= 0 then 0 when rnk = 1 then 150 when rnk <= 3 then 100 when new_tier > m.tier then 80 else 30 end;
      update public.profiles p set league_tier = new_tier, coins = p.coins + coins_aw where p.id = m.user_id;
      insert into public.league_results (user_id, week_start, cohort_id, rank, cohort_size, tier_before, tier_after, coins_awarded)
      values (m.user_id, v_ws, c.cohort_id, rnk, v_size, m.tier, new_tier, coins_aw)
      on conflict (user_id, week_start) do nothing;
      perform public.pb_check_achievements(m.user_id);
    end loop;
    n_settled := n_settled + 1;
  end loop;
  return n_settled;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_sync_quest_progress(p_uid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_day date := public.pb_local_today(p_uid); q record; v_main record;
BEGIN
  PERFORM public.pb_ensure_daily_quests(p_uid);
  FOR q IN SELECT * FROM public.daily_quests dq WHERE dq.user_id = p_uid AND dq.day = v_day LOOP
    UPDATE public.daily_quests dq SET progress = COALESCE((
      SELECT sum(w.reps) FROM public.workouts w
      WHERE w.user_id = p_uid AND w.day = v_day AND (q.exercise = 'any' OR w.exercise = q.exercise)
    ), 0)::int
    WHERE dq.user_id = q.user_id AND dq.day = q.day AND dq.code = q.code;
  END LOOP;
  SELECT * INTO v_main FROM public.daily_quests dq WHERE dq.user_id = p_uid AND dq.day = v_day AND dq.code = 'main';
  IF v_main.progress >= v_main.target AND v_main.kind = 'recovery' THEN
    INSERT INTO public.streak_days (user_id, day, kind)
    VALUES (p_uid, v_day, 'recovery')
    ON CONFLICT (user_id, day) DO UPDATE SET kind = CASE WHEN public.streak_days.kind = 'active' THEN 'active' ELSE excluded.kind END;
  END IF;
  PERFORM public.pb_recompute_streak(p_uid);
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_touch_active(p_uid uuid, p_day date, p_source text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into public.daily_active (user_id, day, source)
  values (p_uid, coalesce(p_day, current_date), nullif(left(p_source, 40), ''))
  on conflict (user_id, day) do nothing;

  if p_source is not null and p_source ~ '^[a-zA-Z0-9_-]{1,40}$' then
    update public.profiles
      set acq_source = left(p_source, 40)
      where id = p_uid and acq_source is null;
  end if;
end
$function$;

CREATE OR REPLACE FUNCTION public.pb_use_recovery(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_day date := public.pb_local_today(p_user); v_ws date; v_used int; q record; v_day_num int;
begin
  v_day_num := extract(isodow from v_day)::int;
  v_ws := v_day - (v_day_num - 1);
  select count(*) into v_used from public.streak_days sd where sd.user_id = p_user and sd.kind = 'recovery' and sd.day between v_ws and v_ws + 6;
  if v_used >= 2 then raise exception 'recovery_limit'; end if;
  select * into q from public.daily_quests dq where dq.user_id = p_user and dq.day = v_day and dq.code = 'main' for update;
  if q.progress >= q.target then raise exception 'already_done'; end if;
  if q.kind = 'recovery' then raise exception 'already_recovery'; end if;
  update public.daily_quests dq set kind = 'recovery', target = greatest(2, ceil(q.target * 0.45)::int), xp_reward = 25, coin_reward = 15, league_pts = 50
  where dq.user_id = p_user and dq.day = v_day and dq.code = 'main';
  perform public.pb_sync_quest_progress(p_user);
  perform public.pb_refresh_league_points(p_user);
  return jsonb_build_object('ok', true, 'profile', public.pb_profile_json(p_user),
    'quests', (select jsonb_agg(to_jsonb(qq) - 'user_id' - 'day' order by case qq.code when 'main' then 1 when 'easy' then 2 else 3 end) from public.daily_quests qq where qq.user_id = p_user and qq.day = v_day));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_weekly_chest(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_day date := public.pb_local_today(p_user); v_ws date; v_wk text; v_days int;
begin
  v_ws := v_day - (extract(isodow from v_day)::int - 1);
  v_wk := to_char(v_ws, 'IYYY-"W"IW');
  select count(distinct w.day)::int into v_days from public.workouts w where w.user_id = p_user and w.day between v_ws and v_ws + 6;
  if v_days < 4 then raise exception 'chest_not_ready'; end if;
  perform 1 from public.profiles p where p.id = p_user and p.week_chest_claimed = v_wk;
  if found then raise exception 'chest_already_claimed'; end if;
  update public.profiles p set week_chest_claimed = v_wk, coins = p.coins + 150 where p.id = p_user;
  return jsonb_build_object('ok', true, 'profile', public.pb_profile_json(p_user),
    'chest', jsonb_build_object('coins', 150));
end $function$;

CREATE OR REPLACE FUNCTION public.update_profiles_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  new.updated_at = timezone('utc'::text, now());
  return new;
end;
$function$;

-- Triggers
DO $t$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'on_profiles_updated_at' AND tgrelid = 'public.profiles'::regclass) THEN CREATE TRIGGER on_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.update_profiles_updated_at(); END IF; END $t$;

-- Row level security and policies
ALTER TABLE public.app_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_active ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_quests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.duel_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.duel_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.league_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.league_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.league_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.streak_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_achievements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workouts ENABLE ROW LEVEL SECURITY;

DO $p$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'match_queue' AND policyname = 'Anyone can view queue') THEN CREATE POLICY "Anyone can view queue" ON public.match_queue AS PERMISSIVE FOR SELECT TO PUBLIC USING (true); END IF; END $p$;
DO $p$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'matches' AND policyname = 'Anyone can view matches') THEN CREATE POLICY "Anyone can view matches" ON public.matches AS PERMISSIVE FOR SELECT TO PUBLIC USING (true); END IF; END $p$;
DO $p$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'Profiles are viewable by everyone') THEN CREATE POLICY "Profiles are viewable by everyone" ON public.profiles AS PERMISSIVE FOR SELECT TO PUBLIC USING (true); END IF; END $p$;

-- Grants and function ACLs (role grants are guarded so plain Postgres/PGlite without Supabase roles works)
DO $$
DECLARE
  r record;
  role_name text;
BEGIN
  FOR r IN
    SELECT p.proname, p.proargtypes
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname <> 'update_profiles_updated_at'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC', r.proname, oidvectortypes(r.proargtypes));
  END LOOP;

  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT USAGE ON SCHEMA public, extensions TO %I', role_name);
      EXECUTE format('GRANT USAGE ON SEQUENCE public.events_id_seq, public.push_log_id_seq TO %I', role_name);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
      EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', r.tablename);
    END LOOP;
    FOR r IN
      SELECT p.proname, p.proargtypes
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
    LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role', r.proname, oidvectortypes(r.proargtypes));
    END LOOP;
  END IF;

  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT SELECT, REFERENCES, TRIGGER, TRUNCATE ON public.match_queue, public.matches, public.profiles TO %I', role_name);
      EXECUTE format('GRANT ALL ON TABLE public.duel_invoices, public.duel_sessions, public.item_catalog TO %I', role_name);
    END IF;
  END LOOP;

END $$;

SET check_function_bodies = on;
