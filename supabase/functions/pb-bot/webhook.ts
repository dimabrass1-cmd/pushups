export type Lang = 'en' | 'ru' | 'zh' | 'pt' | 'es' | 'ja' | 'ko' | 'ar';

export function botLang(code: unknown): Lang {
  const p = String(code || '').toLowerCase().replace('_', '-').split('-')[0];
  if (p === 'zh' || p === 'cn') return 'zh';
  if (p === 'pt' || p === 'br') return 'pt';
  if (p === 'es' || p === 'ja' || p === 'ko' || p === 'ar' || p === 'ru' || p === 'en') return p as Lang;
  return 'en';
}

export const T: Record<Lang, Record<string, string>> = {
  en: {
    welcome: "Hi, {name}! I am <b>Pickle</b>. I will count your reps on camera, track your daily streak and cheer you on when motivation runs low.\n\nTap the button below — your first goal is ready!",
    champion: "champion",
    friend: "Friend",
    challenge: "💪 <b>{cname}</b> challenges you!\nScore to beat: <b>{reps}</b> reps.\nTap the button — I will count every honest rep on camera.",
    room: "🔥 You have been invited to a Pushup Battle duel! Tap the button, turn on your camera and show who is the top pickle.",
    openBtn: "🥒 Open Pushup Battle",
    playBtn: "💪 Play",
    duelBtn: "⚡ Play duel",
    fallbackMsg: "I am here! If your streak is alive, it is a great time for a few reps. Tap the button to open the game 🥒",
    payAlready: "Payment already credited — your attempts are on your balance!",
    paySuccess: "⭐ Payment received! Credited <b>+{tickets}</b> duel attempts.\nBalance now: <b>{balance}</b>. A win gives another bonus attempt!",
    preErr: "This invoice is invalid or already paid. Please create a new one in the app.",
  },
  ru: {
    welcome: "Привет, {name}! Я — <b>Огурчик</b>. Буду считать твои отжимания камерой, вести серию дней и подбадривать, когда лень побеждает.\n\nЖми кнопку ниже — первая цель уже ждёт!",
    champion: "чемпион",
    friend: "Друг",
    challenge: "💪 <b>{cname}</b> бросает тебе вызов!\nРезультат, который нужно побить: <b>{reps}</b> повторений.\nНажми кнопку — я посчитаю каждое честное повторение камерой.",
    room: "🔥 Тебя пригласили в дуэль Pushup Battle! Жми кнопку — подключай камеру и покажи, кто тут главный огурец.",
    openBtn: "🥒 Открыть Pushup Battle",
    playBtn: "💪 Играть",
    duelBtn: "⚡ Сыграть дуэль",
    fallbackMsg: "Я на связи! Если серия ещё жива — самое время сделать пару отжиманий. Нажми кнопку, чтобы открыть игру 🥒",
    payAlready: "Оплата уже учтена — попытки на твоём счету!",
    paySuccess: "⭐ Оплата прошла! Начислено <b>+{tickets}</b> попыток дуэлей.\nСейчас в запасе: <b>{balance}</b>. Победа даёт ещё +1 бонусную попытку!",
    preErr: "Счёт недействителен или уже оплачен. Создай новый в приложении.",
  },
  zh: {
    welcome: "你好，{name}！我是<b>小黄瓜</b>。我会用摄像头帮你计数、记录连续打卡天数，并在你想偷懒时为你加油。\n\n点击下方按钮——你的第一个目标已经在等你了！",
    champion: "冠军",
    friend: "朋友",
    challenge: "💪 <b>{cname}</b> 向你发起挑战！\n需要超越的成绩：<b>{reps}</b> 次。\n点击按钮——我会用摄像头准确计数每一次。",
    room: "🔥 你收到了 Pushup Battle 对决邀请！点击按钮、打开摄像头，看看谁是头号小黄瓜。",
    openBtn: "🥒 打开 Pushup Battle",
    playBtn: "💪 开始",
    duelBtn: "⚡ 开始对决",
    fallbackMsg: "我在呢！趁连续打卡还在，快做几个俯卧撑吧。点击按钮进入游戏 🥒",
    payAlready: "付款已记录——次数已在你的账户中！",
    paySuccess: "⭐ 付款成功！已入账 <b>+{tickets}</b> 次对决机会。\n当前余额：<b>{balance}</b>。获胜还会额外赠送一次！",
    preErr: "账单无效或已支付。请在应用中重新创建。",
  },
  pt: {
    welcome: "Olá, {name}! Eu sou o <b>Pepino</b>. Vou contar suas repetições pela câmera, acompanhar sua sequência e torcer por você.\n\nToque no botão abaixo — sua primeira meta já está pronta!",
    champion: "campeão",
    friend: "Amigo",
    challenge: "💪 <b>{cname}</b> desafiou você!\nResultado a superar: <b>{reps}</b> repetições.\nToque no botão — vou contar cada repetição honesta na câmera.",
    room: "🔥 Você foi convidado para um duelo no Pushup Battle! Toque no botão, ligue a câmera e mostre quem manda.",
    openBtn: "🥒 Abrir Pushup Battle",
    playBtn: "💪 Jogar",
    duelBtn: "⚡ Duelar",
    fallbackMsg: "Estou por aqui! Se sua sequência estiver viva, é hora de fazer umas flexões. Toque no botão para abrir o jogo 🥒",
    payAlready: "Pagamento já creditado — suas tentativas estão na conta!",
    paySuccess: "⭐ Pagamento aprovado! Adicionado <b>+{tickets}</b> duelos.\nSaldo atual: <b>{balance}</b>. Vitória dá mais +1 tentativa bônus!",
    preErr: "Cobrança inválida ou já paga. Crie uma nova no aplicativo.",
  },
  es: {
    welcome: "¡Hola, {name}! Soy <b>Pepino</b>. Contaré tus repeticiones con la cámara, seguiré tu racha y te animaré cuando falte motivación.\n\n¡Toca el botón de abajo — tu primera meta te espera!",
    champion: "campeón",
    friend: "Amigo",
    challenge: "💪 ¡<b>{cname}</b> te desafía!\nMeta a superar: <b>{reps}</b> repeticiones.\nToca el botón — contaré cada repetición honesta con la cámara.",
    room: "🔥 ¡Te invitaron a un duelo en Pushup Battle! Toca el botón, enciende la cámara y demuestra quién manda.",
    openBtn: "🥒 Abrir Pushup Battle",
    playBtn: "💪 Jugar",
    duelBtn: "⚡ Duelo",
    fallbackMsg: "¡Aquí estoy! Si tu racha sigue viva, es buen momento para unas flexiones. Toca el botón para abrir el juego 🥒",
    payAlready: "Pago ya acreditado — tus intentos están en tu saldo!",
    paySuccess: "⭐ ¡Pago completado! Se añadieron <b>+{tickets}</b> intentos.\nSaldo actual: <b>{balance}</b>. ¡Una victoria da +1 intento extra!",
    preErr: "Factura no válida o ya pagada. Crea una nueva en la app.",
  },
  ja: {
    welcome: "こんにちは、{name}さん！ぼくは<b>キュウリくん</b>。カメラで回数を数えて、連続日数を記録し、やる気が出ない時も応援するよ。\n\n下のボタンを押してね — 最初の目標が待っているよ！",
    champion: "チャンピオン",
    friend: "友達",
    challenge: "💪 <b>{cname}</b>からの挑戦状！\n目標は <b>{reps}</b> 回。\nボタンを押してね — カメラで正直にカウントするよ。",
    room: "🔥 Pushup Battle の対決に招待されました！ボタンを押してカメラをオンにし、誰が一番のキュウリくんか見せつけよう。",
    openBtn: "🥒 Pushup Battle を開く",
    playBtn: "💪 プレイ",
    duelBtn: "⚡ 対決する",
    fallbackMsg: "ここにいるよ！連続記録が続いているなら、腕立てをいくつかやるチャンス。ボタンでゲームを開いてね 🥒",
    payAlready: "お支払いは反映済みです — 回数が残高に追加されています！",
    paySuccess: "⭐ お支払い完了！対決チケットが <b>+{tickets}</b> 回分追加されました。\n現在の残高：<b>{balance}</b>。勝利するとさらに +1 回ボーナス！",
    preErr: "請求書が無効か、すでに支払い済みです。アプリで新しく作成してください。",
  },
  ko: {
    welcome: "안녕하세요, {name}님! 저는 <b>오이돌이</b>예요. 횟수를 자동으로 세고 연속 기록을 관리하며, 의지가 약해질 때 응원해 줄게요.\n\n아래 버튼을 누르세요 — 첫 번째 목표가 기다리고 있어요!",
    champion: "챔피언",
    friend: "친구",
    challenge: "💪 <b>{cname}</b>님이 도전을 본냈어요!\n이겨야 할 기록: <b>{reps}</b>회.\n버튼을 누르세요 — 카메라로 한 번씩 정확히 세어드릴게요.",
    room: "🔥 Pushup Battle 결투에 초대됐어요! 버튼을 누르고 카메라를 켜서 최고의 오이돌이가 누군지 보여주세요.",
    openBtn: "🥒 Pushup Battle 열기",
    playBtn: "💪 플레이",
    duelBtn: "⚡ 결투하기",
    fallbackMsg: "여기 있어요! 연속 기록이 아직 살아 있다면 지금이 바로 푸시업 할 시간!",
    payAlready: "결제가 이미 반영되었습니다 — 잔액에 횟수가 추가되었어요!",
    paySuccess: "⭐ 결제 완료! 결투 횟수가 <b>+{tickets}</b>번 추가됐어요.\n현재 잔액: <b>{balance}</b>. 승리하면 +1회 더 받아요!",
    preErr: "청구서가 유효하지 않거나 이미 결제되었습니다. 앱에서 새로 만들어 주세요.",
  },
  ar: {
    welcome: "مرحباً يا {name}! أنا <b>خيارو</b>. سأحسب تكراراتك بالكاميرا وأتابع سلسلتك اليومية وأشجعك عندما ينقص الحماس.\n\nاضغط الزر بالأسفل — هدفك الأول بانتظارك!",
    champion: "البطل",
    friend: "صديق",
    challenge: "💪 <b>{cname}</b> يتحداك!\nالنتيجة المطلوب التغلب عليها: <b>{reps}</b> تكرار.\nاضغط الزر — سأحسب كل تكرار صحيح بالكاميرا.",
    room: "🔥 تمت دعوتك إلى مبارزة في Pushup Battle! اضغط الزر وشغّل الكاميرا وأثبت من هو خيارو الأول.",
    openBtn: "🥒 افتح Pushup Battle",
    playBtn: "💪 العب",
    duelBtn: "⚡ ابدأ المبارزة",
    fallbackMsg: "أنا هنا! إذا كانت سلسلتك ما زالت حية فهذا هو الوقت المناسب لبعض الضغط. اضغط الزر لفتح اللعبة 🥒",
    payAlready: "تم تسجيل الدفع بالفعل — المحاولات في رصيدك!",
    paySuccess: "⭐ تم الدفع بنجاح! تمت إضافة <b>+{tickets}</b> محاولات مبارزة.\nالرصيد الحالي: <b>{balance}</b>. الفوز يمنح محاولة إضافية!",
    preErr: "الفاتورة غير صالحة أو تم دفعها بالفعل. أنشئ فاتورة جديدة في التطبيق.",
  },
};

