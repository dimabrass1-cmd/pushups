import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { ru } from './locales/ru';

export type LangCode = 'ru' | 'en' | 'zh' | 'pt' | 'es' | 'ja' | 'ko' | 'ar';

export const LANGUAGES: { code: LangCode; label: string; native: string }[] = [
  { code: 'ru', label: 'Russian', native: 'Русский' },
  { code: 'en', label: 'English', native: 'English' },
  { code: 'zh', label: 'Chinese', native: '中文' },
  { code: 'pt', label: 'Portuguese', native: 'Português' },
  { code: 'es', label: 'Spanish', native: 'Español' },
  { code: 'ja', label: 'Japanese', native: '日本語' },
  { code: 'ko', label: 'Korean', native: '한국어' },
  { code: 'ar', label: 'Arabic', native: 'العربية' },
];

export type LocaleDict = Record<string, string>;
const dictionaries: Partial<Record<LangCode, LocaleDict>> = { ru };

export const SPEECH_LANG: Record<LangCode, string> = {
  ru: 'ru-RU', en: 'en-US', zh: 'zh-CN', pt: 'pt-BR',
  es: 'es-ES', ja: 'ja-JP', ko: 'ko-KR', ar: 'ar-SA',
};

export function registerLocale(code: LangCode, dict: LocaleDict) {
  dictionaries[code] = dict;
}

let activeLang: LangCode = 'ru';

export function getLang(): LangCode {
  return activeLang;
}

function applyParams(str: string, params?: Record<string, string | number>): string {
  if (!params) return str;
  return str.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined && params[k] !== null ? String(params[k]) : m));
}

function lookup(
  lang: LangCode,
  key: string,
  params?: Record<string, string | number>,
  defaultValue?: string,
): string {
  let base = dictionaries[lang]?.[key];
  if (base === undefined && lang !== 'ru') base = dictionaries.en?.[key];
  if (base === undefined && defaultValue !== undefined) base = defaultValue;
  if (base === undefined && lang === 'ru') base = (ru as Record<string, string>)[key];
  return applyParams(base ?? key, params);
}

export function translate(key: string, params?: Record<string, string | number>, defaultValue?: string): string {
  return lookup(activeLang, key, params, defaultValue);
}

function normalizeLang(raw?: string | null): LangCode | null {
  if (!raw) return null;
  const p = raw.toLowerCase().replace('_', '-').split('-')[0];
  if (p === 'zh' || p === 'cn') return 'zh';
  if (p === 'pt' || p === 'br') return 'pt';
  if (p === 'es') return 'es';
  if (p === 'ja') return 'ja';
  if (p === 'ko') return 'ko';
  if (p === 'ar') return 'ar';
  if (p === 'en') return 'en';
  if (p === 'ru') return 'ru';
  return null;
}

function detectInitialLang(): LangCode {
  try {
    const saved = localStorage.getItem('pb_lang');
    const s = normalizeLang(saved);
    if (s) return s;
  } catch {}
  try {
    const sp = String(
      (window as any).Telegram?.WebApp?.initDataUnsafe?.start_param ||
      new URLSearchParams(window.location.search).get('startapp') ||
      sessionStorage.getItem('pb_boot_source') || ''
    );
    if (sp.startsWith('ig_en')) return 'en';
    if (sp.startsWith('ig_ru')) return 'ru';
    if (sp.startsWith('ig_pt')) return 'pt';
  } catch {}
  try {
    const tgLang = (window as any).Telegram?.WebApp?.initDataUnsafe?.user?.language_code as string | undefined;
    const fromTg = normalizeLang(tgLang);
    if (fromTg) return fromTg;
  } catch {}
  const nav = normalizeLang(typeof navigator !== 'undefined' ? navigator.language : null);
  return nav || 'en';
}

interface I18nShape {
  lang: LangCode;
  setLang: (l: LangCode) => void;
  t: (key: string, params?: Record<string, string | number>, defaultValue?: string) => string;
  isRtl: boolean;
}

const I18nContext = createContext<I18nShape>({
  lang: activeLang,
  setLang: () => {},
  t: translate,
  isRtl: false,
});

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<LangCode>(() => {
    const l = detectInitialLang();
    activeLang = l;
    return l;
  });

  useLayoutEffect(() => {
    activeLang = lang;
    try { localStorage.setItem('pb_lang', lang); } catch {}
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang;
      document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    }
  }, [lang]);

  const setLang = useCallback((next: LangCode) => {
    activeLang = next;
    setLangState(next);
    try { window.dispatchEvent(new Event('pb-lang-change')); } catch {}
  }, []);

  const t = useCallback((key: string, params?: Record<string, string | number>, defaultValue?: string) => {
    return lookup(lang, key, params, defaultValue);
  }, [lang]);

  const value = useMemo<I18nShape>(() => ({
    lang, setLang, t, isRtl: lang === 'ar',
  }), [lang, setLang, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
