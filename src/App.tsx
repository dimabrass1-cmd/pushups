import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from './lib/store';
import { clearStartParam, getStartParam } from './lib/telegram';
import { Mascot } from './game/mascot';
import { HomePage } from './pages/HomePage';
import { TrainPage } from './pages/TrainPage';
import { DuelPage } from './pages/DuelPage';
import { LeaguePage } from './pages/LeaguePage';
import { ProfilePage } from './pages/ProfilePage';
import { preloadPoseModel } from './lib/posePreload';
import { flushPendingWorkouts } from './lib/pendingWorkouts';
import { useI18n } from './lib/i18n';

type Route = { path: string; query: Record<string, string>; raw: string };

function parseHash(): Route {
  let h = window.location.hash || '#/';
  if (h.startsWith('#')) h = h.slice(1);
  if (!h.startsWith('/')) h = '/' + h;
  const qIdx = h.indexOf('?');
  const path = qIdx >= 0 ? h.slice(0, qIdx) : h;
  const qs = qIdx >= 0 ? h.slice(qIdx + 1) : '';
  const query: Record<string, string> = {};
  try {
    new URLSearchParams(qs).forEach((v, k) => { query[k] = v; });
  } catch {}
  return { path: path || '/', query, raw: h };
}

function Icon({ name }: { name: string }) {
  const common = { width: 23, height: 23, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.3, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (name) {
    case 'home': return <svg {...common}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9.5 21v-6h5v6" /></svg>;
    case 'league': return <svg {...common}><path d="M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6l7-3z" /><path d="m9 12 2 2 4-4" /></svg>;
    case 'duel': return <svg {...common}><path d="m4 4 16 16M20 4 4 20" /><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>;
    case 'profile': return <svg {...common}><circle cx="12" cy="8" r="4" /><path d="M4.5 21c1-4 4-6 7.5-6s6.5 2 7.5 6" /></svg>;
    default: return null;
  }
}

function CelebrationModal() {
  const { celebration, setCelebration } = useStore();
  const confetti = useMemo(() => {
    if (!celebration) return [];
    const colors = ['#22c55e', '#38bdf8', '#fbbf24', '#a855f7', '#f472b6'];
    return Array.from({ length: 30 }, (_, i) => ({
      left: (i * 37) % 100, color: colors[i % colors.length], delay: (i % 9) * 0.12,
    }));
  }, [celebration]);

  if (!celebration) return null;

  return (
    <div className="celebg" onClick={() => setCelebration(null)}>
      {confetti.map((c, i) => (
        <span key={i} className="confetti" style={{ left: `${c.left}%`, background: c.color, animationDelay: `${c.delay}s` }} />
      ))}
      <div className="celecard" onClick={(e) => e.stopPropagation()}>
        <div style={{ margin: '-24px -18px 12px', borderRadius: '24px 24px 0 0', overflow: 'hidden' }}>
          <img src="./img/art_win.jpg" alt="Огурчик празднует" style={{ width: '100%', display: 'block', aspectRatio: '16/8', objectFit: 'cover' }} />
        </div>
        <Mascot size={120} mood="hype" />
        <h2 className="h1 mt8" style={{ color: '#fcd34d' }}>
          {celebration.kind === 'chest' ? 'Сундук открыт!' : 'Новое достижение!'}
        </h2>
        <div className="col mt12" style={{ gap: 12 }}>
          {celebration.items.map((it, idx) => (
            <div key={idx} className="card" style={{ background: 'rgba(255,255,255,.05)', padding: 12 }}>
              <div className="bold" style={{ fontSize: 17 }}>{it.title}</div>
              {it.subtitle && <div className="small muted mt8">{it.subtitle}</div>}
              {(it.coins ?? 0) > 0 && (
                <div className="row mt8" style={{ justifyContent: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className="chip chip-gold">+{it.coins} монет</span>
                </div>
              )}
            </div>
          ))}
        </div>
        <button className="btn btn-primary btn-block mt16" onClick={() => setCelebration(null)}>Супер, продолжаем!</button>
      </div>
    </div>
  );
}

function Toasts() {
  const { toasts, dismissToast } = useStore();
  if (!toasts.length) return null;
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`} onClick={() => dismissToast(t.id)}>
          <span>{t.text}</span>
          <span style={{ opacity: 0.7 }}>✕</span>
        </div>
      ))}
    </div>
  );
}

function LegalPage({ kind, go }: { kind: 'privacy' | 'terms'; go: (to: string) => void }) {
  const isP = kind === 'privacy';
  return (
    <div className="page">
      <button className="btn btn-dark btn-sm mb12" onClick={() => go('/profile')}>← Назад</button>
      <div className="card">
        <h1 className="h1">{isP ? 'Политика конфиденциальности' : 'Условия использования'}</h1>
        <div className="col mt12" style={{ gap: 12, lineHeight: 1.5, fontSize: 14 }}>
          {isP ? (
            <>
              <p style={{ margin: 0 }}><b>Камера остаётся на твоём телефоне.</b> Видео и снимки с камеры обрабатываются прямо в браузере Telegram (MediaPipe). Мы не записываем, не отправляем и не храним видео с твоей камерой на сервере.</p>
              <p style={{ margin: 0 }}><b>Какие данные сохраняются в профиле:</b> имя, никнейм и ID Telegram (для входа и профиля), количество засчитанных повторений, результаты тренировок, рейтинг ELO, уровень, монеты, серия дней и задания.</p>
              <p style={{ margin: 0 }}><b>Уведомления:</b> если ты нажал Start в боте @pushupbattleapp_bot и включил напоминания в профиле, бот может присылать сообщения от имени Огурчика. Отключить их можно в любой момент переключателем в «Профиле» или блокировкой бота.</p>
              <p style={{ margin: 0 }}><b>Данные и аналитика:</b> мы не отправляем видео на сервер, не используем рекламные трекеры и не собираем фоновую аналитику поведения.</p>
            </>
          ) : (
            <>
              <p style={{ margin: 0 }}><b>Здоровье прежде всего.</b> Перед тренировкой разомнись. Не выполняй упражнения через боль. Используй восстановительные дни — мышцы растут в отдыхе. При травмах или заболеваниях сердечно-сосудистой системы сначала проконсультируйся с врачом.</p>
              <p style={{ margin: 0 }}><b>Честная игра:</b> счёт повторений ведёт камера автоматически по видимой технике. Попытки обмана (накрутка счётчика, запросы мимо сервера) нарушают правила дуэлей и лиг.</p>
              <p style={{ margin: 0 }}><b>Результат работы камеры:</b> точность зависит от освещения и положения телефона. Следуй подсказкам Огурчика о ракурсе и технике — так счёт будет максимально точным.</p>
              <p style={{ margin: 0 }}>Приложение предоставляется «как есть». Виртуальные монеты имеют только внутриигровую ценность и не выводятся в деньги.</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const { t } = useI18n();
  const store = useStore();
  const { profile } = store;
  const [route, setRoute] = useState<Route>(() => parseHash());

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const go = useCallback((to: string) => {
    const next = to.startsWith('/') ? to : '/' + to;
    const targetHash = '#' + next;
    if (window.location.hash === targetHash) setRoute(parseHash());
    else window.location.hash = targetHash;
    try { sessionStorage.setItem('pb_route_hash', targetHash); } catch {}
  }, []);

  useEffect(() => {
    try {
      if (window.location.hash && window.location.hash !== '#/') {
        sessionStorage.setItem('pb_route_hash', window.location.hash);
      }
    } catch {}
  }, [route.raw]);

  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }); }, [route.path]);

  // Deep link routing from ?startapp= (Telegram start_param)
  useEffect(() => {
    const sp = getStartParam();
    if (!sp) return;
    if (sp.startsWith('room_')) {
      const code = sp.slice(5).replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
      clearStartParam();
      if (code.length >= 3) go(`/train?ex=push&mode=duel&room=${code}`);
    } else if (sp === 'train') {
      clearStartParam();
      go('/train?ex=push&mode=daily');
    } else if (sp.startsWith('ch_')) {
      // store will fetch incomingChallenge; land user on duel hub where challenge card appears
      clearStartParam();
      if (route.path !== '/duel') go('/duel');
    } else if (sp === 'duel') {
      clearStartParam();
      if (route.path !== '/duel') go('/duel');
    }
  }, [go]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep profile fresh when returning to app from background (never during active /train route)
  useEffect(() => {
    const onVis = () => {
      if (!document.hidden && !route.path.startsWith('/train')) store.refresh().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [route.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // Warm pose model in background after main screen is ready (skip on saveData)
  useEffect(() => {
    if (!store.ready || !store.profile) return;
    try {
      if ((navigator as any).connection?.saveData) return;
    } catch {}
    let idleId: any = null;
    const timer = setTimeout(() => {
      const ric = (window as any).requestIdleCallback as undefined | ((cb: () => void, o?: { timeout: number }) => number);
      if (ric) idleId = ric(() => { void preloadPoseModel(); }, { timeout: 4000 });
      else void preloadPoseModel();
    }, 1800);
    return () => {
      clearTimeout(timer);
      if (idleId != null && (window as any).cancelIdleCallback) (window as any).cancelIdleCallback(idleId);
    };
  }, [store.ready, store.profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Flush offline-saved workouts once on ready and whenever network comes back
  useEffect(() => {
    if (!store.ready || !store.profile) return;
    let disposed = false;
    const run = () => {
      if (disposed || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
      void flushPendingWorkouts(store.recordWorkout, { silent: true });
    };
    const t = setTimeout(run, 2500);
    window.addEventListener('online', run);
    return () => { disposed = true; clearTimeout(t); window.removeEventListener('online', run); };
  }, [store.ready, store.profile?.id, store.recordWorkout]);

  const isTrain = route.path === '/train';
  const activeTab = route.path === '/' ? '/' : route.path.startsWith('/league') ? '/league' : route.path.startsWith('/duel') ? '/duel' : '/profile';

  let page: React.ReactNode;
  switch (route.path) {
    case '/': page = <HomePage go={go} />; break;
    case '/train': page = <TrainPage search={route.query} go={go} />; break;
    case '/duel': page = <DuelPage go={go} />; break;
    case '/league': page = <LeaguePage go={go} />; break;
    case '/wardrobe': page = <ProfilePage go={go} search={route.query} />; break;
    case '/profile': page = <ProfilePage go={go} search={route.query} />; break;
    case '/privacy': page = <LegalPage kind="privacy" go={go} />; break;
    case '/terms': page = <LegalPage kind="terms" go={go} />; break;
    default: page = <HomePage go={go} />;
  }

  return (
    <>
      {!isTrain && (
        <div className="topbar">
          <div className="topbar-in">
            <div className="row" style={{ gap: 6 }}>
              <div className="tb-link" onClick={() => go('/profile')} style={{ padding: 0, lineHeight: 0 }}>
                <Mascot size={36} />
              </div>
              <button className="tb-pill tb-link" style={{ color: '#7dd3fc' }} onClick={() => go('/profile')} title={t('profile.tabPersona')}>
                {t('topbar.level', { n: profile?.level ?? 1 })}
              </button>
            </div>
            <div className="row" style={{ gap: 4 }}>
              <button className="tb-pill tb-link" style={{ color: '#fb923c' }} onClick={() => go('/')} title={t('home.streakLabel')}>
                🔥 {profile?.streakCurrent ?? 0}
              </button>
              <button className="tb-pill tb-link" style={{ color: '#fcd34d' }} onClick={() => go('/')} title={t('profile.coinsNote')}>
                💰 {profile?.coins ?? 0}
              </button>
            </div>
          </div>
        </div>
      )}

      {page}

      {!isTrain && (
        <nav className="bottomnav">
          <div className="bn-in">
            <button className={`bn-btn ${activeTab === '/' ? 'active' : ''}`} onClick={() => go('/')}><Icon name="home" />{t('nav.home')}</button>
            <button className={`bn-btn ${activeTab === '/league' ? 'active' : ''}`} onClick={() => go('/league')}><Icon name="league" />{t('nav.league')}</button>
            <button className={`bn-btn ${activeTab === '/duel' ? 'active' : ''}`} onClick={() => go('/duel')}><Icon name="duel" />{t('nav.duel')}</button>
            <button className={`bn-btn ${activeTab === '/profile' ? 'active' : ''}`} onClick={() => go('/profile')}><Icon name="profile" />{t('nav.profile')}</button>
          </div>
        </nav>
      )}

      <Toasts />
      <CelebrationModal />
    </>
  );
}
