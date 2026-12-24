import { admin, APP_URL, getSecret, localDateStr, localHour, sendTg, validTz } from '../_shared/common.ts';
import { fetchKeysetPages } from './pagination.ts';
import {
  habitMessages,
  playDuelButton,
  streakRiskMessage,
  weeklyLeagueNotification,
} from '../_shared/pushMessages.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok');
  const secret = await getSecret('cron_secret');
  if (!secret || req.headers.get('x-cron-secret') !== secret) {
    return new Response(JSON.stringify({ ok: false, error: 'forbidden' }), { status: 403 });
  }
  const db = admin();
  let pushesSent = 0;

  // 1. Weekly league settlement + result notifications (respect local daytime)
  const { data: settledCount } = await db.rpc('pb_settle_leagues');
  const { data: pendingRes } = await db.from('league_results').select('*').eq('notified', false).limit(200);
  if (pendingRes && pendingRes.length) {
    const uids = Array.from(new Set(pendingRes.map((r) => r.user_id)));
    const { data: ps } = await db.from('profiles').select('id, telegram_id, timezone, push_enabled, bot_started, locale').in('id', uids);
    const pmap: Record<string, Record<string, unknown>> = {};
    for (const p of ps || []) pmap[p.id] = p;
    for (const r of pendingRes) {
      const p = pmap[r.user_id];
      if (!p || !p.telegram_id || p.push_enabled === false || p.bot_started === false) {
        await db.from('league_results').update({ notified: true }).eq('user_id', r.user_id).eq('week_start', r.week_start);
        continue;
      }
      const tz = validTz(p.timezone);
      const hr = localHour(tz);
      if (hr < 10 || hr >= 20) continue;
      const msg = weeklyLeagueNotification(p.locale, {
        rank: r.rank,
        cohortSize: r.cohort_size,
        coins: r.coins_awarded,
        tierBefore: Number(r.tier_before) || 0,
        tierAfter: Number(r.tier_after) || 0,
      });
      const res = await sendTg(Number(p.telegram_id), msg.text, [[{ text: msg.button, web_app: { url: `${APP_URL}#/league` } }]]);
      if (res.ok) {
        pushesSent++;
        await db.from('league_results').update({ notified: true }).eq('user_id', r.user_id).eq('week_start', r.week_start);
      } else if (res.blocked) {
        await db.from('profiles').update({ bot_started: false }).eq('id', r.user_id);
        await db.from('league_results').update({ notified: true }).eq('user_id', r.user_id).eq('week_start', r.week_start);
      }
    }
  }

  // 2. Daily habit & streak-risk pushes
  const saveCursor = async (value: string) => {
    const { error } = await db.from('cron_state').upsert(
      { key: 'daily_push_cursor', value, updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    );
    if (error) throw new Error('cursor_save_failed');
  };

  let startAfter: string | null = null;
  const { data: cursorRow, error: cursorErr } = await db.from('cron_state').select('value').eq('key', 'daily_push_cursor').maybeSingle();
  if (cursorErr) {
    console.error('cron cursor read failed');
    return new Response(JSON.stringify({ ok: false, error: 'cron_cursor_read_failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
  startAfter = cursorRow?.value ? String(cursorRow.value) : null;

  let users: Array<Record<string, any>>;
  try {
    const res = await fetchKeysetPages<Record<string, any>>(
      async (afterId, limit) => {
        let q = db.from('profiles')
          .select('id, telegram_id, timezone, push_enabled, push_hour, bot_started, streak_current, last_habit_push_date, streak_risk_push_date, locale')
          .eq('push_enabled', true).eq('bot_started', true).not('telegram_id', 'is', null);
        if (afterId) q = q.gt('id', afterId);
        return await q.order('id', { ascending: true }).limit(limit);
      },
      {
        pageSize: 1000,
        maxPages: 50,
        startAfter,
        onPage: async (lastId) => {
          await saveCursor(lastId);
        },
      },
    );
    users = res.items;
    if (res.completed) await saveCursor('');
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'unknown';
    console.error('profiles pagination failed', msg);
    const errorCode = msg === 'cursor_save_failed' ? 'cron_cursor_error' : 'profiles_page_failed';
    return new Response(JSON.stringify({ ok: false, error: errorCode }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }

  const toSend: Array<{ u: Record<string, unknown>; kind: 'habit' | 'risk'; today: string }> = [];
  for (const u of users || []) {
    const tz = validTz(u.timezone);
    const hr = localHour(tz);
    if (hr < 8 || hr >= 22) continue; // quiet hours
    const today = localDateStr(tz);
    const habitHour = Math.max(8, Math.min(21, Number(u.push_hour) || 19));
    const habitDue = hr === habitHour && u.last_habit_push_date !== today;
    const riskDue = hr === 21 && !habitDue && Number(u.streak_current) >= 2 && u.streak_risk_push_date !== today;
    if (habitDue || riskDue) toSend.push({ u, kind: habitDue ? 'habit' : 'risk', today });
  }

  if (toSend.length) {
    const uids = toSend.map((x) => String(x.u.id));
    const dates = Array.from(new Set(toSend.map((x) => x.today)));
    const { data: sd } = await db.from('streak_days').select('user_id, day').in('user_id', uids).in('day', dates);
    const trainedSet = new Set((sd || []).map((w) => `${w.user_id}_${w.day}`));

    // Send sequentially in small chunks to respect Telegram rate limits (<= ~25 msg/s)
    for (let i = 0; i < toSend.length; i += 15) {
      const chunk = toSend.slice(i, i + 15);
      await Promise.all(chunk.map(async (item) => {
        const { u, kind, today } = item;
        const key = `${u.id}_${today}`;
        const trained = trainedSet.has(key);
        if (trained) {
          // Streak already secured today (duel or recovery/freeze): mark day handled so evening risk won't nag either
          const upd: Record<string, unknown> = {};
          if (kind === 'habit' || localHour(validTz(u.timezone)) === Number(u.push_hour || 19)) upd.last_habit_push_date = today;
          if (localHour(validTz(u.timezone)) >= 19) upd.streak_risk_push_date = today;
          await db.from('profiles').update(upd).eq('id', String(u.id));
          return;
        }
        const streak = Number(u.streak_current) || 0;
        let text = '';
        if (kind === 'risk') {
          text = streakRiskMessage(u.locale, streak);
        } else {
          const variants = habitMessages(u.locale, streak);
          const seed = (String(u.id).charCodeAt(0) + today.charCodeAt(8) * 31) % variants.length;
          text = variants[seed];
        }
        const res = await sendTg(Number(u.telegram_id), text, [[{ text: playDuelButton(u.locale), web_app: { url: `${APP_URL}?startapp=duel#/duel` } }]]);
        if (res.ok) {
          pushesSent++;
          const upd: Record<string, unknown> = {};
          if (kind === 'habit') upd.last_habit_push_date = today;
          else upd.streak_risk_push_date = today;
          await db.from('profiles').update(upd).eq('id', String(u.id));
          await db.from('push_log').insert({ user_id: String(u.id), kind: `push_${kind}` });
        } else if (res.blocked) {
          await db.from('profiles').update({ bot_started: false }).eq('id', String(u.id));
        }
      }));
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  return new Response(JSON.stringify({ ok: true, settledCohorts: settledCount || 0, pushesSent }), { status: 200, headers: { 'Content-Type': 'application/json' } });
});
