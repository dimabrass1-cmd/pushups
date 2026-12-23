import React, { useEffect, useMemo, useState } from 'react';
import { useStore } from '../lib/store';
import type { CatalogItem } from '../lib/types';
import { haptic } from '../lib/telegram';
import { Mascot } from '../game/mascot';
import {
  xpProgress, RARITY, SLOTS, EXERCISE_NAMES, ACHIEVEMENTS, getAchievementProgress,
} from '../game/config.mjs';

type Tab = 'closet' | 'shop' | 'ach' | 'stats';

const SLOT_LIST = SLOTS as unknown as Array<{ id: string; title: string; short?: string }>;
const RARITY_MAP = RARITY as unknown as Record<string, { label: string; color: string }>;
const EX_NAMES = EXERCISE_NAMES as unknown as Record<string, string>;
const ACH_LIST = ACHIEVEMENTS as unknown as Array<{
  code: string; title: string; desc: string; coins: number; rewardItemId?: string | null;
}>;

function exName(ex: string): string {
  return EX_NAMES[ex] || ex;
}

function achProgress(code: string, profile: NonNullable<ReturnType<typeof useStore>['profile']>) {
  try {
    const raw: any = getAchievementProgress(code, profile);
    const cur = Number(raw?.cur ?? 0) || 0;
    const target = Number(raw?.target ?? 1) || 1;
    return { cur, target, done: Boolean(raw?.done), pct: Math.min(100, Math.max(0, (cur / target) * 100)) };
  } catch {
    return { cur: 0, target: 1, done: false, pct: 0 };
  }
}

function getInitialTab(): Tab {
  try {
    const hash = window.location.hash || '';
    const qi = hash.indexOf('?');
    const hashParams = new URLSearchParams(qi >= 0 ? hash.slice(qi + 1) : '');
    const searchParams = new URLSearchParams(window.location.search);
    const t = hashParams.get('tab') || searchParams.get('tab');
    if (t === 'closet' || t === 'shop' || t === 'ach' || t === 'stats') return t;
  } catch {}
  return 'closet';
}

