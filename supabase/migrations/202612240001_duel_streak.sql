-- Day streak advances only from completed duels (or explicit recovery days), never from solo workouts.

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
    'equipped', p.equipped, 'timezone', p.timezone,
    'pushEnabled', p.push_enabled, 'pushHour', p.push_hour, 'botStarted', p.bot_started,
    'leagueTier', p.league_tier, 'weekChestClaimed', p.week_chest_claimed,
    'duelTickets', coalesce(p.duel_tickets, 3)
  ) FROM public.profiles p WHERE p.id = p_uid;
$function$;
