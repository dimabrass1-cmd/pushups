-- Persistent cron cursor state and idempotent global ACL guardrails.

CREATE TABLE IF NOT EXISTS public.cron_state (
  key text PRIMARY KEY,
  value text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cron_state ENABLE ROW LEVEL SECURITY;

ALTER FUNCTION public.update_profiles_updated_at() SET search_path TO 'pg_catalog', 'public';

CREATE INDEX IF NOT EXISTS duel_sessions_user_created_idx ON public.duel_sessions(user_id, created_at DESC);

REVOKE ALL ON TABLE public.cron_state FROM PUBLIC, anon, authenticated;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

GRANT ALL ON TABLE public.cron_state TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
