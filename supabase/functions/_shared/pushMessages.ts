export const PUSH_LOCALES = ['en', 'ru', 'zh', 'pt', 'es', 'ja', 'ko', 'ar'] as const;
export type PushLocale = (typeof PUSH_LOCALES)[number];

export function escHtml(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function parsePushLocale(v: unknown): PushLocale | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim().toLowerCase().split(/[-_]/)[0];
  return (PUSH_LOCALES as readonly string[]).includes(s) ? (s as PushLocale) : null;
}

export function validLocale(v: unknown): PushLocale {
  return parsePushLocale(v) ?? 'ru';
}

function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n);
  const m10 = abs % 10, m100 = abs % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function fmt(tpl: string, params: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined && params[k] !== null ? String(params[k]) : m));
}

interface TierCopy {
  name: string;
  short: string;
}

const TIER_ICONS = ['🥉', '🥈', '🥇', '💎', '👑'];

export const LEAGUE_TIER_NAMES: Record<PushLocale, TierCopy[]> = {
  ru: [
    { name: 'Бронзовая лига', short: 'Бронза' },
    { name: 'Серебряная лига', short: 'Серебро' },
    { name: 'Золотая лига', short: 'Золото' },
    { name: 'Алмазная лига', short: 'Алмаз' },
    { name: 'Легендарная лига', short: 'Легенда' },
  ],
  en: [
    { name: 'Bronze League', short: 'Bronze' },
    { name: 'Silver League', short: 'Silver' },
    { name: 'Gold League', short: 'Gold' },
    { name: 'Diamond League', short: 'Diamond' },
    { name: 'Legendary League', short: 'Legend' },
  ],
  zh: [
    { name: '青铜联赛', short: '青铜' },
    { name: '白银联赛', short: '白银' },
    { name: '黄金联赛', short: '黄金' },
    { name: '钻石联赛', short: '钻石' },
    { name: '传奇联赛', short: '传奇' },
  ],
  pt: [
    { name: 'Liga Bronze', short: 'Bronze' },
    { name: 'Liga Prata', short: 'Prata' },
    { name: 'Liga Ouro', short: 'Ouro' },
    { name: 'Liga Diamante', short: 'Diamante' },
    { name: 'Liga Lendária', short: 'Lenda' },
  ],
  es: [
    { name: 'Liga Bronce', short: 'Bronce' },
    { name: 'Liga Plata', short: 'Plata' },
    { name: 'Liga Oro', short: 'Oro' },
    { name: 'Liga Diamante', short: 'Diamante' },
    { name: 'Liga Leyenda', short: 'Leyenda' },
  ],
  ja: [
    { name: 'ブロンズリーグ', short: 'ブロンズ' },
    { name: 'シルバーリーグ', short: 'シルバー' },
    { name: 'ゴールドリーグ', short: 'ゴールド' },
    { name: 'ダイヤモンドリーグ', short: 'ダイヤモンド' },
    { name: 'レジェンドリーグ', short: 'レジェンド' },
  ],
  ko: [
    { name: '브론즈 리그', short: '브론즈' },
    { name: '실버 리그', short: '실버' },
    { name: '골드 리그', short: '골드' },
    { name: '다이아몬드 리그', short: '다이아몬드' },
    { name: '레전드 리그', short: '레전드' },
  ],
  ar: [
    { name: 'دوري البرونز', short: 'البرونز' },
    { name: 'دوري الفضة', short: 'الفضة' },
    { name: 'دوري الذهب', short: 'الذهب' },
    { name: 'دوري الألماس', short: 'الألماس' },
    { name: 'الدوري الأسطوري', short: 'الأسطوري' },
  ],
};

export function leagueTierNames(locale: unknown): TierCopy[] {
  return LEAGUE_TIER_NAMES[validLocale(locale)];
}

export function getLeagueTier(locale: unknown, index: number): { name: string; short: string; icon: string } {
  const i = Math.max(0, Math.min(4, Number(index) || 0));
  const t = leagueTierNames(locale)[i];
  return { name: t.name, short: t.short, icon: TIER_ICONS[i] };
}

