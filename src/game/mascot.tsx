import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../lib/i18n';
import type { MascotProps } from './mascotTypes';
import './mascot.css';

export function Mascot(props: MascotProps): JSX.Element {
  const { t } = useI18n();
  const { size = 180, mood = 'idle', line, className, popKey } = props;
  const spriteRef = useRef<HTMLDivElement>(null);
  const [popping, setPopping] = useState(false);

  useEffect(() => {
    if (popKey === undefined) return;
    setPopping(true);
    const el = spriteRef.current;
    if (el) {
      el.classList.remove('mascot-pop');
      void el.offsetWidth;
      el.classList.add('mascot-pop');
    }
  }, [popKey]);

  const hasLine = typeof line === 'string' && line.trim().length > 0;
  const wrapClass = ['mascot-wrap', className].filter(Boolean).join(' ');
  const spriteClass = ['mascot-sprite', `mood-${mood}`, popping ? 'mascot-pop' : ''].filter(Boolean).join(' ');

  return (
    <div className={wrapClass} style={{ width: size, height: size }}>
      {hasLine && <div className="mascot-line">{line}</div>}
      <div
        ref={spriteRef}
        className={spriteClass}
        onAnimationEnd={(e) => {
          if (e.animationName === 'mascot-pop') setPopping(false);
        }}
      >
        <img className="mascot-base" src="./img/icon.png" alt={t('celebration.imageAlt', undefined, 'Огурчик празднует')} draggable={false} />
      </div>
    </div>
  );
}

export default Mascot;
