import { useCallback, useEffect, useState } from 'react';
import { Mascot } from '../game/mascot';
import { LEAGUE_TIERS } from '../game/config.mjs';
import { useStore } from '../lib/store';
import { useI18n } from '../lib/i18n';
import type { LeagueData, LeagueRow } from '../lib/types';
import { haptic } from '../lib/telegram';

type ZoneKind = 'promo' | 'hold' | 'demo';
type TranslateFn = (key: string, params?: Record<string, string | number>, defaultValue?: string) => string;

const ZONE_META: Record<ZoneKind, { color: string; bg: string }> = {
  promo: { color: '#22c55e', bg: 'rgba(34,197,94,0.08)' },
  hold: { color: 'rgba(148,163,184,0.55)', bg: 'transparent' },
  demo: { color: '#ef4444', bg: 'rgba(239,68,68,0.07)' },
};

function formatRemaining(iso: string, now: number, tr: TranslateFn): string {
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return '—';
  const ms = Math.max(0, target - now);
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return tr('auto.league.timeLeftFormat', { d, h, m }, '{d}д {h}ч {m}м');
}

export function LeaguePage({ go }: { go: (to: string) => void }) {
  const { t: tr } = useI18n();
  const { profile, getLeague } = useStore();
  const [data, setData] = useState<LeagueData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const loadLeague = useCallback(async (withSpinner: boolean, force = false) => {
    if (withSpinner) setLoading(true);
    else setRefreshing(true);
    try {
      const r = await getLeague(force ? { force: true } : undefined);
      setData(r);
    } finally {
      if (withSpinner) setLoading(false);
      else setRefreshing(false);
    }
  }, [getLeague]);

  useEffect(() => {
    loadLeague(true);
  }, [loadLeague]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  if (loading && !data) {
    return (
      <div className="page">
        <div className="card center" style={{ padding: '36px 20px' }}>
          <Mascot size={96} mood="rest" />
          <div className="h2 mt12">{tr('auto.league.loadingTitle', undefined, 'Собираю таблицу лиги…')}</div>
          <div className="muted small mt8">{tr('auto.league.loadingSub', undefined, 'Огурчик сравнивает очки и рассаживает соперников по местам')}</div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="page">
        <div className="card center" style={{ padding: '30px 20px' }}>
          <Mascot size={90} mood="sad" />
          <div className="h2 mt12">{tr('auto.league.errorTitle', undefined, 'Таблица не загрузилась')}</div>
          <div className="muted small mt8 mb16">{tr('auto.league.errorSub', undefined, 'Похоже, связь с сервером пропала на пару секунд')}</div>
          <button type="button" className="btn btn-primary btn-block" onClick={() => { haptic('medium'); loadLeague(true, true); }}>
            {tr('common.retry')}
          </button>
        </div>
      </div>
    );
  }

  const tierIdx = Math.max(0, Math.min(4, Number(data.tier) || 0));
  const tierInfo = LEAGUE_TIERS[tierIdx] || LEAGUE_TIERS[0];
  const nextTierInfo = LEAGUE_TIERS[Math.min(4, tierIdx + 1)] || tierInfo;
  const promo = Number(data.promotionSlots ?? 7);
  const demo = Number(data.demotionSlots ?? 0);
  const size = Number(data.size || data.rows?.length || 0);
  const rows = data.rows || [];
  const hasMyRow = rows.some((r) => r.isMe || (profile && r.userId === profile.id));

  const zoneOf = (rank: number): ZoneKind => {
    if (rank <= promo) return 'promo';
    if (demo > 0 && rank > size - demo) return 'demo';
    return 'hold';
  };

  const myFallback: LeagueRow | null = !hasMyRow && profile ? {
    userId: profile.id,
    rank: rows.length + 1,
    points: 0,
    name: profile.displayName || tr('train.youLabel'),
    level: profile.level,
    isMe: true,
  } : null;

  const tierName = (name: string): string => {
    if (name === 'Бронза') return tr('tier.bronze', undefined, name);
    if (name === 'Серебро') return tr('tier.silver', undefined, name);
    if (name === 'Золото') return tr('tier.gold', undefined, name);
    if (name === 'Алмаз') return tr('tier.diamond', undefined, name);
    if (name === 'Легенда') return tr('tier.legend', undefined, name);
    if (name === 'Платина') return tr('tier.platinum', undefined, name);
    if (name === 'Бронзовая лига') return tr('tier.leagueBronze', undefined, name);
    if (name === 'Серебряная лига') return tr('tier.leagueSilver', undefined, name);
    if (name === 'Золотая лига') return tr('tier.leagueGold', undefined, name);
    if (name === 'Алмазная лига') return tr('tier.leagueDiamond', undefined, name);
    if (name === 'Легендарная лига') return tr('tier.leagueLegend', undefined, name);
    return name;
  };

  const zoneLabel: Record<ZoneKind, string> = {
    promo: tr('auto.league.zonePromo', undefined, 'ЗОНА ПОВЫШЕНИЯ'),
    hold: tr('auto.league.zoneHold', undefined, 'ЗОНА УДЕРЖАНИЯ'),
    demo: tr('auto.league.zoneDemo', undefined, 'ЗОНА ПОНИЖЕНИЯ'),
  };

  const last = data.lastResult;
  const lastMood = last ? (last.tier_after > last.tier_before || last.rank <= promo ? 'happy' : last.tier_after < last.tier_before ? 'sad' : 'idle') : 'idle';

  const renderRow = (row: LeagueRow, key: string) => {
    const zone = zoneOf(row.rank);
    const meta = ZONE_META[zone];
    const medalBg = row.rank === 1
      ? 'linear-gradient(135deg, #fde047, #d97706)'
      : row.rank === 2
        ? 'linear-gradient(135deg, #f1f5f9, #94a3b8)'
        : row.rank === 3
          ? 'linear-gradient(135deg, #fdba74, #b45309)'
          : 'rgba(255,255,255,0.07)';

    return (
      <div
        key={key}
        className="row"
        style={{
          alignItems: 'center',
          gap: 10,
          padding: '10px 10px',
          borderRadius: 14,
          borderLeft: `3px solid ${row.isMe ? '#facc15' : meta.color === 'rgba(148,163,184,0.55)' ? 'transparent' : meta.color}`,
          background: row.isMe ? 'linear-gradient(90deg, rgba(250,204,21,0.14), rgba(34,197,94,0.12))' : meta.bg,
          outline: row.isMe ? '1.5px solid rgba(250,204,21,0.55)' : 'none',
          marginBottom: 4,
        }}
      >
        <div
          style={{
            width: 30, height: 30, borderRadius: '50%', background: medalBg,
            color: row.rank <= 3 ? '#141826' : 'inherit',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontWeight: 800, fontSize: 13, flexShrink: 0,
          }}
        >
          {row.rank}
        </div>
        <div
          style={{
            width: 54, height: 54, borderRadius: 14, overflow: 'hidden', flexShrink: 0,
            background: row.isMe ? 'rgba(250,204,21,0.1)' : 'rgba(255,255,255,0.05)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <Mascot size={50} />
        </div>
        <div className="col" style={{ flex: 1, minWidth: 0 }}>
          <div className="row" style={{ alignItems: 'center', gap: 6 }}>
            <span className="bold" style={{ fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 120 }}>
              {row.name}
            </span>
            {row.isMe && <span className="chip chip-gold" style={{ padding: '1px 7px', fontSize: 10 }}>{tr('train.youLabel')}</span>}
          </div>
          <span className="muted small" style={{ fontSize: 11 }}>{tr('topbar.level', { n: row.level })}</span>
        </div>
        <div className="col center" style={{ alignItems: 'flex-end', flexShrink: 0 }}>
          <b style={{ fontSize: 19, color: row.isMe ? '#facc15' : 'inherit', lineHeight: 1.1 }}>{row.points}</b>
          <span className="muted" style={{ fontSize: 10 }}>{tr('auto.league.pointsUnit', undefined, 'очков')}</span>
        </div>
      </div>
    );
  };

  let prevZone: ZoneKind | null = null;

  return (
    <div className="page">
      <div
        className="card"
        style={{
          background: `linear-gradient(145deg, ${tierInfo.color}2e, ${tierInfo.color}0d 65%, rgba(20,24,38,0.96))`,
          border: `1px solid ${tierInfo.color}55`,
        }}
      >
        <div className="row between" style={{ alignItems: 'center', gap: 12 }}>
          <div className="row" style={{ alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
            <div
              style={{
                width: 82, height: 82, borderRadius: '50%', flexShrink: 0,
                background: `radial-gradient(circle at 30% 25%, ${tierInfo.color}88, ${tierInfo.color}33 70%)`,
                border: `2px solid ${tierInfo.color}aa`,
                boxShadow: `0 8px 28px ${tierInfo.color}44`,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 44, lineHeight: 1,
              }}
            >
              {tierInfo.icon}
            </div>
            <div className="col" style={{ minWidth: 0 }}>
              <div className="h1" style={{ fontSize: 22, color: tierInfo.color }}>{tierName(tierInfo.name)}</div>
              <div className="muted small mt8" style={{ fontSize: 12 }}>
                {tierIdx === 4
                  ? tr('auto.league.marathonMax', undefined, 'Недельный марафон · до макс. лиги')
                  : tr('auto.league.marathonNext', undefined, 'Недельный марафон · до следующей лиги')}
              </div>
              <div className="small mt8" style={{ fontSize: 12, color: tierInfo.color }}>
                {tr('auto.league.groupSize', { n: size }, '👥 В группе {n} чел.')}
              </div>
              <div className="muted mt8" style={{ fontSize: 12, lineHeight: 1.35 }}>{tr('common.leagueVsEloHint')}</div>
            </div>
          </div>
          <Mascot size={88} mood="hype" />
        </div>

        <div
          className="row between card mt12"
          style={{ background: 'rgba(0,0,0,0.26)', marginBottom: 0, padding: '10px 14px', alignItems: 'center' }}
        >
          <span className="muted small">{tr('auto.league.untilReset', undefined, '⏳ До конца недели и пересчёта лиги')}</span>
          <b style={{ fontSize: 18, fontVariantNumeric: 'tabular-nums', color: '#f8fafc' }}>
            {formatRemaining(data.nextResetAt, now, tr)}
          </b>
        </div>
      </div>

      {last && (
        <div className="card mt12" style={{ padding: '12px 14px', background: 'rgba(255,255,255,0.04)' }}>
          <div className="row" style={{ alignItems: 'center', gap: 12 }}>
            <Mascot size={64} mood={lastMood} />
            <div className="col" style={{ flex: 1, minWidth: 0 }}>
              <div className="small bold" style={{ fontSize: 12, color: '#fbbf24', textTransform: 'uppercase', letterSpacing: 0.4 }}>
                {tr('auto.league.lastWeekTitle', undefined, 'Итоги прошлой недели')}
              </div>
              <div className="small mt8" style={{ lineHeight: 1.45 }}>
                {tr('auto.league.lastWeekPlace', { rank: last.rank, size: last.cohort_size }, 'Место #{rank} из {size}')} · <b style={{ color: '#fbbf24' }}>+{last.coins_awarded}</b> {tr('auto.league.coinsWord', undefined, 'монет')}
              </div>
              {last.tier_after !== last.tier_before && LEAGUE_TIERS[last.tier_after] && (
                <div className="muted small" style={{ fontSize: 11 }}>
                  {last.tier_after > last.tier_before
                    ? tr('auto.league.promotedPrefix', undefined, 'Повышение! Теперь ты в лиге ')
                    : tr('auto.league.movedPrefix', undefined, 'Перенос в лигу ')}
                  {LEAGUE_TIERS[last.tier_after].icon} {tierName(LEAGUE_TIERS[last.tier_after].name)}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="card mt12">
        <div className="row between mb8" style={{ alignItems: 'center' }}>
          <div className="h2">{tr('auto.league.tableTitle', undefined, 'Таблица группы')}</div>
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <span className="muted small" style={{ fontSize: 11 }}>{tr('auto.league.tierOfFive', { n: tierIdx + 1 }, 'Тир {n}/5')}</span>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={refreshing}
              onClick={() => { haptic('light'); void loadLeague(false, true); }}
            >
              {refreshing ? tr('auto.league.refreshing', undefined, 'Обновляем…') : tr('common.refresh')}
            </button>
          </div>
        </div>

        <div className="row between" style={{ gap: 6 }}>
          {LEAGUE_TIERS.map((t: any, i: number) => {
            const active = i === tierIdx;
            return (
              <div
                key={t.name || i}
                className="col center"
                style={{
                  flex: 1, padding: '8px 2px', borderRadius: 12,
                  background: active ? `${t.color}26` : 'rgba(255,255,255,0.03)',
                  border: active ? `1.5px solid ${t.color}` : '1px solid rgba(255,255,255,0.07)',
                  opacity: i > tierIdx + 1 ? 0.6 : 1,
                }}
              >
                <span style={{ fontSize: active ? 24 : 20, lineHeight: 1.1 }}>{t.icon}</span>
                <span style={{ fontSize: 10, marginTop: 4, color: active ? t.color : undefined, fontWeight: active ? 700 : 400 }}>
                  {tierName(t.short || t.name)}
                </span>
              </div>
            );
          })}
        </div>
        <div className="muted small mt8" style={{ fontSize: 11, lineHeight: 1.4 }}>
          {tr('auto.league.promoDemoRule', { promo, demo }, 'Топ-{promo} выходят в следующую лигу · нижние {demo} при группе от 10 человек опускаются ниже')}
        </div>

        <div className="col mt12" style={{ gap: 0 }}>
          {rows.length === 0 ? (
            <div className="muted small center" style={{ padding: '16px 0' }}>
              {tr('auto.league.emptyGroup', undefined, 'Группа ещё собирается — сделай тренировку и займи первое место!')}
            </div>
          ) : (
            rows.map((row) => {
              const z = zoneOf(row.rank);
              const header = z !== prevZone ? (
                <div
                  key={'zone-' + z}
                  className="row between"
                  style={{
                    alignItems: 'center', padding: '10px 6px 6px', marginTop: prevZone ? 4 : 0,
                    borderTop: prevZone ? '1px dashed rgba(255,255,255,0.12)' : 'none',
                  }}
                >
                  <span className="bold" style={{ fontSize: 10, letterSpacing: 0.8, color: z === 'promo' ? '#22c55e' : z === 'demo' ? '#ef4444' : '#94a3b8' }}>
                    {z === 'promo' ? '↑ ' : z === 'demo' ? '↓ ' : ''}{zoneLabel[z]}
                  </span>
                  <span className="muted" style={{ fontSize: 10 }}>
                    {z === 'promo'
                      ? tr('auto.league.zonePromoHint', { n: promo, league: tierName(nextTierInfo.name) }, 'топ-{n} → {league}')
                      : z === 'demo'
                        ? tr('auto.league.zoneDemoHint', { n: size - demo + 1 }, 'места с {n}')
                        : tr('auto.league.zoneHoldHint', undefined, 'остаёшься в лиге')}
                  </span>
                </div>
              ) : null;
              prevZone = z;
              return (
                <div key={row.userId || row.rank}>
                  {header}
                  {renderRow(row, row.userId || String(row.rank))}
                </div>
              );
            })
          )}
          {myFallback && (
            <div className="mt8" style={{ borderTop: '1px dashed rgba(255,255,255,0.16)', paddingTop: 8 }}>
              {renderRow(myFallback, 'my-fallback')}
            </div>
          )}
        </div>
      </div>

      <div className="card mt12">
        <div className="h2 mb12">{tr('auto.league.pointsTitle', undefined, 'Как начисляются очки лиги')}</div>
        <div className="col" style={{ gap: 8 }}>
          {[
            ['+20', tr('auto.league.ruleAnyWorkout', undefined, 'любой день с тренировкой')],
            ['+60', tr('auto.league.ruleMainGoal', undefined, 'выполненная основная цель дня')],
            ['+20 / +25', tr('auto.league.ruleExtraGoals', undefined, 'лёгкое и дополнительное задания')],
            [tr('auto.league.ruleUpTo20Pts', undefined, 'до +20'), tr('auto.league.ruleGoalShare', undefined, 'за долю выполнения личной цели дня')],
          ].map(([pts, desc]) => (
            <div key={pts} className="row" style={{ alignItems: 'center', gap: 10 }}>
              <span className="chip chip-green" style={{ minWidth: 76, justifyContent: 'center', fontWeight: 700 }}>{pts}</span>
              <span className="small" style={{ flex: 1 }}>{desc}</span>
            </div>
          ))}
        </div>
        <p className="muted small mt12" style={{ lineHeight: 1.45, marginBottom: 14 }}>
          {tr('auto.league.regularityNote', undefined, 'Очки считаются за регулярность и личный прогресс, а не за силовой рекорд — поэтому новичок с целью 5 отжиманий может обогнать опытного спортсмена, который пропускает тренировки.')}
        </p>
        <button
          type="button"
          className="btn btn-primary btn-block"
          onClick={() => { haptic('medium'); go('/train?ex=push&mode=daily'); }}
        >
          {tr('auto.league.goalCta', undefined, 'Принести очки лиге — выполнить цель дня')}
        </button>
      </div>
    </div>
  );
}

export default LeaguePage;