interface PushCopy {
  openLeagueBtn: string;
  playDuelBtn: string;
  weeklyResult: string;
  weeklyPromo: string;
  weeklyChamp: string;
  weeklyDemote: string;
  streakRisk: string;
  habit0: string;
  habit1: string;
  habit2: string;
  challengeBtn: string;
  challengeWin: string;
  challengeAttempt: string;
  challengeDraw: string;
  friend: string;
  rival: string;
  mascot: string;
  exName: { push: string; squat: string; situp: string };
}

const COPY: Record<PushLocale, PushCopy> = {
  ru: {
    openLeagueBtn: '🏆 Открыть лигу',
    playDuelBtn: '⚔️ Сыграть дуэль',
    weeklyResult: '🏆 <b>Итоги недели в лиге!</b>\nМесто: <b>#{rank}</b> из {cohortSize}. Награда: +{coins} монет.',
    weeklyPromo: '🏆 <b>Повышение в лиге!</b>\nТы занял <b>#{rank}</b> место и перешёл в <b>{tier}</b>! Награда: +{coins} монет.',
    weeklyChamp: '👑 <b>Ты — чемпион недели!</b> Первое место в лиге и +{coins} монет на счету. Огурчик гордится!',
    weeklyDemote: '📉 Лига пересобралась: прошлая неделя — #{rank}. Всё можно вернуть за неделю — Огурчик верит! Бонус: +{coins} монет.',
    streakRisk: '🥒 <b>Серия {days} под угрозой!</b>\nОгурчик не хочет её терять. Сыграй одну дуэль до конца дня — и завтра продолжим!',
    habit0: '⚔️ Огурчик размялся и ждёт соперника — то есть тебя! Одна дуэль на 60 секунд сегодня — и день засчитан в серию.',
    habit1: '🔥 Серия <b>{days}</b> держится на дуэлях. Сыграй один бой сегодня, чтобы продлить её!',
    habit2: '💪 Новый день — новый бой! Найди соперника или позови друга — камера честно посчитает каждый повтор.',
    challengeBtn: '🥒 Ответить на вызов',
    challengeWin: '💪 <b>{actor} побил твой вызов!</b>\nСделал {oppReps} {exName} против твоих {creatorReps}. Огурчик говорит: «Реванш? Я в тебя верю!»',
    challengeAttempt: '👀 {actor} попробовал побить твои {creatorReps} {exName}, но остановился на {oppReps}. Пока твой результат держится!',
    challengeDraw: '🤝 <b>Ничья!</b>\n{actor} повторил твой результат: {oppReps} против {creatorReps} {exName}. Силы равны!',
    friend: 'Друг',
    rival: 'Соперник',
    mascot: 'Огурчик',
    exName: { push: 'отжиманий', squat: 'приседаний', situp: 'подъёмов корпуса' },
  },
  en: {
    openLeagueBtn: '🏆 Open League',
    playDuelBtn: '⚔️ Play Duel',
    weeklyResult: '🏆 <b>Weekly league results!</b>\nRank: <b>#{rank}</b> of {cohortSize}. Reward: +{coins} coins.',
    weeklyPromo: '🏆 <b>League promotion!</b>\nYou finished <b>#{rank}</b> and moved up to <b>{tier}</b>! Reward: +{coins} coins.',
    weeklyChamp: '👑 <b>You are the champion of the week!</b> First place in the league and +{coins} coins added. Pickle is proud of you!',
    weeklyDemote: '📉 League reshuffled: last week finished at #{rank}. You can win it back this week — Pickle believes in you! Bonus: +{coins} coins.',
    streakRisk: '🥒 <b>Your {streak}-day streak is at risk!</b>\nPickle doesn’t want to lose it. Play one duel before the day ends and we’ll keep going tomorrow!',
    habit0: '⚔️ Pickle has warmed up and is waiting for an opponent — that’s you! One 60-second duel today and the day counts toward your streak.',
    habit1: '🔥 Your <b>{streak}</b>-day streak runs on duels. Win one match today to keep it alive!',
    habit2: '💪 New day — new battle! Find an opponent or challenge a friend — the camera counts every rep fairly.',
    challengeBtn: '🥒 Answer the Challenge',
    challengeWin: '💪 <b>{actor} beat your challenge!</b>\nThey did {oppReps} {exName} against your {creatorReps}. Pickle says: “Rematch? I believe in you!”',
    challengeAttempt: '👀 {actor} tried to beat your {creatorReps} {exName}, but stopped at {oppReps}. Your result still holds!',
    challengeDraw: '🤝 <b>It\'s a draw!</b>\n{actor} matched your {creatorReps} {exName} with {oppReps}. Evenly matched!',
    friend: 'A friend',
    rival: 'Opponent',
    mascot: 'Pickle',
    exName: { push: 'push-ups', squat: 'squats', situp: 'sit-ups' },
  },
  zh: {
    openLeagueBtn: '🏆 打开联赛',
    playDuelBtn: '⚔️ 开始对决',
    weeklyResult: '🏆 <b>本周联赛战报！</b>\n名次：<b>第 {rank} 名</b>（共 {cohortSize} 人）。奖励：+{coins} 金币。',
    weeklyPromo: '🏆 <b>联赛晋级！</b>\n你获得了第 <b>{rank}</b> 名，并升入 <b>{tier}</b>！奖励：+{coins} 金币。',
    weeklyChamp: '👑 <b>你是本周冠军！</b> 联赛第一名，+{coins} 金币已到账。小黄瓜为你骄傲！',
    weeklyDemote: '📉 联赛重新分组：上周排名第 {rank}。本周就能赢回来——小黄瓜相信你！奖励：+{coins} 金币。',
    streakRisk: '🥒 <b>{streak} 天连胜即将中断！</b>\n小黄瓜不想失去它。今天结束前打一场对决，明天继续加油！',
    habit0: '⚔️ 小黄瓜已经热好身，正在等对手——就是你！今天来一场 60 秒对决，即可延续连胜天数。',
    habit1: '🔥 <b>{streak} 天</b>连胜全靠对决保持。今天打一场来延续它吧！',
    habit2: '💪 新的一天，新的战斗！寻找对手或邀请好友——摄像头会公平记录每一次动作。',
    challengeBtn: '🥒 接受挑战',
    challengeWin: '💪 <b>{actor} 打破了你的挑战！</b>\n对方完成了 {oppReps} 次{exName}，你的是 {creatorReps} 次。小黄瓜说：“再来一局复仇吗？我相信你！”',
    challengeAttempt: '👀 {actor} 想打破你的 {creatorReps} 次{exName}纪录，但停在了 {oppReps} 次。你的纪录仍然保持！',
    challengeDraw: '🤝 <b>平局！</b>\n{actor} 完成了 {oppReps} 次{exName}，与你的 {creatorReps} 次平分秋色！',
    friend: '好友',
    rival: '对手',
    mascot: '小黄瓜',
    exName: { push: '俯卧撑', squat: '深蹲', situp: '仰卧起坐' },
  },
  pt: {
    openLeagueBtn: '🏆 Abrir Liga',
    playDuelBtn: '⚔️ Jogar Duelo',
    weeklyResult: '🏆 <b>Resultados semanais da liga!</b>\nPosição: <b>#{rank}</b> de {cohortSize}. Recompensa: +{coins} moedas.',
    weeklyPromo: '🏆 <b>Promoção de liga!</b>\nVocê ficou em <b>#{rank}</b> e subiu para a <b>{tier}</b>! Recompensa: +{coins} moedas.',
    weeklyChamp: '👑 <b>Você é o campeão da semana!</b> Primeiro lugar na liga e +{coins} moedas na conta. O Pepino tem orgulho de você!',
    weeklyDemote: '📉 Liga reorganizada: semana passada você terminou em #{rank}. Dá para recuperar nesta semana — o Pepino acredita em você! Bônus: +{coins} moedas.',
    streakRisk: '🥒 <b>Sua sequência de {streak} dias está em risco!</b>\nO Pepino não quer perdê-la. Jogue um duelo antes do fim do dia — e amanhã continuamos!',
    habit0: '⚔️ O Pepino já aqueceu e espera por um adversário — você! Um duelo de 60 segundos hoje e o dia conta na sequência.',
    habit1: '🔥 Sua sequência de <b>{streak}</b> dias se mantém nos duelos. Jogue uma partida hoje para prolongá-la!',
    habit2: '💪 Novo dia — nova batalha! Encontre um adversário ou chame um amigo — a câmera conta cada repetição com honestidade.',
    challengeBtn: '🥒 Responder ao Desafio',
    challengeWin: '💪 <b>{actor} bateu seu desafio!</b>\nFez {oppReps} {exName} contra os seus {creatorReps}. O Pepino diz: “Revanche? Acredito em você!”',
    challengeAttempt: '👀 {actor} tentou bater seus {creatorReps} {exName}, mas parou em {oppReps}. Seu resultado ainda está valendo!',
    challengeDraw: '🤝 <b>Empate no desafio!</b>\n{actor} também fez {oppReps} {exName} contra os seus {creatorReps}. Forças iguais!',
    friend: 'Um amigo',
    rival: 'Adversário',
    mascot: 'Pepino',
    exName: { push: 'flexões', squat: 'agachamentos', situp: 'abdominais' },
  },
  es: {
    openLeagueBtn: '🏆 Abrir liga',
    playDuelBtn: '⚔️ Jugar duelo',
    weeklyResult: '🏆 <b>¡Resultados semanales de la liga!</b>\nPuesto: <b>#{rank}</b> de {cohortSize}. Recompensa: +{coins} monedas.',
    weeklyPromo: '🏆 <b>¡Ascenso de liga!</b>\nQuedaste <b>#{rank}</b> y subiste a <b>{tier}</b>. ¡Recompensa: +{coins} monedas!',
    weeklyChamp: '👑 <b>¡Eres el campeón de la semana!</b> Primer lugar en la liga y +{coins} monedas añadidas. ¡Pepino está orgulloso de ti!',
    weeklyDemote: '📉 Liga reorganizada: la semana pasada terminaste en #{rank}. Puedes recuperarlo esta semana — ¡Pepino cree en ti! Bono: +{coins} monedas.',
    streakRisk: '🥒 <b>¡Tu racha de {streak} días está en peligro!</b>\nPepino no quiere perderla. Juega un duelo antes de que termine el día y mañana seguimos.',
    habit0: '⚔️ Pepino ya calentó y espera un rival: ¡eres tú! Un duelo de 60 segundos hoy y el día cuenta para tu racha.',
    habit1: '🔥 Tu racha de <b>{streak}</b> días se mantiene con duelos. ¡Juega una partida hoy para alargarla!',
    habit2: '💪 ¡Nuevo día, nueva batalla! Busca un rival o reta a un amigo: la cámara cuenta cada repetición con justicia.',
    challengeBtn: '🥒 Responder al desafío',
    challengeWin: '💪 <b>¡{actor} superó tu desafío!</b>\nHizo {oppReps} {exName} frente a tus {creatorReps}. Pepino dice: «¿Revancha? ¡Creo en ti!»',
    challengeAttempt: '👀 {actor} intentó superar tus {creatorReps} {exName}, pero se quedó en {oppReps}. ¡Tu récord sigue intacto!',
    challengeDraw: '🤝 <b>¡Empate en el desafío!</b>\n{actor} también hizo {oppReps} {exName} frente a tus {creatorReps}. ¡Tablas!',
    friend: 'Un amigo',
    rival: 'Rival',
    mascot: 'Pepino',
    exName: { push: 'flexiones', squat: 'sentadillas', situp: 'abdominales' },
  },
  ja: {
    openLeagueBtn: '🏆 リーグを開く',
    playDuelBtn: '⚔️ デュエルする',
    weeklyResult: '🏆 <b>週間リーグ結果！</b>\n順位：<b>{rank}位</b> / {cohortSize}人中。報酬：コイン +{coins}枚。',
    weeklyPromo: '🏆 <b>リーグ昇格！</b>\n<b>{rank}位</b>で<b>{tier}</b>へ昇格しました！報酬：コイン +{coins}枚。',
    weeklyChamp: '👑 <b>今週のチャンピオンはあなた！</b> リーグ1位でコイン +{coins}枚獲得。キュウリくんも誇りに思っています！',
    weeklyDemote: '📉 リーグ再編成：先週は {rank} 位でした。今週取り返せます——キュウリくんは信じています！ボーナス：コイン +{coins}枚。',
    streakRisk: '🥒 <b>{streak}日連続の記録がピンチ！</b>\nキュウリくんは途切れさせたくありません。今日中に1回デュエルして、明日も続けましょう！',
    habit0: '⚔️ キュウリくんは準備運動済みで相手を待っています——あなたです！今日60秒デュエルを1回すれば連続日数にカウントされます。',
    habit1: '🔥 <b>{streak}日</b>連続の記録はデュエルで維持されています。今日も1試合して伸ばしましょう！',
    habit2: '💪 新しい一日、新しいバトル！ライバルを探すか友達を誘おう——カメラが1回ずつ公平に数えます。',
    challengeBtn: '🥒 チャレンジに応える',
    challengeWin: '💪 <b>{actor}があなたのチャレンジを上回りました！</b>\n{exName}で{oppReps}回、あなたの{creatorReps}回を超えました。キュウリくんより：「リベンジする？君ならできる！」',
    challengeAttempt: '👀 {actor}が{creatorReps}回の{exName}記録に挑戦しましたが、{oppReps}回で止まりました。あなたの記録はまだ保持されています！',
    challengeDraw: '🤝 <b>引き分け！</b>\n{actor}も{exName}を{oppReps}回こなし、あなたの{creatorReps}回と並びました！',
    friend: '友達',
    rival: 'ライバル',
    mascot: 'キュウリくん',
    exName: { push: '腕立て伏せ', squat: 'スクワット', situp: '腹筋' },
  },
  ko: {
    openLeagueBtn: '🏆 리그 열기',
    playDuelBtn: '⚔️ 듀얼 시작',
    weeklyResult: '🏆 <b>주간 리그 결과!</b>\n순위: <b>#{rank}</b> / {cohortSize}명. 보상: 코인 +{coins}개.',
    weeklyPromo: '🏆 <b>리그 승급!</b>\n<b>#{rank}</b>위를 차지해 <b>{tier}</b>로 승급했습니다! 보상: 코인 +{coins}개.',
    weeklyChamp: '👑 <b>이번 주 챔피언은 바로 당신!</b> 리그 1위, 코인 +{coins}개 지급. 오이돌이가 자랑스러워해요!',
    weeklyDemote: '📉 리그 재편: 지난주 순위는 #{rank}위. 이번 주에 되찾을 수 있어요 — 오이돌이가 믿습니다! 볼너스: 코인 +{coins}개.',
    streakRisk: '🥒 <b>{streak}일 연속 기록이 위기에 처했어요!</b>\n오이돌이는 이 기록을 잃고 싶지 않아요. 오늘이 끝나기 전에 듀얼 한 판만 하면 내일도 이어갈 수 있어요!',
    habit0: '⚔️ 오이돌이가 몸을 풀고 상대를 기다리는 중 — 바로 당신! 오늘 60초 듀얼 한 번이면 연속 기록에 오늘이 더해집니다.',
    habit1: '🔥 <b>{streak}일</b> 연속 기록은 듀얼로 이어지고 있어요. 오늘 한 경기로 이어가 보세요!',
    habit2: '💪 새로운 하루, 새로운 대결! 상대를 찾거나 친구를 초대하세요. 횟수는 정확하게 집계됩니다.',
    challengeBtn: '🥒 챌린지에 응하기',
    challengeWin: '💪 <b>{actor}님이 챌린지를 돌파했어요!</b>\n{exName} {oppReps}개로 당신의 {creatorReps}개를 넘었습니다. 오이돌이가 말해요: “리벤지? 믿고 있어요!”',
    challengeAttempt: '👀 {actor}님이 {exName} {creatorReps}개 기록에 도전했지만 {oppReps}개에서 멈췄어요. 아직 기록이 지켜지고 있습니다!',
    challengeDraw: '🤝 <b>무승부!</b>\n{actor}님도 {exName} {oppReps}개를 완료해 당신의 {creatorReps}개 기록과 비겼어요!',
    friend: '도전자',
    rival: '상대',
    mascot: '오이돌이',
    exName: { push: '푸시업', squat: '스쿼트', situp: '싯업' },
  },
  ar: {
    openLeagueBtn: '🏆 فتح الدوري',
    playDuelBtn: '⚔️ لعب مبارزة',
    weeklyResult: '🏆 <b>نتائج الدوري الأسبوعية!</b>\nالمركز: <b>#{rank}</b> من {cohortSize}. المكافأة: +{coins} عملة.',
    weeklyPromo: '🏆 <b>ترقية في الدوري!</b>\nاحتللت المركز <b>#{rank}</b> وصعدت إلى <b>{tier}</b>! المكافأة: +{coins} عملة.',
    weeklyChamp: '👑 <b>أنت بطل هذا الأسبوع!</b> المركز الأول في الدوري و+{coins} عملة في رصيدك. خيارو فخور بك!',
    weeklyDemote: '📉 إعادة تشكيل الدوري: الأسبوع الماضي أنهيت في المركز #{rank}. يمكنك استعادته هذا الأسبوع — خيارو يؤمن بك! مكافأة: +{coins} عملة.',
    streakRisk: '🥒 <b>سلسلة أيامك ({streak}) في خطر!</b>\nخيارو لا يريد فقدانها. العب مبارزة واحدة قبل نهاية اليوم ونكمل غداً!',
    habit0: '⚔️ خيارو أحمى وينتظر خصماً — أنت! مبارزة واحدة مدتها 60 ثانية اليوم ويُحتسب اليوم في سلسلتك.',
    habit1: '🔥 سلسلتك الحالية (<b>{streak}</b>) تستمر بالمبارزات. العب مباراة واحدة اليوم لتمديدها!',
    habit2: '💪 يوم جديد — معركة جديدة! ابحث عن خصم أو ادعُ صديقاً — الكاميرا تحسب كل تكرار بأمانة.',
    challengeBtn: '🥒 الرد على التحدي',
    challengeWin: '💪 <b>{actor} تغلب على تحديك!</b>\nالنتيجة: {oppReps} مقابل {creatorReps} ({exName}). يقول خيارو: «جولة ثأر؟ أنا أؤمن بك!»',
    challengeAttempt: '👀 {actor} حاول تحطيم رقمك في {exName} (الهدف: {creatorReps})، لكنه توقف عند {oppReps} فقط. نتيجتك ما زالت صامدة!',
    challengeDraw: '🤝 <b>تعادل في التحدي!</b>\n{actor} أنجز أيضاً {oppReps} ({exName}) مقابل {creatorReps} لك. قوة متكافئة!',
    friend: 'صديق',
    rival: 'المنافس',
    mascot: 'خيارو',
    exName: { push: 'تمرين ضغط', squat: 'قرفصاء', situp: 'تمرين بطن' },
  },
};

