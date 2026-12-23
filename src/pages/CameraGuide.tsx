import { useId } from 'react';
import { useI18n } from '../lib/i18n';

interface CameraGuideProps {
  ex: 'push' | 'squat' | 'situp';
  viewMode?: 'auto' | 'side' | 'front';
  compact?: boolean;
}

function PhoneStanding({ x, y, angle = 0 }: { x: number; y: number; angle?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${angle})`}>
      <rect x={-12} y={-20} width={24} height={40} rx={5} fill="#0b1120" stroke="#64748b" strokeWidth={1.6} />
      <rect x={-9} y={-14} width={18} height={28} rx={2.5} fill="#16243b" />
      <path d="M-5 0 L-2 -4 L1 4 L5 -2" fill="none" stroke="#4ade80" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={0} cy={-17} r={1.6} fill="#38bdf8" />
      <circle cx={12} cy={-13} r={2.2} fill="#38bdf8" stroke="#0f172a" strokeWidth={1} />
    </g>
  );
}

function PhoneFlat({ x, y, angle = -14 }: { x: number; y: number; angle?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${angle})`}>
      <rect x={-13} y={-22} width={26} height={44} rx={5} fill="#0b1120" stroke="#64748b" strokeWidth={1.6} />
      <rect x={-10} y={-16} width={20} height={34} rx={3} fill="#1d3b53" stroke="#38bdf8" strokeOpacity={0.5} strokeWidth={1} />
      <circle cx={0} cy={-19} r={1.8} fill="#38bdf8" />
      <path d="M-5 -2 L0 -7 L5 -2" fill="none" stroke="#4ade80" strokeWidth={1.8} strokeLinecap="round" />
    </g>
  );
}

function DistanceArrow({ x1, x2, y }: { x1: number; x2: number; y: number }) {
  const { t: tr } = useI18n();
  const label = tr('auto.guide.distUnit', undefined, '1.5–2 м');
  const mid = (x1 + x2) / 2;
  const boxW = Math.max(54, label.length * 7.4 + 16);
  return (
    <g>
      <line x1={x1} y1={y} x2={x2} y2={y} stroke="#94a3b8" strokeWidth={1.5} />
      <path d={`M${x1} ${y} L${x1 + 6} ${y - 3.5} M${x1} ${y} L${x1 + 6} ${y + 3.5}`} fill="none" stroke="#94a3b8" strokeWidth={1.5} strokeLinecap="round" />
      <path d={`M${x2} ${y} L${x2 - 6} ${y - 3.5} M${x2} ${y} L${x2 - 6} ${y + 3.5}`} fill="none" stroke="#94a3b8" strokeWidth={1.5} strokeLinecap="round" />
      <rect x={mid - boxW / 2} y={y - 10} width={boxW} height={20} rx={10} fill="#0f172a" stroke="#334155" strokeWidth={1} />
      <text x={mid} y={y + 4} textAnchor="middle" fontSize={11} fontWeight={800} fill="#e2e8f0">{label}</text>
    </g>
  );
}

function ZoneTag({ cx, y, text }: { cx: number; y: number; text: string }) {
  const units = Array.from(text).reduce((acc, ch) => acc + (ch.charCodeAt(0) > 0x2e80 ? 1.6 : 1), 0);
  const w = Math.max(120, units * 7.2 + 26);
  const left = Math.max(8, Math.min(352 - w, cx - w / 2));
  return (
    <g transform={`translate(${left} ${y})`}>
      <rect x={0} y={0} width={w} height={21} rx={10.5} fill="rgba(34,197,94,.18)" stroke="rgba(74,222,128,.5)" strokeWidth={1} />
      <circle cx={11} cy={10.5} r={3} fill="#4ade80" />
      <text x={19} y={14.5} fontSize={10.8} fontWeight={700} fill="#bbf7d0">{text}</text>
    </g>
  );
}

function JointDot({ x, y }: { x: number; y: number }) {
  return <circle cx={x} cy={y} r={4.5} fill="#4ade80" stroke="#0f172a" strokeWidth={2} />;
}

