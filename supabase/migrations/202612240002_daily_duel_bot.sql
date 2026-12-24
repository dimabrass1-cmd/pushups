-- Daily Duel: guaranteed free bot sessions that never consume or mint duel tickets (ranked ticket economy unchanged).

ALTER TABLE public.duel_sessions ADD COLUMN IF NOT EXISTS free_daily_bot boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.pb_daily_bot_start(
  p_user uuid, p_session_id uuid, p_ex text, p_bot_elo integer DEFAULT 1000
)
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
