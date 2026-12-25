export const BOT_PERSONA_IDS = ['chloe', 'david', 'moisha'] as const;
export type BotPersonaId = typeof BOT_PERSONA_IDS[number];

export function isBotPersonaId(value: unknown): value is BotPersonaId {
  return typeof value === 'string' && (BOT_PERSONA_IDS as readonly string[]).includes(value);
}

export const BOT_PERSONAS: Record<BotPersonaId, { nameKey: string; avatarSrc: string }> = {
  chloe: { nameKey: 'bot.name.chloe', avatarSrc: './img/bots/chloe.jpg' },
  david: { nameKey: 'bot.name.david', avatarSrc: './img/bots/david.jpg' },
  moisha: { nameKey: 'bot.name.moisha', avatarSrc: './img/bots/moisha.jpg' },
};

export function botPersonaNameKey(id: unknown): string | null {
  return isBotPersonaId(id) ? BOT_PERSONAS[id].nameKey : null;
}
