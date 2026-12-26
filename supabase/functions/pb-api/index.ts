import { admin, APP_URL, CORS, getSecret, sendTg, validTz, verifyInitData } from '../_shared/common.ts';
import { challengeNotification, parsePushLocale } from '../_shared/pushMessages.ts';
import { buildInvoiceCopy } from './invoiceCopy.ts';
import { maybeSendHomeGuide } from './homeGuide.ts';
import {
  createEventRateLimiter,
  isValidEventName,
  isValidRelayRoom,
  isValidUuid,
  parseBotFinishRequest,
  parseWorkoutRequest,
  sanitizeEventProps,
  sanitizeRelayOutbox,
  validateDuelScores,
} from './validation.mjs';

function isoWeekKey(mondayDateStr: string): string {
  const d = new Date(mondayDateStr + 'T12:00:00Z');
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const weekNo = Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHALLENGE_COLS = 'id, code, exercise, creator_id, opponent_id, creator_reps, best_opp_reps, status, result, winner_id, created_at, expires_at';

const uidCache = new Map<string, { uid: string; exp: number }>();
const UID_CACHE_TTL = 10 * 60 * 1000;
const leaguePointsRefreshedAt = new Map<string, number>();
const allowEvent = createEventRateLimiter({ limit: 30, windowMs: 60000 });
const allowRelaySync = createEventRateLimiter({ limit: 160, windowMs: 60000 });

function createUidLimiter(limit: number, windowMs: number, maxKeys = 5000): (uid: string) => boolean {
  const hits = new Map<string, number[]>();
  return (uid: string, now = Date.now()) => {
    const recent = (hits.get(uid) || []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.delete(uid);
      hits.set(uid, recent);
      return false;
    }
    recent.push(now);
    hits.set(uid, recent);
    if (hits.size > maxKeys) {
      for (const [k, list] of hits) {
        if (!list.length || now - list[list.length - 1] >= windowMs) hits.delete(k);
      }
      while (hits.size > maxKeys) {
        const oldest = hits.keys().next().value;
        if (oldest === undefined) break;
        hits.delete(oldest);
      }
    }
    return true;
  };
}

const allowDuelInvoice = createUidLimiter(10, 10 * 60 * 1000);
const allowAnticheatLog = createUidLimiter(5, 60000);
const allowDuelRefund = createUidLimiter(20, 60000);
const AVATAR_PRESET_KEYS = new Set(['spark', 'flame', 'bolt', 'crown', 'shield', 'star', 'gem', 'wave', 'leaf', 'rocket', 'sun', 'moon']);
const allowNicknameChange = createUidLimiter(15, 10 * 60 * 1000);
const allowAvatarUpload = createUidLimiter(15, 10 * 60 * 1000);
let avatarsBucketReady = false;

function badRequest(error: string) {
  return Response.json({ ok: false, error }, { status: 400, headers: CORS });
}

async function saveProfileLocale(db: ReturnType<typeof admin>, uid: string, lang: unknown): Promise<void> {
  const locale = parsePushLocale(lang);
  if (!locale) return;
  try {
    const { error } = await db.from('profiles').update({ locale }).eq('id', uid);
    if (error) console.error('profile locale update failed', error);
  } catch (e) {
    console.error('profile locale update error', e);
  }
}

function mapQuest(q: Record<string, unknown>) {
  return {
    code: q.code,
    kind: q.kind,
    exercise: q.exercise,
    target: q.target,
    progress: q.progress,
    xpReward: q.xp_reward,
    coinReward: q.coin_reward,
    leaguePts: q.league_pts,
    claimed: q.claimed,
    completed: Number(q.progress) >= Number(q.target),
  };
}

function cleanErr(e: unknown): string {
  const msg = String((e as { message?: string })?.message || e || 'error');
  const known = [
    'not_enough_coins', 'already_owned', 'not_for_sale', 'freeze_full', 'already_done', 'already_recovery',
    'recovery_limit', 'chest_not_ready', 'chest_already_claimed', 'already claimed', 'quest not complete',
    'quest not found', 'challenge_limit', 'workout not found', 'bad duration', 'bad reps', 'not_a_participant',
    'no_duel_tickets', 'bad session', 'bad result', 'bad room', 'bad ex', 'session_settled', 'daily_bot_limit',
    'bad match state', 'bad match', 'bad clientId', 'bad exercise', 'bad bestSet', 'bad input', 'rate_limited',
    'bad challenge exercise', 'bad challenge context',
    'match_already_started', 'session_already_used', 'workout_already_challenged', 'bot_session_expired_refund',
    'bad custom avatar', 'bad avatar', 'bad nickname',
  ];
  for (const k of known) if (msg.includes(k)) return k;
  return 'server_error';
}

async function attachNames(db: ReturnType<typeof admin>, list: Array<Record<string, unknown>>) {
  const ids = new Set<string>();
  for (const c of list) {
    if (c.creator_id) ids.add(String(c.creator_id));
    if (c.opponent_id) ids.add(String(c.opponent_id));
    if (c.winner_id) ids.add(String(c.winner_id));
  }
  const map: Record<string, Record<string, unknown>> = {};
  if (ids.size) {
    const { data } = await db.from('profiles').select('id, display_name, username, avatar_url').in('id', Array.from(ids));
    for (const p of data || []) map[p.id] = p;
  }
  return list.map((c) => ({
    id: c.id,
    code: c.code,
    exercise: c.exercise,
    creatorReps: c.creator_reps,
    bestOppReps: c.best_opp_reps,
    status: c.status,
    result: c.result,
    winnerId: c.winner_id,
    creatorId: c.creator_id,
    opponentId: c.opponent_id,
    createdAt: c.created_at,
    expiresAt: c.expires_at,
    creatorName: map[String(c.creator_id)]?.display_name || map[String(c.creator_id)]?.username || 'Огурчик',
    opponentName: c.opponent_id ? (map[String(c.opponent_id)]?.display_name || map[String(c.opponent_id)]?.username || 'Соперник') : null,
    winnerName: c.winner_id ? (map[String(c.winner_id)]?.display_name || '—') : null,
  }));
}

async function notifyChallengeEvent(db: ReturnType<typeof admin>, ev: Record<string, unknown>) {
  if (!ev || !ev.creatorId) return;
  const code = String(ev.code || '');
  const type = String(ev.type || '');
  if (!code) return;
  const kind = type === 'opponent_win' ? `ch_beat_${code}` : type === 'draw' ? `ch_draw_${code}` : `ch_att_${code}`;
  if (type === 'attempt' && ev.notify === false) return;
  const { data: existing } = await db.from('push_log').select('id').eq('kind', kind).limit(1);
  if (existing && existing.length) return;
  const { data: creator } = await db.from('profiles').select('telegram_id, push_enabled, bot_started, locale').eq('id', String(ev.creatorId)).maybeSingle();
  if (!creator || !creator.telegram_id || creator.push_enabled === false || creator.bot_started === false) return;
  const msg = challengeNotification(creator.locale, type, {
    oppReps: ev.oppReps,
    creatorReps: ev.creatorReps,
    exercise: ev.exercise,
  });
  const kb = [[{ text: msg.button, web_app: { url: `${APP_URL}?startapp=${code}` } }]];
  const r = await sendTg(Number(creator.telegram_id), msg.text, kb);
  if (r.ok) await db.from('push_log').insert({ user_id: String(ev.creatorId), kind });
  if (r.blocked) await db.from('profiles').update({ bot_started: false }).eq('id', String(ev.creatorId));
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const db = admin();

    // Auth: verified Telegram initData HMAC (or isolated dev test account via secret key)
    const action = String(body.action || 'bootstrap');
    let uid: string | null = null;
    const initData = String(req.headers.get('x-telegram-init-data') || body.initData || '');
    const devKey = req.headers.get('x-dev-key') || '';
    if (initData) {
      const tgUser = await verifyInitData(initData);
      if (!tgUser) return new Response(JSON.stringify({ ok: false, error: 'bad_init_data' }), { status: 401, headers: CORS });
      const cacheKey = 'tg:' + String(tgUser.id);
      const cached = uidCache.get(cacheKey);
      if (cached && cached.exp > Date.now()) {
        uid = cached.uid;
      } else {
        const { data, error } = await db.rpc('pb_ensure_profile', {
          p_tg_id: tgUser.id, p_username: tgUser.username || '', p_first_name: tgUser.first_name || '',
          p_photo_url: tgUser.photo_url || '', p_tz: validTz(body.tz),
        });
        if (error || !data) return new Response(JSON.stringify({ ok: false, error: 'profile_error' }), { status: 500, headers: CORS });
        uid = data as string;
        uidCache.set(cacheKey, { uid, exp: Date.now() + UID_CACHE_TTL });
      }
    } else if (devKey && devKey === (await getSecret('dev_login_key'))) {
      const cached = uidCache.get('dev');
      if (cached && cached.exp > Date.now()) {
        uid = cached.uid;
      } else {
        const { data } = await db.rpc('pb_ensure_profile', {
          p_tg_id: -990000001, p_username: 'ogur_test', p_first_name: 'Тест Огурчик', p_photo_url: null, p_tz: validTz(body.tz),
        });
        uid = data as string;
        uidCache.set('dev', { uid, exp: Date.now() + UID_CACHE_TTL });
      }
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401, headers: CORS });
    }

    const sendRpc = async (fn: string, args: Record<string, unknown>) => {
      const { data, error } = await db.rpc(fn, args);
      if (error) return Response.json({ ok: false, error: cleanErr(error) }, { headers: CORS });
      return Response.json(data ?? { ok: true }, { headers: CORS });
    };

    switch (action) {
      case 'bootstrap': {
        await Promise.all([
          db.rpc('pb_bootstrap_prep', { p_uid: uid }),
          saveProfileLocale(db, uid, body.lang),
        ]);
        const { data: profile } = await db.rpc('pb_profile_json', { p_uid: uid });
        const tz = validTz(profile?.timezone);
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        const dayNum = new Date(today + 'T12:00:00Z').getUTCDay() || 7;
        const wsDate = new Date(today + 'T00:00:00Z');
        wsDate.setUTCDate(wsDate.getUTCDate() - (dayNum - 1));
        const ws = wsDate.toISOString().slice(0, 10);
        const wsEnd = new Date(wsDate);
        wsEnd.setUTCDate(wsEnd.getUTCDate() + 6);
        const wsEndStr = wsEnd.toISOString().slice(0, 10);
        const yDate = new Date(today + 'T12:00:00Z');
        yDate.setUTCDate(yDate.getUTCDate() - 1);
        const yesterday = yDate.toISOString().slice(0, 10);

        const rawSrc = String(body.source || '');
        const acqSrc = /^[a-zA-Z0-9_-]{1,40}$/.test(rawSrc) ? rawSrc : null;
        const [questsQ, achQ, wkQ, recentQ, chalQ, yesterdayQ, leagueWinsQ, leagueTop3Q, chalWinsQ] = await Promise.all([
          db.from('daily_quests').select('code, kind, exercise, target, progress, xp_reward, coin_reward, league_pts, claimed').eq('user_id', uid).eq('day', today),
          db.from('user_achievements').select('code').eq('user_id', uid),
          db.from('workouts').select('day').eq('user_id', uid).gte('day', ws).lte('day', wsEndStr),
          db.from('workouts').select('id, exercise, reps, best_set, duration_sec, created_at').eq('user_id', uid).order('created_at', { ascending: false }).limit(8),
          db.from('challenges').select(CHALLENGE_COLS).or(`creator_id.eq.${uid},opponent_id.eq.${uid}`).order('created_at', { ascending: false }).limit(15),
          db.from('workouts').select('exercise, reps').eq('user_id', uid).eq('day', yesterday),
          db.from('league_results').select('*', { count: 'exact', head: true }).eq('user_id', uid).eq('rank', 1),
          db.from('league_results').select('*', { count: 'exact', head: true }).eq('user_id', uid).lte('rank', 3),
          db.from('challenges').select('*', { count: 'exact', head: true }).eq('winner_id', uid).eq('status', 'completed'),
          db.rpc('pb_touch_active', { p_uid: uid, p_day: today, p_source: acqSrc }),
        ]);
        const weekActiveDays = new Set((wkQ.data || []).map((w: Record<string, unknown>) => w.day)).size;
        const challenges = await attachNames(db, chalQ.data || []);
        const questsRaw = (questsQ.data || []).slice().sort((a, b) => (a.code === 'main' ? -1 : b.code === 'main' ? 1 : a.code === 'easy' ? -1 : 1));
        const mainQuest = questsRaw.find((q) => q.code === 'main');
        const mainEx = mainQuest?.exercise ? String(mainQuest.exercise) : 'any';
        const yesterdayReps = (yesterdayQ.data || [])
          .filter((w) => mainEx === 'any' || w.exercise === mainEx)
          .reduce((sum, w) => sum + (Number(w.reps) || 0), 0);
        const response = Response.json({
          ok: true,
          serverDate: today,
          profile,
          quests: questsRaw.map(mapQuest),
          unlockedAchievements: (achQ.data || []).map((r) => r.code),
          weekActiveDays,
          weekStart: ws,
          weekChestReady: weekActiveDays >= 4 && profile?.weekChestClaimed !== isoWeekKey(ws),
          weekChestClaimed: profile?.weekChestClaimed === isoWeekKey(ws),
          recentWorkouts: recentQ.data || [],
          yesterdayReps,
          achievementStats: {
            leagueWins: Number(leagueWinsQ.count) || 0,
            leagueTop3: Number(leagueTop3Q.count) || 0,
            challengeWins: Number(chalWinsQ.count) || 0,
          },
          challenges,
        }, { headers: CORS });
        try {
          await maybeSendHomeGuide(db, {
            uid,
            tgId: typeof profile?.telegramId === 'number' ? profile.telegramId : null,
            lang: body.lang,
            platform: typeof body.platform === 'string' && /^[a-z0-9_-]{1,24}$/i.test(body.platform) ? body.platform.toLowerCase() : undefined,
            appUrl: APP_URL,
          });
        } catch {}
        return response;
      }

      case 'record_workout': {
        const parsed: any = parseWorkoutRequest(body);
        if (!parsed.ok) {
          if (allowAnticheatLog(uid)) {
            try {
              await db.from('anticheat_events').insert({
                user_id: uid,
                kind: 'invalid_workout_request',
                ex: typeof body.exercise === 'string' ? body.exercise.slice(0, 20) : null,
                reps: typeof body.reps === 'number' && Number.isFinite(body.reps) ? Math.trunc(body.reps) : null,
                duration_sec: typeof body.durationSec === 'number' && Number.isFinite(body.durationSec) ? body.durationSec : null,
                meta: { reason: String(parsed.error || 'invalid').slice(0, 120) },
              });
            } catch (e) {
              console.error('anticheat log failed', e);
            }
          }
          return badRequest(parsed.error);
        }
        const w = parsed.value;
        const pSource = (w.context === 'duel' || w.context === 'ranked') ? 'duel' : w.context === 'challenge' ? 'challenge' : 'camera';
        const { data, error } = await db.rpc('pb_record_workout', {
          p_user: uid, p_ex: w.exercise, p_reps: w.reps, p_dur: w.durationSec, p_source: pSource, p_context: w.context,
          p_best_set: w.bestSet, p_challenge_code: w.challengeCode, p_client_id: w.clientId,
        });
        if (error) {
          const clean = cleanErr(error);
          try {
            await db.from('anticheat_events').insert({
              user_id: uid,
              kind: 'workout_rpc_error',
              ex: w.exercise,
              reps: w.reps,
              duration_sec: w.durationSec,
              meta: { reason: clean, message: String((error as { message?: string })?.message || '').slice(0, 200) },
            });
          } catch (e) {
            console.error('anticheat log failed', e);
          }
          if (['bad reps', 'bad duration', 'bad exercise', 'bad bestSet', 'bad clientId', 'bad input', 'bad challenge exercise', 'bad challenge context'].includes(clean)) {
            return badRequest(clean);
          }
          return Response.json({ ok: false, error: clean }, { headers: CORS });
        }
        if (data && data.ok === false && data.error === 'rate_limited') {
          return Response.json({ ok: false, error: 'rate_limited', retryAfterSec: Number(data.retryAfterSec) || 60 }, { status: 429, headers: CORS });
        }
        if (!data?.duplicate && data?.challengeEvent) await notifyChallengeEvent(db, data.challengeEvent);
        return Response.json(data, { headers: CORS });
      }

      case 'track_event': {
        if (!isValidEventName(body.name)) return badRequest('bad event');
        if (!allowEvent(uid)) return Response.json({ ok: false, error: 'rate_limited' }, { status: 429, headers: CORS });
        const props = sanitizeEventProps(body.props);
        const { error } = await db.from('events').insert({ user_id: uid, name: body.name, props });
        if (error) return Response.json({ ok: false, error: 'server_error' }, { headers: CORS });
        return Response.json({ ok: true }, { headers: CORS });
      }

      case 'room_relay_sync': {
        if (!allowRelaySync(uid)) return Response.json({ ok: false, error: 'rate_limited' }, { status: 429, headers: CORS });
        if (!isValidRelayRoom(body.room)) return badRequest('bad room');
        const sinceId = body.sinceId === undefined || body.sinceId === null ? 0 : body.sinceId;
        if (typeof sinceId !== 'number' || !Number.isSafeInteger(sinceId) || sinceId < 0) return badRequest('bad input');
        const outbox = sanitizeRelayOutbox(body.outbox === undefined ? [] : body.outbox, 20);
        if (outbox === null) return badRequest('bad input');
        const { data, error } = await db.rpc('pb_room_relay_sync', {
          p_user: uid, p_room: body.room, p_since: sinceId, p_outbox: outbox,
        });
        if (error) {
          console.error('room_relay_sync rpc error', error);
          return Response.json({ ok: false, error: 'server_error' }, { status: 500, headers: CORS });
        }
        if (data && typeof data === 'object' && !Array.isArray(data) && (data as Record<string, unknown>).ok === false) {
          const d = data as Record<string, unknown>;
          return Response.json({ ...d, ok: false, messages: [], lastId: Number(d.lastId) || 0 }, { headers: CORS });
        }
        return Response.json(data ?? { ok: false, error: 'server_error' }, { headers: CORS });
      }

      case 'claim_quest':
        return await sendRpc('pb_claim_quest', { p_user: uid, p_code: String(body.code || 'main') });
      case 'buy_freeze':
        return await sendRpc('pb_buy_freeze', { p_user: uid });
      case 'use_recovery':
        return await sendRpc('pb_use_recovery', { p_user: uid });
      case 'calibrate':
        return await sendRpc('pb_calibrate', {
          p_user: uid, p_push: Number(body.push) || 8, p_squat: Number(body.squat) || 10, p_situp: Number(body.situp) || 10,
        });
      case 'save_settings': {
        const [res] = await Promise.all([
          sendRpc('pb_save_settings', {
            p_user: uid, p_tz: String(body.tz || 'Europe/Moscow'), p_push_enabled: body.pushEnabled !== false, p_push_hour: Number(body.pushHour) || 19,
          }),
          saveProfileLocale(db, uid, body.lang),
        ]);
        return res;
      }
      case 'set_avatar': {
        const raw = body.avatarKey;
        let avatarKey: string | null = null;
        if (raw !== null && raw !== undefined && raw !== '') {
          if (typeof raw !== 'string' || !AVATAR_PRESET_KEYS.has(raw)) return badRequest('bad avatar');
          avatarKey = raw;
        }
        return await sendRpc('pb_set_avatar', { p_user: uid, p_avatar_key: avatarKey });
      }
      case 'set_nickname': {
        if (typeof body.nickname !== 'string') return badRequest('bad nickname');
        const clean = body.nickname.trim().replace(/\s+/gu, ' ');
        const len = [...clean].length;
        // eslint-disable-next-line no-control-regex
        if (len < 1 || len > 24 || /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF<>]/u.test(clean)) {
          return badRequest('bad nickname');
        }
        if (!allowNicknameChange(uid)) return Response.json({ ok: false, error: 'rate_limited' }, { status: 429, headers: CORS });
        return await sendRpc('pb_set_nickname', { p_user: uid, p_nickname: clean });
      }
      case 'upload_avatar': {
        const rawDataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
        const match = rawDataUrl.length <= 750000
          ? rawDataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/)
          : null;
        if (!match) return badRequest('bad avatar image');
        let bytes: Uint8Array;
        try {
          const bin = atob(match[2]);
          bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        } catch {
          return badRequest('bad avatar image');
        }
        if (bytes.length < 64 || bytes.length > 524288) return badRequest('bad avatar image');
        let ext = '';
        let contentType = '';
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
          ext = 'jpg';
          contentType = 'image/jpeg';
        } else if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
          ext = 'png';
          contentType = 'image/png';
        } else if (
          bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
          bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
        ) {
          ext = 'webp';
          contentType = 'image/webp';
        } else {
          return badRequest('bad avatar image');
        }
        if (!allowAvatarUpload(uid)) return Response.json({ ok: false, error: 'rate_limited' }, { status: 429, headers: CORS });

        if (!avatarsBucketReady) {
          try {
            const { error: bErr } = await db.storage.createBucket('avatars', {
              public: true, fileSizeLimit: 524288, allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
            });
            if (!bErr || /already exists|duplicate/i.test(String(bErr.message || ''))) avatarsBucketReady = true;
          } catch {
            // upload below will surface storage errors
          }
        }

        const fileName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
        const objectPath = `${uid}/${fileName}`;
        try {
          if (!db.storage) throw new Error('no storage');
          const { error: upErr } = await db.storage.from('avatars').upload(objectPath, new Blob([bytes], { type: contentType }), {
            contentType, cacheControl: '31536000', upsert: false,
          });
          if (upErr) {
            console.error('avatar upload storage failed', upErr.message || 'error');
            return Response.json({ ok: false, error: 'avatar_upload_failed' }, { headers: CORS });
          }
        } catch (e) {
          console.error('avatar upload storage failed', (e as { message?: string })?.message || 'error');
          return Response.json({ ok: false, error: 'avatar_upload_failed' }, { headers: CORS });
        }

        const { data: pubData } = db.storage.from('avatars').getPublicUrl(objectPath);
        const publicUrl = pubData?.publicUrl;
        let urlOk = false;
        if (typeof publicUrl === 'string' && publicUrl.length <= 300) {
          try {
            const u = new URL(publicUrl);
            urlOk = u.protocol === 'https:' && u.hostname.endsWith('.supabase.co') &&
              u.pathname.startsWith('/storage/v1/object/public/avatars/') && u.pathname.includes('/' + uid + '/');
          } catch {
            urlOk = false;
          }
        }
        if (!urlOk) return Response.json({ ok: false, error: 'avatar_upload_failed' }, { headers: CORS });

        const { data, error } = await db.rpc('pb_set_custom_avatar', { p_user: uid, p_url: publicUrl });
        if (error) return Response.json({ ok: false, error: cleanErr(error) }, { headers: CORS });
        try {
          const { data: files } = await db.storage.from('avatars').list(uid, { limit: 50, sortBy: { column: 'name', order: 'asc' } });
          const names = (files || []).map((f: { name?: unknown }) => f?.name).filter((n: unknown): n is string => typeof n === 'string').sort();
          const stale = names.slice(0, Math.max(0, names.length - 3));
          if (stale.length) await db.storage.from('avatars').remove(stale.map((n: string) => `${uid}/${n}`));
        } catch {
          // best-effort cleanup of old avatars
        }
        return Response.json(data ?? { ok: true }, { headers: CORS });
      }
      case 'weekly_chest':
        return await sendRpc('pb_weekly_chest', { p_user: uid });
      case 'create_challenge': {
        if (!UUID_RE.test(String(body.workoutId || ''))) return Response.json({ ok: false, error: 'bad_workout' }, { headers: CORS });
        return await sendRpc('pb_create_challenge', { p_user: uid, p_workout_id: String(body.workoutId) });
      }
      case 'get_challenge': {
        const code = String(body.code || '');
        if (!/^ch_[a-f0-9]{10}$/.test(code)) return Response.json({ ok: false, error: 'bad_code' }, { headers: CORS });
        const { data } = await db.from('challenges').select(CHALLENGE_COLS).eq('code', code).maybeSingle();
        if (!data) return Response.json({ ok: false, error: 'not_found' }, { headers: CORS });
        const arr = await attachNames(db, [data]);
        return Response.json({ ok: true, challenge: arr[0] }, { headers: CORS });
      }
      case 'report_duel': {
        if (!isValidUuid(body.matchId)) return Response.json({ ok: false, error: 'bad match' }, { status: 400, headers: CORS });
        const scores: any = validateDuelScores(body.myScore, body.oppScore);
        if (!scores.ok) return badRequest(scores.error);
        const durationSec = body.durationSec === undefined ? 0 : body.durationSec;
        if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec < 0 || durationSec > 3600) {
          return badRequest('bad duration');
        }
        return await sendRpc('pb_report_match_duel', {
          p_user: uid, p_match_id: body.matchId, p_my_score: scores.myScore, p_opp_score: scores.oppScore,
          p_duration_sec: durationSec, p_surrender: body.surrender === true,
          p_submit: body.submit !== false, p_settle_timeout: body.settleTimeout === true,
        });
      }
      case 'create_duel_match': {
        const ex = body.ex;
        if (typeof ex !== 'string' || !['push', 'squat', 'situp'].includes(ex)) return badRequest('bad ex');
        if (body.matchId !== undefined && body.matchId !== null && !isValidUuid(body.matchId)) return badRequest('bad match');
        if (body.sessionId !== undefined && body.sessionId !== null && !isValidUuid(body.sessionId)) return badRequest('bad session');
        return await sendRpc('pb_duel_match_create', {
          p_user: uid, p_match_id: body.matchId || crypto.randomUUID(), p_ex: ex,
          p_session_id: body.sessionId || null, p_stake: body.stake !== false,
        });
      }
      case 'join_duel_match': {
        if (!isValidUuid(body.matchId)) return badRequest('bad match');
        if (body.sessionId !== undefined && body.sessionId !== null && !isValidUuid(body.sessionId)) return badRequest('bad session');
        return await sendRpc('pb_duel_match_join', {
          p_user: uid, p_match_id: body.matchId, p_session_id: body.sessionId || null,
          p_stake: typeof body.stake === 'boolean' ? body.stake : null,
        });
      }
      case 'start_duel': {
        const sessionId = body.sessionId && UUID_RE.test(String(body.sessionId)) ? String(body.sessionId) : null;
        const ex = String(body.ex || 'push');
        if (!sessionId || body.isBot !== true) return badRequest('bad session');
        if (!['push', 'squat', 'situp'].includes(ex)) return badRequest('bad ex');
        return await sendRpc('pb_duel_start', {
          p_user: uid, p_session_id: sessionId, p_ex: ex,
          p_is_bot: true, p_bot_elo: 1000,
        });
      }
      case 'start_daily_bot': {
        const sessionId = body.sessionId && UUID_RE.test(String(body.sessionId)) ? String(body.sessionId) : null;
        const ex = String(body.ex || 'push');
        if (!sessionId) return badRequest('bad session');
        if (!['push', 'squat', 'situp'].includes(ex)) return badRequest('bad ex');
        return await sendRpc('pb_daily_bot_start', {
          p_user: uid, p_session_id: sessionId, p_ex: ex,
          p_bot_elo: 1000,
        });
      }
      case 'finish_bot_duel': {
        const sessionId = body.sessionId && UUID_RE.test(String(body.sessionId)) ? String(body.sessionId) : null;
        const ex = String(body.ex || 'push');
        if (!sessionId) return badRequest('bad session');
        if (!['push', 'squat', 'situp'].includes(ex)) return badRequest('bad ex');
        const parsed: any = parseBotFinishRequest(body);
        if (!parsed.ok) return badRequest(parsed.error);
        return await sendRpc('pb_finish_bot_duel', {
          p_user: uid, p_session_id: sessionId, p_ex: ex,
          p_my_score: parsed.value.myScore, p_opp_score: 0,
          p_duration_sec: parsed.value.durationSec, p_surrender: parsed.value.surrender,
        });
      }
      case 'settle_duel_ticket': {
        const sessionId = body.sessionId && UUID_RE.test(String(body.sessionId)) ? String(body.sessionId) : null;
        if (!sessionId) return Response.json({ ok: false, error: 'bad session' }, { headers: CORS });
        if (!allowDuelRefund(uid)) {
          return Response.json({ ok: false, error: 'rate_limited', retryAfterSec: 60 }, { status: 429, headers: CORS });
        }
        return await sendRpc('pb_refund_duel_ticket', { p_session_id: sessionId, p_uid: uid });
      }
      case 'get_duel_tickets': {
        const { data: t, error: tErr } = await db.rpc('pb_ensure_duel_tickets', { p_uid: uid });
        if (tErr || typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
          console.error('pb_ensure_duel_tickets failed', (tErr as { code?: string } | null | undefined)?.code || 'bad_result');
          return Response.json({ ok: false, error: 'server_error' }, { status: 500, headers: CORS });
        }
        return Response.json({ ok: true, duelTickets: t }, { headers: CORS });
      }
      case 'create_duel_invoice': {
        const pack = body.pack === undefined ? 5 : body.pack;
        if (pack !== 5 && pack !== 15) return badRequest('bad pack');
        if (!allowDuelInvoice(uid)) {
          return Response.json({ ok: false, error: 'rate_limited', retryAfterSec: 60 }, { status: 429, headers: CORS });
        }
        const tickets = pack;
        const stars = pack === 15 ? 120 : 50;
        const copy = buildInvoiceCopy(pack === 15 ? 15 : 5, body.lang);
        const payload = 'duel_' + crypto.randomUUID().replace(/-/g, '');
        const { error: insErr } = await db.from('duel_invoices').insert({ payload, user_id: uid, tickets, stars });
        if (insErr) {
          console.error('duel_invoices insert failed', insErr);
          return Response.json({ ok: false, error: 'server_error' }, { headers: CORS });
        }
        const token = await getSecret('bot_token');
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 10000);
        try {
          const res = await fetch(`https://api.telegram.org/bot${token}/createInvoiceLink`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctrl.signal,
            body: JSON.stringify({
              title: copy.title,
              description: copy.description,
              payload,
              provider_token: '',
              currency: 'XTR',
              prices: [{ label: copy.label, amount: stars }],
            }),
          });
          const j: any = await res.json().catch(() => ({}));
          if (j.ok && j.result) {
            return Response.json({ ok: true, invoiceLink: String(j.result), payload, tickets, stars }, { headers: CORS });
          }
          console.error('createInvoiceLink failed', typeof j?.error_code === 'number' ? j.error_code : 'telegram_error');
          return Response.json({ ok: false, error: 'invoice_create_failed' }, { headers: CORS });
        } catch (e) {
          console.error('createInvoiceLink error', (e as { name?: string })?.name || 'Error');
          return Response.json({ ok: false, error: 'invoice_create_failed' }, { headers: CORS });
        } finally {
          clearTimeout(timer);
        }
      }
      case 'get_duel_invoice_status': {
        const payload = typeof body.payload === 'string' ? body.payload : '';
        if (!/^duel_[0-9a-f]{32}$/.test(payload)) return badRequest('bad invoice');
        const { data, error } = await db.from('duel_invoices')
          .select('payload, tickets, paid_at')
          .eq('payload', payload)
          .eq('user_id', uid)
          .maybeSingle();
        if (error) {
          console.error('duel invoice status failed', error);
          return Response.json({ ok: false, error: 'server_error' }, { status: 500, headers: CORS });
        }
        if (!data) return Response.json({ ok: false, error: 'invoice_not_found' }, { status: 404, headers: CORS });
        return Response.json({ ok: true, payload: data.payload, paid: Boolean(data.paid_at), tickets: data.tickets }, { headers: CORS });
      }
      case 'duel_history': {
        const { data } = await db.from('matches').select('id, player1_id, player2_id, winner_id, score1, score2, ex, finished_at, is_bot, room')
          .or(`player1_id.eq.${uid},player2_id.eq.${uid}`).eq('status', 'finished').order('finished_at', { ascending: false }).limit(8);
        const ids = new Set<string>();
        const botSessionIds = new Set<string>();
        const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        for (const m of data || []) {
          if (!m.is_bot) {
            ids.add(String(m.player1_id === uid ? m.player2_id : m.player1_id));
          } else if (typeof m.room === 'string' && m.room.startsWith('bot_')) {
            const sid = m.room.slice(4);
            if (uuidRe.test(sid)) botSessionIds.add(sid);
          }
        }
        const names: Record<string, string> = {};
        if (ids.size) {
          const { data: ps } = await db.from('profiles').select('id, display_name, username').in('id', Array.from(ids));
          for (const p of ps || []) names[p.id] = p.display_name || p.username;
        }
        const botPersonas: Record<string, string> = {};
        if (botSessionIds.size) {
          const { data: sessions, error: botPersonaError } = await db.from('duel_sessions')
            .select('id, bot_persona').in('id', Array.from(botSessionIds));
          if (!botPersonaError) {
            for (const s of sessions || []) {
              if (typeof s.bot_persona === 'string' && s.bot_persona) botPersonas[String(s.id)] = s.bot_persona;
            }
          }
        }
        return Response.json({
          ok: true,
          history: (data || []).map((m) => {
            const iAmP1 = m.player1_id === uid;
            const oppId = String(iAmP1 ? m.player2_id : m.player1_id);
            const myS = Number(iAmP1 ? m.score1 : m.score2) || 0;
            const opS = Number(iAmP1 ? m.score2 : m.score1) || 0;
            return {
              id: m.id, ex: m.ex, myScore: myS, oppScore: opS,
              result: myS > opS ? 'win' : myS < opS ? 'lose' : 'draw',
              isBot: Boolean(m.is_bot),
              botPersona: m.is_bot ? (botPersonas[String(m.room || '').slice(4)] || null) : null,
              opponentName: m.is_bot ? null : (names[oppId] || null), finishedAt: m.finished_at,
            };
          }),
        }, { headers: CORS });
      }
      case 'get_league': {
        if (body.tier !== undefined && body.tier !== null &&
            !(typeof body.tier === 'number' && Number.isInteger(body.tier) && body.tier >= 0 && body.tier <= 4)) {
          return badRequest('bad league tier');
        }
        const hasTierParam = body.tier !== undefined && body.tier !== null;
        const { data: cohortId } = await db.rpc('pb_ensure_league', { p_uid: uid });
        const nowMs = Date.now();
        const lastRefresh = leaguePointsRefreshedAt.get(uid) || 0;
        const minRefreshInterval = body.refreshPoints === true ? 20000 : 60000;
        if (nowMs - lastRefresh >= minRefreshInterval) {
          leaguePointsRefreshedAt.delete(uid);
          leaguePointsRefreshedAt.set(uid, nowMs);
          if (leaguePointsRefreshedAt.size > 5000) {
            for (const [k, ts] of leaguePointsRefreshedAt) {
              if (nowMs - ts >= 60000) leaguePointsRefreshedAt.delete(k);
            }
            while (leaguePointsRefreshedAt.size > 5000) {
              const oldest = leaguePointsRefreshedAt.keys().next().value;
              if (oldest === undefined) break;
              leaguePointsRefreshedAt.delete(oldest);
            }
          }
          await db.rpc('pb_refresh_league_points', { p_uid: uid });
        }
        const nowD = new Date();
        const utcDay = nowD.getUTCDay() || 7;
        const monday = new Date(Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth(), nowD.getUTCDate() - (utcDay - 1)));
        const ws = monday.toISOString().slice(0, 10);
        const nextMon = new Date(monday);
        nextMon.setUTCDate(nextMon.getUTCDate() + 7);

        const { data: members } = await db.from('league_members').select('user_id, points, tier, updated_at')
          .eq('cohort_id', String(cohortId)).order('points', { ascending: false }).order('updated_at', { ascending: true }).limit(30);
        const ownMembers = members || [];
        const myCohortId = String(cohortId || '');
        let ownMemberTier = Number(ownMembers.find((m) => m.user_id === uid)?.tier ?? -1);
        if (ownMemberTier < 0) {
          const { data: myRow } = await db.from('league_members').select('tier')
            .eq('cohort_id', String(cohortId)).eq('user_id', uid).maybeSingle();
          ownMemberTier = Number(myRow?.tier ?? 0);
        }
        const myTier = Number.isFinite(ownMemberTier) ? ownMemberTier : 0;
        const targetTier = hasTierParam ? body.tier : myTier;

        const { data: tierRows } = await db.from('league_members').select('cohort_id')
          .eq('week_start', ws).eq('tier', targetTier).limit(2000);
        const countMap = new Map<string, number>();
        for (const r of tierRows || []) {
          const id = typeof r?.cohort_id === 'string' ? r.cohort_id : '';
          if (id) countMap.set(id, (countMap.get(id) || 0) + 1);
        }
        const sortedCohortIds = Array.from(countMap.keys()).sort((a, b) => {
          if (a === myCohortId && b !== myCohortId) return -1;
          if (b === myCohortId && a !== myCohortId) return 1;
          const dc = (countMap.get(b) || 0) - (countMap.get(a) || 0);
          return dc !== 0 ? dc : (a < b ? -1 : a > b ? 1 : 0);
        });
        let cohorts = sortedCohortIds.slice(0, 30).map((id) => ({
          cohortId: id, size: countMap.get(id) || 0, isMine: id === myCohortId,
        }));
        if (cohorts.length === 0 && targetTier === myTier && myCohortId) {
          cohorts = [{ cohortId: myCohortId, size: ownMembers.length, isMine: true }];
        }

        const wantedCohort = typeof body.cohortId === 'string' ? body.cohortId : '';
        let selectedCohortId = '';
        if (wantedCohort && countMap.has(wantedCohort)) {
          selectedCohortId = wantedCohort;
        } else if (!hasTierParam || targetTier === myTier) {
          selectedCohortId = myCohortId;
        } else if (sortedCohortIds.length > 0) {
          selectedCohortId = sortedCohortIds[0];
        } else {
          selectedCohortId = '';
        }

        let displayMembers: Array<Record<string, any>> = [];
        if (selectedCohortId && selectedCohortId === myCohortId) {
          displayMembers = ownMembers;
        } else if (selectedCohortId) {
          const { data: selMembers } = await db.from('league_members').select('user_id, points, tier, updated_at')
            .eq('cohort_id', selectedCohortId).eq('week_start', ws).eq('tier', targetTier)
            .order('points', { ascending: false }).order('updated_at', { ascending: true }).limit(30);
          displayMembers = selMembers || [];
        }

        const uids = displayMembers.map((m) => m.user_id);
        const pmap: Record<string, Record<string, unknown>> = {};
        if (uids.length) {
          const { data: ps } = await db.from('profiles').select('id, display_name, username, level, avatar_url, avatar_key, custom_avatar_url').in('id', uids);
          for (const p of ps || []) pmap[p.id] = p;
        }
        const displayedTier = hasTierParam ? targetTier : ownMemberTier;
        const rows = displayMembers.map((m, idx) => {
          const p = pmap[m.user_id] || {};
          return {
            userId: m.user_id, rank: idx + 1, points: m.points,
            name: p.display_name || p.username || 'Огурчик',
            level: p.level || 1, isMe: m.user_id === uid,
            avatarKey: typeof p.avatar_key === 'string' ? p.avatar_key : null,
            avatarUrl: typeof p.custom_avatar_url === 'string' && p.custom_avatar_url ? p.custom_avatar_url : (typeof p.avatar_url === 'string' ? p.avatar_url : null),
          };
        });
        const size = hasTierParam
          ? (selectedCohortId === myCohortId ? Math.max(ownMembers.length, rows.length) : (countMap.get(selectedCohortId) ?? rows.length))
          : rows.length;
        const { data: lastRes } = await db.from('league_results').select('*').eq('user_id', uid).order('week_start', { ascending: false }).limit(1);
        return Response.json({
          ok: true, cohortId: selectedCohortId, tier: displayedTier, rows,
          size, promotionSlots: 7, demotionSlots: rows.length >= 10 ? 4 : 0,
          nextResetAt: nextMon.toISOString(), lastResult: lastRes && lastRes[0] || null,
          myCohortId, myTier,
          isMyCohort: Boolean(selectedCohortId) && selectedCohortId === myCohortId,
          isOwnTier: displayedTier === myTier,
          cohorts,
        }, { headers: CORS });
      }
      case 'mark_bot_check':
        return Response.json({ ok: true, botStarted: true }, { headers: CORS });
      default:
        return Response.json({ ok: false, error: 'unknown_action' }, { headers: CORS });
    }
  } catch (e) {
    console.error('pb-api error', e);
    return Response.json({ ok: false, error: 'internal' }, { status: 500, headers: CORS });
  }
});

