import { useEffect, useState } from 'react';
import {
  canAddToHomeScreen,
  addToHomeScreen,
  checkHomeScreenStatus,
  onHomeScreenAdded,
  haptic,
} from '../lib/telegram';
import { useI18n } from '../lib/i18n';
import { useStore } from '../lib/store';

export function InstallAppCard() {
  const { pushToast } = useStore();
  const { t: tr } = useI18n();
  const [hsStatus, setHsStatus] = useState<string | null>(null);
  const [canNative, setCanNative] = useState<boolean>(false);

  useEffect(() => {
    let alive = true;
    setCanNative(canAddToHomeScreen());
    checkHomeScreenStatus((st) => { if (alive) setHsStatus(st); });
    const off = onHomeScreenAdded(() => {
      if (!alive) return;
      setHsStatus('added');
      pushToast(tr('home.installAddedToast', undefined, 'Ярлык добавлен на главный экран!'), 'good');
    });
    return () => { alive = false; off(); };
  }, [pushToast, tr]);

  return (
    <details className="card home-details mt12">
      <summary className="row between" style={{ cursor: 'pointer', alignItems: 'center' }}>
        <span className="bold" style={{ fontSize: 15.5 }}>
          {tr('home.installTitle', undefined, 'На главный экран')}
        </span>
        <span className="chip chip-green" style={{ fontSize: 11 }} aria-hidden="true">📱</span>
      </summary>

      <div className="mt12" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="muted small" style={{ lineHeight: 1.45 }}>
          {tr('home.installSub', undefined, 'Добавь ярлык на телефон — игра будет открываться в одно касание, как обычное приложение, прямо через Telegram')}
        </div>

        {hsStatus === 'added' ? (
          <div style={{ color: '#4ade80', fontWeight: 800, fontSize: 13 }}>
            {tr('home.installAdded', undefined, '✅ Ярлык уже на главном экране')}
          </div>
        ) : canNative && hsStatus !== 'unsupported' ? (
          <button
            type="button"
            className="btn btn-primary btn-block"
            style={{ minHeight: 44 }}
            onClick={() => { haptic('medium'); addToHomeScreen(); }}
          >
            {tr('home.installBtn', undefined, '📱 Добавить на главный экран')}
          </button>
        ) : null}

        <div className="small muted" dir="auto" style={{ lineHeight: 1.45, fontSize: 12.5, color: '#cbd5e1', textAlign: 'start' }}>
          {tr('home.installTelegramStep', undefined, 'Прямо в Telegram: нажми ⋮ (три точки) или … в правом верхнем углу игры → «Добавить на главный экран» (Add to Home Screen) → подтверди. Кнопка выше открывает системное окно добавления ярлыка, если Telegram поддерживает.')}
        </div>
        <div className="small muted" dir="auto" style={{ lineHeight: 1.45, fontSize: 12.5, color: '#cbd5e1', textAlign: 'start' }}>
          {tr('home.installIosStep', undefined, 'iPhone / iPad через Safari (если игра открыта в браузере): нажми «Поделиться» (иконка со стрелкой ⬆️ внизу на iPhone или вверху на iPad) → «На экран Домой» → «Добавить».')}
        </div>
        <div className="small muted" dir="auto" style={{ lineHeight: 1.45, fontSize: 12.5, color: '#cbd5e1', textAlign: 'start' }}>
          {tr('home.installAndroidStep', undefined, 'Android через Chrome: меню ⋮ → «Добавить на главный экран» или «Установить приложение». Если ярлык не появился — разреши Telegram добавлять ярлыки в настройках телефона.')}
        </div>
        <div className="muted" dir="auto" style={{ fontSize: 12, lineHeight: 1.45, textAlign: 'start' }}>
          {tr('home.installDesktopNote', undefined, 'На компьютере (Windows / Mac / Linux) ярлык на рабочий стол не нужен: открывай игру из закреплённого чата с ботом @pushupbattleapp_bot или сохрани страницу в закладки (Ctrl+D / ⌘+D).')}
        </div>
      </div>
    </details>
  );
}