const BOT_LANGS: readonly string[] = ['ru', 'en', 'zh', 'pt', 'es', 'ja', 'ko', 'ar'];

async function storedLocaleLang(db: any, tgId: unknown): Promise<Lang | null> {
  if (!db || tgId === undefined || tgId === null) return null;
  try {
    const q = db.from('profiles').select('locale').eq('telegram_id', Number(tgId));
    const res = typeof q?.maybeSingle === 'function' ? await q.maybeSingle() : await q;
    const loc = String(res?.data?.locale || '').toLowerCase().split(/[-_]/)[0];
    return BOT_LANGS.includes(loc) ? (loc as Lang) : null;
  } catch {
    return null;
  }
}

function fill(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_m, k: string) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface WebhookDeps {
  getSecret: (key: string) => Promise<string>;
  rpc: (fn: string, params: Record<string, unknown>) => Promise<{ data?: any; error?: any } | null | undefined>;
  getDb?: () => any;
  appUrl: string;
  fetchFn?: typeof fetch;
}

export function timeoutSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(ms);
}

export async function callTelegram(
  fetchFn: typeof fetch,
  token: string,
  method: string,
  payload: Record<string, unknown>,
  timeoutMs = 8000,
): Promise<boolean> {
  if (!token) return false;
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctrl.abort();
        const err = new Error('timeout');
        err.name = 'TimeoutError';
        reject(err);
      }, timeoutMs);
    });
    const res = await Promise.race([
      fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      }),
      timeoutPromise,
    ]);
    if (!res.ok) return false;
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return body?.ok === true;
  } catch (e) {
    console.error(`Telegram ${method} failed`, (e as { name?: string })?.name || 'Error');
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface ClaimedUpdateResult {
  status: number;
  errCode?: string;
}

const okResult = (): ClaimedUpdateResult => ({ status: 200 });

async function handleClaimedUpdate(update: any, deps: WebhookDeps): Promise<ClaimedUpdateResult> {
  const fetchFn = deps.fetchFn ?? fetch;

  const mcm = update?.my_chat_member;
  if (mcm) {
    const status = mcm.new_chat_member?.status;
    const oldStatus = mcm.old_chat_member?.status;
    const chatId = mcm.chat?.id;
    if (chatId !== undefined && chatId !== null) {
      const db = deps.getDb?.();
      if (db) {
        if (status === 'kicked' || status === 'left') {
          const { error } = await db.from('profiles').update({ bot_started: false }).eq('telegram_id', Number(chatId));
          if (error) {
            console.error('my_chat_member update failed', (error as { code?: string })?.code || 'db_error');
            return { status: 500, errCode: 'db_error' };
          }
        } else if (status === 'member' && oldStatus !== 'member' && mcm.chat?.type === 'private') {
          const { error } = await db.from('profiles').update({ bot_started: true }).eq('telegram_id', Number(chatId));
          if (error) {
            console.error('my_chat_member update failed', (error as { code?: string })?.code || 'db_error');
            return { status: 500, errCode: 'db_error' };
          }
        }
      }
    }
    return okResult();
  }

  const pre = update?.pre_checkout_query;
  if (pre && pre.id && pre.from?.id) {
    const res = await deps.rpc('pb_check_pre_checkout', {
      p_payload: String(pre.invoice_payload || ''),
      p_amount: Number(pre.total_amount) || 0,
      p_currency: String(pre.currency || ''),
      p_tg_id: Number(pre.from.id),
    });
    if (res?.error) {
      console.error('pb_check_pre_checkout failed', (res.error as { code?: string })?.code || 'rpc_error');
      return { status: 500, errCode: 'rpc_error' };
    }
    const valid = res?.data === true || (res?.data && typeof res.data === 'object' && res.data.ok === true);
    const token = await deps.getSecret('bot_token');
    const preLang = (await storedLocaleLang(deps.getDb?.(), pre.from.id)) ?? botLang(pre.from?.language_code);
    const answered = await callTelegram(fetchFn, token, 'answerPreCheckoutQuery', {
      pre_checkout_query_id: pre.id,
      ok: valid,
      ...(valid ? {} : { error_message: T[preLang].preErr }),
    }, 7000);
    if (!answered) return { status: 500, errCode: 'pre_checkout_failed' };
    return okResult();
  }

  const msg = update?.message;
  if (msg && msg.chat?.type === 'private' && msg.from && msg.successful_payment) {
    const pay = msg.successful_payment;
    if (pay.currency === 'XTR' && typeof pay.invoice_payload === 'string' && pay.invoice_payload.startsWith('duel_')) {
      const res = await deps.rpc('pb_credit_duel_payment', {
        p_payload: pay.invoice_payload,
        p_charge_id: String(pay.telegram_payment_charge_id || ''),
        p_tg_id: Number(msg.from.id),
      });
      if (res?.error || res?.data?.ok !== true) {
        console.error('duel payment credit failed', (res?.error as { code?: string })?.code || 'credit_failed');
        return { status: 500, errCode: 'rpc_error' };
      }
      const r = res.data;
      const token = await deps.getSecret('bot_token');
      const payLang = (await storedLocaleLang(deps.getDb?.(), msg.from.id)) ?? botLang(msg.from?.language_code);
      const t = T[payLang];
      const text = r.already
        ? t.payAlready
        : fill(t.paySuccess, { tickets: r.tickets, balance: r.duelTickets });
      const sent = await callTelegram(fetchFn, token, 'sendMessage', {
        chat_id: msg.chat.id,
        text,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: t.duelBtn, web_app: { url: `${deps.appUrl}#/duel` } }]] },
      });
      if (!sent) return { status: 500, errCode: 'send_failed' };
    }
    return okResult();
  }

  if (msg && msg.chat?.type === 'private' && msg.from && msg.text) {
    const from = msg.from;
    const db = deps.getDb?.();
    const token = await deps.getSecret('bot_token');
    const text = String(msg.text || '').trim();

    if (text.startsWith('/start')) {
      const t = T[(await storedLocaleLang(db, from.id)) ?? botLang(from.language_code)];
      let uid: any = null;
      if (db) {
        const r = await db.rpc('pb_ensure_profile', {
          p_tg_id: from.id, p_username: from.username || '', p_first_name: from.first_name || '',
          p_photo_url: null, p_tz: 'Europe/Moscow',
        });
        if (r?.error || !r?.data) {
          console.error('pb_ensure_profile failed', (r?.error as { code?: string })?.code || 'no_uid');
          return { status: 500, errCode: 'rpc_error' };
        }
        uid = r.data;
        const { error: bsErr } = await db.from('profiles').update({ bot_started: true }).eq('id', uid);
        if (bsErr) {
          console.error('profiles bot_started update failed', (bsErr as { code?: string })?.code || 'db_error');
          return { status: 500, errCode: 'db_error' };
        }
      }
      const parts = text.split(/\s+/);
      const payload = (parts[1] || '').trim();
      let openUrl = deps.appUrl;
      let greeting = fill(t.welcome, { name: escHtml(from.first_name || t.champion) });
      if (/^ch_[a-f0-9]{10}$/.test(payload)) {
        openUrl = `${deps.appUrl}?startapp=${payload}`;
        if (db) {
          const { data: ch } = await db.from('challenges').select('creator_id, exercise, creator_reps').eq('code', payload).maybeSingle();
          let cname = t.friend;
          if (ch?.creator_id) {
            const { data: cp } = await db.from('profiles').select('display_name, username').eq('id', ch.creator_id).maybeSingle();
            cname = cp?.display_name || cp?.username || cname;
          }
          greeting = fill(t.challenge, { cname: escHtml(cname), reps: ch?.creator_reps || 0 });
        }
      } else if (payload.startsWith('room_')) {
        const code = payload.slice(5).replace(/[^a-z0-9]/g, '').slice(0, 20);
        if (code) openUrl = `${deps.appUrl}?startapp=${encodeURIComponent('room_' + code)}`;
        greeting = t.room;
      }
      const sent = await callTelegram(fetchFn, token, 'sendMessage', {
        chat_id: msg.chat.id, text: greeting, parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: t.openBtn, web_app: { url: openUrl } }]] },
      });
      if (!sent) return { status: 500, errCode: 'send_failed' };
    } else if (!text.startsWith('/')) {
      const t = T[(await storedLocaleLang(db, from.id)) ?? botLang(from.language_code)];
      const sent = await callTelegram(fetchFn, token, 'sendMessage', {
        chat_id: msg.chat.id,
        text: t.fallbackMsg,
        reply_markup: { inline_keyboard: [[{ text: t.playBtn, web_app: { url: deps.appUrl } }]] },
      });
      if (!sent) return { status: 500, errCode: 'send_failed' };
    }
  }

  return okResult();
}

