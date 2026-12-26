ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS nickname text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS custom_avatar_url text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_nickname_len_check' AND conrelid = 'public.profiles'::regclass) THEN
    ALTER TABLE public.profiles ADD CONSTRAINT profiles_nickname_len_check CHECK (nickname IS NULL OR char_length(nickname) BETWEEN 1 AND 24);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_custom_avatar_url_check' AND conrelid = 'public.profiles'::regclass) THEN
    ALTER TABLE public.profiles ADD CONSTRAINT profiles_custom_avatar_url_check CHECK (custom_avatar_url IS NULL OR (char_length(custom_avatar_url) <= 300 AND custom_avatar_url LIKE 'https://%'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.pb_profile_json(p_uid uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_build_object(
    'id', p.id, 'username', p.username, 'displayName', coalesce(nullif(p.nickname, ''), nullif(p.display_name, ''), p.username),
    'avatarUrl', p.avatar_url, 'avatarKey', p.avatar_key, 'customAvatarUrl', p.custom_avatar_url, 'nickname', p.nickname, 'telegramId', p.telegram_id,
    'xp', p.xp, 'level', p.level, 'coins', p.coins,
    'totalReps', p.total_reps, 'pushBest', p.push_best, 'squatBest', p.squat_best, 'situpBest', p.situp_best,
    'workoutsCount', p.workouts_count, 'elo', p.elo_rating, 'eloPush', p.elo_push, 'eloSquat', p.elo_squat, 'eloSitup', p.elo_situp,
    'gamesPlayed', p.games_played, 'wins', p.wins, 'losses', p.losses,
    'baselines', p.baselines, 'onboarded', p.onboarded,
    'streakCurrent', p.streak_current, 'streakBest', p.streak_best, 'streakFreezes', p.streak_freezes,
    'lastStreakDay', to_char(coalesce(p.last_streak_day, (SELECT max(sd.day) FROM public.streak_days sd WHERE sd.user_id = p.id)), 'YYYY-MM-DD'),
    'streakToday', EXISTS (
      SELECT 1 FROM public.streak_days sd
      WHERE sd.user_id = p.id AND sd.day = public.pb_local_today(p.id)
    ),
    'weekDuels', (
      SELECT count(*)::int FROM public.matches m
      WHERE m.status = 'finished' AND m.finished_at IS NOT NULL
        AND (m.player1_id = p.id OR m.player2_id = p.id)
        AND (m.finished_at AT TIME ZONE coalesce((SELECT t.name FROM pg_timezone_names t WHERE t.name = p.timezone LIMIT 1), 'Europe/Moscow'))::date
            >= (date_trunc('week', public.pb_local_today(p.id)::timestamp))::date
    ),
    'equipped', p.equipped, 'timezone', p.timezone,
    'pushEnabled', p.push_enabled, 'pushHour', p.push_hour, 'botStarted', p.bot_started,
    'leagueTier', p.league_tier, 'weekChestClaimed', p.week_chest_claimed,
    'duelTickets', coalesce(p.duel_tickets, 3)
  ) FROM public.profiles p WHERE p.id = p_uid;
$function$;

CREATE OR REPLACE FUNCTION public.pb_ensure_profile(p_tg_id bigint, p_username text, p_first_name text, p_photo_url text, p_tz text DEFAULT 'Europe/Moscow'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_id uuid; v_base text; v_cand text; v_i int := 0; v_tz text;
begin
  v_tz := case when p_tz in (select name from pg_timezone_names) then p_tz else 'Europe/Moscow' end;
  select p.id into v_id from public.profiles p where p.telegram_id = p_tg_id limit 1;
  if v_id is not null then
    update public.profiles p set
      display_name = coalesce(nullif(p.nickname, ''), nullif(trim(p_first_name), ''), p.display_name),
      avatar_url = coalesce(nullif(p_photo_url, ''), p.avatar_url),
      updated_at = now()
    where p.id = v_id;
    return v_id;
  end if;
  v_base := lower(regexp_replace(coalesce(nullif(p_username,''), 'ogurchik'), '[^a-zA-Z0-9_]', '', 'g'));
  if length(v_base) < 3 then v_base := 'ogurchik'; end if;
  v_base := left(v_base, 20);
  v_cand := v_base;
  while exists(select 1 from public.profiles p where p.username = v_cand) loop
    v_i := v_i + 1;
    v_cand := v_base || '_' || right(abs(p_tg_id)::text, 4) || case when v_i > 1 then v_i::text else '' end;
    exit when v_i > 50;
  end loop;
  begin
    insert into public.profiles (id, username, display_name, avatar_url, telegram_id, timezone, coins, xp, level, streak_freezes)
    values (gen_random_uuid(), v_cand, coalesce(nullif(trim(p_first_name), ''), v_base), nullif(p_photo_url, ''), p_tg_id, v_tz, 150, 0, 1, 1)
    returning id into v_id;
  exception when unique_violation then
    select p.id into v_id from public.profiles p where p.telegram_id = p_tg_id limit 1;
    if v_id is null then
      v_cand := v_base || '_' || encode(gen_random_bytes(3), 'hex');
      insert into public.profiles (id, username, display_name, avatar_url, telegram_id, timezone, coins, xp, level, streak_freezes)
      values (gen_random_uuid(), v_cand, coalesce(nullif(trim(p_first_name), ''), v_base), nullif(p_photo_url, ''), p_tg_id, v_tz, 150, 0, 1, 1)
      returning id into v_id;
    end if;
  end;
  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.pb_set_avatar(p_user uuid, p_avatar_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
declare v_key text;
begin
  if p_avatar_key is not null and p_avatar_key <> '' and p_avatar_key <> all(array['spark','flame','bolt','crown','shield','star','gem','wave','leaf','rocket','sun','moon']) then
    raise exception 'bad avatar';
  end if;
  update public.profiles set avatar_key = nullif(p_avatar_key, ''), custom_avatar_url = null, updated_at = now() where id = p_user returning avatar_key into v_key;
  if not found then raise exception 'profile not found'; end if;
  return jsonb_build_object('ok', true, 'avatarKey', v_key, 'profile', public.pb_profile_json(p_user));
end
$function$;

CREATE OR REPLACE FUNCTION public.pb_set_nickname(p_user uuid, p_nickname text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
declare v_nick text;
begin
  v_nick := regexp_replace(btrim(coalesce(p_nickname, '')), '[[:space:]]+', ' ', 'g');
  if btrim(v_nick) = '' or not (char_length(v_nick) BETWEEN 1 AND 24)
     or v_nick ~ '[[:cntrl:]<>]'
     or v_nick ~ '[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]' then
    raise exception 'bad nickname';
  end if;
  update public.profiles set nickname = v_nick, display_name = v_nick, updated_at = now() where id = p_user;
  if not found then raise exception 'profile not found'; end if;
  return jsonb_build_object('ok', true, 'nickname', v_nick, 'profile', public.pb_profile_json(p_user));
end
$function$;

CREATE OR REPLACE FUNCTION public.pb_set_custom_avatar(p_user uuid, p_url text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_marker text := '/storage/v1/object/public/avatars/' || p_user::text || '/';
  v_pos int;
  v_rest text;
begin
  if p_url is null or char_length(p_url) > 300 or p_url !~ '^https://'
     or p_url not like '%' || v_marker || '%'
     or position('..' in p_url) > 0 then
    raise exception 'bad custom avatar';
  end if;
  v_pos := strpos(p_url, v_marker);
  if v_pos <= 0 then
    raise exception 'bad custom avatar';
  end if;
  v_rest := substr(p_url, v_pos + char_length(v_marker));
  if char_length(v_rest) < 3 or position('/' in v_rest) > 0 then
    raise exception 'bad custom avatar';
  end if;
  update public.profiles set custom_avatar_url = p_url, avatar_key = null, updated_at = now() where id = p_user;
  if not found then raise exception 'profile not found'; end if;
  return jsonb_build_object('ok', true, 'profile', public.pb_profile_json(p_user));
end
$function$;

DO $storage_init$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('avatars', 'avatars', true, 524288, ARRAY['image/jpeg', 'image/png', 'image/webp'])
    ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'avatars bucket SQL init skipped';
END
$storage_init$;

DO $acl$
DECLARE
  fn text;
  fns text[] := ARRAY[
    'public.pb_profile_json(uuid)',
    'public.pb_ensure_profile(bigint,text,text,text,text)',
    'public.pb_set_avatar(uuid,text)',
    'public.pb_set_nickname(uuid,text)',
    'public.pb_set_custom_avatar(uuid,text)'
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
