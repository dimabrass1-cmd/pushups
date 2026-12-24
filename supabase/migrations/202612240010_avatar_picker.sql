ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_key text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_avatar_key_check' AND conrelid = 'public.profiles'::regclass) THEN
    ALTER TABLE public.profiles ADD CONSTRAINT profiles_avatar_key_check CHECK (avatar_key IS NULL OR avatar_key IN ('spark', 'flame', 'bolt', 'crown', 'shield', 'star', 'gem', 'wave', 'leaf', 'rocket', 'sun', 'moon'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.pb_profile_json(p_uid uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_build_object(
    'id', p.id, 'username', p.username, 'displayName', coalesce(p.display_name, p.username),
    'avatarUrl', p.avatar_url, 'avatarKey', p.avatar_key, 'telegramId', p.telegram_id,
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

CREATE OR REPLACE FUNCTION public.pb_set_avatar(p_user uuid, p_avatar_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
declare v_key text;
begin
  if p_avatar_key is not null and p_avatar_key <> '' and p_avatar_key <> all(array['spark','flame','bolt','crown','shield','star','gem','wave','leaf','rocket','sun','moon']) then
    raise exception 'bad avatar';
  end if;
  update public.profiles set avatar_key = nullif(p_avatar_key, '') where id = p_user returning avatar_key into v_key;
  if not found then raise exception 'profile not found'; end if;
  return jsonb_build_object('ok', true, 'avatarKey', v_key, 'profile', public.pb_profile_json(p_user));
end
$function$;

CREATE OR REPLACE FUNCTION public.pb_cleanup_stale_duels()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r record; s record; m record; v_m int := 0; v_b int := 0;
BEGIN
  FOR m IN
    SELECT dm.id FROM public.duel_matches dm
     WHERE dm.status IN ('waiting', 'active') AND dm.score1 IS NULL AND dm.score2 IS NULL AND dm.created_at < now() - interval '10 minutes'
     ORDER BY dm.created_at ASC
     LIMIT 500
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.duel_matches SET status = 'cancelled', finished_at = now() WHERE id = m.id;
    v_m := v_m + 1;
    FOR s IN
      SELECT ds.id, ds.user_id FROM public.duel_sessions ds
        JOIN public.duel_matches dm ON (dm.p1_session_id = ds.id OR dm.p2_session_id = ds.id)
       WHERE dm.id = m.id AND NOT ds.is_bot AND ds.settled_at IS NULL
    LOOP
      PERFORM public.pb_settle_duel_session(s.id, s.user_id, 'refund', true);
    END LOOP;
  END LOOP;

  FOR r IN
    SELECT ds.id, ds.user_id FROM public.duel_sessions ds
     WHERE ds.is_bot AND ds.settled_at IS NULL AND ds.created_at < now() - interval '60 minutes'
     ORDER BY ds.created_at ASC
     LIMIT 1000
  LOOP
    PERFORM 1 FROM public.profiles WHERE id = r.user_id FOR UPDATE;
    SELECT * INTO s FROM public.duel_sessions WHERE id = r.id AND settled_at IS NULL FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    UPDATE public.duel_sessions
       SET settled_at = now(), result = 'refund',
           ticket_delta = CASE WHEN coalesce(free_daily_bot, false) THEN 0 ELSE 1 END
     WHERE id = s.id;
    IF NOT coalesce(s.free_daily_bot, false) THEN
      UPDATE public.profiles SET duel_tickets = least(999, coalesce(duel_tickets, 0) + 1) WHERE id = s.user_id;
    END IF;
    v_b := v_b + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'matchesCancelled', v_m, 'botSessionsClosed', v_b);
END
$function$;

DO $acl$
DECLARE
  fn text;
  fns text[] := ARRAY[
    'public.pb_profile_json(uuid)',
    'public.pb_set_avatar(uuid, text)',
    'public.pb_cleanup_stale_duels()'
  ];
  r text;
BEGIN
  FOREACH fn IN ARRAY fns LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
    END IF;
  END LOOP;
END
$acl$;
