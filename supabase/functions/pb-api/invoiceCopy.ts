export interface InvoiceCopy {
  title: string;
  description: string;
  label: string;
}

type InvoiceLang = 'ru' | 'en' | 'zh' | 'pt' | 'es' | 'ja' | 'ko' | 'ar';

export const INVOICE_COPY: Record<InvoiceLang, InvoiceCopy> = {
  ru: {
    title: 'Pushup Battle — попытки дуэлей: +{t}',
    description: '+{t} попыток для рейтинговых дуэлей. Победа возвращает попытку и даёт ещё +1 бонусную!',
    label: '+{t} попыток дуэлей',
  },
  en: {
    title: 'Pushup Battle — {t} duel attempts',
    description: '+{t} duel attempts. A win refunds your attempt and gives +1 bonus!',
    label: '+{t} duel attempts',
  },
  zh: {
    title: 'Pushup Battle — 对战次数 +{t}',
    description: '获得 {t} 次对决机会。获胜将返还次数并额外赠送 1 次！',
    label: '{t} 次对决机会',
  },
  pt: {
    title: 'Pushup Battle — +{t} tentativas de duelo',
    description: '+{t} tentativas para duelos. Vitória devolve uma tentativa e dá mais +1 de bônus!',
    label: '+{t} tentativas de duelo',
  },
  es: {
    title: 'Pushup Battle — +{t} intentos de duelo',
    description: '+{t} intentos para duelos. ¡Una victoria te devuelve el intento y da +1 extra!',
    label: '+{t} intentos de duelo',
  },
  ja: {
    title: 'Pushup Battle — デュエル回数 +{t}',
    description: '対戦権が{t}回分届きます。勝利すると回数が戻り、さらに+1回ボーナス！',
    label: 'デュエル回数 +{t}',
  },
  ko: {
    title: 'Pushup Battle — 대결 횟수 +{t}',
    description: '대결 횟수 {t}회가 지급돼요. 승리하면 횟수가 돌아오고 추가로 +1회를 더 드려요!',
    label: '대결 횟수 +{t}',
  },
  ar: {
    title: 'Pushup Battle — محاولات مبارزة: +{t}',
    description: '+{t} محاولة لمبارزاتك. الفوز يعيد محاولتك ويمنحك +1 إضافية!',
    label: '+{t} محاولة مبارزة',
  },
};

const LANGS: InvoiceLang[] = ['ru', 'en', 'zh', 'pt', 'es', 'ja', 'ko', 'ar'];

export function invoiceCopyFor(locale: unknown): InvoiceCopy {
  const prefix = String(locale || '').toLowerCase().split(/[-_]/)[0];
  const key = (LANGS as string[]).includes(prefix) ? (prefix as InvoiceLang) : 'en';
  return INVOICE_COPY[key];
}

export function buildInvoiceCopy(tickets: number, locale: unknown): InvoiceCopy {
  const t = String(tickets);
  const fill = (s: string) => s.replace(/\{t\}/g, () => t);
  const c = invoiceCopyFor(locale);
  return {
    title: fill(c.title),
    description: fill(c.description),
    label: fill(c.label),
  };
}
