import { admin, APP_URL, esc, getSecret, LEAGUE_TIERS, localDateStr, localHour, plural, sendTg, validTz } from './common.ts';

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
    const { data: ps } = await db.from('profiles').select('id, telegram_id, timezone, push_enabled, bot_started').in('id', uids);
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
      const after = LEAGUE_TIERS[Math.max(0, Math.min(4, r.tier_after))];
      let text = `🏆 <b>Итоги недели в лиге!</b>\nМесто: <b>#${r.rank}</b> из ${r.cohort_size}. Награда: +${r.coins_awarded} монет.`;
      if (r.tier_after > r.tier_before) text = `🏆 <b>Повышение в лиге!</b>\nТы занял <b>#${r.rank}</b> место и перешёл в <b>${after.icon} ${after.name}</b>! Награда: +${r.coins_awarded} монет.`;
      else if (r.rank === 1) text = `👑 <b>Ты — чемпион недели!</b> Первое место в лиге и +${r.coins_awarded} монет на счету. Огурчик гордится!`;
      else if (r.tier_after < r.tier_before) text = `📉 Лига пересобралась: прошлая неделя — #${r.rank}. Всё можно вернуть за неделю — Огурчик верит! Бонус: +${r.coins_awarded} монет.`;
      const res = await sendTg(Number(p.telegram_id), text, [[{ text: '🏆 Открыть лигу', web_app: { url: `${APP_URL}#/league` } }]]);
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
  const { data: users } = await db.from('profiles')
    .select('id, telegram_id, timezone, push_enabled, push_hour, bot_started, streak_current, last_habit_push_date, streak_risk_push_date')
    .eq('push_enabled', true).eq('bot_started', true).not('telegram_id', 'is', null).limit(2000);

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
    const { data: wk } = await db.from('workouts').select('user_id, day').in('user_id', uids).in('day', dates);
    const trainedSet = new Set((wk || []).map((w) => `${w.user_id}_${w.day}`));
    const { data: quests } = await db.from('daily_quests').select('user_id, day, target, progress, exercise').eq('code', 'main').in('user_id', uids).in('day', dates);
    const qmap: Record<string, Record<string, unknown>> = {};
    for (const q of quests || []) qmap[`${q.user_id}_${q.day}`] = q;

    // Send sequentially in small chunks to respect Telegram rate limits (<= ~25 msg/s)
    for (let i = 0; i < toSend.length; i += 15) {
      const chunk = toSend.slice(i, i + 15);
      await Promise.all(chunk.map(async (item) => {
        const { u, kind, today } = item;
        const key = `${u.id}_${today}`;
        const trained = trainedSet.has(key);
        const q = qmap[key];
        const remaining = q ? Math.max(1, Number(q.target) - Number(q.progress)) : null;
        if (trained) {
          // Already trained: no reminder needed; mark day handled so evening risk won't nag either
          const upd: Record<string, unknown> = {};
          if (kind === 'habit' || localHour(validTz(u.timezone)) === Number(u.push_hour || 19)) upd.last_habit_push_date = today;
          if (localHour(validTz(u.timezone)) >= 19) upd.streak_risk_push_date = today;
          await db.from('profiles').update(upd).eq('id', String(u.id));
          return;
        }
        const streak = Number(u.streak_current) || 0;
        let text = '';
        if (kind === 'risk') {
          text = `🥒 <b>Серия ${streak} ${plural(streak, 'день', 'дня', 'дней')} под угрозой!</b>\nОгурчик не хочет её терять. Сделай ${remaining && remaining <= 40 ? remaining : 'несколько'} повторений до конца дня — и завтра продолжим.`;
        } else {
          const variants = [
            `🥒 Огурчик размялся и ждёт тебя! ${remaining ? `Осталось всего <b>${remaining}</b> повторений до цели дня.` : 'Пора закрыть цель дня.'}`,
            streak > 0
              ? `🔥 Серия <b>${streak} ${plural(streak, 'день', 'дня', 'дней')}</b> держится благодаря тебе. Поддержим её сегодня? Начни с малого — я посчитаю!`
              : `💪 Новый день — новая цель! Отжимания с камерой, Огурчик на связи. Проверим, сколько сегодня сделаешь?`,
            `🏋️ План на сегодня простой: ${q ? `${q.target} повторений цели` : 'один честный подход'}. Я уже в повязке и готов считать.`,
          ];
          const seed = (String(u.id).charCodeAt(0) + today.charCodeAt(8) * 31) % variants.length;
          text = variants[seed];
        }
        const res = await sendTg(Number(u.telegram_id), text, [[{ text: '💪 Начать тренировку', web_app: { url: `${APP_URL}?startapp=train` } }]]);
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

void esc;
