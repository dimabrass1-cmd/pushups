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

export const ELO_TIER_THRESHOLDS = [0, 1200, 1400, 1600, 1900];

export function eloTierIndex(r) {
  const v = Number(r) || 0;
  let idx = 0;
  for (let i = 1; i < ELO_TIER_THRESHOLDS.length; i += 1) {
    if (v >= ELO_TIER_THRESHOLDS[i]) idx = i;
  }
  return idx;
}

export function eloTier(r) {
  const t = LEAGUE_TIERS[eloTierIndex(r)] || LEAGUE_TIERS[0];
  return { name: t.short, icon: t.icon, color: t.color };
}

export const LEAGUE_TIERS = [
  { name: 'Бронзовая лига', short: 'Бронза', icon: '🥉', color: '#d97706' },
  { name: 'Серебряная лига', short: 'Серебро', icon: '🥈', color: '#cbd5e1' },
  { name: 'Золотая лига', short: 'Золото', icon: '🥇', color: '#fbbf24' },
  { name: 'Алмазная лига', short: 'Алмаз', icon: '💎', color: '#38bdf8' },
  { name: 'Легендарная лига', short: 'Легенда', icon: '👑', color: '#a855f7' },
];

export const EXERCISE_NAMES = { push: 'Отжимания', squat: 'Приседания', situp: 'Скручивания' };

export const EXERCISE_IMG = {
  push: './img/pb_push.png',
  squat: './img/pb_squat.png',
  situp: './img/pb_situp.png',
};

export const ACHIEVEMENTS = [
  { code: 'first_workout', title: 'Первые шаги', desc: 'Сделай первую тренировку', coins: 50 },
  { code: 'reps_100', title: 'Сотня', desc: '100 суммарных повторений', coins: 60 },
  { code: 'reps_1000', title: 'Тысяча силой', desc: '1000 суммарных повторений', coins: 260 },
  { code: 'reps_5000', title: 'Огурчик-машина', desc: '5000 суммарных повторений', coins: 300 },
  { code: 'streak_7', title: 'Упорный', desc: '7 дней серии дуэлей', coins: 120 },
  { code: 'streak_14', title: 'Две недели силы', desc: '14 дней серии подряд', coins: 260 },
  { code: 'streak_30', title: 'Месяц характера', desc: '30 дней серии подряд', coins: 500 },
  { code: 'workouts_30', title: 'Железный характер', desc: '30 завершённых тренировок', coins: 150 },
  { code: 'wins_5', title: 'Соперник', desc: 'Победи в 5 дуэлях', coins: 120 },
  { code: 'wins_20', title: 'Гроза дуэлей', desc: 'Победи в 20 дуэлях', coins: 250 },
  { code: 'level_10', title: 'Десятый уровень', desc: 'Достигни 10 уровня', coins: 320 },
  { code: 'league_win', title: 'Победитель лиги', desc: 'Займи 1 место в недельной лиге', coins: 260 },
  { code: 'league_top3', title: 'Призёр лиги', desc: 'Попади в топ-3 недельной лиги', coins: 160 },
  { code: 'challenger', title: 'Вызов принят', desc: 'Выиграй асинхронный вызов у друга', coins: 80 },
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
  body_not_found: 'Не вижу тебя — поставь телефон чуть дальше',
  push_show_upper: 'Покажи плечи и руки',
  push_front_hint: 'Упор лёжа лицом к телефону — сгибай локти',
  push_halfway: 'Чуть ниже! Опускай грудь к полу',
  squat_show_legs: 'В кадре должны быть бёдра и колени',
  situp_show_body: 'Покажи плечи и бёдра в кадре',
  move_closer: 'Подойди чуть ближе к камере',
  push_show_legs: 'Поставь телефон дальше: в кадре должны быть колени и стопы',
  knees_bent: 'Выпрями ноги — отжимания с колен не считаются',
  turn_side_push: 'Встань боком или полубоком к камере — так видны тело и ноги',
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
  step_back_full: 'Встань чуть дальше, чтобы были видны колени',
  situp_show_legs: 'Покажи плечи и бёдра в кадре',
  bend_knees_situp: 'Согни колени для скручиваний',
  lie_back_down: 'Опусти лопатки к полу, руки за головой или на груди',
  situp_lift: 'Скручивайся: подними плечи и лопатки от пола',
  situp_higher: 'Чуть выше — оторви лопатки от пола',
  situp_partial_hint: 'Отрывай лопатки от пола и возвращайся вниз',
  lower_back_down: 'Медленно опускайся обратно, не падая',
  situp_hold_top: 'Задержись наверху чуть-чуть',
};

export function hintText(key) {
  return HINT_TEXTS[key] || 'Держи темп и технику';
}
