-- Rollback for 202612240013_bot_personas.sql.
-- Restores exact pre-0013 pb_daily_bot_start and pb_duel_start bodies from 0009
-- (with their service_role-only ACLs), then drops pb_bot_persona_schedule and
-- duel_sessions.bot_persona. Idempotent; leaves bot_schedule and user rows untouched
-- so in-flight bot matches still settle.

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

DO $acl$
DECLARE
  fn text;
  fns text[] := ARRAY[
    'public.pb_daily_bot_start(uuid, uuid, text, integer)',
    'public.pb_duel_start(uuid, uuid, text, boolean, integer)'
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

DROP FUNCTION IF EXISTS public.pb_bot_persona_schedule(text, integer, integer, text);
ALTER TABLE public.duel_sessions DROP CONSTRAINT IF EXISTS duel_sessions_bot_persona_check;
ALTER TABLE public.duel_sessions DROP COLUMN IF EXISTS bot_persona;
