DROP FUNCTION IF EXISTS public.pb_claim_home_guide(uuid);
DROP FUNCTION IF EXISTS public.pb_mark_home_guide_sent(uuid);
ALTER TABLE public.profiles DROP COLUMN IF EXISTS home_guide_sent_at, DROP COLUMN IF EXISTS home_guide_last_attempt_at;
