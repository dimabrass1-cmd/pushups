-- Release blockers: webhook update dedup, bot/PvP settlement economy, relay freshness/dedup, cleanup lock order, payment credit order.

CREATE TABLE IF NOT EXISTS public.bot_webhook_updates (
  update_id bigint PRIMARY KEY,
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'processed', 'failed')),
  claim_token uuid NOT NULL,
  lease_until timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 1,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);

ALTER TABLE public.bot_webhook_updates ENABLE ROW LEVEL SECURITY;

DO $acl$
DECLARE r text;
BEGIN
  EXECUTE 'REVOKE ALL ON TABLE public.bot_webhook_updates FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.bot_webhook_updates FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT ALL ON TABLE public.bot_webhook_updates TO service_role';
  END IF;
END
$acl$;

CREATE INDEX IF NOT EXISTS matches_p1_finished_idx ON public.matches (player1_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS matches_p2_finished_idx ON public.matches (player2_id, finished_at DESC);

CREATE OR REPLACE FUNCTION public.pb_claim_bot_update(p_update_id bigint, p_lease_sec integer DEFAULT 60)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_lease int;
  v_token uuid := NULL;
  v_status text;
BEGIN
  IF p_update_id IS NULL OR p_update_id < 0 THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  v_lease := least(300, greatest(15, coalesce(p_lease_sec, 60)));

  INSERT INTO public.bot_webhook_updates (update_id, status, claim_token, lease_until, attempts)
  VALUES (p_update_id, 'processing', gen_random_uuid(), now() + make_interval(secs => v_lease), 1)
  ON CONFLICT (update_id) DO UPDATE SET
    status = 'processing',
    claim_token = gen_random_uuid(),
    lease_until = now() + make_interval(secs => v_lease),
    attempts = bot_webhook_updates.attempts + 1,
    last_error = NULL,
    updated_at = now()
  WHERE bot_webhook_updates.status = 'failed'
     OR (bot_webhook_updates.status = 'processing' AND bot_webhook_updates.lease_until < now())
  RETURNING claim_token INTO v_token;

  IF v_token IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'process', 'token', v_token);
  END IF;

  SELECT status INTO v_status FROM public.bot_webhook_updates WHERE update_id = p_update_id;
  IF v_status = 'processed' THEN
    RETURN jsonb_build_object('outcome', 'done');
  END IF;
  RETURN jsonb_build_object('outcome', 'busy');
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_finish_bot_update(p_update_id bigint, p_token uuid, p_ok boolean, p_error text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  UPDATE public.bot_webhook_updates
     SET status = CASE WHEN p_ok THEN 'processed' ELSE 'failed' END,
         processed_at = CASE WHEN p_ok THEN now() ELSE NULL END,
         lease_until = CASE WHEN p_ok THEN lease_until ELSE now() END,
         last_error = CASE WHEN p_ok THEN NULL ELSE left(coalesce(p_error, 'error'), 200) END,
         updated_at = now()
   WHERE update_id = p_update_id
     AND claim_token = p_token
     AND status = 'processing';
  RETURN FOUND;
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
  IF s.result = 'refund' OR s.created_at < now() - interval '60 minutes' THEN raise exception 'bad session'; END IF;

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
    IF v_age < 0 OR p_duration_sec > v_age + 15 THEN raise exception 'bad duration'; END IF;
    v_my := least(p_my_score, greatest(12, least(60, least(p_duration_sec, v_age)) * 1.6 + 5)::int);
    v_ms_limit := least(60000, greatest(0, p_duration_sec * 1000));
  ELSE
    IF v_age < 40 OR p_duration_sec < 40 OR p_duration_sec > 300 THEN raise exception 'bad duration'; END IF;
    IF p_duration_sec > v_age + 15 THEN raise exception 'bad duration'; END IF;
    IF p_my_score > greatest(12, least(60, least(p_duration_sec, v_age)) * 1.6 + 5) THEN raise exception 'bad result'; END IF;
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

  IF coalesce(p_surrender, false) OR p_my_score = 0 THEN
    UPDATE public.profiles p SET
      elo_rating = greatest(100, p.elo_rating + coalesce(d1, 0)),
      elo_push = CASE WHEN p_ex = 'push' THEN greatest(100, p.elo_push + coalesce(d1, 0)) ELSE p.elo_push END,
      elo_squat = CASE WHEN p_ex = 'squat' THEN greatest(100, p.elo_squat + coalesce(d1, 0)) ELSE p.elo_squat END,
      elo_situp = CASE WHEN p_ex = 'situp' THEN greatest(100, p.elo_situp + coalesce(d1, 0)) ELSE p.elo_situp END,
      games_played = p.games_played + 1,
      losses = p.losses + CASE WHEN v_res = 'lose' THEN 1 ELSE 0 END
    WHERE p.id = p_user;
  ELSE
    SELECT (p.duel_coins_day IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date OR p.duel_coins_count < 10) INTO v_rw
      FROM public.profiles p WHERE p.id = p_user;
    PERFORM public.pb_apply_duel_player(p_user, p_ex, d1, v_res, coalesce(v_rw, false));
  END IF;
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
  v_latest_report_at timestamptz; v_forfeit boolean := false;
  v_last_reporter_id uuid := NULL;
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
    v_own_delta := CASE WHEN m.stake THEN (CASE WHEN v_slot = 1 THEN m.delta1 ELSE m.delta2 END) ELSE 0 END;
    IF m.stake THEN
      v_ti := public.pb_settle_duel_session(v_own_sid, p_user, v_res, false);
      v_own_tdelta := coalesce((v_ti->>'ticketsDelta')::int, 0);
    ELSE
      v_own_tdelta := 0;
    END IF;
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

  IF coalesce(p_settle_timeout, false) AND m.player2_id IS NULL AND v_elapsed >= 65 THEN
    UPDATE public.duel_matches SET status = 'cancelled', finished_at = now() WHERE id = m.id;
    v_ti := public.pb_settle_duel_session(m.p1_session_id, m.player1_id, 'refund', true);
    RETURN public.pb_duel_match_response(m.id, p_user, false, false, false, true, 0, coalesce((v_ti->>'ticketsDelta')::int, 0));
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
    IF coalesce(p_submit, true) THEN
      v_skip_report := coalesce(p_settle_timeout, false) AND (
        v_elapsed < 40 OR p_duration_sec IS NULL OR p_duration_sec::text = 'NaN' OR p_duration_sec < 40
      );
      IF NOT v_skip_report THEN
        IF p_duration_sec IS NULL OR p_duration_sec::text = 'NaN' OR p_duration_sec < 40 OR p_duration_sec > 300 THEN
          raise exception 'bad duration';
        END IF;
        IF v_elapsed < 40 OR p_duration_sec > v_elapsed + 15 THEN raise exception 'bad duration'; END IF;
        IF p_my_score > greatest(12, least(60, p_duration_sec) * 1.6 + 5) THEN raise exception 'bad result'; END IF;

        IF v_slot = 1 THEN
          v_report_changed := m.p1_self IS DISTINCT FROM p_my_score OR m.p1_opp IS DISTINCT FROM p_opp_score OR m.duration1 IS DISTINCT FROM p_duration_sec;
          UPDATE public.duel_matches SET p1_self = p_my_score, p1_opp = p_opp_score, duration1 = p_duration_sec,
            p1_reported_at = CASE WHEN v_report_changed OR p1_reported_at IS NULL THEN now() ELSE p1_reported_at END
            WHERE id = m.id;
        ELSE
          v_report_changed := m.p2_self IS DISTINCT FROM p_my_score OR m.p2_opp IS DISTINCT FROM p_opp_score OR m.duration2 IS DISTINCT FROM p_duration_sec;
          UPDATE public.duel_matches SET p2_self = p_my_score, p2_opp = p_opp_score, duration2 = p_duration_sec,
            p2_reported_at = CASE WHEN v_report_changed OR p2_reported_at IS NULL THEN now() ELSE p2_reported_at END
            WHERE id = m.id;
        END IF;
        SELECT * INTO m FROM public.duel_matches WHERE id = m.id;
      END IF;
    END IF;

    IF m.p1_self IS NOT NULL AND m.p2_self IS NOT NULL THEN
      v_mismatch := NOT (
        m.p1_opp IS NOT NULL AND m.p2_opp IS NOT NULL
        AND abs(m.p1_self - m.p2_opp) <= 2
        AND abs(m.p2_self - m.p1_opp) <= 2
        AND abs(coalesce(m.duration1, 0) - coalesce(m.duration2, 0)) <= 20
      );
      IF v_mismatch THEN
        v_last_reporter_id := CASE
          WHEN coalesce(m.p1_reported_at, m.created_at) >= coalesce(m.p2_reported_at, m.created_at) THEN m.player1_id
          ELSE m.player2_id
        END;
        v_latest_report_at := greatest(coalesce(m.p1_reported_at, m.created_at), coalesce(m.p2_reported_at, m.created_at));
        IF v_latest_report_at > now() - interval '8 seconds' THEN
          RETURN public.pb_duel_match_response(m.id, p_user, false, true, false, false, 0, 0);
        END IF;
        UPDATE public.duel_matches SET status = 'disputed', finished_at = now() WHERE id = m.id;
        INSERT INTO public.anticheat_events (user_id, kind, ex, reps, meta)
        VALUES (v_last_reporter_id, 'duel_score_mismatch', m.ex, CASE WHEN v_last_reporter_id = m.player1_id THEN m.p1_self ELSE m.p2_self END,
          jsonb_build_object('matchId', m.id, 'p1Self', m.p1_self, 'p1Opp', m.p1_opp, 'p2Self', m.p2_self, 'p2Opp', m.p2_opp,
            'player1Id', m.player1_id, 'player2Id', m.player2_id,
            'otherUserId', CASE WHEN v_last_reporter_id = m.player1_id THEN m.player2_id ELSE m.player1_id END));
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
      IF m.p1_self IS NOT NULL OR m.p2_self IS NOT NULL THEN
        IF m.p1_self IS NOT NULL THEN
          v_s1 := greatest(m.p1_self, 1);
          v_s2 := 0;
        ELSE
          v_s1 := 0;
          v_s2 := greatest(m.p2_self, 1);
        END IF;
        v_forfeit := true;
      ELSE
        UPDATE public.duel_matches SET status = 'cancelled', finished_at = now() WHERE id = m.id;
        v_ti1 := public.pb_settle_duel_session(m.p1_session_id, m.player1_id, 'refund', true);
        v_ti2 := public.pb_settle_duel_session(m.p2_session_id, m.player2_id, 'refund', true);
        v_own_tdelta := coalesce(((CASE WHEN v_slot = 1 THEN v_ti1 ELSE v_ti2 END)->>'ticketsDelta')::int, 0);
        RETURN public.pb_duel_match_response(m.id, p_user, false, false, false, true, 0, v_own_tdelta);
      END IF;
    ELSE
      RETURN public.pb_duel_match_response(m.id, p_user, false, true, false, false, 0, 0);
    END IF;
  END IF;

  IF NOT m.stake THEN
    UPDATE public.duel_matches SET
      status = 'finished', score1 = v_s1, score2 = v_s2, delta1 = 0, delta2 = 0,
      winner_id = CASE WHEN v_s1 > v_s2 THEN m.player1_id WHEN v_s2 > v_s1 THEN m.player2_id ELSE NULL END,
      elo_applied = true, finished_at = now()
    WHERE id = m.id;

    IF m.p1_session_id IS NOT NULL THEN
      UPDATE public.duel_sessions SET settled_at = coalesce(settled_at, now()),
        result = CASE WHEN v_s1 > v_s2 THEN 'win' WHEN v_s1 < v_s2 THEN 'lose' ELSE 'draw' END,
        ticket_delta = 0 WHERE id = m.p1_session_id;
    END IF;
    IF m.p2_session_id IS NOT NULL THEN
      UPDATE public.duel_sessions SET settled_at = coalesce(settled_at, now()),
        result = CASE WHEN v_s2 > v_s1 THEN 'win' WHEN v_s2 < v_s1 THEN 'lose' ELSE 'draw' END,
        ticket_delta = 0 WHERE id = m.p2_session_id;
    END IF;

    RETURN public.pb_duel_match_response(m.id, p_user, true, false, false, false, 0, 0);
  END IF;

  -- Shared settlement for surrender, mutually consistent normal reports, and one-sided timeout forfeit.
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

  SELECT (p.duel_coins_day IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date OR p.duel_coins_count < 10) INTO v_rw1 FROM public.profiles p WHERE p.id = m.player1_id;
  SELECT (p.duel_coins_day IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date OR p.duel_coins_count < 10) INTO v_rw2 FROM public.profiles p WHERE p.id = m.player2_id;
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

  RETURN public.pb_duel_match_response(m.id, p_user, true, false, false, false, v_own_delta, v_own_tdelta)
    || CASE WHEN v_forfeit THEN jsonb_build_object('forfeit', true) ELSE '{}'::jsonb END;
END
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
      BEGIN
        v_start := public.pb_duel_start(p_user, coalesce(p_session_id, gen_random_uuid()), m.ex, false, 1000);
        IF coalesce((v_start->>'ok')::boolean, false) IS NOT TRUE THEN RETURN v_start; END IF;
        v_sid := (v_start->>'sessionId')::uuid;
        IF EXISTS (
          SELECT 1 FROM public.duel_matches dm
           WHERE dm.id <> m.id AND (dm.p1_session_id = v_sid OR dm.p2_session_id = v_sid)
        ) THEN
          RAISE EXCEPTION 'session_already_used' USING ERRCODE = 'unique_violation';
        END IF;
        UPDATE public.duel_matches SET p1_session_id = v_sid WHERE id = m.id;
      EXCEPTION WHEN unique_violation THEN
        RETURN jsonb_build_object('ok', false, 'error', 'session_already_used');
      END;
    ELSE
      v_sid := m.p1_session_id;
    END IF;
    v_tickets := public.pb_ensure_duel_tickets(p_user);
    RETURN jsonb_build_object(
      'ok', true, 'matchId', m.id, 'sessionId', v_sid, 'duelTickets', v_tickets,
      'ex', m.ex, 'stake', m.stake, 'status', m.status
    );
  END IF;

  BEGIN
    v_sid := NULL;
    IF p_stake THEN
      v_start := public.pb_duel_start(p_user, coalesce(p_session_id, gen_random_uuid()), p_ex, false, 1000);
      IF coalesce((v_start->>'ok')::boolean, false) IS NOT TRUE THEN RETURN v_start; END IF;
      v_sid := (v_start->>'sessionId')::uuid;
    END IF;
    IF v_sid IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.duel_matches dm
       WHERE dm.id <> p_match_id AND (dm.p1_session_id = v_sid OR dm.p2_session_id = v_sid)
    ) THEN
      RAISE EXCEPTION 'session_already_used' USING ERRCODE = 'unique_violation';
    END IF;
    INSERT INTO public.duel_matches (id, ex, player1_id, stake, status, p1_session_id, started_at)
    VALUES (p_match_id, p_ex, p_user, p_stake, 'waiting', v_sid, NULL);
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_used');
  END;

  v_tickets := public.pb_ensure_duel_tickets(p_user);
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
      BEGIN
        v_start := public.pb_duel_start(p_user, coalesce(p_session_id, gen_random_uuid()), m.ex, false, 1000);
        IF coalesce((v_start->>'ok')::boolean, false) IS NOT TRUE THEN RETURN v_start; END IF;
        v_sid := (v_start->>'sessionId')::uuid;
        IF EXISTS (
          SELECT 1 FROM public.duel_matches dm
           WHERE dm.id <> m.id AND (dm.p1_session_id = v_sid OR dm.p2_session_id = v_sid)
        ) THEN
          RAISE EXCEPTION 'session_already_used' USING ERRCODE = 'unique_violation';
        END IF;
        UPDATE public.duel_matches SET p1_session_id = v_sid WHERE id = m.id;
      EXCEPTION WHEN unique_violation THEN
        RETURN jsonb_build_object('ok', false, 'error', 'session_already_used');
      END;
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
  IF m.status = 'waiting' AND m.created_at < now() - interval '45 seconds' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_expired');
  END IF;

  BEGIN
    v_sid := NULL;
    IF m.stake THEN
      v_start := public.pb_duel_start(p_user, coalesce(p_session_id, gen_random_uuid()), m.ex, false, 1000);
      IF coalesce((v_start->>'ok')::boolean, false) IS NOT TRUE THEN RETURN v_start; END IF;
      v_sid := (v_start->>'sessionId')::uuid;
    END IF;
    IF v_sid IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.duel_matches dm
       WHERE dm.id <> m.id AND (dm.p1_session_id = v_sid OR dm.p2_session_id = v_sid)
    ) THEN
      RAISE EXCEPTION 'session_already_used' USING ERRCODE = 'unique_violation';
    END IF;

    UPDATE public.duel_matches
      SET player2_id = p_user, p2_session_id = v_sid, status = 'active', started_at = now()
      WHERE id = m.id;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_already_used');
  END;

  v_tickets := public.pb_ensure_duel_tickets(p_user);
  RETURN jsonb_build_object(
    'ok', true, 'matchId', m.id, 'sessionId', v_sid, 'duelTickets', v_tickets,
    'ex', m.ex, 'stake', m.stake, 'status', 'active'
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_cleanup_stale_duels()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r record; s record; m record;
  v_m int := 0; v_b int := 0; v_finalized int := 0;
  v_ids uuid[]; v_id uuid; v_reporter_id uuid; v_resp jsonb;
BEGIN
  PERFORM set_config('statement_timeout', '30000', true);
  FOR m IN
    SELECT dm.id FROM public.duel_matches dm
     WHERE dm.score1 IS NULL AND dm.score2 IS NULL AND dm.p1_self IS NULL AND dm.p2_self IS NULL AND ((dm.status = 'waiting' AND dm.created_at < now() - interval '10 minutes') OR (dm.status = 'active' AND coalesce(dm.started_at, dm.created_at) < now() - interval '10 minutes'))
     ORDER BY dm.created_at ASC, dm.id ASC
     LIMIT 500
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.duel_matches SET status = 'cancelled', finished_at = now() WHERE id = m.id;
    v_m := v_m + 1;
    FOR s IN
      SELECT ds.id, ds.user_id FROM public.duel_sessions ds
        JOIN public.duel_matches dm ON (dm.p1_session_id = ds.id OR dm.p2_session_id = ds.id)
       WHERE dm.id = m.id AND NOT ds.is_bot AND ds.settled_at IS NULL
       ORDER BY ds.id
       FOR UPDATE OF ds
    LOOP
      PERFORM public.pb_settle_duel_session(s.id, s.user_id, 'refund', true);
    END LOOP;
  END LOOP;

  SELECT coalesce(array_agg(q.id ORDER BY q.id), ARRAY[]::uuid[]) INTO v_ids
  FROM (
    SELECT dm.id FROM public.duel_matches dm
     WHERE dm.status = 'active'
       AND dm.finished_at IS NULL
       AND coalesce(dm.started_at, dm.created_at) < now() - interval '75 seconds'
       AND (
         (dm.p1_self IS NOT NULL AND dm.p2_self IS NULL)
         OR (dm.p1_self IS NULL AND dm.p2_self IS NOT NULL)
         OR (dm.p1_self IS NOT NULL AND dm.p2_self IS NOT NULL
             AND coalesce(dm.p1_reported_at, dm.created_at) < now() - interval '30 seconds'
             AND coalesce(dm.p2_reported_at, dm.created_at) < now() - interval '30 seconds')
       )
     ORDER BY dm.id ASC
     LIMIT 50
     FOR UPDATE SKIP LOCKED
  ) q;

  FOREACH v_id IN ARRAY v_ids LOOP
    SELECT CASE WHEN dm.p1_self IS NOT NULL THEN dm.player1_id ELSE dm.player2_id END INTO v_reporter_id
      FROM public.duel_matches dm
     WHERE dm.id = v_id AND dm.status = 'active' AND dm.finished_at IS NULL;
    IF NOT FOUND OR v_reporter_id IS NULL THEN CONTINUE; END IF;
    v_resp := public.pb_report_match_duel(v_reporter_id, v_id, 0, 0, 65, false, false, true);
    IF coalesce((v_resp->>'applied')::boolean, false)
       OR coalesce((v_resp->>'disputed')::boolean, false)
       OR coalesce((v_resp->>'cancelled')::boolean, false) THEN
      v_finalized := v_finalized + 1;
    END IF;
  END LOOP;

  FOR r IN
    SELECT ds.id, ds.user_id FROM public.duel_sessions ds
     WHERE ds.is_bot AND ds.settled_at IS NULL AND ds.created_at < now() - interval '60 minutes'
     ORDER BY ds.created_at ASC
     LIMIT 1000
  LOOP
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

  DELETE FROM public.room_relay_messages WHERE created_at < now() - interval '10 minutes';
  DELETE FROM public.room_relay_participants WHERE last_seen_at < now() - interval '10 minutes';
  DELETE FROM public.bot_webhook_updates WHERE updated_at < now() - interval '7 days';

  RETURN jsonb_build_object('ok', true, 'matchesCancelled', v_m, 'botSessionsClosed', v_b, 'matchesFinalized', v_finalized);
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_room_relay_sync(
  p_user uuid,
  p_room text,
  p_since bigint DEFAULT 0,
  p_outbox jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_since bigint;
  v_baseline bigint;
  v_outbox jsonb := coalesce(p_outbox, '[]'::jsonb);
  v_own_max_id bigint := NULL;
  v_ins_id bigint;
  v_elem jsonb;
  v_returned_max_id bigint;
  v_msgs jsonb;
  v_last_id bigint;
  v_member_count int;
  v_is_member boolean;
  v_was_member boolean;
  v_rejoined boolean;
BEGIN
  IF p_user IS NULL THEN
    raise exception 'bad input';
  END IF;
  IF p_room IS NULL OR p_room !~ '^[a-z0-9]{3,24}$' THEN
    raise exception 'bad room';
  END IF;

  v_since := greatest(0, coalesce(p_since, 0));
  IF jsonb_typeof(v_outbox) IS DISTINCT FROM 'array' OR jsonb_array_length(v_outbox) > 20 THEN
    raise exception 'bad input';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('relay_room:' || p_room, 0));

  DELETE FROM public.room_relay_participants rp
    WHERE rp.room_key = p_room AND rp.last_seen_at < now() - interval '90 seconds';

  DELETE FROM public.room_relay_messages
    WHERE room_key = p_room AND created_at < now() - interval '2 minutes';

  SELECT EXISTS (
    SELECT 1 FROM public.room_relay_participants rp
     WHERE rp.room_key = p_room AND rp.user_id = p_user
  ), (SELECT count(*)::int FROM public.room_relay_participants rp WHERE rp.room_key = p_room)
    INTO v_is_member, v_member_count;

  IF NOT v_is_member AND v_member_count >= 2 THEN
    SELECT greatest(v_since, coalesce(max(m.id), 0)) INTO v_last_id
      FROM public.room_relay_messages m
      WHERE m.room_key = p_room;
    RETURN jsonb_build_object(
      'ok', false, 'error', 'room_full',
      'lastId', coalesce(v_last_id, v_since),
      'messages', '[]'::jsonb
    );
  END IF;

  v_was_member := v_is_member;
  v_rejoined := NOT v_was_member AND v_since > 0;

  INSERT INTO public.room_relay_participants (room_key, user_id, last_seen_at)
  VALUES (p_room, p_user, now())
  ON CONFLICT (room_key, user_id) DO UPDATE SET last_seen_at = now();

  IF v_was_member AND v_since > 0 THEN
    v_baseline := v_since;
  ELSE
    SELECT coalesce(max(m.id), 0) INTO v_baseline
      FROM public.room_relay_messages m
      WHERE m.room_key = p_room;
  END IF;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_outbox) LOOP
    v_ins_id := NULL;
    IF jsonb_typeof(v_elem) = 'object'
       AND jsonb_typeof(v_elem->'t') = 'string'
       AND jsonb_typeof(v_elem->'_rid') = 'string'
       AND length(v_elem->>'_rid') >= 1
       AND length(v_elem->>'_rid') <= 40 THEN
      INSERT INTO public.room_relay_messages (room_key, user_id, msg)
      SELECT p_room, p_user, v_elem
       WHERE NOT EXISTS (
         SELECT 1 FROM public.room_relay_messages m
          WHERE m.room_key = p_room AND m.msg->>'_rid' = v_elem->>'_rid'
       )
      RETURNING id INTO v_ins_id;
      IF v_ins_id IS NOT NULL THEN
        v_own_max_id := greatest(coalesce(v_own_max_id, v_ins_id), v_ins_id);
      END IF;
    END IF;
  END LOOP;

  SELECT max(s.id), coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'msg', s.msg) ORDER BY s.id), '[]'::jsonb)
    INTO v_returned_max_id, v_msgs
    FROM (
      SELECT m.id, m.msg
        FROM public.room_relay_messages m
        WHERE m.room_key = p_room
          AND m.id > v_baseline
          AND m.user_id <> p_user
          AND m.created_at >= now() - interval '2 minutes'
        ORDER BY m.id ASC
        LIMIT 100
    ) s;

  IF v_rejoined THEN
    v_last_id := greatest(v_baseline, coalesce(v_own_max_id, v_baseline));
    v_msgs := '[]'::jsonb;
  ELSIF v_returned_max_id IS NOT NULL THEN
    v_last_id := v_returned_max_id;
  ELSIF v_since = 0 OR NOT v_was_member THEN
    v_last_id := greatest(v_baseline, coalesce(v_own_max_id, v_baseline));
  ELSE
    v_last_id := v_baseline;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'lastId', v_last_id,
    'messages', coalesce(v_msgs, '[]'::jsonb),
    'rejoined', v_rejoined
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_credit_duel_payment(p_payload text, p_charge_id text, p_tg_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  inv record; v_credit record; v_uid uuid; v_left int; v_tg bigint; v_cur_t int;
BEGIN
  SELECT user_id INTO v_uid FROM public.duel_invoices WHERE payload = p_payload;
  IF NOT FOUND OR v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'invoice_not_found'); END IF;

  SELECT telegram_id INTO v_tg FROM public.profiles WHERE id = v_uid FOR UPDATE;
  SELECT * INTO inv FROM public.duel_invoices WHERE payload = p_payload FOR UPDATE;

  IF p_charge_id IS NULL OR length(p_charge_id) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_charge');
  END IF;
  IF v_tg IS NULL OR p_tg_id IS NULL OR v_tg <> p_tg_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'wrong_payer');
  END IF;

  SELECT * INTO v_credit FROM public.duel_payment_credits WHERE charge_id = p_charge_id;
  IF FOUND THEN
    IF v_credit.payload <> p_payload THEN
      RETURN jsonb_build_object('ok', false, 'error', 'charge_used');
    END IF;
    SELECT coalesce(duel_tickets, 0) INTO v_cur_t FROM public.profiles WHERE id = inv.user_id;
    RETURN jsonb_build_object('ok', true, 'already', true, 'tickets', v_credit.tickets, 'duelTickets', v_cur_t);
  END IF;

  IF inv.paid_at IS NOT NULL THEN
    SELECT coalesce(duel_tickets, 0) INTO v_cur_t FROM public.profiles WHERE id = inv.user_id;
    RETURN jsonb_build_object('ok', true, 'already', true, 'tickets', inv.tickets, 'duelTickets', v_cur_t);
  END IF;

  BEGIN
    PERFORM public.pb_ensure_duel_tickets(inv.user_id);
    UPDATE public.profiles SET duel_tickets = least(999, coalesce(duel_tickets, 0) + inv.tickets)
      WHERE id = inv.user_id RETURNING duel_tickets INTO v_left;
    INSERT INTO public.duel_payment_credits (charge_id, payload, user_id, tickets)
      VALUES (p_charge_id, p_payload, inv.user_id, inv.tickets);
    UPDATE public.duel_invoices
      SET paid_at = coalesce(paid_at, now()), charge_id = coalesce(charge_id, p_charge_id)
      WHERE payload = p_payload;
    RETURN jsonb_build_object('ok', true, 'tickets', inv.tickets, 'duelTickets', v_left);
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_credit FROM public.duel_payment_credits
      WHERE charge_id = p_charge_id OR payload = p_payload
      ORDER BY CASE WHEN charge_id = p_charge_id THEN 0 ELSE 1 END LIMIT 1;
    IF FOUND AND v_credit.payload = p_payload THEN
      SELECT coalesce(duel_tickets, 0) INTO v_cur_t FROM public.profiles WHERE id = inv.user_id;
      RETURN jsonb_build_object('ok', true, 'already', true, 'tickets', v_credit.tickets, 'duelTickets', v_cur_t);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'charge_used');
  END;
END
$function$;

DO $acl$
DECLARE
  fn text;
  fns text[] := ARRAY[
    'public.pb_finish_bot_duel(uuid, uuid, text, integer, integer, numeric, boolean)',
    'public.pb_report_match_duel(uuid, uuid, integer, integer, numeric, boolean, boolean, boolean)',
    'public.pb_duel_match_create(uuid, uuid, text, uuid, boolean)',
    'public.pb_duel_match_join(uuid, uuid, uuid, boolean)',
    'public.pb_cleanup_stale_duels()',
    'public.pb_room_relay_sync(uuid, text, bigint, jsonb)',
    'public.pb_credit_duel_payment(text, text, bigint)',
    'public.pb_claim_bot_update(bigint, integer)',
    'public.pb_finish_bot_update(bigint, uuid, boolean, text)'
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
