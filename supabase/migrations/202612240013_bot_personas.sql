-- Random server-chosen bot personas (chloe, david, moisha) baked into server-side bot_schedule.

ALTER TABLE public.duel_sessions ADD COLUMN IF NOT EXISTS bot_persona text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'duel_sessions_bot_persona_check' AND conrelid = 'public.duel_sessions'::regclass) THEN
    ALTER TABLE public.duel_sessions ADD CONSTRAINT duel_sessions_bot_persona_check CHECK (bot_persona IS NULL OR bot_persona IN ('chloe', 'david', 'moisha'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.pb_bot_persona_schedule(p_ex text, p_bot_elo integer, p_level integer, p_persona text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_max int;
  v_ratio numeric;
  v_base_target int;
  v_mult numeric;
  v_loop_max int;
  v_base_step numeric;
  v_ts int;
  v_arr jsonb := '[]'::jsonb;
  i int;
BEGIN
  IF p_persona IS NULL OR p_persona NOT IN ('chloe', 'david', 'moisha') THEN
    RETURN public.pb_generate_bot_schedule(p_ex, p_bot_elo, p_level);
  END IF;
  IF p_ex NOT IN ('push', 'squat', 'situp') THEN raise exception 'bad ex'; END IF;
  v_max := CASE p_ex WHEN 'push' THEN 60 WHEN 'situp' THEN 55 ELSE 85 END;
  v_ratio := least(1, greatest(0, (coalesce(p_bot_elo, 1000) - 400) / 2200.0));
  v_base_target := greatest(10, least(v_max, round(10 + v_ratio * (v_max - 10) + (coalesce(p_level, 1) - 1) * 0.2 + (random() * 4 - 2))::int));
  v_mult := CASE
    WHEN p_persona = 'chloe' AND p_ex = 'push' THEN 1.50
    WHEN p_persona = 'chloe' THEN 0.80
    WHEN p_persona = 'david' THEN 0.82
    ELSE 1.45
  END;
  v_loop_max := least(v_max, greatest(10, round(v_base_target::numeric / v_mult)::int));
  v_base_step := least(5000.0, (54000.0 / greatest(v_base_target, 1)) * v_mult);
  v_ts := 1800 + floor(random() * 1200)::int;
  FOR i IN 1..v_loop_max LOOP
    IF i > 1 THEN
      v_ts := v_ts + greatest(900, floor(v_base_step + (random() * 240 - 120))::int);
    END IF;
    EXIT WHEN v_ts > 57500;
    v_arr := v_arr || to_jsonb(v_ts);
  END LOOP;
  RETURN v_arr;
END
$function$;

REVOKE ALL ON FUNCTION public.pb_bot_persona_schedule(text, integer, integer, text) FROM PUBLIC;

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
  v_bot_persona text;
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
        'botElo', s.bot_elo, 'schedule', coalesce(s.bot_schedule, '[]'::jsonb), 'durationMs', 60000,
        'botPersona', s.bot_persona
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
  v_bot_persona := (ARRAY['chloe', 'david', 'moisha'])[1 + floor(random() * 3)::int];
  v_schedule := public.pb_bot_persona_schedule(p_ex, v_bot_elo, coalesce(p.level, 1), v_bot_persona);
  v_sid := coalesce(p_session_id, gen_random_uuid());

  BEGIN
    INSERT INTO public.duel_sessions (id, user_id, ex, is_bot, bot_elo, bot_schedule, free_daily_bot, bot_persona)
    VALUES (v_sid, p_user, p_ex, true, v_bot_elo, v_schedule, true, v_bot_persona);
  EXCEPTION WHEN unique_violation THEN
    raise exception 'bad session';
  END;

  RETURN jsonb_build_object(
    'ok', true, 'sessionId', v_sid, 'duelTickets', v_t, 'isBot', true, 'dailyFree', true,
    'botElo', v_bot_elo, 'schedule', v_schedule, 'durationMs', 60000, 'botPersona', v_bot_persona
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
  v_bot_persona text;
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
        'durationMs', 60000, 'dailyFree', s.free_daily_bot, 'botPersona', s.bot_persona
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
    v_bot_persona := (ARRAY['chloe', 'david', 'moisha'])[1 + floor(random() * 3)::int];
    v_schedule := public.pb_bot_persona_schedule(p_ex, v_bot_elo, coalesce(p.level, 1), v_bot_persona);
  ELSE
    v_bot_elo := least(2600, greatest(400, coalesce(p_bot_elo, 1000)));
    v_bot_persona := NULL;
    v_schedule := '[]'::jsonb;
  END IF;

  UPDATE public.profiles SET duel_tickets = coalesce(duel_tickets, 0) - 1 WHERE id = p_user RETURNING duel_tickets INTO v_left;
  v_sid := coalesce(p_session_id, gen_random_uuid());
  INSERT INTO public.duel_sessions (id, user_id, ex, is_bot, bot_elo, bot_schedule, bot_persona)
    VALUES (v_sid, p_user, p_ex, coalesce(p_is_bot, false), v_bot_elo, v_schedule, v_bot_persona);

  RETURN jsonb_build_object(
    'ok', true, 'sessionId', v_sid, 'duelTickets', v_left, 'isBot', coalesce(p_is_bot, false),
    'botElo', v_bot_elo, 'schedule', v_schedule, 'durationMs', 60000, 'dailyFree', false,
    'botPersona', v_bot_persona
  );
END
$function$;

DO $acl$
DECLARE
  fn text;
  fns text[] := ARRAY[
    'public.pb_bot_persona_schedule(text, integer, integer, text)',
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