export function pushCopy(locale: unknown): PushCopy {
  return COPY[validLocale(locale)];
}

export function openLeagueButton(locale: unknown): string {
  return pushCopy(locale).openLeagueBtn;
}

export function playDuelButton(locale: unknown): string {
  return pushCopy(locale).playDuelBtn;
}

export function streakDaysLabel(locale: unknown, streak: number): string {
  const n = Math.max(0, Math.floor(Number(streak) || 0));
  if (validLocale(locale) === 'ru') return `${n} ${pluralRu(n, 'день', 'дня', 'дней')}`;
  return String(n);
}

export interface WeeklyLeagueInput {
  rank: number | string;
  cohortSize: number | string;
  coins: number | string;
  tierBefore: number;
  tierAfter: number;
}

export function weeklyLeagueNotification(locale: unknown, r: WeeklyLeagueInput): { text: string; button: string } {
  const l = validLocale(locale);
  const c = COPY[l];
  const tierAfter = Math.max(0, Math.min(4, Number(r.tierAfter) || 0));
  const tierBefore = Math.max(0, Math.min(4, Number(r.tierBefore) || 0));
  const rank = Number(r.rank) || 0;
  const tierFull = getLeagueTier(l, tierAfter);
  const params = {
    rank: Number(r.rank) || 0,
    cohortSize: Number(r.cohortSize) || 0,
    coins: Number(r.coins) || 0,
    tier: `${tierFull.icon} ${tierFull.name}`,
  };
  let text = fmt(c.weeklyResult, params);
  if (tierAfter > tierBefore) text = fmt(c.weeklyPromo, params);
  else if (rank === 1) text = fmt(c.weeklyChamp, params);
  else if (tierAfter < tierBefore) text = fmt(c.weeklyDemote, params);
  return { text, button: c.openLeagueBtn };
}

