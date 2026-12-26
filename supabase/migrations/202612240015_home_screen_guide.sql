ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS home_guide_sent_at timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS home_guide_last_attempt_at timestamptz;

CREATE OR REPLACE FUNCTION public.pb_claim_home_guide(p_user uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ok boolean := false;
BEGIN
  UPDATE public.profiles
     SET home_guide_last_attempt_at = now()
   WHERE id = p_user
     AND telegram_id IS NOT NULL
     AND home_guide_sent_at IS NULL
     AND (
       home_guide_last_attempt_at IS NULL
       OR home_guide_last_attempt_at < now() - CASE WHEN bot_started THEN interval '30 seconds' ELSE interval '6 hours' END
     )
  RETURNING true INTO v_ok;
  RETURN coalesce(v_ok, false);
END
$function$;

CREATE OR REPLACE FUNCTION public.pb_mark_home_guide_sent(p_user uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ok boolean := false;
BEGIN
  UPDATE public.profiles
     SET home_guide_sent_at = coalesce(home_guide_sent_at, now()),
         home_guide_last_attempt_at = now()
   WHERE id = p_user
  RETURNING true INTO v_ok;
  RETURN coalesce(v_ok, false);
END
$function$;

DO $acl$
DECLARE
  fn text;
  fns text[] := ARRAY[
    'public.pb_claim_home_guide(uuid)',
    'public.pb_mark_home_guide_sent(uuid)'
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