function Limb({ points, width = 13, opacity = 1 }: { points: string; width?: number; opacity?: number }) {
  return (
    <g opacity={opacity}>
      <polyline points={points} fill="none" stroke="#15803d" strokeWidth={width + 4} strokeLinecap="round" strokeLinejoin="round" />
      <polyline points={points} fill="none" stroke="#22c55e" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}

function Head({ cx, cy, lookLeft = true }: { cx: number; cy: number; lookLeft?: boolean }) {
  const dir = lookLeft ? -1 : 1;
  return (
    <g>
      <circle cx={cx} cy={cy} r={15} fill="#4ade80" stroke="#15803d" strokeWidth={2.5} />
      <path d={`M${cx - 14} ${cy - 4} Q${cx} ${cy - 10} ${cx + 14} ${cy - 4}`} fill="none" stroke="#38bdf8" strokeWidth={4} strokeLinecap="round" />
      <circle cx={cx + dir * 5} cy={cy + 1} r={2} fill="#0f172a" />
      <path d={`M${cx + dir * 7} ${cy + 6} Q${cx + dir * 4} ${cy + 8} ${cx + dir * 2} ${cy + 6}`} fill="none" stroke="#14532d" strokeWidth={1.6} strokeLinecap="round" />
    </g>
  );
}

export function CameraGuide({ ex, viewMode = 'auto', compact = false }: CameraGuideProps) {
  const { t: tr } = useI18n();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const isFrontPush = ex === 'push' && viewMode === 'front';

  const caption = isFrontPush
    ? tr('guide.capFront')
    : ex === 'push'
      ? tr('guide.capSide')
      : ex === 'squat'
        ? tr('guide.capSquat')
        : tr('guide.capSitup');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', justifyContent: 'center' }}>
      <svg
        viewBox="0 0 360 168"
        role="img"
        aria-label={caption}
        style={{ width: '100%', flex: '1 1 auto', minHeight: 0, display: 'block', direction: 'ltr' }}
      >
        <defs>
          <linearGradient id={`bg-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1c2234" />
            <stop offset="100%" stopColor="#141a29" />
          </linearGradient>
          <radialGradient id={`glow-${uid}`} cx="0.5" cy="0.55" r="0.55">
            <stop offset="0%" stopColor="#22c55e" stopOpacity={0.16} />
            <stop offset="100%" stopColor="#22c55e" stopOpacity={0} />
          </radialGradient>
        </defs>

        <rect x={2} y={2} width={356} height={164} rx={18} fill={`url(#bg-${uid})`} stroke="rgba(255,255,255,.09)" strokeWidth={1} />
        <ellipse cx={180} cy={96} rx={155} ry={72} fill={`url(#glow-${uid})`} />

        {isFrontPush && (
          <g>
            <rect x={102} y={112} width={232} height={18} rx={9} fill="#252e46" stroke="#334155" strokeWidth={1.2} />
            <line x1={14} y1={131} x2={346} y2={131} stroke="#2d3752" strokeWidth={1.5} strokeDasharray="3 6" />

            {/* Camera sight cone */}
            <polygon points="48,110 112,68 112,130" fill="rgba(56,189,248,.10)" />
            <line x1={48} y1={110} x2={112} y2={68} stroke="#38bdf8" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={48} y1={110} x2={112} y2={130} stroke="#38bdf8" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="4 4" />

            {/* Highlight zone: shoulders & arms */}
            <rect x={110} y={64} width={108} height={70} rx={20} fill="rgba(74,222,128,.10)" stroke="#4ade80" strokeWidth={2} strokeDasharray="6 4" />

            {/* Legs — outside the required frame */}
            <Limb points="228,104 274,114 310,120" width={13} opacity={0.45} />
            <Limb points="224,100 268,106 306,112" width={11} opacity={0.32} />

            {/* Prone body */}
            <line x1={140} y1={96} x2={226} y2={103} stroke="#15803d" strokeWidth={31} strokeLinecap="round" />
            <line x1={140} y1={96} x2={226} y2={103} stroke="#22c55e" strokeWidth={26} strokeLinecap="round" />
            <line x1={212} y1={96} x2={228} y2={108} stroke="#15803d" strokeWidth={24} strokeLinecap="round" opacity={0.7} />

            {/* Bent pushup arms */}
            <Limb points="144,94 126,112 146,120" width={10} />
            <Limb points="144,102 134,122 154,124" width={10} />
            <circle cx={146} cy={120} r={5} fill="#4ade80" stroke="#15803d" strokeWidth={1.5} />
            <circle cx={154} cy={124} r={5} fill="#4ade80" stroke="#15803d" strokeWidth={1.5} />

            <Head cx={122} cy={95} />
            <JointDot x={144} y={96} />
            <JointDot x={126} y={112} />

            <PhoneFlat x={30} y={112} angle={-12} />
            <DistanceArrow x1={50} x2={112} y={150} />
            <ZoneTag cx={164} y={34} text={tr('guide.tagArms')} />
          </g>
        )}

        {!isFrontPush && ex === 'push' && (
          <g>
            <rect x={88} y={138} width={238} height={12} rx={6} fill="#252e46" stroke="#334155" strokeWidth={1.2} />
            <line x1={12} y1={150} x2={348} y2={150} stroke="#2d3752" strokeWidth={1.2} />

            {/* Sight cone */}
            <polygon points="55,112 94,60 94,140" fill="rgba(56,189,248,.10)" />
            <line x1={55} y1={112} x2={94} y2={60} stroke="#38bdf8" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={55} y1={112} x2={94} y2={140} stroke="#38bdf8" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="4 4" />

            <rect x={92} y={60} width={150} height={80} rx={20} fill="rgba(74,222,128,.10)" stroke="#4ade80" strokeWidth={2} strokeDasharray="6 4" />

            {/* Legs */}
            <Limb points="222,104 266,118 304,134" width={13} />
            <line x1={302} y1={133} x2={312} y2={138} stroke="#15803d" strokeWidth={7} strokeLinecap="round" />

            {/* Torso */}
            <line x1={128} y1={90} x2={222} y2={104} stroke="#15803d" strokeWidth={31} strokeLinecap="round" />
            <line x1={128} y1={90} x2={222} y2={104} stroke="#22c55e" strokeWidth={25} strokeLinecap="round" />
            <line x1={206} y1={101} x2={224} y2={106} stroke="#15803d" strokeWidth={25} strokeLinecap="round" opacity={0.65} />

            {/* Supporting arm (far + near) */}
            <Limb points="134,92 128,114 126,134" width={9} opacity={0.65} />
            <Limb points="124,92 114,114 116,134" width={11} />
            <ellipse cx={118} cy={135} rx={8} ry={4} fill="#4ade80" />

            <Head cx={110} cy={80} />
            <JointDot x={126} y={91} />
            <JointDot x={114} y={114} />
            <JointDot x={222} y={104} />

            <PhoneStanding x={42} y={120} />
            <DistanceArrow x1={56} x2={118} y={158} />
            <ZoneTag cx={175} y={31} text={tr('guide.tagPushSide')} />
          </g>
        )}

        {ex === 'squat' && (
          <g>
            <rect x={136} y={138} width={190} height={11} rx={5.5} fill="#252e46" stroke="#334155" strokeWidth={1.2} />
            <line x1={12} y1={149} x2={348} y2={149} stroke="#2d3752" strokeWidth={1.2} />

            {/* Low stand / stool */}
            <line x1={33} y1={112} x2={30} y2={148} stroke="#334155" strokeWidth={4} strokeLinecap="round" />
            <line x1={63} y1={112} x2={66} y2={148} stroke="#334155" strokeWidth={4} strokeLinecap="round" />
            <rect x={26} y={106} width={44} height={7} rx={3} fill="#475569" />

            {/* Sight cone */}
            <polygon points="61,86 152,84 152,138" fill="rgba(56,189,248,.10)" />
            <line x1={61} y1={86} x2={152} y2={84} stroke="#38bdf8" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={61} y1={86} x2={152} y2={138} stroke="#38bdf8" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="4 4" />

            <ellipse cx={204} cy={111} rx={46} ry={29} fill="rgba(74,222,128,.10)" stroke="#4ade80" strokeWidth={2} strokeDasharray="6 4" />

            {/* Far leg */}
            <Limb points="228,108 180,120 208,135" width={11} opacity={0.55} />
            {/* Near leg */}
            <Limb points="226,106 172,116" width={14} />
            <Limb points="172,116 202,134" width={12} />
            <line x1={194} y1={135} x2={212} y2={135} stroke="#15803d" strokeWidth={7} strokeLinecap="round" />

            {/* Torso */}
            <line x1={226} y1={106} x2={194} y2={62} stroke="#15803d" strokeWidth={31} strokeLinecap="round" />
            <line x1={226} y1={106} x2={194} y2={62} stroke="#22c55e" strokeWidth={25} strokeLinecap="round" />
            <line x1={222} y1={101} x2={214} y2={90} stroke="#15803d" strokeWidth={25} strokeLinecap="round" opacity={0.6} />

            {/* Balance arm (not required in frame) */}
            <Limb points="194,66 170,80 150,82" width={9} opacity={0.55} />

            <Head cx={190} cy={45} />
            <JointDot x={226} y={106} />
            <JointDot x={172} y={116} />

            <PhoneStanding x={48} y={86} />
            <DistanceArrow x1={70} x2={164} y={159} />
            <ZoneTag cx={266} y={24} text={tr('guide.tagKnees')} />
          </g>
        )}

        {ex === 'situp' && (
          <g>
            <rect x={86} y={138} width={236} height={12} rx={6} fill="#252e46" stroke="#334155" strokeWidth={1.2} />
            <line x1={12} y1={150} x2={348} y2={150} stroke="#2d3752" strokeWidth={1.2} />

            {/* Ghost start position on the floor */}
            <line x1={116} y1={132} x2={212} y2={132} stroke="#4ade80" strokeOpacity={0.18} strokeWidth={20} strokeLinecap="round" strokeDasharray="5 6" />

            {/* Sight cone */}
            <polygon points="58,114 126,80 126,142" fill="rgba(56,189,248,.10)" />
            <line x1={58} y1={114} x2={126} y2={80} stroke="#38bdf8" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={58} y1={114} x2={126} y2={142} stroke="#38bdf8" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="4 4" />

            <ellipse cx={182} cy={114} rx={54} ry={32} fill="rgba(74,222,128,.10)" stroke="#4ade80" strokeWidth={2} strokeDasharray="6 4" />

            {/* Bent legs */}
            <Limb points="212,132 254,96" width={14} />
            <Limb points="254,96 268,135" width={12} />
            <line x1={260} y1={135} x2={278} y2={135} stroke="#15803d" strokeWidth={7} strokeLinecap="round" />

            {/* Crunching torso */}
            <line x1={212} y1={132} x2={156} y2={92} stroke="#15803d" strokeWidth={30} strokeLinecap="round" />
            <line x1={212} y1={132} x2={156} y2={92} stroke="#22c55e" strokeWidth={24} strokeLinecap="round" />

            {/* Arm toward knee */}
            <Limb points="158,94 178,106 204,102" width={9} opacity={0.85} />

            <Head cx={141} cy={78} />
            <JointDot x={156} y={92} />
            <JointDot x={212} y={132} />

            <PhoneStanding x={44} y={120} angle={-6} />
            <DistanceArrow x1={58} x2={126} y={159} />
            <ZoneTag cx={182} y={28} text={tr('guide.tagShouldersHips')} />
          </g>
        )}
      </svg>
      <div
        style={{
          fontSize: compact ? 12.5 : 13.5,
          lineHeight: 1.3,
          color: '#e2e8f0',
          textAlign: 'center',
          padding: compact ? '2px 10px 4px' : '6px 10px 2px',
          flexShrink: 0,
        }}
      >
        {caption}
      </div>
    </div>
  );
}

export default CameraGuide;
