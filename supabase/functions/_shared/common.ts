import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { isAuthDateFresh, resolveInitDataMaxAgeSec } from './authPolicy.mjs';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-dev-key, x-telegram-init-data',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};

export const APP_URL = 'https://dimabrass1-cmd.github.io/pushups/index1-arena.html';
export const MINIAPP_LINK = 'https://t.me/pushupbattleapp_bot/pushupbattle';

export function admin() {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

const secretCache: Record<string, string> = {};
let secretCacheAt = 0;
export async function getSecret(key: string): Promise<string> {
  const now = Date.now();
  if (now - secretCacheAt > 60 * 1000 || !(key in secretCache)) {
    const db = admin();
    const { data } = await db.from('app_secrets').select('key, value').in('key', ['bot_token', 'cron_secret', 'webhook_secret', 'dev_login_key']);
    for (const row of data || []) secretCache[row.key] = row.value;
    secretCacheAt = now;
  }
  return secretCache[key] || '';
}

export function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function sendTg(chatId: number, text: string, keyboard?: Array<Array<Record<string, unknown>>>): Promise<{ ok: boolean; blocked: boolean }> {
  const token = await getSecret('bot_token');
  if (!token) return { ok: false, blocked: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: keyboard ? { inline_keyboard: keyboard } : undefined,
      }),
    });
    const j = await res.json().catch(() => ({}));
    const blocked = res.status === 403 || (res.status === 400 && /chat not found|user is deactivated/i.test(String(j?.description || '')));
    return { ok: !!j.ok, blocked };
  } catch (e) {
    console.error('sendTg failed', (e as { name?: string })?.name || 'Error');
    return { ok: false, blocked: false };
  } finally {
    clearTimeout(timer);
  }
}

export function playButton(label: string, path = ''): Array<Array<Record<string, unknown>>> {
  return [[{ text: label, web_app: { url: APP_URL + (path || '') } }]];
}

function hexOf(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyInitData(initData: string): Promise<Record<string, unknown> | null> {
  if (!initData || initData.length > 8192) return null;
  const token = await getSecret('bot_token');
  if (!token) return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = (params.get('hash') || '').toLowerCase();
    if (!hash) return null;
    params.delete('hash');
    const pairs = Array.from(params.entries()).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const dcs = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
    const enc = new TextEncoder();
    const webAppDataKey = await crypto.subtle.importKey('raw', enc.encode('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const secretBuf = await crypto.subtle.sign('HMAC', webAppDataKey, enc.encode(token));
    const secretKey = await crypto.subtle.importKey('raw', secretBuf, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = hexOf(await crypto.subtle.sign('HMAC', secretKey, enc.encode(dcs)));
    if (!timingSafeEqual(sig, hash)) return null;
    const authDate = Number(params.get('auth_date') || 0);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!isAuthDateFresh(authDate, nowSec, resolveInitDataMaxAgeSec(Deno.env.get('INIT_DATA_MAX_AGE_SEC')))) return null;
    const userRaw = params.get('user');
    if (!userRaw) return null;
    const u = JSON.parse(userRaw);
    if (!u || typeof u.id !== 'number') return null;
    return u;
  } catch {
    return null;
  }
}

export function validTz(tz: unknown): string {
  const s = String(tz || 'Europe/Moscow');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: s }).format(new Date());
    return s;
  } catch {
    return 'Europe/Moscow';
  }
}

export function localDateStr(tz: string, d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: validTz(tz), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export function localHour(tz: string, d = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: validTz(tz), hour: 'numeric', hour12: false }).format(d)) % 24;
}

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export const LEAGUE_TIERS = [
  { name: 'Бронзовая лига', short: 'Бронза', icon: '🥉' },
  { name: 'Серебряная лига', short: 'Серебро', icon: '🥈' },
  { name: 'Золотая лига', short: 'Золото', icon: '🥇' },
  { name: 'Алмазная лига', short: 'Алмаз', icon: '💎' },
  { name: 'Легендарная лига', short: 'Легенда', icon: '👑' },
];
