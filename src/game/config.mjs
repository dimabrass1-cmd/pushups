export const STREAK_FREEZE_COST = 150;
export const MAX_FREEZES = 2;
export const RECOVERY_WEEK_LIMIT = 2;
export const WEEK_CHEST_GOAL_DAYS = 4;

const MAX_LEVEL = 100;
const levelCost = (level) => 100 + (level - 1) * 35;

export function levelForXp(xp) {
  let rest = Math.max(0, Math.floor(Number(xp) || 0));
  let level = 1;
  while (level < MAX_LEVEL) {
    const cost = levelCost(level);
    if (rest < cost) break;
    rest -= cost;
    level += 1;
  }
  return level;
}

export function xpProgress(xp) {
  const level = levelForXp(xp);
  if (level >= MAX_LEVEL) {
    return { level: MAX_LEVEL, intoLevel: 0, needed: 1, pct: 100 };
  }
  let rest = Math.max(0, Math.floor(Number(xp) || 0));
  for (let l = 1; l < level; l += 1) rest -= levelCost(l);
  const needed = levelCost(level);
  const intoLevel = Math.min(rest, needed - 1);
  const pct = Math.min(100, Math.max(0, Math.floor((intoLevel / needed) * 100)));
  return { level, intoLevel, needed, pct };
}

export function eloTier(r) {
  if (r >= 1900) return { name: 'Легенда', icon: '👑', color: '#fbbf24' };
  if (r >= 1600) return { name: 'Алмаз', icon: '💎', color: '#38bdf8' };
  if (r >= 1400) return { name: 'Платина', icon: '💠', color: '#2dd4bf' };
  if (r >= 1200) return { name: 'Золото', icon: '🥇', color: '#f59e0b' };
  if (r >= 1000) return { name: 'Серебро', icon: '🥈', color: '#cbd5e1' };
  return { name: 'Бронза', icon: '🥉', color: '#d97706' };
}

export const LEAGUE_TIERS = [
  { name: 'Бронзовая лига', short: 'Бронза', icon: '🥉', color: '#d97706' },
  { name: 'Серебряная лига', short: 'Серебро', icon: '🥈', color: '#cbd5e1' },
  { name: 'Золотая лига', short: 'Золото', icon: '🥇', color: '#fbbf24' },
  { name: 'Алмазная лига', short: 'Алмаз', icon: '💎', color: '#38bdf8' },
  { name: 'Легендарная лига', short: 'Легенда', icon: '👑', color: '#a855f7' },
];

export const RARITY = {
  common: { label: 'Обычный', color: '#9ca3af' },
  rare: { label: 'Редкий', color: '#3b82f6' },
  epic: { label: 'Эпический', color: '#c084fc' },
  legendary: { label: 'Легендарный', color: '#f59e0b' },
};

export const SLOTS = [
  { id: 'head', title: 'Головные уборы', short: 'Голова' },
  { id: 'eyes', title: 'Очки', short: 'Очки' },
  { id: 'neck', title: 'Шарфы и плащи', short: 'Шея' },
  { id: 'hand', title: 'Руки и браслеты', short: 'Руки' },
  { id: 'aura', title: 'Эффекты и ауры', short: 'Аура' },
  { id: 'pet', title: 'Питомцы-огурчики', short: 'Питомец' },
];

export const EXERCISE_NAMES = { push: 'Отжимания', squat: 'Приседания', situp: 'Подъёмы корпуса' };

export const EXERCISE_IMG = {
  push: './img/pb_push.png',
  squat: './img/pb_squat.png',
  situp: './img/pb_situp.png',
};

export const ACHIEVEMENTS = [
  { code: 'first_workout', title: 'Первые шаги', desc: 'Сделай первую тренировку', coins: 50, rewardItemId: null },
  { code: 'reps_100', title: 'Сотня', desc: '100 суммарных повторений', coins: 60, rewardItemId: null },
  { code: 'reps_1000', title: 'Тысяча силой', desc: '1000 суммарных повторений', coins: 200, rewardItemId: 'hand_gold' },
  { code: 'reps_5000', title: 'Огурчик-машина', desc: '5000 суммарных повторений', coins: 300, rewardItemId: null },
  { code: 'streak_7', title: 'Упорный', desc: '7 дней серии активности', coins: 120, rewardItemId: null },
  { code: 'streak_14', title: 'Две недели силы', desc: '14 дней серии подряд', coins: 200, rewardItemId: 'head_crown' },
  { code: 'streak_30', title: 'Месяц характера', desc: '30 дней серии подряд', coins: 500, rewardItemId: null },
  { code: 'workouts_30', title: 'Железный характер', desc: '30 завершённых тренировок', coins: 150, rewardItemId: null },
  { code: 'wins_5', title: 'Соперник', desc: 'Победи в 5 дуэлях', coins: 120, rewardItemId: null },
  { code: 'wins_20', title: 'Гроза дуэлей', desc: 'Победи в 20 дуэлях', coins: 250, rewardItemId: null },
  { code: 'level_10', title: 'Десятый уровень', desc: 'Достигни 10 уровня', coins: 250, rewardItemId: 'aura_gold' },
  { code: 'league_win', title: 'Победитель лиги', desc: 'Займи 1 место в недельной лиге', coins: 200, rewardItemId: 'pet_king' },
  { code: 'league_top3', title: 'Призёр лиги', desc: 'Попади в топ-3 недельной лиги', coins: 120, rewardItemId: 'neck_medal' },
  { code: 'challenger', title: 'Вызов принят', desc: 'Выиграй асинхронный вызов у друга', coins: 80, rewardItemId: null },
];

