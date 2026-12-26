import { sendTg } from '../_shared/common.ts';
import { homeGuideMessage, resolveGuideLocale } from '../_shared/homeGuideMessages.ts';

export type GuideSendFn = (
  chatId: number,
  text: string,
  keyboard?: Array<Array<Record<string, unknown>>>,
) => Promise<{ ok: boolean; blocked: boolean }>;

export async function maybeSendHomeGuide(
  db: any,
  args: {
    uid: string;
    tgId: number | null;
    lang?: unknown;
    fallbackLang?: unknown;
    platform?: unknown;
    appUrl: string;
  },
  deps?: { sendFn?: GuideSendFn },
): Promise<{ attempted: boolean; sent: boolean; blocked?: boolean }> {
  try {
    if (!args.tgId || !Number.isSafeInteger(args.tgId)) {
      return { attempted: false, sent: false };
    }
    const { data, error } = await db.rpc('pb_claim_home_guide', { p_user: args.uid });
    if (error || data !== true) {
      return { attempted: false, sent: false };
    }

    const msg = homeGuideMessage(
      resolveGuideLocale(args.lang, args.fallbackLang),
      args.platform,
      args.appUrl,
    );

    const sendFn = deps?.sendFn || sendTg;
    let res: { ok: boolean; blocked: boolean } | null = null;
    try {
      res = await sendFn(args.tgId, msg.text, msg.keyboard);
    } catch {
      res = { ok: false, blocked: false };
    }

    if (res?.ok) {
      let marked = false;
      for (let i = 0; i < 2 && !marked; i++) {
        try {
          const markRes = await db.rpc('pb_mark_home_guide_sent', { p_user: args.uid });
          marked = !markRes?.error && markRes?.data === true;
        } catch {}
      }
      if (!marked) {
        try {
          await db.from('profiles').update({ home_guide_sent_at: new Date().toISOString() }).eq('id', args.uid).is('home_guide_sent_at', null);
        } catch {}
      }
      return { attempted: true, sent: true };
    }
    const blocked = Boolean(res?.blocked);
    if (blocked) {
      try {
        await db.from('profiles').update({ bot_started: false }).eq('id', args.uid).eq('bot_started', true);
      } catch {}
    }
    return { attempted: true, sent: false, blocked };
  } catch (e) {
    const safeShortMessage = String((e as { name?: unknown })?.name || 'Error').slice(0, 60);
    console.error('home guide error', safeShortMessage);
    return { attempted: false, sent: false };
  }
}
