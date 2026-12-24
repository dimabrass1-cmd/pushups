-- Workout anti-cheat: server-derived source, hourly rate limit, soft anomaly journal, stricter duel pace caps.

CREATE TABLE IF NOT EXISTS public.anticheat_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid,
  kind text NOT NULL,
  ex text,
  reps integer,
  duration_sec numeric,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS anticheat_events_user_created_idx
  ON public.anticheat_events (user_id, created_at DESC);

ALTER TABLE public.anticheat_events ENABLE ROW LEVEL SECURITY;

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
  ch record; v_ch_event jsonb := null; v_old_opp int; v_new_status text; v_new_result text; v_winner uuid;
  v_ch_old_completed boolean; v_bonus_xp int := 0; v_bonus_coins int := 0;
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
  v_source := case when v_context in ('duel','ranked') then 'duel' when v_context = 'challenge' then 'challenge' else 'camera' end;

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
        'workout', jsonb_build_object('id', w.id, 'exercise', w.exercise, 'reps', w.reps, 'best_set', w.best_set, 'duration_sec', w.duration_sec, 'created_at', w.created_at, 'client_id', w.client_id, 'source', w.source)
      );
    end if;
  end if;

  -- Rate limit runs after idempotent replay short-circuit; RETURN (not exception) keeps the journal insert committed.
  select count(*)::int into v_hour_count from public.workouts k where k.user_id = p_user and k.created_at > now() - interval '1 hour';
  if v_hour_count >= 30 then
    insert into public.anticheat_events (user_id, kind, ex, reps, duration_sec, meta)
    values (p_user, 'workout_rate_hour', p_ex, p_reps, p_dur, jsonb_build_object('hourCount', v_hour_count));
    return jsonb_build_object('ok', false, 'error', 'rate_limited', 'retryAfterSec', 60);
  end if;

  -- Count prior workouts in the last 10 minutes (before inserting this one).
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
    IF p_my_score > greatest(12, p_duration_sec * 1.6 + 5) THEN raise exception 'bad result'; END IF;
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
        IF p_my_score > greatest(12, p_duration_sec * 1.6 + 5) THEN raise exception 'bad result'; END IF;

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
        INSERT INTO public.anticheat_events (user_id, kind, ex, reps, meta)
        VALUES (m.player1_id, 'duel_score_mismatch', m.ex, m.p1_self,
          jsonb_build_object('matchId', m.id, 'p1Self', m.p1_self, 'p1Opp', m.p1_opp, 'p2Self', m.p2_self, 'p2Opp', m.p2_opp));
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

DO $do$
DECLARE r text; seq_name text; fn text;
  fns text[] := ARRAY[
    'public.pb_record_workout(uuid, text, integer, numeric, text, text, integer, text, uuid)',
    'public.pb_report_match_duel(uuid, uuid, integer, integer, numeric, boolean, boolean, boolean)',
    'public.pb_finish_bot_duel(uuid, uuid, text, integer, integer, numeric, boolean)'
  ];
BEGIN
  REVOKE ALL ON public.anticheat_events FROM PUBLIC;

  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.anticheat_events FROM %I', r);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT SELECT, INSERT ON public.anticheat_events TO service_role';
    seq_name := pg_get_serial_sequence('public.anticheat_events', 'id');
    IF seq_name IS NOT NULL THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO service_role', seq_name);
    END IF;
  END IF;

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
$do$;