export function WardrobePage({ go }: { go: (to: string) => void }) {
  const store = useStore();
  const {
    profile, catalog, ownedIds, unlockedAchievements, recentWorkouts,
    equipItem, buyItem, refresh, track,
  } = store;

  const [tab, setTab] = useState<Tab>(getInitialTab);
  const [slotFilter, setSlotFilter] = useState<string>('all');
  const [previewEq, setPreviewEq] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const eqKey = JSON.stringify(profile?.equipped || {});
  useEffect(() => {
    try { setPreviewEq(JSON.parse(eqKey)); } catch { setPreviewEq({}); }
  }, [eqKey]);

  useEffect(() => {
    track('wardrobe_view', { tab });
  }, [tab, track]);

  const switchTab = (t: Tab) => {
    haptic('light');
    setTab(t);
  };

  const isEquipped = (slot: string, id: string) => profile?.equipped?.[slot] === id;

  const handleEquip = async (slot: string, id: string | null) => {
    if (busy) return;
    setBusy(`eq:${slot}`);
    try {
      const ok = await equipItem(slot, id);
      if (ok) {
        setPreviewEq((prev) => ({ ...prev, [slot]: id }));
        haptic('light');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleUnequipAll = async () => {
    if (busy || !profile) return;
    setBusy('unequip_all');
    try {
      const slots = SLOT_LIST.map((s) => s.id);
      for (const s of slots) {
        const has = profile.equipped?.[s] || previewEq[s];
        if (has) {
          await equipItem(s, null);
        }
      }
      setPreviewEq({});
      haptic('success');
    } finally {
      setBusy(null);
    }
  };

  const handleBuy = async (item: CatalogItem) => {
    if (busy) return;
    setBusy(`buy:${item.id}`);
    try {
      const ok = await buyItem(item.id);
      if (ok) setPreviewEq((prev) => ({ ...prev, [item.slot]: item.id }));
    } finally {
      setBusy(null);
    }
  };

  const achSummary = useMemo(() => {
    if (!profile) return { openCount: 0, total: ACH_LIST.length };
    let openCount = 0;
    for (const a of ACH_LIST) {
      if (unlockedAchievements.includes(a.code) || achProgress(a.code, profile).done) openCount++;
    }
    return { openCount, total: ACH_LIST.length };
  }, [profile, unlockedAchievements]);

  if (!profile) {
    return (
      <div className="page">
        <div className="card center mt16" style={{ padding: '32px 20px' }}>
          <Mascot size={150} mood="idle" />
          <div className="h2 mt12">Шкаф ещё загружается</div>
          <p className="muted">Если профиль не появился — проверь соединение и попробуй ещё раз.</p>
          <button type="button" className="btn btn-primary btn-block mt12" onClick={() => { void refresh(); }}>
            Обновить данные
          </button>
        </div>
      </div>
    );
  }

  const lvl = xpProgress(profile.xp);
  const filteredCatalog = catalog
    .filter((i) => slotFilter === 'all' || i.slot === slotFilter)
    .slice()
    .sort((a, b) => (a.sort || 0) - (b.sort || 0));
  const closetItems = filteredCatalog.filter((i) => ownedIds.includes(i.id));

  const previewDiffers = SLOT_LIST.some((s) => (previewEq[s.id] || null) !== (profile.equipped?.[s.id] || null));
  const previewMood = previewDiffers ? 'happy' : 'idle';

  const renderEquipButtons = (item: CatalogItem) => {
    const worn = isEquipped(item.slot, item.id);
    const isBusy = busy === `eq:${item.slot}`;
    return worn ? (
      <button
        type="button"
        className="btn btn-dark btn-sm btn-block"
        disabled={isBusy || Boolean(busy)}
        onClick={() => { void handleEquip(item.slot, null); }}
      >
        Надето ✓
      </button>
    ) : (
      <button
        type="button"
        className="btn btn-primary btn-sm btn-block"
        disabled={isBusy || Boolean(busy)}
        onClick={() => { void handleEquip(item.slot, item.id); }}
      >
        Надеть
      </button>
    );
  };

  return (
    <div className="page">
      {/* Предпросмотр Огурчика */}
      <div
        className="card"
        style={{
          background: 'radial-gradient(90% 85% at 50% 35%, rgba(34,197,94,0.22) 0%, rgba(28,34,52,1) 72%)',
          border: '1px solid rgba(34,197,94,0.3)',
        }}
      >
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div>
            <div className="h2">{profile.displayName || 'Игрок'}</div>
            <div className="row mt8" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className="chip chip-blue">Ур. {lvl?.level || profile.level}</span>
              <span className="chip chip-gold">💰 {profile.coins}</span>
            </div>
          </div>
          {previewDiffers && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={Boolean(busy)}
              onClick={() => {
                try { setPreviewEq(JSON.parse(eqKey)); } catch { setPreviewEq({ ...profile.equipped }); }
              }}
            >
              Сбросить примерку
            </button>
          )}
        </div>
        <div className="center mt8">
          <Mascot equipped={previewEq} size={170} mood={previewMood} />
        </div>
        <div className="row mt8" style={{ justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span className="muted small">{previewDiffers ? 'Примерка — нажми «Надеть» на предмете' : 'Твой боевой Огурчик'}</span>
          <button
            type="button"
            className="btn btn-dark btn-sm"
            disabled={Boolean(busy)}
            onClick={() => { void handleUnequipAll(); }}
          >
            {busy === 'unequip_all' ? 'Снимаем…' : 'Снять все аксессуары'}
          </button>
        </div>
      </div>

      {/* Вкладки */}
      <div className="seg mt12">
        {([
          ['closet', `Шкаф (${ownedIds.length})`],
          ['shop', 'Магазин'],
          ['ach', `Награды ${achSummary.openCount}/${achSummary.total}`],
          ['stats', 'Статистика'],
        ] as Array<[Tab, string]>).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={tab === id ? 'active' : ''}
            style={{ fontSize: 12, padding: '10px 4px' }}
            onClick={() => switchTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Фильтр слотов для шкафа и магазина */}
      {(tab === 'closet' || tab === 'shop') && (
        <div className="row mt12" style={{ overflowX: 'auto', gap: 8, paddingBottom: 4, flexWrap: 'nowrap' }}>
          <button
            type="button"
            className={`chip ${slotFilter === 'all' ? 'chip-green' : ''}`}
            style={{ cursor: 'pointer', border: '1px solid #2e3854', flexShrink: 0 }}
            onClick={() => setSlotFilter('all')}
          >
            Все
          </button>
          {SLOT_LIST.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`chip ${slotFilter === s.id ? 'chip-green' : ''}`}
              style={{ cursor: 'pointer', border: '1px solid #2e3854', flexShrink: 0 }}
              onClick={() => setSlotFilter(s.id)}
            >
              {s.title}
            </button>
          ))}
        </div>
      )}

      {/* ШКАФ */}
      {tab === 'closet' && (
        <div className="mt12">
          {closetItems.length === 0 ? (
            <div className="card center" style={{ padding: '26px 20px' }}>
              <Mascot size={110} mood="hype" />
              <div className="h2 mt12">
                {slotFilter === 'all' ? 'В шкафу пока пусто' : 'В этом слоте пока ничего нет'}
              </div>
              <p className="muted small">Выполняй задания дня, открывай сундук недели и загляни в магазин — там много классных штук!</p>
              <button type="button" className="btn btn-primary btn-block mt8" onClick={() => switchTab('shop')}>
                В магазин 🛍️
              </button>
            </div>
          ) : (
            <div className="grid2">
              {closetItems.map((item) => {
                const rar = RARITY_MAP[item.rarity] || { label: item.rarity, color: '#94a3b8' };
                const eqOnly = { [item.slot]: item.id };
                return (
                  <div
                    key={item.id}
                    className={`card rar-${item.rarity}`}
                    style={{ padding: 12, cursor: 'pointer', border: isEquipped(item.slot, item.id) ? '1px solid rgba(34,197,94,0.5)' : undefined }}
                    onClick={() => {
                      haptic('light');
                      setPreviewEq((prev) => ({
                        ...prev,
                        [item.slot]: prev[item.slot] === item.id ? null : item.id,
                      }));
                    }}
                  >
                    <div className="center"><Mascot equipped={eqOnly} size={76} /></div>
                    <div className="small bold mt8" style={{ color: rar.color }}>{rar.label}</div>
                    <div className="bold" style={{ fontSize: 14, minHeight: 34 }}>{item.title}</div>
                    <div className="mt8" onClick={(e) => e.stopPropagation()}>
                      {renderEquipButtons(item)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* МАГАЗИН */}
      {tab === 'shop' && (
        <div className="mt12">
          <div className="card mb12" style={{ padding: 0, overflow: 'hidden', border: '1px solid rgba(251,191,36,.35)' }}>
            <img src="./img/art_shop.jpg" alt="Лавка Огурчика" style={{ width: '100%', display: 'block', aspectRatio: '16/9', objectFit: 'cover' }} />
          </div>
          <div className="row between mb12" style={{ padding: '0 2px' }}>
            <span className="muted small">Покупка сразу надевает предмет на Огурчика</span>
            <span className="chip chip-gold">💰 {profile.coins}</span>
          </div>
          <div className="grid2">
            {filteredCatalog.map((item) => {
              const rar = RARITY_MAP[item.rarity] || { label: item.rarity, color: '#94a3b8' };
              const owned = ownedIds.includes(item.id);
              const isExclusive = Boolean(item.unlock_ach) || item.price === 0;
              const ach = ACH_LIST.find((a) => a.code === item.unlock_ach || a.rewardItemId === item.id);
              const ap = ach ? achProgress(ach.code, profile) : null;
              const shortCoins = item.price - profile.coins;

              return (
                <div
                  key={item.id}
                  className="card"
                  style={{ padding: 12, cursor: 'pointer' }}
                  onClick={() => {
                    haptic('light');
                    setPreviewEq((prev) => ({ ...prev, [item.slot]: item.id }));
                  }}
                >
                  <div className="center" style={{ position: 'relative' }}>
                    <Mascot equipped={{ [item.slot]: item.id }} size={76} mood={isExclusive && !owned ? 'rest' : 'idle'} />
                    {isExclusive && !owned && <span style={{ position: 'absolute', top: 0, right: 4, fontSize: 20 }}>🔒</span>}
                  </div>
                  <div className="small bold mt8" style={{ color: rar.color }}>{rar.label}</div>
                  <div className="bold" style={{ fontSize: 14 }}>{item.title}</div>

                  <div className="mt8" onClick={(e) => e.stopPropagation()}>
                    {isExclusive ? (
                      owned ? (
                        renderEquipButtons(item)
                      ) : (
                        <div style={{ background: 'rgba(250,204,21,0.08)', borderRadius: 12, padding: 8 }}>
                          <div className="small bold" style={{ color: '#facc15' }}>🔒 Только за достижение</div>
                          {ach && (
                            <>
                              <div className="muted small mt8">{ach.title}</div>
                              {ap && (
                                <>
                                  <div className="bar bar-gold mt8" style={{ height: 7 }}><i style={{ width: `${ap.pct}%` }} /></div>
                                  <div className="muted small mt8">{ap.cur} / {ap.target}</div>
                                </>
                              )}
                            </>
                          )}
                        </div>
                      )
                    ) : owned ? (
                      renderEquipButtons(item)
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-gold btn-sm btn-block"
                          disabled={profile.coins < item.price || Boolean(busy)}
                          onClick={() => { void handleBuy(item); }}
                        >
                          {busy === `buy:${item.id}` ? 'Покупаем…' : `Купить · ${item.price} 💰`}
                        </button>
                        {shortCoins > 0 && (
                          <div className="small mt8" style={{ color: '#f87171' }}>Не хватает {shortCoins} монет</div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ДОСТИЖЕНИЯ */}
      {tab === 'ach' && (
        <div className="mt12 col" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {ACH_LIST.map((a) => ({
            a,
            p: achProgress(a.code, profile),
            open: unlockedAchievements.includes(a.code) || achProgress(a.code, profile).done,
          }))
            .sort((x, y) => {
              if (x.open !== y.open) return x.open ? 1 : -1;
              return y.p.pct - x.p.pct;
            })
            .map(({ a, p, open }) => {
              const rewardItem = a.rewardItemId ? catalog.find((c) => c.id === a.rewardItemId) : undefined;
              return (
                <div
                  key={a.code}
                  className="card"
                  style={{
                    opacity: open ? 1 : 0.88,
                    border: open ? '1px solid rgba(34,197,94,0.45)' : undefined,
                    background: open ? 'linear-gradient(135deg, rgba(34,197,94,0.12), #1c2234 55%)' : undefined,
                  }}
                >
                  <div className="row between" style={{ alignItems: 'flex-start' }}>
                    <div className="row">
                      <div
                        className="center"
                        style={{
                          width: 40, height: 40, borderRadius: 12, fontSize: 20, flexShrink: 0,
                          background: open ? '#22c55e' : '#252e45',
                        }}
                      >
                        {open ? '✅' : '🏅'}
                      </div>
                      <div>
                        <div className="bold">{a.title}</div>
                        <div className="muted small mt8">{a.desc}</div>
                      </div>
                    </div>
                    {open && <span className="chip chip-green">Открыто</span>}
                  </div>
                  <div className={`bar mt12${open ? ' bar-gold' : ''}`}><i style={{ width: `${p.pct}%` }} /></div>
                  <div className="row between mt8">
                    <span className="small muted">{Math.min(p.cur, p.target)} / {p.target}</span>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <span className="chip chip-gold">+{a.coins} монет</span>
                      {rewardItem && <span className="chip chip-blue">🎁 {rewardItem.title}</span>}
                    </div>
                  </div>
                </div>
              );
            })}
        </div>
      )}

      {/* СТАТИСТИКА */}
      {tab === 'stats' && (
        <div className="mt12">
          <div className="grid2">
            {[
              { label: 'Всего повторений', val: profile.totalReps, icon: '💪', accent: '#4ade80' },
              { label: 'Тренировок', val: profile.workoutsCount, icon: '🏋️', accent: '#38bdf8' },
              { label: 'Рекорд отжиманий', val: profile.pushBest, icon: '🔥', accent: '#fb923c' },
              { label: 'Рекорд приседаний', val: profile.squatBest, icon: '🦵', accent: '#a78bfa' },
              { label: 'Подъёмов корпуса', val: profile.situpBest, icon: '⚡', accent: '#facc15' },
              { label: 'Побед в дуэлях', val: profile.wins, icon: '🏆', accent: '#4ade80' },
            ].map((s) => (
              <div key={s.label} className="card">
                <div className="row between">
                  <span style={{ fontSize: 22 }}>{s.icon}</span>
                </div>
                <div className="h1 mt8" style={{ color: s.accent }}>{s.val}</div>
                <div className="muted small mt8">{s.label}</div>
              </div>
            ))}
          </div>
          <div className="card mt12 row between" style={{ background: 'rgba(251,146,60,0.1)', border: '1px solid rgba(251,146,60,0.3)' }}>
            <div className="row">
              <span style={{ fontSize: 26 }}>🔥</span>
              <div>
                <div className="bold">Лучшая серия тренировок</div>
                <div className="muted small">Текущая серия: {profile.streakCurrent} дн.</div>
              </div>
            </div>
            <div className="h2" style={{ color: '#fb923c' }}>{profile.streakBest} дн.</div>
          </div>

          <div className="card mt12">
            <div className="row between mb8">
              <div className="h2">Последние тренировки</div>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => go('/train?ex=push&mode=free')}>+ Тренировка</button>
            </div>
            {recentWorkouts.length === 0 ? (
              <p className="muted small">Пока нет записей — первая тренировка появится здесь после камеры.</p>
            ) : (
              recentWorkouts.map((w) => {
                let dateStr = w.created_at;
                try {
                  dateStr = new Date(w.created_at).toLocaleString('ru-RU', {
                    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
                  });
                } catch {}
                return (
                  <div key={w.id} className="list-row row between">
                    <div className="row">
                      <span style={{ fontSize: 20 }}>
                        {w.exercise === 'push' ? '💪' : w.exercise === 'squat' ? '🦵' : '🔥'}
                      </span>
                      <div>
                        <div className="bold" style={{ fontSize: 14 }}>{exName(w.exercise)}</div>
                        <div className="muted small">{dateStr}</div>
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div className="bold" style={{ color: '#4ade80' }}>{w.reps} повт.</div>
                      <div className="muted small">подход {w.best_set}</div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default WardrobePage;
