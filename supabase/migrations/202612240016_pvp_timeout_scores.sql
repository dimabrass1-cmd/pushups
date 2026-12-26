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
    RETURN public.pb_duel_match_response(m.id, p_user, true, false, false, false, v_own_delta, v_own_tdelta)
      || CASE WHEN (m.p1_self IS NULL OR m.p2_self IS NULL) AND NOT coalesce(m.surrender1, false) AND NOT coalesce(m.surrender2, false) THEN jsonb_build_object('forfeit', true) ELSE '{}'::jsonb END;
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
          v_s1 := m.p1_self;
          v_s2 := coalesce(m.p1_opp, 0);
        ELSE
          v_s1 := coalesce(m.p2_opp, 0);
          v_s2 := m.p2_self;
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

  -- Shared settlement for surrender, mutually consistent normal reports, and one-sided timeout settled from reporter's reported pair.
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

DO $acl$
DECLARE
  fn text := 'public.pb_report_match_duel(uuid, uuid, integer, integer, numeric, boolean, boolean, boolean)';
  r text;
BEGIN
  EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', fn);
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %I', fn, r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
  END IF;
END
$acl$;
