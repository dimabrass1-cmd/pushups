import { admin, APP_URL, CORS, getSecret, sendTg, validTz, verifyInitData } from './common.ts';

function isoWeekKey(mondayDateStr: string): string {
  const d = new Date(mondayDateStr + 'T12:00:00Z');
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const weekNo = Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  const kind = type === 'opponent_win' ? `ch_beat_${code}` : `ch_att_${code}`;
  if (type === 'attempt' && ev.notify === false) return;
  const { data: existing } = await db.from('push_log').select('id').eq('kind', kind).limit(1);
  if (existing && existing.length) return;
  const { data: creator } = await db.from('profiles').select('telegram_id, push_enabled, bot_started').eq('id', String(ev.creatorId)).maybeSingle();
  if (!creator || !creator.telegram_id || creator.push_enabled === false || creator.bot_started === false) return;
  const exName = ev.exercise === 'squat' ? 'приседаний' : ev.exercise === 'situp' ? 'подъёмов корпуса' : 'отжиманий';
  const kb = [[{ text: '🥒 Ответить на вызов', web_app: { url: `${APP_URL}?startapp=${code}` } }]];
  let text = '';
  if (type === 'opponent_win') {
    text = `💪 <b>Друг побил твой вызов!</b>\nСделал ${ev.oppReps} ${exName} против твоих ${ev.creatorReps}. Огурчик говорит: «Реванш? Я в тебя верю!»`;
  } else {
    text = `👀 Друг попробовал побить твои ${ev.creatorReps} ${exName}, но остановился на ${ev.oppReps}. Пока твой результат держится!`;
  }
  const r = await sendTg(Number(creator.telegram_id), text, kb);
  if (r.ok) await db.from('push_log').insert({ user_id: String(ev.creatorId), kind });
  if (r.blocked) await db.from('profiles').update({ bot_started: false }).eq('id', String(ev.creatorId));
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const db = admin();

    // Auth: verified Telegram initData HMAC (or isolated dev test account via secret key)
    let uid: string | null = null;
    const initData = String(req.headers.get('x-telegram-init-data') || body.initData || '');
    const devKey = req.headers.get('x-dev-key') || '';
    if (initData) {
      const tgUser = await verifyInitData(initData);
      if (!tgUser) return new Response(JSON.stringify({ ok: false, error: 'bad_init_data' }), { status: 401, headers: CORS });
      const tz = validTz(body.tz);
      const { data, error } = await db.rpc('pb_ensure_profile', {
        p_tg_id: tgUser.id, p_username: tgUser.username || '', p_first_name: tgUser.first_name || '',
        p_photo_url: tgUser.photo_url || '', p_tz: tz,
      });
      if (error || !data) return new Response(JSON.stringify({ ok: false, error: 'profile_error' }), { status: 500, headers: CORS });
      uid = data as string;
      await db.from('profiles').update({ bot_started: true }).eq('id', uid).is('bot_started', false).select('id').then(() => {});
    } else if (devKey && devKey === (await getSecret('dev_login_key'))) {
      const { data } = await db.rpc('pb_ensure_profile', {
        p_tg_id: -990000001, p_username: 'ogur_test', p_first_name: 'Тест Огурчик', p_photo_url: null, p_tz: validTz(body.tz),
      });
      uid = data as string;
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401, headers: CORS });
    }

    const action = String(body.action || 'bootstrap');

    const sendRpc = async (fn: string, args: Record<string, unknown>) => {
      const { data, error } = await db.rpc(fn, args);
      if (error) return Response.json({ ok: false, error: cleanErr(error) }, { headers: CORS });
      return Response.json(data ?? { ok: true }, { headers: CORS });
    };

    switch (action) {
      case 'bootstrap': {
        await db.rpc('pb_bootstrap_prep', { p_uid: uid });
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

        const [questsQ, catQ, ownQ, achQ, wkQ, recentQ, chalQ, resQ, streakWkQ] = await Promise.all([
          db.from('daily_quests').select('*').eq('user_id', uid).eq('day', today),
          db.from('item_catalog').select('*').order('sort'),
          db.from('user_items').select('item_id').eq('user_id', uid),
          db.from('user_achievements').select('code').eq('user_id', uid),
          db.from('workouts').select('day').eq('user_id', uid).gte('day', ws).lte('day', wsEndStr),
          db.from('workouts').select('id, exercise, reps, best_set, duration_sec, created_at').eq('user_id', uid).order('created_at', { ascending: false }).limit(12),
          db.from('challenges').select('*').or(`creator_id.eq.${uid},opponent_id.eq.${uid}`).order('created_at', { ascending: false }).limit(25),
          db.from('league_results').select('*').eq('user_id', uid).order('week_start', { ascending: false }).limit(1),
          db.from('streak_days').select('day, kind').eq('user_id', uid).gte('day', ws).lte('day', wsEndStr),
        ]);
        const weekActiveDays = new Set((wkQ.data || []).map((w: Record<string, unknown>) => w.day)).size;
        const challenges = await attachNames(db, chalQ.data || []);
        const questsRaw = (questsQ.data || []).slice().sort((a, b) => (a.code === 'main' ? -1 : b.code === 'main' ? 1 : a.code === 'easy' ? -1 : 1));
        return Response.json({
          ok: true,
          serverDate: today,
          profile,
          quests: questsRaw.map(mapQuest),
          catalog: catQ.data || [],
          ownedIds: (ownQ.data || []).map((r) => r.item_id),
          unlockedAchievements: (achQ.data || []).map((r) => r.code),
          weekActiveDays,
          weekStreakDays: streakWkQ.data || [],
          weekStart: ws,
          weekChestReady: weekActiveDays >= 4 && profile?.weekChestClaimed !== isoWeekKey(ws),
          weekChestClaimed: profile?.weekChestClaimed === isoWeekKey(ws),
          recentWorkouts: recentQ.data || [],
          challenges,
          lastLeagueResult: (resQ.data && resQ.data[0]) || null,
        }, { headers: CORS });
      }

      case 'record_workout': {
        const reps = Math.round(Math.max(1, Math.min(250, Number(body.reps) || 0)));
        const dur = Math.max(1, Math.min(3600, Number(body.durationSec) || reps));
        const ex = String(body.exercise || 'push');
        const bestSet = Math.round(Math.max(1, Math.min(reps, Number(body.bestSet) || reps)));
        const ctx = ['free', 'daily', 'duel', 'ranked', 'challenge'].includes(String(body.context)) ? String(body.context) : 'free';
        const chCode = body.challengeCode ? String(body.challengeCode).slice(0, 30) : null;
        const { data, error } = await db.rpc('pb_record_workout', {
          p_user: uid, p_ex: ex, p_reps: reps, p_dur: dur, p_source: 'camera', p_context: ctx,
          p_best_set: bestSet, p_challenge_code: chCode,
        });
        if (error) return Response.json({ ok: false, error: cleanErr(error) }, { headers: CORS });
        if (data?.challengeEvent) await notifyChallengeEvent(db, data.challengeEvent);
        return Response.json(data, { headers: CORS });
      }

      case 'claim_quest':
        return await sendRpc('pb_claim_quest', { p_user: uid, p_code: String(body.code || 'main') });
      case 'buy_item':
        return await sendRpc('pb_buy_item', { p_user: uid, p_item: String(body.itemId || '') });
      case 'equip_item':
        return await sendRpc('pb_equip_item', { p_user: uid, p_slot: String(body.slot || ''), p_item: body.itemId ? String(body.itemId) : null });
      case 'buy_freeze':
        return await sendRpc('pb_buy_freeze', { p_user: uid });
      case 'use_recovery':
        return await sendRpc('pb_use_recovery', { p_user: uid });
      case 'calibrate':
        return await sendRpc('pb_calibrate', {
          p_user: uid, p_push: Number(body.push) || 8, p_squat: Number(body.squat) || 10, p_situp: Number(body.situp) || 10,
        });
      case 'save_settings':
        return await sendRpc('pb_save_settings', {
          p_user: uid, p_tz: String(body.tz || 'Europe/Moscow'), p_push_enabled: body.pushEnabled !== false, p_push_hour: Number(body.pushHour) || 19,
        });
      case 'weekly_chest':
        return await sendRpc('pb_weekly_chest', { p_user: uid });
      case 'create_challenge': {
        if (!UUID_RE.test(String(body.workoutId || ''))) return Response.json({ ok: false, error: 'bad_workout' }, { headers: CORS });
        return await sendRpc('pb_create_challenge', { p_user: uid, p_workout_id: String(body.workoutId) });
      }
      case 'get_challenge': {
        const code = String(body.code || '');
        if (!/^ch_[a-f0-9]{10}$/.test(code)) return Response.json({ ok: false, error: 'bad_code' }, { headers: CORS });
        const { data } = await db.from('challenges').select('*').eq('code', code).maybeSingle();
        if (!data) return Response.json({ ok: false, error: 'not_found' }, { headers: CORS });
        const arr = await attachNames(db, [data]);
        return Response.json({ ok: true, challenge: arr[0] }, { headers: CORS });
      }
      case 'report_duel': {
        const oppPid = body.oppPid && UUID_RE.test(String(body.oppPid)) ? String(body.oppPid) : null;
        return await sendRpc('pb_report_duel', {
          p_user: uid, p_room: String(body.room || ''), p_ex: String(body.ex || 'push'),
          p_my_score: Number(body.myScore) || 0, p_opp_score: Number(body.oppScore) || 0,
          p_opp_pid: oppPid, p_submit: body.submit !== false,
        });
      }
      case 'duel_history': {
        const { data } = await db.from('matches').select('id, player1_id, player2_id, winner_id, score1, score2, ex, finished_at')
          .or(`player1_id.eq.${uid},player2_id.eq.${uid}`).eq('status', 'finished').order('finished_at', { ascending: false }).limit(15);
        const ids = new Set<string>();
        for (const m of data || []) ids.add(String(m.player1_id === uid ? m.player2_id : m.player1_id));
        const names: Record<string, string> = {};
        if (ids.size) {
          const { data: ps } = await db.from('profiles').select('id, display_name, username').in('id', Array.from(ids));
          for (const p of ps || []) names[p.id] = p.display_name || p.username;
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
              opponentName: names[oppId] || 'Соперник', finishedAt: m.finished_at,
            };
          }),
        }, { headers: CORS });
      }
      case 'get_league': {
        const { data: cohortId } = await db.rpc('pb_ensure_league', { p_uid: uid });
        await db.rpc('pb_refresh_league_points', { p_uid: uid });
        const { data: members } = await db.from('league_members').select('user_id, points, tier, updated_at')
          .eq('cohort_id', String(cohortId)).order('points', { ascending: false }).order('updated_at', { ascending: true }).limit(30);
        const uids = (members || []).map((m) => m.user_id);
        const pmap: Record<string, Record<string, unknown>> = {};
        if (uids.length) {
          const { data: ps } = await db.from('profiles').select('id, display_name, username, avatar_url, level, equipped').in('id', uids);
          for (const p of ps || []) pmap[p.id] = p;
        }
        const { data: prof } = await db.rpc('pb_profile_json', { p_uid: uid });
        const rows = (members || []).map((m, idx) => {
          const p = pmap[m.user_id] || {};
          return {
            userId: m.user_id, rank: idx + 1, points: m.points,
            name: p.display_name || p.username || 'Огурчик', avatarUrl: p.avatar_url || null,
            level: p.level || 1, equipped: p.equipped || {}, isMe: m.user_id === uid,
          };
        });
        const now = new Date();
        const nextMon = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        nextMon.setUTCDate(nextMon.getUTCDate() + ((8 - (nextMon.getUTCDay() || 7)) % 7 || 7));
        const { data: lastRes } = await db.from('league_results').select('*').eq('user_id', uid).order('week_start', { ascending: false }).limit(1);
        return Response.json({
          ok: true, cohortId, tier: prof?.leagueTier || 0, rows,
          size: rows.length, promotionSlots: 7, demotionSlots: rows.length >= 10 ? 4 : 0,
          nextResetAt: nextMon.toISOString(), lastResult: lastRes && lastRes[0] || null,
        }, { headers: CORS });
      }
      case 'events': {
        const list = Array.isArray(body.events) ? body.events.slice(0, 25) : [{ name: body.name, props: body.props || {} }];
        const rows = list
          .filter((e: Record<string, unknown>) => e && /^[a-z0-9_]{2,40}$/.test(String(e.name || '')))
          .map((e: Record<string, unknown>) => ({ user_id: uid, name: String(e.name), props: JSON.stringify(e.props || {}).slice(0, 4000) ? (e.props || {}) : {} }));
        if (rows.length) await db.from('events').insert(rows);
        return Response.json({ ok: true, count: rows.length }, { headers: CORS });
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