async function finishUpdate(deps: WebhookDeps, updateId: number, token: string, ok: boolean, errCode?: string): Promise<boolean> {
  try {
    const res = await deps.rpc('pb_finish_bot_update', {
      p_update_id: updateId,
      p_token: token,
      p_ok: ok,
      p_error: ok ? null : String(errCode || 'error').slice(0, 40),
    });
    return !res?.error && res?.data === true;
  } catch {
    return false;
  }
}

export async function handleWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });

  try {
    const secret = await deps.getSecret('webhook_secret');
    if (!secret) return new Response('webhook secret not configured', { status: 503 });
    if (req.headers.get('x-telegram-bot-api-secret-token') !== secret) {
      return new Response('forbidden', { status: 403 });
    }

    const update = await req.json();
    const updateId = (update as { update_id?: unknown } | null)?.update_id;
    if (typeof updateId !== 'number' || !Number.isSafeInteger(updateId) || updateId < 0) {
      return new Response('error', { status: 500 });
    }

    let claimRes: { data?: any; error?: any } | null | undefined;
    try {
      claimRes = await deps.rpc('pb_claim_bot_update', { p_update_id: updateId, p_lease_sec: 60 });
    } catch {
      return new Response('error', { status: 500 });
    }
    if (claimRes?.error) return new Response('error', { status: 500 });
    const claim = claimRes?.data;
    const outcome = claim && typeof claim === 'object' ? claim.outcome : undefined;
    if (outcome === 'done') return new Response('ok');
    if (outcome === 'busy' || outcome === 'invalid') return new Response('error', { status: 500 });
    if (outcome !== 'process' || typeof claim.token !== 'string' || !claim.token) {
      return new Response('error', { status: 500 });
    }

    let result: ClaimedUpdateResult;
    try {
      result = await handleClaimedUpdate(update, deps);
    } catch (e) {
      console.error('pb-bot claimed update error', (e as { name?: string })?.name || 'Error');
      result = { status: 500, errCode: 'internal_error' };
    }

    if (result.status === 200) {
      const finished = await finishUpdate(deps, updateId, claim.token, true);
      return finished ? new Response('ok') : new Response('error', { status: 500 });
    }

    await finishUpdate(deps, updateId, claim.token, false, result.errCode || 'error');
    return new Response('error', { status: 500 });
  } catch (e) {
    console.error('pb-bot webhook error', (e as { name?: string })?.name || 'Error');
    return new Response('error', { status: 500 });
  }
}
