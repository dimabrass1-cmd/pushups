-- Lock down public schema ACLs/policies, stop ticket burn on daily reset, atomic weekly chest, strict challenge matching.

DROP POLICY IF EXISTS "Profiles are viewable by everyone" ON public.profiles;
DROP POLICY IF EXISTS "Anyone can view matches" ON public.matches;
DROP POLICY IF EXISTS "Anyone can view queue" ON public.match_queue;

DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT pol.polname, cls.relname
    FROM pg_policy pol
    JOIN pg_class cls ON cls.oid = pol.polrelid
    JOIN pg_namespace ns ON ns.oid = cls.relnamespace
    WHERE ns.nspname = 'public'
      AND (
        0 = ANY (pol.polroles)
        OR EXISTS (
          SELECT 1
          FROM unnest(pol.polroles) AS pr(oid)
          JOIN pg_roles ro ON ro.oid = pr.oid
          WHERE ro.rolname IN ('anon', 'authenticated')
        )
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p.polname, p.relname);
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role;

DO $$
BEGIN
  BEGIN
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO service_role';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN
    BEGIN
      EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated';
      EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated';
      EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated';
      EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC';
      EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role';
      EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO service_role';
      EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role';
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;
END $$;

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
    v_t := greatest(3, coalesce(v_t, 0));
    update public.profiles set duel_tickets = v_t, duel_tickets_day = v_today where id = p_uid;
  end if;
  return coalesce(v_t, 0);
end $function$;

