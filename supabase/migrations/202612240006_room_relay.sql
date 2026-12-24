CREATE TABLE IF NOT EXISTS public.room_relay_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_key text NOT NULL,
  user_id uuid NOT NULL,
  msg jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS room_relay_messages_room_id_idx
  ON public.room_relay_messages (room_key, id);

ALTER TABLE public.room_relay_messages ENABLE ROW LEVEL SECURITY;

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

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text, 19));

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

  -- Deliver only the oldest 100 opponent rows above the baseline. For an ongoing poll
  -- (v_since > 0), lastId must be the max id of the RETURNED subset only: advancing it to
  -- the room-wide max (or our own just-inserted higher ids) would skip opponent messages.
  -- On the initial p_since = 0 sync, no opponent messages above v_baseline existed before
  -- our insert, so advancing lastId past our own inserted rows is safe and moves the cursor.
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

DO $do$
DECLARE r text; seq_name text;
BEGIN
  REVOKE ALL ON public.room_relay_messages FROM PUBLIC;

  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.room_relay_messages FROM %I', r);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT SELECT, INSERT, DELETE ON public.room_relay_messages TO service_role';
    seq_name := pg_get_serial_sequence('public.room_relay_messages', 'id');
    IF seq_name IS NOT NULL THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO service_role', seq_name);
    END IF;
  END IF;

  EXECUTE 'REVOKE EXECUTE ON FUNCTION public.pb_room_relay_sync(uuid, text, bigint, jsonb) FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.pb_room_relay_sync(uuid, text, bigint, jsonb) FROM %I', r);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.pb_room_relay_sync(uuid, text, bigint, jsonb) TO service_role';
  END IF;
END
$do$;