export function streakRiskMessage(locale: unknown, streak: number): string {
  const n = Math.max(0, Math.floor(Number(streak) || 0));
  return fmt(pushCopy(locale).streakRisk, { streak: n, days: streakDaysLabel(locale, n) });
}

export function habitMessages(locale: unknown, streak: number): string[] {
  const c = pushCopy(locale);
  const n = Math.max(0, Math.floor(Number(streak) || 0));
  const params = { streak: n, days: streakDaysLabel(locale, n) };
  return [
    fmt(c.habit0, params),
    n > 0 ? fmt(c.habit1, params) : fmt(c.habit2, params),
    fmt(c.habit2, params),
  ];
}

export type ChallengeKind = 'win' | 'attempt';

export interface ChallengeMessageInput {
  oppReps?: unknown;
  creatorReps?: unknown;
  exercise?: unknown;
  opponentName?: unknown;
  friendName?: unknown;
  rivalName?: unknown;
}

export function challengeFallbackNames(locale: unknown): { friend: string; rival: string; mascot: string } {
  const c = pushCopy(locale);
  return { friend: c.friend, rival: c.rival, mascot: c.mascot };
}

function challengeParams(locale: unknown, opts: ChallengeMessageInput) {
  const c = pushCopy(locale);
  const exKey = opts.exercise === 'squat' ? 'squat' : opts.exercise === 'situp' ? 'situp' : 'push';
  const rawActor = opts.opponentName || opts.friendName;
  const actor = rawActor !== undefined && rawActor !== null && String(rawActor).trim() !== ''
    ? escHtml(rawActor)
    : escHtml(c.friend);
  return {
    actor,
    oppReps: Number(opts.oppReps) || 0,
    creatorReps: Number(opts.creatorReps) || 0,
    exName: c.exName[exKey],
  };
}

export function challengeWin(locale: unknown, opts: ChallengeMessageInput): { text: string; button: string } {
  const c = pushCopy(locale);
  return { text: fmt(c.challengeWin, challengeParams(locale, opts)), button: c.challengeBtn };
}

export function challengeAttempt(locale: unknown, opts: ChallengeMessageInput): { text: string; button: string } {
  const c = pushCopy(locale);
  return { text: fmt(c.challengeAttempt, challengeParams(locale, opts)), button: c.challengeBtn };
}

export function challengeDraw(locale: unknown, opts: ChallengeMessageInput): { text: string; button: string } {
  const c = pushCopy(locale);
  return { text: fmt(c.challengeDraw, challengeParams(locale, opts)), button: c.challengeBtn };
}

export function challengeNotification(
  locale: unknown,
  type: string,
  opts: ChallengeMessageInput,
): { text: string; button: string } {
  if (type === 'opponent_win') return challengeWin(locale, opts);
  if (type === 'draw') return challengeDraw(locale, opts);
  return challengeAttempt(locale, opts);
}
