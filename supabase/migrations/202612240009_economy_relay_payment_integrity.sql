-- Economy, payment, PvP settlement/refund, challenge reward, and relay membership integrity.

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS challenge_reward_day date;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS challenge_reward_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.profiles ALTER COLUMN locale SET DEFAULT 'en';

CREATE UNIQUE INDEX IF NOT EXISTS duel_payment_credits_payload_key
  ON public.duel_payment_credits (payload)
  WHERE payload IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS duel_matches_p1_session_key
  ON public.duel_matches (p1_session_id)
  WHERE p1_session_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS duel_matches_p2_session_key
  ON public.duel_matches (p2_session_id)
  WHERE p2_session_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS challenges_workout_id_key
  ON public.challenges (workout_id)
  WHERE workout_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.room_relay_participants (
  room_key text NOT NULL,
  user_id uuid NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_key, user_id)
);

ALTER TABLE public.room_relay_participants ENABLE ROW LEVEL SECURITY;

DO $acl$
DECLARE r text;
BEGIN
  EXECUTE 'REVOKE ALL ON TABLE public.room_relay_participants FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.room_relay_participants FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT ALL ON TABLE public.room_relay_participants TO service_role';
  END IF;
END
$acl$;

CREATE OR REPLACE FUNCTION public.pb_ensure_duel_tickets(p_uid uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_today date := (now() AT TIME ZONE 'UTC')::date; v_t int; v_day date;
BEGIN
  SELECT duel_tickets, duel_tickets_day INTO v_t, v_day FROM public.profiles WHERE id = p_uid FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF v_day IS DISTINCT FROM v_today THEN
    v_t := greatest(3, coalesce(v_t, 0));
    UPDATE public.profiles SET duel_tickets = v_t, duel_tickets_day = v_today WHERE id = p_uid;
  END IF;
  RETURN coalesce(v_t, 0);
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_apply_duel_player(p_uid uuid, p_ex text, p_delta integer, p_res text, p_reward_ok boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_coins int := 0; v_xp int := 15;
  v_today date := (now() AT TIME ZONE 'UTC')::date;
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
    duel_coins_day = v_today,
    duel_coins_count = CASE WHEN p.duel_coins_day = v_today THEN p.duel_coins_count + 1 ELSE 1 END
  WHERE p.id = p_uid;

  PERFORM public.pb_mark_duel_streak(p_uid);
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
  s record; p record; v_t int; v_sid uuid;
  v_cnt int; v_bot_elo int; v_schedule jsonb;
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

  SELECT count(*) INTO v_cnt FROM public.duel_sessions ds
   WHERE ds.user_id = p_user AND ds.free_daily_bot AND ds.created_at >= now() - interval '24 hours';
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
      IF EXISTS (
        SELECT 1 FROM public.duel_matches dm
         WHERE (dm.p1_session_id = s.id OR dm.p2_session_id = s.id)
           AND dm.status IN ('waiting', 'active')
      ) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'session_already_used');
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
    VALUES (p_match_id, p_ex, p_user, p_stake, 'waiting', v_sid, CASE WHEN p_stake THEN NULL ELSE now() END);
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
      SET player2_id = p_user, p2_session_id = v_sid, status = 'active', started_at = coalesce(started_at, now())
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
    RETURN jsonb_build_object('duelTickets', v_left, 'ticketsDelta', 0, 'alreadySettled', true);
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

  IF inv.paid_at IS NOT NULL THEN
    SELECT coalesce(duel_tickets, 0) INTO v_cur_t FROM public.profiles WHERE id = inv.user_id;
    RETURN jsonb_build_object('ok', true, 'already', true, 'tickets', inv.tickets, 'duelTickets', v_cur_t);
  END IF;

  SELECT * INTO v_credit FROM public.duel_payment_credits WHERE charge_id = p_charge_id;
  IF FOUND THEN
    IF v_credit.payload <> p_payload THEN
      RETURN jsonb_build_object('ok', false, 'error', 'charge_used');
    END IF;
    SELECT coalesce(duel_tickets, 0) INTO v_cur_t FROM public.profiles WHERE id = inv.user_id;
    RETURN jsonb_build_object('ok', true, 'already', true, 'tickets', v_credit.tickets, 'duelTickets', v_cur_t);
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

CREATE OR REPLACE FUNCTION public.pb_refund_duel_ticket(p_session_id uuid, p_uid uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  s record; m record; v_ti jsonb; v_tickets int := 0; v_left int := 0; v_res text;
BEGIN
  SELECT coalesce(duel_tickets, 0) INTO v_tickets FROM public.profiles WHERE id = p_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'duelTickets', 0, 'ticketsDelta', 0);
  END IF;

  SELECT * INTO s FROM public.duel_sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND OR s.user_id <> p_uid THEN
    RETURN jsonb_build_object('ok', true, 'duelTickets', v_tickets, 'ticketsDelta', 0);
  END IF;

  IF s.settled_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'duelTickets', v_tickets, 'ticketsDelta', 0, 'alreadySettled', true);
  END IF;

  SELECT * INTO m FROM public.duel_matches
    WHERE p1_session_id = s.id OR p2_session_id = s.id
    ORDER BY CASE WHEN status IN ('waiting', 'active') THEN 0 ELSE 1 END, created_at DESC
    LIMIT 1;

  IF FOUND AND m.status IN ('waiting', 'active') THEN
    IF m.status = 'active' OR m.player2_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'match_already_started', 'duelTickets', v_tickets, 'ticketsDelta', 0);
    END IF;
    UPDATE public.duel_matches SET status = 'cancelled', finished_at = now()
      WHERE id = m.id AND status = 'waiting' AND player2_id IS NULL;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'match_already_started', 'duelTickets', v_tickets, 'ticketsDelta', 0);
    END IF;
    v_ti := public.pb_settle_duel_session(m.p1_session_id, m.player1_id, 'refund', true);
    IF m.p2_session_id IS NOT NULL THEN
      PERFORM public.pb_settle_duel_session(m.p2_session_id, m.player2_id, 'refund', true);
    END IF;
    SELECT coalesce(duel_tickets, 0) INTO v_left FROM public.profiles WHERE id = p_uid;
    RETURN jsonb_build_object(
      'ok', true, 'matchCancelled', true,
      'duelTickets', coalesce(v_left, v_tickets),
      'ticketsDelta', coalesce((v_ti->>'ticketsDelta')::int, 0)
    );
  END IF;

  IF FOUND AND m.status = 'finished' AND m.elo_applied AND NOT s.is_bot THEN
    IF m.player1_id = p_uid THEN
      v_res := CASE WHEN m.score1 > m.score2 THEN 'win' WHEN m.score1 < m.score2 THEN 'lose' ELSE 'draw' END;
    ELSE
      v_res := CASE WHEN m.score2 > m.score1 THEN 'win' WHEN m.score2 < m.score1 THEN 'lose' ELSE 'draw' END;
    END IF;
    v_ti := public.pb_settle_duel_session(s.id, p_uid, v_res, false);
    SELECT coalesce(duel_tickets, 0) INTO v_left FROM public.profiles WHERE id = p_uid;
    RETURN jsonb_build_object('ok', true, 'alreadySettled', true, 'duelTickets', coalesce(v_left, v_tickets), 'ticketsDelta', coalesce((v_ti->>'ticketsDelta')::int, 0));
  END IF;

  IF s.is_bot THEN
    IF coalesce(s.free_daily_bot, false) THEN
      UPDATE public.duel_sessions SET settled_at = now(), result = 'refund', ticket_delta = 0 WHERE id = s.id;
      RETURN jsonb_build_object('ok', true, 'duelTickets', v_tickets, 'ticketsDelta', 0);
    END IF;
    IF s.created_at < now() - interval '45 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'bot_session_expired_refund', 'duelTickets', v_tickets, 'ticketsDelta', 0);
    END IF;
    UPDATE public.profiles SET duel_tickets = least(999, coalesce(duel_tickets, 0) + 1)
      WHERE id = p_uid RETURNING duel_tickets INTO v_left;
    UPDATE public.duel_sessions SET settled_at = now(), result = 'refund', ticket_delta = 1 WHERE id = s.id;
    RETURN jsonb_build_object('ok', true, 'duelTickets', v_left, 'ticketsDelta', 1);
  END IF;

  v_ti := public.pb_settle_duel_session(s.id, p_uid, 'refund', true);
  SELECT coalesce(duel_tickets, 0) INTO v_left FROM public.profiles WHERE id = p_uid;
  RETURN jsonb_build_object(
    'ok', true, 'duelTickets', coalesce(v_left, v_tickets),
    'ticketsDelta', coalesce((v_ti->>'ticketsDelta')::int, 0)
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

  SELECT (p.duel_coins_day IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date OR p.duel_coins_count < 10) INTO v_rw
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
  v_prev_report_at timestamptz; v_latest_report_at timestamptz; v_forfeit boolean := false;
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

    IF coalesce(p_settle_timeout, false) AND m.status = 'active' THEN
      IF (v_slot = 1 AND m.p1_self IS NULL) OR (v_slot = 2 AND m.p2_self IS NULL) THEN
        IF p_duration_sec IS NOT NULL AND p_duration_sec::text <> 'NaN'
           AND p_duration_sec >= 0 AND p_duration_sec <= 300
           AND p_my_score <= greatest(12, least(300, p_duration_sec) * 1.6 + 5) THEN
          IF v_slot = 1 THEN
            UPDATE public.duel_matches SET p1_self = p_my_score, p1_opp = p_opp_score, duration1 = p_duration_sec, p1_reported_at = now()
              WHERE id = m.id;
          ELSE
            UPDATE public.duel_matches SET p2_self = p_my_score, p2_opp = p_opp_score, duration2 = p_duration_sec, p2_reported_at = now()
              WHERE id = m.id;
          END IF;
          SELECT * INTO m FROM public.duel_matches WHERE id = m.id;
          v_latest_report_at := now();
        END IF;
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
     WHERE dm.status IN ('waiting', 'active') AND dm.created_at < now() - interval '30 minutes'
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

CREATE OR REPLACE FUNCTION public.pb_create_challenge(p_user uuid, p_workout_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  w record; c record; v_code text; v_cnt int; i int := 0;
BEGIN
  PERFORM 1 FROM public.profiles WHERE id = p_user FOR UPDATE;

  SELECT * INTO w FROM public.workouts WHERE id = p_workout_id AND user_id = p_user;
  IF NOT FOUND THEN raise exception 'workout not found'; END IF;
  IF w.reps < 1 OR w.reps > 250 THEN raise exception 'bad workout reps'; END IF;
  IF EXISTS (SELECT 1 FROM public.challenges ch WHERE ch.workout_id = p_workout_id) THEN
    raise exception 'workout_already_challenged';
  END IF;

  SELECT count(*) INTO v_cnt FROM public.challenges ch
    WHERE ch.creator_id = p_user AND ch.created_at > now() - interval '24 hours';
  IF v_cnt >= 12 THEN raise exception 'challenge_limit'; END IF;

  LOOP
    v_code := 'ch_' || left(replace(gen_random_uuid()::text, '-', ''), 10);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.challenges ch WHERE ch.code = v_code);
    i := i + 1; EXIT WHEN i > 20;
  END LOOP;

  INSERT INTO public.challenges (code, creator_id, exercise, creator_reps, workout_id)
  VALUES (v_code, p_user, w.exercise, w.reps, w.id) RETURNING * INTO c;
  RETURN jsonb_build_object('ok', true, 'challenge', to_jsonb(c));
END
$function$;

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
  v_ch_coins int := 0; v_ch_xp int := 0; v_ch_day date; v_ch_cnt int;
  v_utc_day date := (now() AT TIME ZONE 'UTC')::date;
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
            v_ch_coins := 0;
            v_ch_xp := 0;
            if not ch.reward_paid then
              select challenge_reward_day, challenge_reward_count into v_ch_day, v_ch_cnt from public.profiles where id = p_user;
              if not (v_ch_day = v_utc_day and coalesce(v_ch_cnt, 0) >= 3) then
                update public.profiles pr set
                  coins = pr.coins + 60,
                  xp = pr.xp + 50,
                  level = public.pb_level_for_xp(pr.xp + 50),
                  challenge_reward_day = v_utc_day,
                  challenge_reward_count = case when pr.challenge_reward_day = v_utc_day then coalesce(pr.challenge_reward_count, 0) + 1 else 1 end
                where pr.id = p_user;
                v_ch_coins := 60;
                v_ch_xp := 50;
              end if;
              update public.challenges c set reward_paid = true where c.id = ch.id;
            end if;
            v_ch_event := jsonb_build_object('type', v_new_result, 'creatorId', ch.creator_id, 'oppReps', p_reps, 'creatorReps', ch.creator_reps, 'exercise', ch.exercise, 'code', ch.code, 'coins', v_ch_coins, 'xp', v_ch_xp);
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
  v_own_max_id bigint;
  v_returned_max_id bigint;
  v_msgs jsonb;
  v_last_id bigint;
  v_member_count int;
  v_is_member boolean;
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
    WHERE rp.room_key = p_room AND rp.last_seen_at < now() - interval '30 minutes';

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

  INSERT INTO public.room_relay_participants (room_key, user_id, last_seen_at)
  VALUES (p_room, p_user, now())
  ON CONFLICT (room_key, user_id) DO UPDATE SET last_seen_at = now();

  IF v_since = 0 THEN
    SELECT coalesce(max(m.id), 0) INTO v_baseline
      FROM public.room_relay_messages m
      WHERE m.room_key = p_room;
  ELSE
    v_baseline := v_since;
  END IF;

  WITH ins AS (
    INSERT INTO public.room_relay_messages (room_key, user_id, msg)
    SELECT p_room, p_user, elem
      FROM jsonb_array_elements(v_outbox) AS elem
      WHERE jsonb_typeof(elem) = 'object'
        AND jsonb_typeof(elem->'t') = 'string'
        AND jsonb_typeof(elem->'_rid') = 'string'
        AND length(elem->>'_rid') <= 40
    RETURNING id
  )
  SELECT max(ins.id) INTO v_own_max_id FROM ins;

  SELECT max(s.id), coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'msg', s.msg) ORDER BY s.id), '[]'::jsonb)
    INTO v_returned_max_id, v_msgs
    FROM (
      SELECT m.id, m.msg
        FROM public.room_relay_messages m
        WHERE m.room_key = p_room
          AND m.id > v_baseline
          AND m.user_id <> p_user
        ORDER BY m.id ASC
        LIMIT 100
    ) s;

  IF v_returned_max_id IS NOT NULL THEN
    v_last_id := v_returned_max_id;
  ELSIF v_since = 0 THEN
    v_last_id := greatest(v_baseline, coalesce(v_own_max_id, v_baseline));
  ELSE
    v_last_id := v_baseline;
  END IF;

  DELETE FROM public.room_relay_messages
    WHERE room_key = p_room AND created_at < now() - interval '2 minutes';

  RETURN jsonb_build_object(
    'ok', true,
    'lastId', v_last_id,
    'messages', coalesce(v_msgs, '[]'::jsonb)
  );
