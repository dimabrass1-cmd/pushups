-- Server-side integrity, idempotency, per-exercise ELO, server P2P matches, and RPC lockdown.

ALTER TABLE public.workouts ADD COLUMN IF NOT EXISTS client_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS workouts_user_client_id_key
  ON public.workouts (user_id, client_id)
  WHERE client_id IS NOT NULL;

ALTER TABLE public.duel_sessions ADD COLUMN IF NOT EXISTS bot_schedule jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS public.duel_matches (
  id uuid PRIMARY KEY,
  ex text NOT NULL,
  player1_id uuid NOT NULL,
  player2_id uuid,
  stake boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'waiting',
  p1_session_id uuid,
  p2_session_id uuid,
  p1_self int,
  p1_opp int,
  p2_self int,
  p2_opp int,
  duration1 numeric,
  duration2 numeric,
  p1_reported_at timestamptz,
  p2_reported_at timestamptz,
  surrender1 boolean NOT NULL DEFAULT false,
  surrender2 boolean NOT NULL DEFAULT false,
  score1 int,
  score2 int,
  delta1 int NOT NULL DEFAULT 0,
  delta2 int NOT NULL DEFAULT 0,
  winner_id uuid,
  elo_applied boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS duel_matches_player1_idx ON public.duel_matches (player1_id, status);
CREATE INDEX IF NOT EXISTS duel_matches_player2_idx ON public.duel_matches (player2_id, status);
CREATE INDEX IF NOT EXISTS duel_matches_status_idx ON public.duel_matches (status);

ALTER TABLE public.duel_matches ADD COLUMN IF NOT EXISTS p1_reported_at timestamptz;
ALTER TABLE public.duel_matches ADD COLUMN IF NOT EXISTS p2_reported_at timestamptz;

ALTER TABLE public.duel_matches ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.duel_payment_credits (
  charge_id text PRIMARY KEY,
  payload text NOT NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tickets integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS duel_payment_credits_user_idx ON public.duel_payment_credits (user_id);
ALTER TABLE public.duel_payment_credits ENABLE ROW LEVEL SECURITY;

INSERT INTO public.duel_payment_credits (charge_id, payload, user_id, tickets)
SELECT charge_id, payload, user_id, tickets FROM public.duel_invoices
WHERE charge_id IS NOT NULL AND paid_at IS NOT NULL
ON CONFLICT (charge_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.pb_ex_rating(p_uid uuid, p_ex text)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_elo int;
BEGIN
  SELECT CASE p_ex
    WHEN 'push' THEN p.elo_push
    WHEN 'squat' THEN p.elo_squat
    WHEN 'situp' THEN p.elo_situp
    ELSE NULL
  END INTO v_elo
  FROM public.profiles p WHERE p.id = p_uid;
  RETURN coalesce(v_elo, 1000);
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
    'lastStreakDay', to_char(coalesce(p.last_streak_day, (SELECT max(sd.day) FROM public.streak_days sd WHERE sd.user_id = p.id)), 'YYYY-MM-DD'),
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

CREATE OR REPLACE FUNCTION public.pb_apply_duel_player(p_uid uuid, p_ex text, p_delta integer, p_res text, p_reward_ok boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_coins int := 0; v_xp int := 15;
BEGIN
  IF p_ex NOT IN ('push', 'squat', 'situp') THEN raise exception 'bad ex'; END IF;
  IF p_res NOT IN ('win', 'lose', 'draw') THEN raise exception 'bad result'; END IF;
  IF p_reward_ok THEN
    IF p_res = 'win' THEN v_coins := 25; v_xp := 30; ELSIF p_res = 'draw' THEN v_coins := 15; v_xp := 20; ELSE v_coins := 10; v_xp := 15; END IF;
  END IF;
  UPDATE public.profiles p SET
    elo_rating = greatest(100, p.elo_rating + coalesce(p_delta, 0)),
    elo_push = CASE WHEN p_ex = 'push' THEN greatest(100, p.elo_push + coalesce(p_delta, 0)) ELSE p.elo_push END,
    elo_squat = CASE WHEN p_ex = 'squat' THEN greatest(100, p.elo_squat + coalesce(p_delta, 0)) ELSE p.elo_squat END,
    elo_situp = CASE WHEN p_ex = 'situp' THEN greatest(100, p.elo_situp + coalesce(p_delta, 0)) ELSE p.elo_situp END,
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

DROP FUNCTION IF EXISTS public.pb_record_workout(uuid, text, integer, numeric, text, text, integer, text);
DROP FUNCTION IF EXISTS public.pb_record_workout(uuid, text, integer, numeric, text, text, integer, text, uuid);

CREATE FUNCTION public.pb_record_workout(
  p_user uuid, p_ex text, p_reps integer, p_dur numeric, p_source text, p_context text,
  p_best_set integer, p_challenge_code text DEFAULT NULL, p_client_id uuid DEFAULT NULL
)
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
  v_min_tempo numeric; v_context text; w record;
begin
  if p_ex not in ('push','squat','situp') then raise exception 'bad exercise'; end if;
  if p_reps is null or p_reps < 1 or p_reps > 250 then raise exception 'bad reps'; end if;
  v_min_tempo := case when p_ex = 'squat' then 0.6 else 0.5 end;
  if p_dur is null or p_dur::text = 'NaN' or p_dur < greatest(1, p_reps * v_min_tempo) or p_dur > 3600 then
    raise exception 'bad duration';
  end if;
  v_context := case when p_context in ('free','daily','duel','ranked','challenge') then p_context else 'free' end;

  -- Serialize per-user workout writes so client_id replay checks are atomic with profile updates.
  select * into w from public.profiles where id = p_user for update;
  if not found then raise exception 'profile not found'; end if;

  if p_client_id is not null then
    select * into w from public.workouts where user_id = p_user and client_id = p_client_id;
    if found then
      v_day := public.pb_local_today(p_user);
      v_ws := v_day - (extract(isodow from v_day)::int - 1);
      select count(distinct k.day)::int into v_week_days from public.workouts k where k.user_id = p_user and k.day between v_ws and v_ws + 6;
      select coalesce(p.week_chest_claimed = to_char(v_ws, 'IYYY-"W"IW'), false) into v_week_chest_claimed_bool from public.profiles p where p.id = p_user;
      return jsonb_build_object(
        'ok', true, 'duplicate', true, 'workoutId', w.id, 'xpGained', w.xp_gained, 'coinsGained', w.coins_gained,
        'profile', public.pb_profile_json(p_user),
        'quests', coalesce((select jsonb_agg(to_jsonb(q) - 'user_id' - 'day' order by case q.code when 'main' then 1 when 'easy' then 2 else 3 end) from public.daily_quests q where q.user_id = p_user and q.day = v_day), '[]'::jsonb),
        'unlocked', '[]'::jsonb, 'streakDelta', 0,
        'streakToday', exists(select 1 from public.streak_days sd where sd.user_id = p_user and sd.day = v_day),
        'challengeEvent', null,
        'weekActiveDays', v_week_days,
        'weekChestClaimed', v_week_chest_claimed_bool,
        'weekChestReady', (v_week_days >= 4 and not v_week_chest_claimed_bool),
        'workout', jsonb_build_object('id', w.id, 'exercise', w.exercise, 'reps', w.reps, 'best_set', w.best_set, 'duration_sec', w.duration_sec, 'created_at', w.created_at, 'client_id', w.client_id)
      );
    end if;
  end if;

  v_day := public.pb_local_today(p_user);
  perform public.pb_ensure_daily_quests(p_user);
  select coalesce(sum(k.reps),0)::int into v_prior from public.workouts k where k.user_id = p_user and k.day = v_day;
  v_eff := greatest(0, least(p_reps, 400 - v_prior));
  v_xp := 5 + floor(v_eff / 5.0)::int;
  v_best := greatest(1, least(coalesce(p_best_set, p_reps), p_reps));
  select p.streak_current into v_old_streak from public.profiles p where p.id = p_user;

  insert into public.workouts (user_id, day, exercise, reps, duration_sec, source, context, best_set, xp_gained, client_id)
  values (p_user, v_day, p_ex, p_reps, p_dur, coalesce(p_source,'camera'), v_context, v_best, v_xp, p_client_id)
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
  select count(distinct k.day)::int into v_week_days from public.workouts k where k.user_id = p_user and k.day between v_ws and v_ws + 6;
  select coalesce(p.week_chest_claimed = to_char(v_ws, 'IYYY-"W"IW'), false) into v_week_chest_claimed_bool from public.profiles p where p.id = p_user;

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'workoutId', wid, 'xpGained', v_xp, 'coinsGained', 0,
    'profile', public.pb_profile_json(p_user),
    'quests', coalesce((select jsonb_agg(to_jsonb(q) - 'user_id' - 'day' order by case q.code when 'main' then 1 when 'easy' then 2 else 3 end) from public.daily_quests q where q.user_id = p_user and q.day = v_day), '[]'::jsonb),
    'unlocked', v_unlocked,
    'streakDelta', v_new_streak - v_old_streak,
    'streakToday', exists(select 1 from public.streak_days sd where sd.user_id = p_user and sd.day = v_day),
    'challengeEvent', v_ch_event,
    'weekActiveDays', v_week_days,
    'weekChestClaimed', v_week_chest_claimed_bool,
    'weekChestReady', (v_week_days >= 4 and not v_week_chest_claimed_bool),
    'workout', jsonb_build_object('id', wid, 'exercise', p_ex, 'reps', p_reps, 'best_set', v_best, 'duration_sec', p_dur, 'created_at', v_created_at, 'client_id', p_client_id)
  );
end
$function$;

CREATE OR REPLACE FUNCTION public.pb_generate_bot_schedule(p_ex text, p_bot_elo integer, p_level integer DEFAULT 1)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_max int;
  v_ratio numeric;
  v_target int;
  v_base_step numeric;
  v_ts int;
  v_arr jsonb := '[]'::jsonb;
  i int;
BEGIN
  IF p_ex NOT IN ('push', 'squat', 'situp') THEN raise exception 'bad ex'; END IF;
  v_max := CASE p_ex WHEN 'push' THEN 60 WHEN 'situp' THEN 55 ELSE 85 END;
  v_ratio := least(1, greatest(0, (coalesce(p_bot_elo, 1000) - 400) / 2200.0));
  v_target := round(10 + v_ratio * (v_max - 10) + (coalesce(p_level, 1) - 1) * 0.2 + (random() * 4 - 2))::int;
  v_target := greatest(10, least(v_max, v_target));
  v_base_step := 54000.0 / greatest(v_target, 1);
  v_ts := 1800 + floor(random() * 1200)::int;
  FOR i IN 1..v_target LOOP
    IF i > 1 THEN
      v_ts := v_ts + greatest(900, floor(v_base_step + (random() * 240 - 120))::int);
    END IF;
    EXIT WHEN v_ts > 57500;
    v_arr := v_arr || to_jsonb(v_ts);
  END LOOP;
  RETURN v_arr;
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_duel_start(
  p_user uuid, p_session_id uuid, p_ex text, p_is_bot boolean DEFAULT false, p_bot_elo integer DEFAULT 1000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  s record; p record; v_t int; v_left int; v_sid uuid; v_bot_elo int; v_schedule jsonb := '[]'::jsonb;
BEGIN
  IF p_ex NOT IN ('push', 'squat', 'situp') THEN raise exception 'bad ex'; END IF;

  SELECT * INTO p FROM public.profiles WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN raise exception 'bad session'; END IF;

  IF p_session_id IS NOT NULL THEN
    SELECT * INTO s FROM public.duel_sessions WHERE id = p_session_id FOR UPDATE;
    IF FOUND THEN
      IF s.user_id <> p_user OR s.ex <> p_ex OR s.is_bot <> coalesce(p_is_bot, false) THEN
        raise exception 'bad session';
      END IF;
      IF s.settled_at IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'session_settled', 'duelTickets', coalesce(p.duel_tickets, 0));
      END IF;
      v_t := public.pb_ensure_duel_tickets(p_user);
      RETURN jsonb_build_object(
        'ok', true, 'sessionId', s.id, 'duelTickets', v_t, 'isBot', s.is_bot,
        'botElo', s.bot_elo, 'schedule', CASE WHEN s.is_bot THEN coalesce(s.bot_schedule, '[]'::jsonb) ELSE '[]'::jsonb END,
        'durationMs', 60000, 'dailyFree', s.free_daily_bot
      );
    END IF;
  END IF;

  v_t := public.pb_ensure_duel_tickets(p_user);
  IF coalesce(v_t, 0) < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_duel_tickets', 'duelTickets', 0);
  END IF;

  IF coalesce(p_is_bot, false) THEN
    v_bot_elo := least(2600, greatest(400,
      public.pb_ex_rating(p_user, p_ex) + floor(random() * 161)::int - 80 + least(40, greatest(-40, (coalesce(p.level, 1) - 10) * 2))
    ));
    v_schedule := public.pb_generate_bot_schedule(p_ex, v_bot_elo, coalesce(p.level, 1));
  ELSE
    v_bot_elo := least(2600, greatest(400, coalesce(p_bot_elo, 1000)));
    v_schedule := '[]'::jsonb;
  END IF;

  UPDATE public.profiles SET duel_tickets = coalesce(duel_tickets, 0) - 1 WHERE id = p_user RETURNING duel_tickets INTO v_left;
  v_sid := coalesce(p_session_id, gen_random_uuid());
  INSERT INTO public.duel_sessions (id, user_id, ex, is_bot, bot_elo, bot_schedule)
    VALUES (v_sid, p_user, p_ex, coalesce(p_is_bot, false), v_bot_elo, v_schedule);

  RETURN jsonb_build_object(
    'ok', true, 'sessionId', v_sid, 'duelTickets', v_left, 'isBot', coalesce(p_is_bot, false),
    'botElo', v_bot_elo, 'schedule', v_schedule, 'durationMs', 60000, 'dailyFree', false
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_daily_bot_start(
  p_user uuid, p_session_id uuid, p_ex text, p_bot_elo integer DEFAULT 1000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  s record; p record; v_t int; v_sid uuid; v_day date := public.pb_local_today(p_user);
  v_tz text; v_cnt int; v_bot_elo int; v_schedule jsonb;
BEGIN
  IF p_ex NOT IN ('push', 'squat', 'situp') THEN raise exception 'bad ex'; END IF;

  SELECT * INTO p FROM public.profiles WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN raise exception 'bad session'; END IF;

  IF p_session_id IS NOT NULL THEN
    SELECT * INTO s FROM public.duel_sessions WHERE id = p_session_id FOR UPDATE;
    IF FOUND THEN
      IF s.user_id <> p_user OR NOT s.is_bot OR NOT s.free_daily_bot OR s.ex <> p_ex OR s.settled_at IS NOT NULL THEN
        raise exception 'bad session';
      END IF;
      v_t := public.pb_ensure_duel_tickets(p_user);
      RETURN jsonb_build_object(
        'ok', true, 'sessionId', s.id, 'duelTickets', v_t, 'isBot', true, 'dailyFree', true,
        'botElo', s.bot_elo, 'schedule', coalesce(s.bot_schedule, '[]'::jsonb), 'durationMs', 60000
      );
    END IF;
  END IF;

  v_tz := coalesce((SELECT t.name FROM pg_timezone_names t WHERE t.name = p.timezone LIMIT 1), 'Europe/Moscow');
  SELECT count(*) INTO v_cnt FROM public.duel_sessions ds
   WHERE ds.user_id = p_user AND ds.free_daily_bot AND (ds.created_at AT TIME ZONE v_tz)::date = v_day;
  IF v_cnt >= 5 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'daily_bot_limit', 'duelTickets', coalesce(p.duel_tickets, 0));
  END IF;

  v_t := public.pb_ensure_duel_tickets(p_user);
  v_bot_elo := least(2600, greatest(400,
    public.pb_ex_rating(p_user, p_ex) + floor(random() * 161)::int - 80 + least(40, greatest(-40, (coalesce(p.level, 1) - 10) * 2))
  ));
  v_schedule := public.pb_generate_bot_schedule(p_ex, v_bot_elo, coalesce(p.level, 1));
  v_sid := coalesce(p_session_id, gen_random_uuid());

  BEGIN
    INSERT INTO public.duel_sessions (id, user_id, ex, is_bot, bot_elo, bot_schedule, free_daily_bot)
    VALUES (v_sid, p_user, p_ex, true, v_bot_elo, v_schedule, true);
  EXCEPTION WHEN unique_violation THEN
    raise exception 'bad session';
  END;

  RETURN jsonb_build_object(
    'ok', true, 'sessionId', v_sid, 'duelTickets', v_t, 'isBot', true, 'dailyFree', true,
    'botElo', v_bot_elo, 'schedule', v_schedule, 'durationMs', 60000
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_finish_bot_duel(
  p_user uuid, p_session_id uuid, p_ex text, p_my_score integer, p_opp_score integer,
  p_duration_sec numeric, p_surrender boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  s record; m record; v_my int; v_opp int; v_res text; r1 int; g1 int; d1 int;
  v_rw boolean; v_new_elo int; v_ti jsonb; v_age numeric; v_ms_limit numeric; v_tickets_left int;
BEGIN
  IF p_ex NOT IN ('push', 'squat', 'situp') THEN raise exception 'bad ex'; END IF;
  SELECT * INTO s FROM public.duel_sessions WHERE id = p_session_id AND user_id = p_user FOR UPDATE;
  IF NOT FOUND OR NOT s.is_bot OR s.ex <> p_ex THEN raise exception 'bad session'; END IF;

  IF s.settled_at IS NOT NULL THEN
    SELECT * INTO m FROM public.matches WHERE room = 'bot_' || p_session_id::text ORDER BY finished_at DESC NULLS LAST LIMIT 1;
    IF FOUND THEN
      v_my := coalesce(m.score1, 0);
      v_opp := coalesce(m.score2, 0);
    ELSE
      v_my := 0;
      SELECT count(*)::int INTO v_opp FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(s.bot_schedule) = 'array' THEN s.bot_schedule ELSE '[]'::jsonb END
      ) AS e(val) WHERE e.val::numeric <= 60000;
    END IF;
    v_res := CASE WHEN v_my > v_opp THEN 'win' WHEN v_my < v_opp THEN 'lose' ELSE 'draw' END;
    v_new_elo := public.pb_ex_rating(p_user, s.ex);
    SELECT coalesce(duel_tickets, 0) INTO v_tickets_left FROM public.profiles WHERE id = p_user;
    RETURN jsonb_build_object(
      'ok', true, 'applied', true, 'myScore', v_my, 'oppScore', v_opp, 'myResult', v_res,
      'delta', 0, 'newElo', v_new_elo, 'ticketsDelta', s.ticket_delta,
      'duelTickets', v_tickets_left, 'profile', public.pb_profile_json(p_user),
      'alreadySettled', true
    );
  END IF;

  v_age := extract(epoch from (now() - s.created_at));
  IF p_duration_sec IS NULL OR p_duration_sec::text = 'NaN' OR p_duration_sec < 0 OR p_duration_sec > 3600 THEN
    raise exception 'bad duration';
  END IF;
  IF p_my_score IS NULL OR p_my_score < 0 OR p_my_score > 250 THEN
    raise exception 'bad result';
  END IF;

  IF coalesce(p_surrender, false) THEN
    IF v_age < 0 THEN raise exception 'bad duration'; END IF;
    v_my := p_my_score;
    v_ms_limit := least(60000, greatest(0, p_duration_sec * 1000));
  ELSE
    IF v_age < 40 OR p_duration_sec < 40 OR p_duration_sec > 300 THEN raise exception 'bad duration'; END IF;
    IF p_my_score > greatest(15, p_duration_sec * 2.0) THEN raise exception 'bad result'; END IF;
    v_my := p_my_score;
    v_ms_limit := 60000;
  END IF;

  SELECT count(*)::int INTO v_opp FROM jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(s.bot_schedule) = 'array' THEN s.bot_schedule ELSE '[]'::jsonb END
  ) AS e(val) WHERE e.val::numeric <= v_ms_limit;

  IF coalesce(p_surrender, false) THEN
    v_opp := greatest(v_opp, v_my + 1);
    v_res := 'lose';
  ELSE
    v_opp := least(250, greatest(0, v_opp));
    v_res := CASE WHEN v_my > v_opp THEN 'win' WHEN v_my < v_opp THEN 'lose' ELSE 'draw' END;
  END IF;
  r1 := public.pb_ex_rating(p_user, p_ex);
  SELECT games_played INTO g1 FROM public.profiles WHERE id = p_user;
  d1 := public.pb_elo_delta(r1, s.bot_elo, v_res, g1);

  SELECT (p.duel_coins_day IS DISTINCT FROM public.pb_local_today(p.id) OR p.duel_coins_count < 10) INTO v_rw
    FROM public.profiles p WHERE p.id = p_user;
  PERFORM public.pb_apply_duel_player(p_user, p_ex, d1, v_res, coalesce(v_rw, false));
  v_ti := public.pb_settle_duel_session(p_session_id, p_user, v_res, false);

  INSERT INTO public.matches (room, player1_id, player2_id, status, ex, score1, score2, p1_s1, p1_s2, winner_id, started_at, finished_at, elo_applied, is_bot)
    VALUES ('bot_' || p_session_id::text, p_user, null, 'finished', p_ex, v_my, v_opp, v_my, v_opp,
      CASE WHEN v_my > v_opp THEN p_user ELSE null END, s.created_at, now(), true, true);

  v_new_elo := public.pb_ex_rating(p_user, p_ex);
  RETURN jsonb_build_object(
    'ok', true, 'applied', true, 'myScore', v_my, 'oppScore', v_opp, 'myResult', v_res,
    'delta', d1, 'newElo', v_new_elo,
    'duelTickets', (v_ti->>'duelTickets')::int, 'ticketsDelta', (v_ti->>'ticketsDelta')::int,
    'profile', public.pb_profile_json(p_user)
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_credit_duel_payment(p_payload text, p_charge_id text, p_tg_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
declare
  inv record; v_credit record; v_uid uuid; v_left int; v_tg bigint; v_cur_t int;
begin
  select user_id into v_uid from public.duel_invoices where payload = p_payload;
  if not found or v_uid is null then return jsonb_build_object('ok', false, 'error', 'invoice_not_found'); end if;

  select telegram_id into v_tg from public.profiles where id = v_uid for update;
  select * into inv from public.duel_invoices where payload = p_payload for update;

  if p_charge_id is null or length(p_charge_id) < 4 then
    return jsonb_build_object('ok', false, 'error', 'bad_charge');
  end if;
  if v_tg is null or p_tg_id is null or v_tg <> p_tg_id then
    return jsonb_build_object('ok', false, 'error', 'wrong_payer');
  end if;

  select * into v_credit from public.duel_payment_credits where charge_id = p_charge_id;
  if found then
    if v_credit.payload <> p_payload then
      return jsonb_build_object('ok', false, 'error', 'charge_used');
    end if;
    select coalesce(duel_tickets, 0) into v_cur_t from public.profiles where id = inv.user_id;
    return jsonb_build_object('ok', true, 'already', true, 'tickets', v_credit.tickets, 'duelTickets', v_cur_t);
  end if;

  begin
    perform public.pb_ensure_duel_tickets(inv.user_id);
    update public.profiles set duel_tickets = least(999, coalesce(duel_tickets, 0) + inv.tickets)
      where id = inv.user_id returning duel_tickets into v_left;
    insert into public.duel_payment_credits (charge_id, payload, user_id, tickets)
      values (p_charge_id, p_payload, inv.user_id, inv.tickets);
    update public.duel_invoices
      set paid_at = coalesce(paid_at, now()), charge_id = coalesce(charge_id, p_charge_id)
      where payload = p_payload;
    return jsonb_build_object('ok', true, 'tickets', inv.tickets, 'duelTickets', v_left);
  exception when unique_violation then
    select * into v_credit from public.duel_payment_credits where charge_id = p_charge_id;
    if found and v_credit.payload = p_payload then
      select coalesce(duel_tickets, 0) into v_cur_t from public.profiles where id = inv.user_id;
      return jsonb_build_object('ok', true, 'already', true, 'tickets', v_credit.tickets, 'duelTickets', v_cur_t);
    end if;
    return jsonb_build_object('ok', false, 'error', 'charge_used');
  end;
end
$function$;

CREATE OR REPLACE FUNCTION public.pb_duel_match_create(
  p_user uuid, p_match_id uuid, p_ex text, p_session_id uuid DEFAULT NULL, p_stake boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  m record; v_start jsonb; v_sid uuid; v_tickets int;
BEGIN
  IF p_ex NOT IN ('push', 'squat', 'situp') THEN raise exception 'bad ex'; END IF;
  IF p_match_id IS NULL THEN raise exception 'bad match'; END IF;
  p_stake := coalesce(p_stake, true);

  PERFORM pg_advisory_xact_lock(hashtextextended(p_match_id::text, 0));
  SELECT * INTO m FROM public.duel_matches WHERE id = p_match_id FOR UPDATE;
  IF FOUND THEN
    IF m.player1_id <> p_user THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_a_participant');
    END IF;
    IF m.ex <> p_ex OR m.status NOT IN ('waiting', 'active') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'bad match state');
    END IF;
    IF m.p1_session_id IS NULL AND m.stake THEN
      v_start := public.pb_duel_start(p_user, coalesce(p_session_id, gen_random_uuid()), m.ex, false, 1000);
      IF coalesce((v_start->>'ok')::boolean, false) IS NOT TRUE THEN RETURN v_start; END IF;
      v_sid := (v_start->>'sessionId')::uuid;
      UPDATE public.duel_matches SET p1_session_id = v_sid WHERE id = m.id;
    ELSE
      v_sid := m.p1_session_id;
    END IF;
    v_tickets := public.pb_ensure_duel_tickets(p_user);
    RETURN jsonb_build_object(
      'ok', true, 'matchId', m.id, 'sessionId', v_sid, 'duelTickets', v_tickets,
      'ex', m.ex, 'stake', m.stake, 'status', m.status
    );
  END IF;

  v_sid := NULL;
  IF p_stake THEN
    v_start := public.pb_duel_start(p_user, coalesce(p_session_id, gen_random_uuid()), p_ex, false, 1000);
    IF coalesce((v_start->>'ok')::boolean, false) IS NOT TRUE THEN RETURN v_start; END IF;
    v_sid := (v_start->>'sessionId')::uuid;
  END IF;
  v_tickets := public.pb_ensure_duel_tickets(p_user);

  INSERT INTO public.duel_matches (id, ex, player1_id, stake, status, p1_session_id, started_at)
  VALUES (p_match_id, p_ex, p_user, p_stake, 'waiting', v_sid, CASE WHEN p_stake THEN NULL ELSE now() END);

  RETURN jsonb_build_object(
    'ok', true, 'matchId', p_match_id, 'sessionId', v_sid, 'duelTickets', v_tickets,
    'ex', p_ex, 'stake', p_stake, 'status', 'waiting'
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_duel_match_join(
  p_user uuid, p_match_id uuid, p_session_id uuid DEFAULT NULL, p_stake boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  m record; v_start jsonb; v_sid uuid; v_tickets int;
BEGIN
  IF p_match_id IS NULL THEN raise exception 'bad match'; END IF;
  SELECT * INTO m FROM public.duel_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'bad match'); END IF;
  IF m.ex NOT IN ('push', 'squat', 'situp') THEN raise exception 'bad ex'; END IF;

  IF m.player1_id = p_user THEN
    IF m.status NOT IN ('waiting', 'active') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'bad match state');
    END IF;
    v_sid := m.p1_session_id;
    IF v_sid IS NULL AND m.stake AND m.status IN ('waiting', 'active') THEN
      v_start := public.pb_duel_start(p_user, coalesce(p_session_id, gen_random_uuid()), m.ex, false, 1000);
      IF coalesce((v_start->>'ok')::boolean, false) IS NOT TRUE THEN RETURN v_start; END IF;
      v_sid := (v_start->>'sessionId')::uuid;
      UPDATE public.duel_matches SET p1_session_id = v_sid WHERE id = m.id;
    END IF;
    v_tickets := public.pb_ensure_duel_tickets(p_user);
    RETURN jsonb_build_object(
      'ok', true, 'matchId', m.id, 'sessionId', v_sid, 'duelTickets', v_tickets,
      'ex', m.ex, 'stake', m.stake, 'status', m.status
    );
  END IF;

  IF m.player2_id IS NOT NULL AND m.player2_id <> p_user THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_a_participant');
  END IF;

  IF m.player2_id = p_user THEN
    IF m.status NOT IN ('waiting', 'active') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'bad match state');
    END IF;
    v_tickets := public.pb_ensure_duel_tickets(p_user);
    RETURN jsonb_build_object(
      'ok', true, 'matchId', m.id, 'sessionId', m.p2_session_id, 'duelTickets', v_tickets,
      'ex', m.ex, 'stake', m.stake, 'status', m.status
    );
  END IF;

  IF m.status NOT IN ('waiting', 'active') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad match state');
  END IF;
  IF p_stake IS NOT NULL AND p_stake <> m.stake THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad match');
  END IF;

  v_sid := NULL;
  IF m.stake THEN
    v_start := public.pb_duel_start(p_user, coalesce(p_session_id, gen_random_uuid()), m.ex, false, 1000);
    IF coalesce((v_start->>'ok')::boolean, false) IS NOT TRUE THEN RETURN v_start; END IF;
    v_sid := (v_start->>'sessionId')::uuid;
  END IF;
  v_tickets := public.pb_ensure_duel_tickets(p_user);

  UPDATE public.duel_matches
    SET player2_id = p_user, p2_session_id = v_sid, status = 'active', started_at = coalesce(started_at, now())
    WHERE id = m.id;

  RETURN jsonb_build_object(
    'ok', true, 'matchId', m.id, 'sessionId', v_sid, 'duelTickets', v_tickets,
    'ex', m.ex, 'stake', m.stake, 'status', 'active'
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_duel_match_response(
  p_match_id uuid, p_uid uuid, p_applied boolean, p_waiting boolean,
  p_disputed boolean, p_cancelled boolean, p_delta integer DEFAULT 0, p_tickets_delta integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  m record; v_slot int; v_my int; v_opp int; v_res text; v_tickets int;
BEGIN
  SELECT * INTO m FROM public.duel_matches WHERE id = p_match_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'bad match'); END IF;
  v_slot := CASE WHEN m.player1_id = p_uid THEN 1 ELSE 2 END;
  IF p_applied THEN
    v_my := CASE WHEN v_slot = 1 THEN m.score1 ELSE m.score2 END;
    v_opp := CASE WHEN v_slot = 1 THEN m.score2 ELSE m.score1 END;
    v_res := CASE WHEN v_my > v_opp THEN 'win' WHEN v_my < v_opp THEN 'lose' ELSE 'draw' END;
  ELSE
    v_my := coalesce(CASE WHEN v_slot = 1 THEN m.p1_self ELSE m.p2_self END, 0);
    v_opp := coalesce(CASE WHEN v_slot = 1 THEN m.p1_opp ELSE m.p2_opp END, 0);
    v_res := NULL;
  END IF;
  SELECT coalesce(duel_tickets, 0) INTO v_tickets FROM public.profiles WHERE id = p_uid;
  RETURN jsonb_build_object(
    'ok', true, 'applied', p_applied, 'waiting', p_waiting, 'disputed', p_disputed, 'cancelled', p_cancelled,
    'myScore', coalesce(v_my, 0), 'oppScore', coalesce(v_opp, 0), 'myResult', v_res,
    'delta', coalesce(p_delta, 0), 'newElo', public.pb_ex_rating(p_uid, m.ex),
    'profile', public.pb_profile_json(p_uid), 'duelTickets', coalesce(v_tickets, 0),
    'ticketsDelta', coalesce(p_tickets_delta, 0)
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_report_match_duel(
  p_user uuid, p_match_id uuid, p_my_score integer, p_opp_score integer, p_duration_sec numeric,
  p_surrender boolean DEFAULT false, p_submit boolean DEFAULT true, p_settle_timeout boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  m record; v_slot int; v_own_sid uuid;
  v_res1 text; v_res2 text; v_s1 int; v_s2 int; v_res text;
  r1 int; r2 int; g1 int; g2 int; d1 int := 0; d2 int := 0; v_capped boolean := false; v_same int := 0;
  v_rw1 boolean; v_rw2 boolean; v_ti jsonb; v_ti1 jsonb; v_ti2 jsonb;
  v_own_delta int := 0; v_own_tdelta int := 0; v_elapsed numeric;
  v_mismatch boolean; v_report_changed boolean := false; v_skip_report boolean := false;
  v_prev_report_at timestamptz; v_latest_report_at timestamptz;
BEGIN
  IF p_match_id IS NULL THEN raise exception 'bad match'; END IF;
  IF p_my_score IS NULL OR p_my_score < 0 OR p_my_score > 250 OR p_opp_score IS NULL OR p_opp_score < 0 OR p_opp_score > 250 THEN
    raise exception 'bad result';
  END IF;

  SELECT * INTO m FROM public.duel_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'bad match'); END IF;

  IF m.player1_id = p_user THEN
    v_slot := 1;
  ELSIF m.player2_id = p_user THEN
    v_slot := 2;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'not_a_participant');
  END IF;

  v_own_sid := CASE WHEN v_slot = 1 THEN m.p1_session_id ELSE m.p2_session_id END;
  v_elapsed := extract(epoch from (now() - coalesce(m.started_at, m.created_at)));

  IF m.status = 'finished' AND m.elo_applied THEN
    v_res := CASE
      WHEN (CASE WHEN v_slot = 1 THEN m.score1 ELSE m.score2 END) > (CASE WHEN v_slot = 1 THEN m.score2 ELSE m.score1 END) THEN 'win'
      WHEN (CASE WHEN v_slot = 1 THEN m.score1 ELSE m.score2 END) < (CASE WHEN v_slot = 1 THEN m.score2 ELSE m.score1 END) THEN 'lose'
      ELSE 'draw' END;
    v_own_delta := CASE WHEN v_slot = 1 THEN m.delta1 ELSE m.delta2 END;
    v_ti := public.pb_settle_duel_session(v_own_sid, p_user, v_res, false);
    v_own_tdelta := coalesce((v_ti->>'ticketsDelta')::int, 0);
    RETURN public.pb_duel_match_response(m.id, p_user, true, false, false, false, v_own_delta, v_own_tdelta);
  END IF;

  IF m.status IN ('disputed', 'cancelled') THEN
    v_ti := public.pb_settle_duel_session(v_own_sid, p_user, 'refund', true);
    v_own_tdelta := coalesce((v_ti->>'ticketsDelta')::int, 0);
    RETURN public.pb_duel_match_response(m.id, p_user, false, false, m.status = 'disputed', m.status = 'cancelled', 0, v_own_tdelta);
  END IF;

  IF m.status NOT IN ('waiting', 'active') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad match state');
  END IF;

  IF coalesce(p_surrender, false) THEN
    IF p_duration_sec IS NULL OR p_duration_sec::text = 'NaN' OR p_duration_sec < 0 OR p_duration_sec > 3600 THEN
      raise exception 'bad duration';
    END IF;
    IF m.player2_id IS NULL THEN
      UPDATE public.duel_matches SET status = 'cancelled', finished_at = now() WHERE id = m.id;
      v_ti := public.pb_settle_duel_session(m.p1_session_id, m.player1_id, 'refund', true);
      RETURN public.pb_duel_match_response(m.id, p_user, false, false, false, true, 0, coalesce((v_ti->>'ticketsDelta')::int, 0));
    END IF;
    IF v_slot = 1 THEN
      UPDATE public.duel_matches SET p1_self = coalesce(p1_self, p_my_score), p1_opp = coalesce(p1_opp, p_opp_score),
        duration1 = coalesce(duration1, p_duration_sec), surrender1 = true WHERE id = m.id;
    ELSE
      UPDATE public.duel_matches SET p2_self = coalesce(p2_self, p_my_score), p2_opp = coalesce(p2_opp, p_opp_score),
        duration2 = coalesce(duration2, p_duration_sec), surrender2 = true WHERE id = m.id;
    END IF;
    SELECT * INTO m FROM public.duel_matches WHERE id = m.id;

    IF v_slot = 1 THEN
      v_s1 := m.p1_self;
      v_s2 := greatest(coalesce(m.p1_opp, 0), v_s1 + 1);
    ELSE
      v_s2 := m.p2_self;
      v_s1 := greatest(coalesce(m.p2_opp, 0), v_s2 + 1);
    END IF;
  ELSE
    v_prev_report_at := greatest(coalesce(m.p1_reported_at, m.created_at), coalesce(m.p2_reported_at, m.created_at));
    IF coalesce(p_submit, true) THEN
      v_skip_report := coalesce(p_settle_timeout, false) AND (
        v_elapsed < 40 OR p_duration_sec IS NULL OR p_duration_sec::text = 'NaN' OR p_duration_sec < 40
      );
      IF NOT v_skip_report THEN
        IF p_duration_sec IS NULL OR p_duration_sec::text = 'NaN' OR p_duration_sec < 40 OR p_duration_sec > 300 THEN
          raise exception 'bad duration';
        END IF;
        IF v_elapsed < 40 THEN raise exception 'bad duration'; END IF;
        IF p_my_score > greatest(15, p_duration_sec * 2.0) THEN raise exception 'bad result'; END IF;

        IF v_slot = 1 THEN
          v_report_changed := m.p1_self IS DISTINCT FROM p_my_score OR m.p1_opp IS DISTINCT FROM p_opp_score OR m.duration1 IS DISTINCT FROM p_duration_sec;
          UPDATE public.duel_matches SET p1_self = p_my_score, p1_opp = p_opp_score, duration1 = p_duration_sec, p1_reported_at = now()
            WHERE id = m.id;
        ELSE
          v_report_changed := m.p2_self IS DISTINCT FROM p_my_score OR m.p2_opp IS DISTINCT FROM p_opp_score OR m.duration2 IS DISTINCT FROM p_duration_sec;
          UPDATE public.duel_matches SET p2_self = p_my_score, p2_opp = p_opp_score, duration2 = p_duration_sec, p2_reported_at = now()
            WHERE id = m.id;
        END IF;
        SELECT * INTO m FROM public.duel_matches WHERE id = m.id;
        v_latest_report_at := CASE WHEN v_report_changed THEN now() ELSE v_prev_report_at END;
      ELSE
        v_latest_report_at := v_prev_report_at;
      END IF;
    ELSE
      v_latest_report_at := v_prev_report_at;
    END IF;

    IF m.p1_self IS NOT NULL AND m.p2_self IS NOT NULL THEN
      v_mismatch := NOT (
        m.p1_opp IS NOT NULL AND m.p2_opp IS NOT NULL
        AND abs(m.p1_self - m.p2_opp) <= 2
        AND abs(m.p2_self - m.p1_opp) <= 2
        AND abs(coalesce(m.duration1, 0) - coalesce(m.duration2, 0)) <= 20
      );
      IF v_mismatch THEN
        IF v_latest_report_at > now() - interval '8 seconds' AND now() - m.created_at < interval '180 seconds' THEN
          RETURN public.pb_duel_match_response(m.id, p_user, false, true, false, false, 0, 0);
        END IF;
        UPDATE public.duel_matches SET status = 'disputed', finished_at = now() WHERE id = m.id;
        v_ti1 := public.pb_settle_duel_session(m.p1_session_id, m.player1_id, 'refund', true);
        v_ti2 := public.pb_settle_duel_session(m.p2_session_id, m.player2_id, 'refund', true);
        v_own_tdelta := coalesce(((CASE WHEN v_slot = 1 THEN v_ti1 ELSE v_ti2 END)->>'ticketsDelta')::int, 0);
        RETURN public.pb_duel_match_response(m.id, p_user, false, false, true, false, 0, v_own_tdelta);
      END IF;

      v_s1 := m.p1_self;
      v_s2 := m.p2_self;
    ELSIF coalesce(p_settle_timeout, false) THEN
      IF v_elapsed < 65 THEN
        RETURN public.pb_duel_match_response(m.id, p_user, false, true, false, false, 0, 0);
      END IF;
      UPDATE public.duel_matches SET status = 'cancelled', finished_at = now() WHERE id = m.id;
      v_ti1 := public.pb_settle_duel_session(m.p1_session_id, m.player1_id, 'refund', true);
      v_ti2 := public.pb_settle_duel_session(m.p2_session_id, m.player2_id, 'refund', true);
      v_own_tdelta := coalesce(((CASE WHEN v_slot = 1 THEN v_ti1 ELSE v_ti2 END)->>'ticketsDelta')::int, 0);
      RETURN public.pb_duel_match_response(m.id, p_user, false, false, false, true, 0, v_own_tdelta);
    ELSE
      RETURN public.pb_duel_match_response(m.id, p_user, false, true, false, false, 0, 0);
    END IF;
  END IF;

  -- Shared settlement for surrender and mutually consistent normal reports.
  v_res1 := CASE WHEN v_s1 > v_s2 THEN 'win' WHEN v_s1 < v_s2 THEN 'lose' ELSE 'draw' END;
  v_res2 := CASE WHEN v_s1 > v_s2 THEN 'lose' WHEN v_s1 < v_s2 THEN 'win' ELSE 'draw' END;

  r1 := public.pb_ex_rating(m.player1_id, m.ex);
  r2 := public.pb_ex_rating(m.player2_id, m.ex);
  SELECT games_played INTO g1 FROM public.profiles WHERE id = m.player1_id;
  SELECT games_played INTO g2 FROM public.profiles WHERE id = m.player2_id;

  SELECT count(*) INTO v_same FROM public.matches mm
    WHERE mm.elo_applied AND mm.is_bot = false AND mm.finished_at > now() - interval '24 hours'
      AND ((mm.player1_id = m.player1_id AND mm.player2_id = m.player2_id) OR (mm.player1_id = m.player2_id AND mm.player2_id = m.player1_id));
  v_capped := v_same >= 5;
  IF NOT v_capped THEN
    d1 := public.pb_elo_delta(r1, r2, v_res1, coalesce(g1, 0));
    d2 := public.pb_elo_delta(r2, r1, v_res2, coalesce(g2, 0));
  END IF;

  SELECT (p.duel_coins_day IS DISTINCT FROM public.pb_local_today(p.id) OR p.duel_coins_count < 10) INTO v_rw1 FROM public.profiles p WHERE p.id = m.player1_id;
  SELECT (p.duel_coins_day IS DISTINCT FROM public.pb_local_today(p.id) OR p.duel_coins_count < 10) INTO v_rw2 FROM public.profiles p WHERE p.id = m.player2_id;
  PERFORM public.pb_apply_duel_player(m.player1_id, m.ex, d1, v_res1, coalesce(v_rw1, false));
  PERFORM public.pb_apply_duel_player(m.player2_id, m.ex, d2, v_res2, coalesce(v_rw2, false));

  v_ti1 := public.pb_settle_duel_session(m.p1_session_id, m.player1_id, v_res1, false);
  v_ti2 := public.pb_settle_duel_session(m.p2_session_id, m.player2_id, v_res2, false);
  v_own_delta := CASE WHEN v_slot = 1 THEN d1 ELSE d2 END;
  v_own_tdelta := coalesce(((CASE WHEN v_slot = 1 THEN v_ti1 ELSE v_ti2 END)->>'ticketsDelta')::int, 0);

  UPDATE public.duel_matches SET
    status = 'finished', score1 = v_s1, score2 = v_s2, delta1 = d1, delta2 = d2,
    winner_id = CASE WHEN v_s1 > v_s2 THEN m.player1_id WHEN v_s2 > v_s1 THEN m.player2_id ELSE NULL END,
    elo_applied = true, finished_at = now()
  WHERE id = m.id;

  INSERT INTO public.matches (room, player1_id, player2_id, status, ex, score1, score2, p1_s1, p1_s2, p2_s1, p2_s2, winner_id, started_at, finished_at, elo_applied, is_bot)
    VALUES ('m_' || m.id::text, m.player1_id, m.player2_id, 'finished', m.ex, v_s1, v_s2,
      m.p1_self, m.p1_opp, m.p2_self, m.p2_opp,
      CASE WHEN v_s1 > v_s2 THEN m.player1_id WHEN v_s2 > v_s1 THEN m.player2_id ELSE NULL END,
      coalesce(m.started_at, m.created_at), now(), true, false);

  RETURN public.pb_duel_match_response(m.id, p_user, true, false, false, false, v_own_delta, v_own_tdelta);
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_refund_duel_ticket(p_session_id uuid, p_uid uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  s record; m record; v_ti jsonb; v_ti1 jsonb; v_ti2 jsonb; v_own_sid uuid; v_res text;
BEGIN
  SELECT * INTO s FROM public.duel_sessions WHERE id = p_session_id AND user_id = p_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'ticketsDelta', 0,
      'duelTickets', (SELECT coalesce(duel_tickets, 0) FROM public.profiles WHERE id = p_uid)
    );
  END IF;

  SELECT * INTO m FROM public.duel_matches
    WHERE p1_session_id = p_session_id OR p2_session_id = p_session_id
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE;

  IF FOUND AND m.status IN ('waiting', 'active') THEN
    UPDATE public.duel_matches SET status = 'cancelled', finished_at = now() WHERE id = m.id;
    v_ti1 := public.pb_settle_duel_session(m.p1_session_id, m.player1_id, 'refund', true);
    v_ti2 := public.pb_settle_duel_session(m.p2_session_id, m.player2_id, 'refund', true);
    v_ti := CASE WHEN m.player1_id = p_uid THEN v_ti1 ELSE v_ti2 END;
    IF v_ti = '{}'::jsonb THEN
      v_ti := jsonb_build_object('duelTickets', (SELECT coalesce(duel_tickets, 0) FROM public.profiles WHERE id = p_uid), 'ticketsDelta', 0);
    END IF;
    RETURN jsonb_build_object('ok', true, 'matchCancelled', true) || v_ti;
  END IF;

  IF FOUND AND m.status = 'finished' AND m.elo_applied THEN
    IF m.player1_id = p_uid THEN
      v_own_sid := m.p1_session_id;
      v_res := CASE WHEN m.score1 > m.score2 THEN 'win' WHEN m.score1 < m.score2 THEN 'lose' ELSE 'draw' END;
    ELSE
      v_own_sid := m.p2_session_id;
      v_res := CASE WHEN m.score2 > m.score1 THEN 'win' WHEN m.score2 < m.score1 THEN 'lose' ELSE 'draw' END;
    END IF;
    v_ti := public.pb_settle_duel_session(v_own_sid, p_uid, v_res, false);
    RETURN jsonb_build_object('ok', true, 'alreadySettled', true) || coalesce(v_ti, '{}'::jsonb);
  END IF;

  IF FOUND AND m.status IN ('disputed', 'cancelled') THEN
    v_own_sid := CASE WHEN m.p1_session_id = p_session_id THEN m.p1_session_id ELSE m.p2_session_id END;
    v_ti := public.pb_settle_duel_session(v_own_sid, p_uid, 'refund', true);
    IF v_ti = '{}'::jsonb THEN
      v_ti := jsonb_build_object('duelTickets', (SELECT coalesce(duel_tickets, 0) FROM public.profiles WHERE id = p_uid), 'ticketsDelta', 0);
    END IF;
    RETURN jsonb_build_object('ok', true) || v_ti;
  END IF;

  v_ti := public.pb_settle_duel_session(p_session_id, p_uid, 'refund', true);
  IF v_ti = '{}'::jsonb THEN
    RETURN jsonb_build_object('ok', true, 'duelTickets', (SELECT coalesce(duel_tickets, 0) FROM public.profiles WHERE id = p_uid), 'ticketsDelta', 0);
  END IF;
  RETURN jsonb_build_object('ok', true) || v_ti;
END
$function$;

-- Lock down all SECURITY DEFINER RPCs so only service_role (never anon/authenticated/PUBLIC) can execute them.
DO $do$
DECLARE r text;
BEGIN
  EXECUTE 'REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC';

  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role';
  END IF;
END
$do$;
