export const BOT_MINIAPP_BASE = 'https://t.me/pushupbattleapp_bot/pushupbattle';

export function normalizeInviteRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
}

export function buildRoomInviteLink(rawCode: unknown): string {
  const code = normalizeInviteRoomCode(rawCode);
  if (code.length < 3) return BOT_MINIAPP_BASE;
  return `${BOT_MINIAPP_BASE}?startapp=room_${code}&mode=fullscreen`;
}

export function roomStartParamToTrainRoute(sp: unknown): string | null {
  if (typeof sp !== 'string' || !sp.startsWith('room_')) return null;
  const code = normalizeInviteRoomCode(sp.slice(5));
  if (code.length < 3) return null;
  return `/train?ex=push&mode=duel&room=${code}`;
}