END
$function$;

DO $acl$
DECLARE
  r text; fn text;
  fns text[] := ARRAY[
    'public.pb_ensure_duel_tickets(uuid)',
    'public.pb_apply_duel_player(uuid, text, integer, text, boolean)',
    'public.pb_daily_bot_start(uuid, uuid, text, integer)',
    'public.pb_duel_start(uuid, uuid, text, boolean, integer)',
    'public.pb_duel_match_create(uuid, uuid, text, uuid, boolean)',
    'public.pb_duel_match_join(uuid, uuid, uuid, boolean)',
    'public.pb_settle_duel_session(uuid, uuid, text, boolean)',
    'public.pb_credit_duel_payment(text, text, bigint)',
    'public.pb_refund_duel_ticket(uuid, uuid)',
    'public.pb_finish_bot_duel(uuid, uuid, text, integer, integer, numeric, boolean)',
    'public.pb_report_match_duel(uuid, uuid, integer, integer, numeric, boolean, boolean, boolean)',
    'public.pb_cleanup_stale_duels()',
    'public.pb_create_challenge(uuid, uuid)',
    'public.pb_record_workout(uuid, text, integer, numeric, text, text, integer, text, uuid)',
    'public.pb_room_relay_sync(uuid, text, bigint, jsonb)'
  ];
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
