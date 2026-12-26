import { BOT_PERSONAS } from './botPersonas.ts';

export const EXPECTED_SUPABASE_HOST = 'jgvzqstclivxjbwjuftp.supabase.co';

export function sanitizePeerAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 300) return null;
  let u: URL;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (host === 't.me' || host.endsWith('.t.me')) return u.toString();
  if (host === EXPECTED_SUPABASE_HOST && u.pathname.startsWith('/storage/v1/object/public/')) return u.toString();
  return null;
}

export const AVATAR_PRESETS = ['spark', 'flame', 'bolt', 'crown', 'shield', 'star', 'gem', 'wave', 'leaf', 'rocket', 'sun', 'moon'] as const;
export type AvatarPresetKey = typeof AVATAR_PRESETS[number];

const PRESET_SRCS = new Set<string>(AVATAR_PRESETS.map((k) => `./img/avatars/p_${k}.svg`));

export function isAvatarPresetKey(value: unknown): value is AvatarPresetKey {
  return typeof value === 'string' && (AVATAR_PRESETS as readonly string[]).includes(value);
}

export function presetAvatarPath(key: unknown): string | null {
  return isAvatarPresetKey(key) ? './img/avatars/p_' + key + '.svg' : null;
}

export function isPresetAvatarSrc(src: unknown): boolean {
  return typeof src === 'string' && PRESET_SRCS.has(src);
}

export function resolveAvatarSrc(avatarKey: unknown, avatarUrl: unknown, customAvatarUrl?: unknown): string | null {
  return presetAvatarPath(avatarKey) || sanitizePeerAvatarUrl(customAvatarUrl) || sanitizePeerAvatarUrl(avatarUrl);
}

export function resolveAvatarPhotoUrl(avatarUrl: unknown, customAvatarUrl?: unknown): string | null {
  return sanitizePeerAvatarUrl(customAvatarUrl) || sanitizePeerAvatarUrl(avatarUrl);
}

const BOT_AVATAR_SRCS = new Set<string>(Object.values(BOT_PERSONAS).map((p) => p.avatarSrc));

export function allowedAvatarImgSrc(src: unknown): string | null {
  if (isPresetAvatarSrc(src)) return src as string;
  if (typeof src === 'string' && BOT_AVATAR_SRCS.has(src)) return src;
  return sanitizePeerAvatarUrl(src);
}