const ACHIEVEMENT_TARGETS = {
  first_workout: 1,
  reps_100: 100,
  reps_1000: 1000,
  reps_5000: 5000,
  streak_7: 7,
  streak_14: 14,
  streak_30: 30,
  workouts_30: 30,
  wins_5: 5,
  wins_20: 20,
  level_10: 10,
  league_win: 1,
  league_top3: 1,
  challenger: 1,
};

export function getAchievementProgress(code, profile = {}, extra = {}) {
  const p = profile || {};
  const e = extra || {};
  const target = ACHIEVEMENT_TARGETS[code] ?? 1;
  let cur = 0;
  switch (code) {
    case 'first_workout':
    case 'workouts_30':
      cur = Number(p.workoutsCount) || 0;
      break;
    case 'reps_100':
    case 'reps_1000':
    case 'reps_5000':
      cur = Number(p.totalReps) || 0;
      break;
    case 'streak_7':
    case 'streak_14':
    case 'streak_30':
      cur = Number(p.streakBest) || 0;
      break;
    case 'wins_5':
    case 'wins_20':
      cur = Number(p.wins) || 0;
      break;
    case 'level_10':
      cur = Number(p.level ?? 1) || 1;
      break;
    case 'league_win':
      cur = Number(e.leagueWins) || 0;
      break;
    case 'league_top3':
      cur = Number(e.leagueTop3) || 0;
      break;
    case 'challenger':
      cur = Number(e.challengeWins) || 0;
      break;
    default:
      cur = 0;
  }
  return { cur, target, done: cur >= target };
}

export const HINT_TEXTS = {
  start_cam: 'Включи камеру, чтобы начать',
  body_not_found: 'Встань в кадр целиком',
  push_show_upper: 'Покажи плечи и руки',
  squat_show_legs: 'Покажи ноги целиком в кадре',
  situp_show_body: 'Ляг так, чтобы видеть корпус',
  move_closer: 'Подойди чуть ближе к камере',
  turn_side_push: 'Ляг боком к камере, всем корпусом',
  lie_plank: 'Встань в упор лёжа на полу',
  hip_sag: 'Поясница провисает — подтяни таз!',
  hip_pike: 'Опусти таз — тело ровной линией',
  ready: 'Отлично! Начинай подход',
  extend_top: 'Выпрями руки до конца',
  hold_still: 'Держи позицию, не спеши',
  push_up_now: 'Выжимай вверх!',
  lower_more: 'Опустись ниже, согни локти сильнее',
  down: 'Вниз!',
  counted: 'Засчитано! Отличный повтор',
  slow_bottom: 'Задержись чуть дольше внизу',
  too_fast: 'Медленнее, контролируй движение',
  squat_lower: 'Приседай ниже, опускай таз',
  squat_down: 'Опускайся вниз плавно',
  stand_up_now: 'Вставай!',
  squat_deeper: 'Нужно глубже, опустись ещё ниже',
  squat_drop_more: 'Опускай таз ещё ниже',
  stand_straight: 'Встань ровно и выпрямись',
  step_back_full: 'Отойди чуть дальше от камеры',
  situp_show_legs: 'Покажи колени и стопы в кадре',
  bend_knees_situp: 'Согни колени для подъёма',
  lie_back_down: 'Ложись на спину полностью',
  situp_lift: 'Поднимай корпус вверх',
  situp_higher: 'Поднимайся выше к коленям',
  lower_back_down: 'Опускай спину на пол',
  situp_hold_top: 'Задержись наверху на секунду',
};

export function hintText(key) {
  return HINT_TEXTS[key] || 'Держи темп и технику';
}
