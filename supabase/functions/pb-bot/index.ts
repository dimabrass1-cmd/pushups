import { admin, APP_URL, getSecret } from './common.ts';

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('ok');
  const secret = await getSecret('webhook_secret');
  if (secret && req.headers.get('x-telegram-bot-api-secret-token') !== secret) {
    return new Response('forbidden', { status: 403 });
  }
  try {
    const update = await req.json();
    const token = await getSecret('bot_token');

    const pre = update?.pre_checkout_query;
    if (pre && pre.id && pre.from?.id) {
      const { data: valid } = await admin().rpc('pb_check_pre_checkout', {
        p_payload: String(pre.invoice_payload || ''),
        p_amount: Number(pre.total_amount) || 0,
        p_currency: String(pre.currency || ''),
        p_tg_id: Number(pre.from.id),
      });
      if (token) {
        await fetch(`https://api.telegram.org/bot${token}/answerPreCheckoutQuery`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pre_checkout_query_id: pre.id,
            ok: valid === true,
            ...(valid === true ? {} : { error_message: 'Счёт недействителен или уже оплачен. Создай новый в приложении.' }),
          }),
        });
      }
      return new Response('ok');
    }

    const msg = update?.message;
    if (msg && msg.chat?.type === 'private' && msg.from && msg.successful_payment) {
      const pay = msg.successful_payment;
      if (pay.currency === 'XTR' && typeof pay.invoice_payload === 'string' && pay.invoice_payload.startsWith('duel_')) {
        const { data: r } = await admin().rpc('pb_credit_duel_payment', {
          p_payload: pay.invoice_payload,
          p_charge_id: String(pay.telegram_payment_charge_id || ''),
          p_tg_id: Number(msg.from.id),
        });
        if (token && r?.ok) {
          const text = r.already
            ? 'Оплата уже учтена — попытки на твоём счету!'
            : `⭐ Оплата прошла! Начислено <b>+${r.tickets}</b> попыток дуэлей.\nСейчас в запасе: <b>${r.duelTickets}</b>. Победа даёт ещё +1 бонусную попытку!`;
          await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: msg.chat.id, text, parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [[{ text: '⚡ Сыграть дуэль', web_app: { url: `${APP_URL}#/duel` } }]] },
            }),
          });
        } else {
          console.error('duel payment credit failed', JSON.stringify(r));
        }
      }
      return new Response('ok');
    }

    if (msg && msg.chat?.type === 'private' && msg.from && msg.text) {
      const from = msg.from;
      const db = admin();
      const text = String(msg.text || '').trim();
      const token = await getSecret('bot_token');

      if (text.startsWith('/start')) {
        const { data: uid } = await db.rpc('pb_ensure_profile', {
          p_tg_id: from.id, p_username: from.username || '', p_first_name: from.first_name || '',
          p_photo_url: null, p_tz: 'Europe/Moscow',
        });
        if (uid) await db.from('profiles').update({ bot_started: true }).eq('id', uid);
        const parts = text.split(/\s+/);
        const payload = (parts[1] || '').trim();
        let openUrl = APP_URL;
        let greeting = `Привет, ${escHtml(from.first_name || 'чемпион')}! Я — <b>Огурчик</b>. Буду считать твои отжимания камерой, вести серию дней и подбадривать, когда лень побеждает.\n\nЖми кнопку ниже — первая цель уже ждёт!`;
        if (/^ch_[a-f0-9]{10}$/.test(payload)) {
          openUrl = `${APP_URL}?startapp=${payload}`;
          const { data: ch } = await db.from('challenges').select('creator_id, exercise, creator_reps').eq('code', payload).maybeSingle();
          let cname = 'Друг';
          if (ch?.creator_id) {
            const { data: cp } = await db.from('profiles').select('display_name, username').eq('id', ch.creator_id).maybeSingle();
            cname = cp?.display_name || cp?.username || cname;
          }
          greeting = `💪 <b>${escHtml(cname)} бросает тебе вызов!</b>\nРезультат, который нужно побить: <b>${ch?.creator_reps || ''}</b> повторений.\nНажми кнопку — я посчитаю каждое честное повторение камерой.`;
        } else if (payload.startsWith('room_')) {
          const code = payload.slice(5).replace(/[^a-z0-9]/g, '').slice(0, 20);
          if (code) openUrl = `${APP_URL}?startapp=${encodeURIComponent('room_' + code)}`;
          greeting = `🔥 Тебя пригласили в дуэль Pushup Battle! Жми кнопку — подключай камеру и покажи, кто тут главный огурец.`;
        }
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: msg.chat.id, text: greeting, parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [[{ text: '🥒 Открыть Pushup Battle', web_app: { url: openUrl } }]] },
          }),
        });
      } else if (!text.startsWith('/')) {
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: msg.chat.id,
            text: 'Я на связи! Если серия ещё жива — самое время сделать пару отжиманий. Нажми кнопку, чтобы открыть игру 🥒',
            reply_markup: { inline_keyboard: [[{ text: '💪 Играть', web_app: { url: APP_URL } }]] },
          }),
        });
      }
    }
  } catch (e) {
    console.error('pb-bot error', e);
  }
  return new Response('ok');
});

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