CREATE OR REPLACE FUNCTION public.pb_weekly_chest(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_day date := public.pb_local_today(p_user); v_ws date; v_wk text; v_days int; v_uid uuid;
begin
  v_ws := v_day - (extract(isodow from v_day)::int - 1);
  v_wk := to_char(v_ws, 'IYYY-"W"IW');
  select count(distinct w.day)::int into v_days from public.workouts w where w.user_id = p_user and w.day between v_ws and v_ws + 6;
  if v_days < 4 then raise exception 'chest_not_ready'; end if;
  update public.profiles p set week_chest_claimed = v_wk, coins = p.coins + 150
  where p.id = p_user and p.week_chest_claimed is distinct from v_wk
  returning p.id into v_uid;
  if not found then raise exception 'chest_already_claimed'; end if;
  return jsonb_build_object('ok', true, 'profile', public.pb_profile_json(p_user),
    'chest', jsonb_build_object('coins', 150));
end $function$;

CREATE OR REPLACE FUNCTION public.pb_record_workout(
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
  ch record; v_ch_event jsonb := null; v_old_opp int; v_new_result text; v_winner uuid;
  v_ws date; v_week_days int := 0; v_week_chest_claimed_bool boolean := false;
  v_min_tempo numeric; v_context text; w record;
  v_source text; v_hour_count int := 0; v_ten_min_count int := 0; v_flags text[] := '{}';
begin
  if p_ex not in ('push','squat','situp') then raise exception 'bad exercise'; end if;
  if p_reps is null or p_reps < 1 or p_reps > 250 then raise exception 'bad reps'; end if;
  v_min_tempo := case when p_ex = 'squat' then 0.6 else 0.5 end;
  if p_dur is null or p_dur::text = 'NaN' or p_dur < greatest(1, p_reps * v_min_tempo) or p_dur > 3600 then
    raise exception 'bad duration';
  end if;
  if p_best_set is not null and (p_best_set < 1 or p_best_set > p_reps) then raise exception 'bad bestSet'; end if;
  v_context := case when p_context in ('free','daily','duel','ranked','challenge') then p_context else 'free' end;
  if p_challenge_code is not null and p_challenge_code <> '' and v_context <> 'challenge' then raise exception 'bad challenge context'; end if;
  v_source := case when v_context in ('duel','ranked') then 'duel' when v_context = 'challenge' then 'challenge' else 'camera' end;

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
        'workout', jsonb_build_object('id', w.id, 'exercise', w.exercise, 'reps', w.reps, 'best_set', w.best_set, 'duration_sec', w.duration_sec, 'created_at', w.created_at, 'client_id', w.client_id, 'source', w.source)
      );
    end if;
  end if;

  select count(*)::int into v_hour_count from public.workouts k where k.user_id = p_user and k.created_at > now() - interval '1 hour';
  if v_hour_count >= 30 then
    insert into public.anticheat_events (user_id, kind, ex, reps, duration_sec, meta)
    values (p_user, 'workout_rate_hour', p_ex, p_reps, p_dur, jsonb_build_object('hourCount', v_hour_count));
    return jsonb_build_object('ok', false, 'error', 'rate_limited', 'retryAfterSec', 60);
  end if;

  select count(*)::int into v_ten_min_count from public.workouts k where k.user_id = p_user and k.created_at > now() - interval '10 minutes';

  v_day := public.pb_local_today(p_user);
  perform public.pb_ensure_daily_quests(p_user);
  select coalesce(sum(k.reps),0)::int into v_prior from public.workouts k where k.user_id = p_user and k.day = v_day;
  v_eff := greatest(0, least(p_reps, 400 - v_prior));
  v_xp := 5 + floor(v_eff / 5.0)::int;
  v_best := greatest(1, least(coalesce(p_best_set, p_reps), p_reps));
  select p.streak_current into v_old_streak from public.profiles p where p.id = p_user;

  insert into public.workouts (user_id, day, exercise, reps, duration_sec, source, context, best_set, xp_gained, client_id)
  values (p_user, v_day, p_ex, p_reps, p_dur, v_source, v_context, v_best, v_xp, p_client_id)
  returning id, created_at into wid, v_created_at;

  select p.baselines into b from public.profiles p where p.id = p_user;
  v_cur_b := greatest(2, coalesce((b->>p_ex)::int, 10));
  v_new_b := v_cur_b;
  if v_best > v_cur_b then v_new_b := least(200, greatest(v_cur_b + 1, round(v_cur_b * 0.8 + v_best * 0.2)::int)); end if;

  v_flags := '{}';
  if p_dur >= 20 and (p_reps * 60.0 / p_dur) > (case when p_ex = 'squat' then 70 else 90 end) then
    v_flags := array_append(v_flags, 'fast_pace');
  end if;
  if v_best > (v_cur_b * 2.5 + 20) then
    v_flags := array_append(v_flags, 'baseline_jump');
  end if;
  if v_ten_min_count >= 6 then
    v_flags := array_append(v_flags, 'burst_workouts');
  end if;
  if coalesce(array_length(v_flags, 1), 0) > 0 then
    insert into public.anticheat_events (user_id, kind, ex, reps, duration_sec, meta)
    values (p_user, 'workout_anomaly', p_ex, p_reps, p_dur,
      jsonb_build_object(
        'flags', to_jsonb(v_flags),
        'pacePerMin', round((p_reps * 60.0 / p_dur)::numeric, 2),
        'baseline', v_cur_b,
        'bestSet', v_best,
        'tenMinPriorCount', v_ten_min_count,
        'hourPriorCount', v_hour_count
      ));
  end if;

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
    select * into ch from public.challenges c where c.code = p_challenge_code for update;
    if found then
      if ch.exercise <> p_ex then raise exception 'bad challenge exercise'; end if;
      if ch.expires_at > now() and ch.status <> 'completed' and ch.creator_id <> p_user and (ch.opponent_id is null or ch.opponent_id = p_user) then
        if ch.best_opp_reps < p_reps then
          v_new_result := case when p_reps > ch.creator_reps then 'opponent_win' when p_reps = ch.creator_reps then 'draw' else 'attempt' end;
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
    'source', v_source,
    'flagged', (coalesce(array_length(v_flags, 1), 0) > 0),
    'flags', to_jsonb(coalesce(v_flags, '{}'::text[])),
    'profile', public.pb_profile_json(p_user),
    'quests', coalesce((select jsonb_agg(to_jsonb(q) - 'user_id' - 'day' order by case q.code when 'main' then 1 when 'easy' then 2 else 3 end) from public.daily_quests q where q.user_id = p_user and q.day = v_day), '[]'::jsonb),
    'unlocked', v_unlocked,
    'streakDelta', v_new_streak - v_old_streak,
    'streakToday', exists(select 1 from public.streak_days sd where sd.user_id = p_user and sd.day = v_day),
    'challengeEvent', v_ch_event,
    'weekActiveDays', v_week_days,
    'weekChestClaimed', v_week_chest_claimed_bool,
    'weekChestReady', (v_week_days >= 4 and not v_week_chest_claimed_bool),
    'workout', jsonb_build_object('id', wid, 'exercise', p_ex, 'reps', p_reps, 'best_set', v_best, 'duration_sec', p_dur, 'created_at', v_created_at, 'client_id', p_client_id, 'source', v_source)
  );
end
$function$;

DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.pb_ensure_duel_tickets(uuid)',
    'public.pb_weekly_chest(uuid)',
    'public.pb_record_workout(uuid, text, integer, numeric, text, text, integer, text, uuid)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', fn);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon', fn);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM authenticated', fn);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
    END IF;
  END LOOP;
END $$;
