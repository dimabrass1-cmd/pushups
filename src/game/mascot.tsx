import { useEffect, useId, useRef, useState } from 'react';
import type { MascotProps } from './mascotTypes';
import './mascot.css';

const INK = '#152512';
const LENS_CENTERS = [362, 466];

function sparkleD(cx: number, cy: number, r: number): string {
  return `M ${cx} ${cy - r} Q ${cx} ${cy} ${cx + r} ${cy} Q ${cx} ${cy} ${cx} ${cy + r} Q ${cx} ${cy} ${cx - r} ${cy} Q ${cx} ${cy} ${cx} ${cy - r} Z`;
}

function starD(cx: number, cy: number, rOuter: number, rInner: number, points = 5, startDeg = -90): string {
  const parts: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = ((startDeg + (i * 180) / points) * Math.PI) / 180;
    const x = (cx + Math.cos(a) * r).toFixed(2);
    const y = (cy + Math.sin(a) * r).toFixed(2);
    parts.push(`${i === 0 ? 'M' : 'L'} ${x} ${y}`);
  }
  return `${parts.join(' ')} Z`;
}

function DumbbellMark({ x, y, scale = 1, color = '#ffffff' }: { x: number; y: number; scale?: number; color?: string }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`} fill={color} stroke="none">
      <rect x={-22} y={-4.5} width={44} height={9} rx={4.5} />
      <rect x={-17} y={-12} width={8} height={24} rx={4} />
      <rect x={9} y={-12} width={8} height={24} rx={4} />
      <rect x={-25} y={-9} width={7} height={18} rx={3.5} />
      <rect x={18} y={-9} width={7} height={18} rx={3.5} />
    </g>
  );
}

function MiniSkull({ x, y, scale = 1 }: { x: number; y: number; scale?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path
        d="M -11 -2 C -11 -11 11 -11 11 -2 C 11 3 8 5 7 6 L 7 10 L -7 10 L -7 6 C -8 5 -11 3 -11 -2 Z"
        fill="#ffffff"
        stroke={INK}
        strokeWidth={2.4}
      />
      <circle cx={-4.3} cy={-0.5} r={2.6} fill={INK} stroke="none" />
      <circle cx={4.3} cy={-0.5} r={2.6} fill={INK} stroke="none" />
      <path d="M -3 7.5 V 9.5 M 0 7 V 10 M 3 7.5 V 9.5" stroke={INK} strokeWidth={1.8} />
    </g>
  );
}

function lightningPoints(x1: number, y1: number, x2: number, y2: number, seed: number): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const offsets = [0, 0.45, -0.38, 0.52, -0.42, 0.3, 0];
  const steps = offsets.length - 1;
  const pts = offsets.map((o, i) => {
    const t = i / steps;
    const jitter = (i === 0 || i === steps ? 0 : o * len * 0.24 * (seed % 2 === 0 ? 1 : -1));
    return `${(x1 + dx * t + nx * jitter).toFixed(1)},${(y1 + dy * t + ny * jitter).toFixed(1)}`;
  });
  return pts.join(' ');
}

function renderAura(id: string | null | undefined, uid: string) {
  if (!id) return null;

  if (id === 'aura_fire') {
    const angles = [-165, -143, -122, -102, -82, -62, -42, -22, -2, 18, 38, 58, 78, 98, 118, 138, 158, 178];
    const lengths = [54, 64, 48, 42, 40, 40, 46, 56, 60, 56, 58, 64, 62, 60, 56, 60, 64, 56];
    return (
      <g className="mascot-aura mascot-aura-fire">
        <circle
          cx={314}
          cy={328}
          r={258}
          fill="none"
          stroke="#ff6a1a"
          strokeWidth={34}
          opacity={0.2}
          filter={`url(#${uid}-soft-glow)`}
        />
        {angles.map((deg, i) => {
          const rad = (deg * Math.PI) / 180;
          const bx = 314 + Math.cos(rad) * 254;
          const by = 328 + Math.sin(rad) * 252;
          const len = lengths[i];
          return (
            <g key={deg} transform={`translate(${bx.toFixed(1)} ${by.toFixed(1)}) rotate(${deg})`}>
              <path
                d={`M 0 -19 C 16 -25 32 -17 ${len} 0 C 32 17 16 25 0 19 C -10 11 -10 -11 0 -19 Z`}
                fill="#ff551c"
                stroke={INK}
                strokeWidth={5}
              />
              <path
                d={`M 5 -10 C 19 -13 29 -7 ${(len * 0.68).toFixed(1)} 0 C 29 7 19 13 5 10 C 0 5 0 -5 5 -10 Z`}
                fill="#ffc933"
                stroke="none"
              />
            </g>
          );
        })}
        {[
          [88, 160],
          [540, 138],
          [612, 340],
          [40, 330],
          [240, 616],
          [410, 612],
        ].map(([cx, cy], i) => (
          <circle key={i} cx={cx} cy={cy} r={5} fill="#ffd84d" stroke={INK} strokeWidth={2.5} />
        ))}
      </g>
    );
  }

  if (id === 'aura_neon') {
    return (
      <g className="mascot-aura mascot-aura-neon">
        <rect
          x={24}
          y={22}
          width={592}
          height={594}
          rx={136}
          fill="none"
          stroke="#ff2bd6"
          strokeWidth={18}
          opacity={0.32}
          filter={`url(#${uid}-neon-glow)`}
        />
        <rect
          x={24}
          y={22}
          width={592}
          height={594}
          rx={136}
          fill="none"
          stroke="#00f0ff"
          strokeWidth={11}
          filter={`url(#${uid}-neon-glow)`}
        />
        <rect
          x={24}
          y={22}
          width={592}
          height={594}
          rx={136}
          fill="none"
          stroke="#e8ffff"
          strokeWidth={3.5}
        />
        <path
          d="M 118 38 L 64 66 Q 28 90 25 152 L 25 214"
          fill="none"
          stroke="#ff2bd6"
          strokeWidth={9}
          filter={`url(#${uid}-neon-glow)`}
        />
        <path
          d="M 615 430 L 615 492 Q 612 554 576 578 L 522 606"
          fill="none"
          stroke="#ff2bd6"
          strokeWidth={9}
          filter={`url(#${uid}-neon-glow)`}
        />
        {[
          [320, 22],
          [320, 616],
          [24, 320],
          [616, 320],
        ].map(([cx, cy], i) => (
          <polygon
            key={i}
            points={`${cx},${cy - 13} ${cx + 13},${cy} ${cx},${cy + 13} ${cx - 13},${cy}`}
            fill="#ffffff"
            stroke="#00c8ff"
            strokeWidth={4}
          />
        ))}
      </g>
    );
  }

  if (id === 'aura_storm') {
    const bolts: Array<[number, number, number, number, number]> = [
      [44, 154, 22, 368, 2],
      [104, 92, 232, 26, 4],
      [452, 26, 580, 92, 1],
      [600, 168, 618, 412, 3],
      [156, 608, 336, 618, 5],
      [426, 618, 578, 590, 6],
    ];
    return (
      <g className="mascot-aura mascot-aura-storm">
        <ellipse
          cx={314}
          cy={330}
          rx={280}
          ry={270}
          fill="none"
          stroke="#7c3aed"
          strokeWidth={20}
          opacity={0.28}
          filter={`url(#${uid}-soft-glow)`}
        />
        {bolts.map(([x1, y1, x2, y2, seed]) => {
          const pts = lightningPoints(x1, y1, x2, y2, seed);
          const bx = (x1 + x2) / 2;
          const by = (y1 + y2) / 2;
          const branch = `M ${bx.toFixed(1)} ${by.toFixed(1)} l ${seed % 2 === 0 ? 26 : -26} 22 l ${seed % 2 === 0 ? -8 : 8} 22`;
          return (
            <g key={`${x1}-${y1}`} strokeLinejoin="round">
              <polyline points={pts} fill="none" stroke="#1b1040" strokeWidth={17} />
              <polyline points={pts} fill="none" stroke="#7c4dff" strokeWidth={10} />
              <polyline points={pts} fill="none" stroke="#a5f3fc" strokeWidth={3.8} />
              <path d={branch} fill="none" stroke="#1b1040" strokeWidth={9} />
              <path d={branch} fill="none" stroke="#60a5fa" strokeWidth={5} />
              <path d={branch} fill="none" stroke="#e0f2fe" strokeWidth={2} />
            </g>
          );
        })}
        {[
          [70, 118, 13],
          [582, 128, 12],
          [42, 432, 11],
          [600, 466, 13],
          [368, 34, 11],
          [348, 606, 10],
        ].map(([cx, cy, r]) => (
          <path key={`${cx}-${cy}`} d={sparkleD(cx, cy, r)} fill="#c4b5fd" stroke="#312e81" strokeWidth={3} />
        ))}
      </g>
    );
  }

  if (id === 'aura_gold') {
    const rayAngles = [-172, -150, -128, -106, -84, -62, -40, -18, 4, 26, 48, 70, 92, 114, 136, 158];
    return (
      <g className="mascot-aura mascot-aura-gold">
        <circle
          cx={314}
          cy={330}
          r={268}
          fill="none"
          stroke="#ffd700"
          strokeWidth={34}
          opacity={0.18}
          filter={`url(#${uid}-soft-glow)`}
        />
        {rayAngles.map((deg, i) => {
          const rad = (deg * Math.PI) / 180;
          const rIn = 256;
          const rOut = i % 2 === 0 ? 318 : 298;
          const halfW = i % 2 === 0 ? 11 : 8;
          const tx = -Math.sin(rad);
          const ty = Math.cos(rad);
          const ax = 314 + Math.cos(rad) * rIn;
          const ay = 330 + Math.sin(rad) * rIn;
          const bx1 = 314 + Math.cos(rad) * rOut + tx * halfW;
          const by1 = 330 + Math.sin(rad) * rOut + ty * halfW;
          const bx2 = 314 + Math.cos(rad) * rOut - tx * halfW;
          const by2 = 330 + Math.sin(rad) * rOut - ty * halfW;
          const tipX = 314 + Math.cos(rad) * (rOut + 14);
          const tipY = 330 + Math.sin(rad) * (rOut + 14);
          return (
            <polygon
              key={deg}
              points={`${ax.toFixed(1)},${ay.toFixed(1)} ${bx1.toFixed(1)},${by1.toFixed(1)} ${tipX.toFixed(1)},${tipY.toFixed(1)} ${bx2.toFixed(1)},${by2.toFixed(1)}`}
              fill={i % 2 === 0 ? '#ffcc29' : '#ffe066'}
              stroke="#b87400"
              strokeWidth={2.5}
              opacity={0.95}
            />
          );
        })}
        {[
          [96, 92, 15],
          [538, 74, 13],
          [36, 258, 12],
          [608, 268, 15],
          [56, 520, 11],
          [594, 534, 12],
          [352, 24, 11],
        ].map(([cx, cy, r]) => (
          <g key={`${cx}-${cy}`}>
            <path d={sparkleD(cx, cy, r)} fill="#ffd43b" stroke="#8f5b00" strokeWidth={3} />
            <circle cx={cx} cy={cy} r={r * 0.2} fill="#ffffff" stroke="none" />
          </g>
        ))}
      </g>
    );
  }

  return null;
}

function renderNeck(id: string | null | undefined) {
  if (!id) return null;

  if (id === 'neck_cape') {
    return (
      <g>
        <path
          d="M 232 316 C 190 330 146 372 114 420 C 84 466 62 494 46 524 C 72 520 90 536 118 532 C 146 528 162 544 194 534 C 214 528 222 500 228 468 C 236 430 248 392 262 362 Z"
          fill="#e6282e"
          stroke={INK}
          strokeWidth={6}
        />
        <path
          d="M 210 344 C 174 382 136 440 108 518"
          fill="none"
          stroke="#b8171c"
          strokeWidth={9}
        />
        <path
          d="M 236 368 C 220 412 202 470 178 528"
          fill="none"
          stroke="#b8171c"
          strokeWidth={8}
        />
        <path
          d="M 220 324 C 182 342 140 384 112 428 C 88 466 70 492 58 512"
          fill="none"
          stroke="#ff6b5e"
          strokeWidth={6}
        />
        <path
          d="M 218 310 C 238 310 258 326 270 348 L 252 366 C 238 348 222 336 208 332 Z"
          fill="#c81e28"
          stroke={INK}
          strokeWidth={5.5}
        />
        <path d="M 232 334 L 280 382" stroke={INK} strokeWidth={10} />
        <path d="M 232 334 L 280 382" stroke="#ffcc29" strokeWidth={5} />
        <circle cx={232} cy={334} r={18} fill="#ffcc29" stroke={INK} strokeWidth={5.5} />
        <circle cx={232} cy={334} r={10} fill="none" stroke="#d48a00" strokeWidth={3} />
        <path d="M 224 328 A 10 10 0 0 1 232 324" fill="none" stroke="#fff3a1" strokeWidth={3.5} />
        <circle cx={280} cy={382} r={12} fill="#ffcc29" stroke={INK} strokeWidth={5} />
        <circle cx={277} cy={379} r={3} fill="#fff3a1" stroke="none" />
      </g>
    );
  }

  if (id === 'neck_bandana_blue') {
    return (
      <g>
        <path
          d="M 232 388 C 214 372 198 362 188 358 C 188 374 196 388 210 396 Z"
          fill="#1f6feb"
          stroke={INK}
          strokeWidth={5.5}
        />
        <path
          d="M 232 394 C 210 398 194 408 184 422 C 200 426 218 420 234 406 Z"
          fill="#1856c4"
          stroke={INK}
          strokeWidth={5.5}
        />
        <path
          d="M 226 382 L 325 421 L 264 478 C 250 448 236 414 226 382 Z"
          fill="#2575fc"
          stroke={INK}
          strokeWidth={6}
        />
        <path
          d="M 240 404 L 325 421 L 264 478 C 262 462 252 432 240 404 Z"
          fill="#1856c4"
          opacity={0.55}
          stroke="none"
        />
        <path d="M 236 390 L 316 422" stroke="#7cc0ff" strokeWidth={5} fill="none" />
        <circle cx={264} cy={416} r={3.5} fill="#cfe8ff" stroke="none" />
        <circle cx={286} cy={428} r={3.5} fill="#cfe8ff" stroke="none" />
        <circle cx={266} cy={442} r={3.5} fill="#cfe8ff" stroke="none" />
        <rect x={220} y={376} width={28} height={26} rx={10} transform="rotate(18 234 389)" fill="#3b8bff" stroke={INK} strokeWidth={5.5} />
        <path d="M 226 384 L 238 386" stroke="#9ed1ff" strokeWidth={4} />
      </g>
    );
  }

  if (id === 'neck_chain') {
    const p0 = { x: 238, y: 392 };
    const p1 = { x: 274, y: 458 };
    const p2 = { x: 328, y: 420 };
    const links = Array.from({ length: 10 }, (_, i) => {
      const t = i / 9;
      const mt = 1 - t;
      const x = mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x;
      const y = mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y;
      const dx = 2 * mt * (p1.x - p0.x) + 2 * t * (p2.x - p1.x);
      const dy = 2 * mt * (p1.y - p0.y) + 2 * t * (p2.y - p1.y);
      const angle = (Math.atan2(dy, dx) * 180) / Math.PI + (i % 2 === 0 ? 0 : 14);
      return { x, y, angle };
    });
    return (
      <g>
        {links.map((l, i) => (
          <g key={i} transform={`translate(${l.x.toFixed(1)} ${l.y.toFixed(1)}) rotate(${l.angle.toFixed(1)})`}>
            <rect x={-13} y={-8.5} width={26} height={17} rx={8.5} fill="none" stroke={INK} strokeWidth={9} />
            <rect x={-13} y={-8.5} width={26} height={17} rx={8.5} fill="none" stroke="#f7b500" strokeWidth={5} />
            <path d="M -7 -6 L 5 -6" stroke="#fff3a1" strokeWidth={2.4} />
          </g>
        ))}
        <circle cx={282} cy={446} r={9} fill="none" stroke={INK} strokeWidth={8} />
        <circle cx={282} cy={446} r={9} fill="none" stroke="#ffcc29" strokeWidth={4} />
        <g transform="translate(284 468) rotate(12)">
          <DumbbellMark x={0} y={3} scale={1.22} color={INK} />
          <g transform="scale(0.92)">
            <DumbbellMark x={0} y={1} scale={1.2} color="#ffcc29" />
          </g>
          <rect x={-10} y={-9} width={20} height={5} rx={2.5} fill="#fff3a1" stroke="none" />
        </g>
      </g>
    );
  }

  if (id === 'neck_medal') {
    return (
      <g>
        <path d="M 236 388 L 282 446 L 264 456 L 222 400 Z" fill="#2575fc" stroke={INK} strokeWidth={5.5} />
        <path d="M 236 390 L 276 444" stroke="#ef2b2d" strokeWidth={9} />
        <path d="M 236 390 L 276 444" stroke="#ef2b2d" strokeWidth={5} />
        <path d="M 322 416 L 280 450 L 266 440 L 310 406 Z" fill="#2575fc" stroke={INK} strokeWidth={5.5} />
        <path d="M 316 412 L 274 445" stroke="#ef2b2d" strokeWidth={8} />
        <circle cx={276} cy={464} r={26} fill="#ffcc29" stroke={INK} strokeWidth={6} />
        <circle cx={276} cy={464} r={18} fill="#f7b500" stroke="#d48a00" strokeWidth={3} />
        <path d={starD(276, 465, 13, 6)} fill="#fff3a1" stroke={INK} strokeWidth={2.5} />
        <path d="M 260 454 A 20 20 0 0 1 272 446" fill="none" stroke="#fff3a1" strokeWidth={4} />
      </g>
    );
  }

  return null;
}

function renderPet(id: string | null | undefined, uid: string) {
  if (!id) return null;

  const isGold = id === 'pet_gold';
  const bodyFill = isGold ? '#ffd23f' : '#86da2c';
  const bodyShadow = isGold ? '#df9300' : '#54b317';
  const bodyHi = isGold ? '#fff6b3' : '#b8f468';
  const spotColor = isGold ? '#d48a00' : '#5bb81c';
  const bodyPathD = 'M 0 -48 C 24 -48 33 -28 32 4 C 31 28 20 42 0 42 C -20 42 -31 28 -32 4 C -33 -28 -24 -48 0 -48 Z';

  return (
    <g transform="translate(78 542)">
      <defs>
        <clipPath id={`${uid}-petbody`}>
          <path d={bodyPathD} />
        </clipPath>
      </defs>
      <ellipse cx={0} cy={53} rx={43} ry={9} fill="#041007" opacity={0.5} stroke="none" />
      <ellipse cx={0} cy={53} rx={28} ry={5.5} fill="#020905" opacity={0.5} stroke="none" />

      {id === 'pet_king' && (
        <g>
          <path
            d="M -24 -32 C -44 -20 -52 18 -50 44 C -34 50 -18 48 0 48 C 18 48 34 50 50 44 C 52 18 44 -20 24 -32 Z"
            fill="#8b3dff"
            stroke={INK}
            strokeWidth={5}
          />
          <path d="M -30 -14 C -38 6 -40 26 -38 42 M 30 -14 C 38 6 40 26 38 42" stroke="#6421c9" strokeWidth={5} fill="none" />
        </g>
      )}

      <ellipse cx={-14} cy={43} rx={11} ry={7} fill={bodyFill} stroke={INK} strokeWidth={4.5} />
      <ellipse cx={14} cy={43} rx={11} ry={7} fill={bodyFill} stroke={INK} strokeWidth={4.5} />

      <path d={bodyPathD} fill={bodyFill} stroke="none" />
      <g clipPath={`url(#${uid}-petbody)`}>
        <path
          d="M 14 -48 C 30 -28 32 8 22 32 C 16 40 8 44 -4 46 L 36 46 L 36 -48 Z"
          fill={bodyShadow}
          stroke="none"
        />
        <path d="M -24 -28 C -29 -12 -28 8 -22 22" stroke={bodyHi} strokeWidth={5.5} fill="none" />
        {isGold && (
          <polygon points="-18,-48 -6,-48 -26,44 -38,44" fill="#ffffff" opacity={0.38} stroke="none" />
        )}
        <ellipse cx={-15} cy={-26} rx={3} ry={4} transform="rotate(18 -15 -26)" fill={spotColor} stroke="none" />
        <ellipse cx={17} cy={-22} rx={3} ry={4} transform="rotate(-15 17 -22)" fill={spotColor} stroke="none" />
        <ellipse cx={-20} cy={18} rx={2.8} ry={3.6} fill={spotColor} stroke="none" />
        <ellipse cx={18} cy={24} rx={3} ry={3.8} fill={spotColor} stroke="none" />
        <ellipse cx={7} cy={-36} rx={2.5} ry={3} fill={spotColor} stroke="none" />
      </g>
      <path d={bodyPathD} fill="none" stroke={INK} strokeWidth={5} />

      {id === 'pet_mini' && (
        <g>
          <g transform="rotate(-5 0 -30)">
            <rect x={-33} y={-37} width={66} height={16} rx={8} fill="#ff8c1a" stroke={INK} strokeWidth={4.5} />
            <rect x={-28} y={-34} width={56} height={4} rx={2} fill="#ffc266" stroke="none" />
          </g>
          <path d="M -18 -4 Q -11 -12 -5 -4 M 5 -4 Q 11 -12 18 -4" fill="none" stroke={INK} strokeWidth={4.2} />
          <ellipse cx={-21} cy={6} rx={5} ry={3} fill="#ff7eb6" opacity={0.55} stroke="none" />
          <ellipse cx={21} cy={6} rx={5} ry={3} fill="#ff7eb6" opacity={0.55} stroke="none" />
          <path d="M -11 5 Q 0 25 11 5 Z" fill="#5c1a1a" stroke={INK} strokeWidth={3.5} />
          <ellipse cx={0} cy={14} rx={5} ry={3.4} fill="#ff7b9c" stroke="none" />
        </g>
      )}

      {id === 'pet_boxer' && (
        <g>
          <path d="M -30 -32 L -48 -44 L -46 -28 Z" fill="#c81e28" stroke={INK} strokeWidth={4} />
          <path d="M -30 -28 L -50 -22 L -38 -14 Z" fill="#a81420" stroke={INK} strokeWidth={4} />
          <rect x={-33} y={-37} width={66} height={15} rx={7} fill="#ef2b2d" stroke={INK} strokeWidth={4.5} />
          <rect x={-26} y={-34} width={52} height={3.5} rx={1.75} fill="#ff8a80" stroke="none" />
          <path d="M -20 -15 L -6 -10 M 20 -15 L 6 -10" stroke={INK} strokeWidth={4.2} />
          <circle cx={-11} cy={-2} r={4.8} fill={INK} stroke="none" />
          <circle cx={11} cy={-2} r={4.8} fill={INK} stroke="none" />
          <circle cx={-12.5} cy={-3.5} r={1.6} fill="#ffffff" stroke="none" />
          <circle cx={9.5} cy={-3.5} r={1.6} fill="#ffffff" stroke="none" />
          <path d="M -7 11 Q 0 7 7 11" fill="none" stroke={INK} strokeWidth={3.5} />
          {[
            { x: -39, y: 4, rot: -20, dir: -1 },
            { x: 40, y: -8, rot: 22, dir: 1 },
          ].map((g) => (
            <g key={g.x} transform={`translate(${g.x} ${g.y}) rotate(${g.rot})`}>
              <path
                d="M -14 -18 C -25 -16 -27 4 -20 15 C -10 23 12 23 19 11 C 25 -3 20 -18 9 -19 Z"
                fill="#ef2b2d"
                stroke={INK}
                strokeWidth={5}
              />
              <circle cx={g.dir * -15} cy={4} r={8} fill="#ef2b2d" stroke={INK} strokeWidth={4} />
              <path d="M -14 -10 C -18 -4 -18 4 -14 8" fill="none" stroke="#ff8a80" strokeWidth={4} />
              <rect x={-12} y={16} width={24} height={9} rx={4} fill="#ffffff" stroke={INK} strokeWidth={3.5} />
            </g>
          ))}
        </g>
      )}

      {id === 'pet_king' && (
        <g>
          <path
            d="M -29 -29 Q 0 -16 29 -29 L 24 -19 Q 0 -7 -24 -19 Z"
            fill="#ffffff"
            stroke={INK}
            strokeWidth={4}
          />
          <circle cx={-14} cy={-21} r={2} fill={INK} stroke="none" />
          <circle cx={0} cy={-18} r={2} fill={INK} stroke="none" />
          <circle cx={14} cy={-21} r={2} fill={INK} stroke="none" />
          <circle cx={0} cy={-16} r={6.5} fill="#ffcc29" stroke={INK} strokeWidth={3.5} />
          <circle cx={-11} cy={0} r={5} fill={INK} stroke="none" />
          <circle cx={11} cy={0} r={5} fill={INK} stroke="none" />
          <circle cx={-12.5} cy={-1.6} r={1.8} fill="#ffffff" stroke="none" />
          <circle cx={9.5} cy={-1.6} r={1.8} fill="#ffffff" stroke="none" />
          <ellipse cx={-20} cy={10} rx={4.8} ry={2.8} fill="#ff7eb6" opacity={0.5} stroke="none" />
          <ellipse cx={20} cy={10} rx={4.8} ry={2.8} fill="#ff7eb6" opacity={0.5} stroke="none" />
          <path d="M -7 9 Q 0 15 7 9" fill="none" stroke={INK} strokeWidth={3.5} />
          <path d="M -22 -42 L -26 -68 L -12 -56 L 0 -74 L 12 -56 L 26 -68 L 22 -42 Z" fill="#ffcc29" stroke={INK} strokeWidth={4.5} />
          <rect x={-23} y={-47} width={46} height={9} rx={4} fill="#f7b500" stroke={INK} strokeWidth={3.5} />
          <circle cx={0} cy={-52} r={4} fill="#ef2b2d" stroke={INK} strokeWidth={2} />
          <circle cx={-12} cy={-52} r={2.6} fill="#1db954" stroke="none" />
          <circle cx={12} cy={-52} r={2.6} fill="#1db954" stroke="none" />
        </g>
      )}

      {isGold && (
        <g>
          <circle cx={-11} cy={-2} r={5.2} fill={INK} stroke="none" />
          <circle cx={11} cy={-2} r={5.2} fill={INK} stroke="none" />
          <path d={sparkleD(-11, -3, 4)} fill="#ffffff" stroke="none" />
          <path d={sparkleD(11, -3, 4)} fill="#ffffff" stroke="none" />
          <ellipse cx={-21} cy={9} rx={5} ry={3} fill="#ff9f43" opacity={0.65} stroke="none" />
          <ellipse cx={21} cy={9} rx={5} ry={3} fill="#ff9f43" opacity={0.65} stroke="none" />
          <path d="M -8 9 Q 0 18 8 9" fill="none" stroke={INK} strokeWidth={3.6} />
          <path d={starD(0, -32, 11, 5)} fill="#ffec99" stroke="#b87400" strokeWidth={2.8} />
          {[
            [-46, -40, 11],
            [46, -48, 13],
            [50, 16, 9],
            [-48, 22, 8],
          ].map(([cx, cy, r]) => (
            <path key={`${cx}-${cy}`} d={sparkleD(cx, cy, r)} fill="#ffe066" stroke="#8f5b00" strokeWidth={2.6} />
          ))}
        </g>
      )}
    </g>
  );
}

function HandGear({ id, side, uid }: { id: string; side: 'left' | 'right'; uid: string }) {
  if (id === 'hand_wrist_red') {
    return (
      <g>
        <rect x={-50} y={-30} width={100} height={60} rx={16} fill="#ef2b2d" stroke="none" />
        <path d="M -50 12 L 50 12 L 50 32 L -50 32 Z" fill="#c91d22" stroke="none" />
        <rect x={-50} y={-24} width={100} height={6} fill="#ff6b5e" opacity={0.7} stroke="none" />
        <DumbbellMark x={0} y={0} scale={0.78} color="#ffffff" />
        <rect x={-50} y={-30} width={100} height={60} rx={16} fill="none" stroke={INK} strokeWidth={6} />
      </g>
    );
  }

  if (id === 'hand_tape') {
    const cid = `${uid}-tape-${side}`;
    return (
      <g>
        <defs>
          <clipPath id={cid}>
            <rect x={-48} y={-28} width={96} height={56} rx={13} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${cid})`}>
          <rect x={-50} y={-30} width={100} height={60} fill="#e8dcc2" stroke="none" />
          {[-36, -12, 12, 36].map((x) => (
            <g key={`a-${x}`} transform={`translate(${x} 0) rotate(28)`}>
              <rect x={-7} y={-40} width={14} height={80} fill="#f7f0e1" stroke="#cbb894" strokeWidth={2} />
            </g>
          ))}
          {[-24, 0, 24].map((x) => (
            <g key={`b-${x}`} transform={`translate(${x} 0) rotate(-28)`}>
              <rect x={-6} y={-40} width={12} height={80} fill="#efe4cc" stroke="#cbb894" strokeWidth={2} />
            </g>
          ))}
          <rect x={-50} y={-7} width={100} height={14} fill="#fbf6ec" opacity={0.9} stroke="none" />
          <line x1={-50} y1={-7} x2={50} y2={-7} stroke="#cbb894" strokeWidth={2} />
          <line x1={-50} y1={7} x2={50} y2={7} stroke="#cbb894" strokeWidth={2} />
        </g>
        <rect x={-48} y={-28} width={96} height={56} rx={13} fill="none" stroke={INK} strokeWidth={6} />
      </g>
    );
  }

  if (id === 'hand_gloves') {
    const cid = `${uid}-glove-${side}`;
    const dir = side === 'left' ? 1 : -1;
    return (
      <g>
        <defs>
          <clipPath id={cid}>
            <path d="M -40 -20 C -58 -16 -62 8 -56 30 C -50 54 -28 62 0 62 C 28 62 50 54 56 30 C 62 8 58 -16 40 -20 Z" />
          </clipPath>
        </defs>
        <path
          d="M -40 -20 C -58 -16 -62 8 -56 30 C -50 54 -28 62 0 62 C 28 62 50 54 56 30 C 62 8 58 -16 40 -20 Z"
          fill="#ef2b2d"
          stroke="none"
        />
        <g clipPath={`url(#${cid})`}>
          <path d="M -60 38 C -30 50 26 50 60 34 L 64 70 L -64 70 Z" fill="#c91d22" stroke="none" />
          <path d="M -36 -8 C -47 -2 -49 14 -44 24" fill="none" stroke="#ff8a80" strokeWidth={7} />
        </g>
        <path
          d="M -40 -20 C -58 -16 -62 8 -56 30 C -50 54 -28 62 0 62 C 28 62 50 54 56 30 C 62 8 58 -16 40 -20 Z"
          fill="none"
          stroke={INK}
          strokeWidth={6}
        />
        <path
          d={`M ${dir * 30} -2 C ${dir * 56} -8 ${dir * 68} 14 ${dir * 60} 32 C ${dir * 54} 44 ${dir * 40} 42 ${dir * 33} 32 Z`}
          fill="#ef2b2d"
          stroke={INK}
          strokeWidth={5.5}
        />
        <rect x={-43} y={-31} width={86} height={24} rx={9} fill="#d9242c" stroke={INK} strokeWidth={6} />
        <rect x={-32} y={-22} width={64} height={6} rx={3} fill="#ffffff" stroke="none" />
      </g>
    );
  }

  if (id === 'hand_gold') {
    const cid = `${uid}-gold-${side}`;
    return (
      <g>
        <defs>
          <clipPath id={cid}>
            <rect x={-50} y={-30} width={100} height={60} rx={16} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${cid})`}>
          <rect x={-50} y={-30} width={100} height={60} fill="#ffcc29" stroke="none" />
          <rect x={-50} y={14} width={100} height={20} fill="#d48a00" stroke="none" />
          <rect x={-50} y={-30} width={100} height={9} fill="#fff3a1" stroke="none" />
          <polygon points="-16,-30 -3,-30 -23,30 -36,30" fill="#ffffff" opacity={0.6} stroke="none" />
          <polygon points="10,-30 17,-30 -3,30 -10,30" fill="#ffffff" opacity={0.45} stroke="none" />
        </g>
        <rect x={-50} y={-30} width={100} height={60} rx={16} fill="none" stroke={INK} strokeWidth={6} />
        <circle cx={0} cy={0} r={16} fill="#f7b500" stroke={INK} strokeWidth={4.5} />
        <path d={starD(0, 0.5, 10.5, 4.8)} fill="#fff3a1" stroke={INK} strokeWidth={2.4} />
      </g>
    );
  }

  return null;
}

function renderHands(id: string | null | undefined, uid: string) {
  if (!id) return null;
  return (
    <g>
      <g transform="translate(213 483) rotate(-5)">
        <HandGear id={id} side="left" uid={uid} />
      </g>
      <g transform="translate(505 497) rotate(5)">
        <HandGear id={id} side="right" uid={uid} />
      </g>
    </g>
  );
}

function renderHead(id: string | null | undefined, uid: string) {
  if (!id) return null;

  if (id === 'head_sweat_red') {
    const cid = `${uid}-sweat`;
    return (
      <g transform="rotate(12 398 228)">
        <defs>
          <clipPath id={cid}>
            <rect x={261} y={189} width={274} height={78} rx={21} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${cid})`}>
          <rect x={261} y={189} width={274} height={78} fill="#ef2b2d" stroke="none" />
          <rect x={261} y={242} width={274} height={28} fill="#c91d22" stroke="none" />
          <rect x={261} y={247} width={274} height={9} fill="#ffffff" stroke="none" />
          <path d="M 276 200 L 520 200" stroke="#ff7a6b" strokeWidth={6} opacity={0.7} />
        </g>
        <DumbbellMark x={398} y={225} scale={1.15} color="#ffffff" />
        <rect x={261} y={189} width={274} height={78} rx={21} fill="none" stroke={INK} strokeWidth={6} />
      </g>
    );
  }

  if (id === 'head_cap_blue') {
    const cid = `${uid}-cap`;
    const domeD = 'M -116 4 C -118 -88 -66 -126 0 -126 C 66 -126 118 -88 116 4 Z';
    return (
      <g transform="translate(405 188) rotate(12)">
        <defs>
          <clipPath id={cid}>
            <path d={domeD} />
          </clipPath>
        </defs>
        <path d="M 40 4 C 96 -2 150 10 174 34 C 138 50 86 44 44 26 Z" fill="#1447b8" stroke={INK} strokeWidth={6} />
        <path d="M 42 -4 C 98 -10 152 4 174 28 C 136 40 86 36 44 20 Z" fill="#2575fc" stroke={INK} strokeWidth={6} />
        <path d="M 66 4 C 104 2 136 10 156 22" fill="none" stroke="#6db3ff" strokeWidth={4} />
        <path d={domeD} fill="#2575fc" stroke="none" />
        <g clipPath={`url(#${cid})`}>
          <path d="M -120 8 L -84 8 C -88 -70 -50 -118 0 -126 L -124 -130 Z" fill="#1447b8" stroke="none" />
          <path d="M -14 -114 C 38 -114 78 -90 92 -46" fill="none" stroke="#6db3ff" strokeWidth={11} opacity={0.75} />
          <path d="M 0 -126 L 0 6 M -58 -114 C -42 -80 -36 -38 -36 6" fill="none" stroke="#1447b8" strokeWidth={3.5} />
          <rect x={-120} y={-8} width={240} height={14} fill="#1a56c4" stroke="none" />
        </g>
        <path d={domeD} fill="none" stroke={INK} strokeWidth={6.5} />
        <DumbbellMark x={34} y={-54} scale={0.68} color="#ffffff" />
        <circle cx={0} cy={-127} r={11} fill="#2575fc" stroke={INK} strokeWidth={5.5} />
        <circle cx={-3} cy={-130} r={3} fill="#8cc8ff" stroke="none" />
      </g>
    );
  }

  if (id === 'head_pirate') {
    return (
      <g transform="rotate(12 398 228)">
        <path d="M 262 216 C 236 202 214 188 198 176 C 196 194 202 210 216 220 Z" fill="#c81e28" stroke={INK} strokeWidth={5.5} />
        <path d="M 260 226 C 234 232 212 248 198 268 C 218 270 238 264 254 248 Z" fill="#a81420" stroke={INK} strokeWidth={5.5} />
        <path
          d="M 264 198 C 264 126 324 96 400 98 C 482 100 534 134 536 204 Z"
          fill="#b31824"
          stroke={INK}
          strokeWidth={6}
        />
        <circle cx={322} cy={148} r={4.5} fill="#ffffff" stroke="none" />
        <circle cx={372} cy={128} r={4.5} fill="#ffffff" stroke="none" />
        <circle cx={428} cy={128} r={4.5} fill="#ffffff" stroke="none" />
        <circle cx={478} cy={150} r={4.5} fill="#ffffff" stroke="none" />
        <circle cx={296} cy={168} r={3.8} fill="#ffffff" stroke="none" />
        <circle cx={502} cy={172} r={3.8} fill="#ffffff" stroke="none" />
        <rect x={258} y={190} width={280} height={74} rx={20} fill="#d92332" stroke={INK} strokeWidth={6} />
        <path d="M 262 246 L 534 246 L 534 268 L 262 268 Z" fill="#b31824" stroke="none" />
        <path d="M 272 201 L 524 201" stroke="#ff6b6b" strokeWidth={5} opacity={0.65} />
        <MiniSkull x={316} y={224} scale={0.92} />
        <MiniSkull x={398} y={226} scale={0.92} />
        <MiniSkull x={480} y={228} scale={0.92} />
        <circle cx={357} cy={226} r={4} fill="#ffffff" stroke="none" />
        <circle cx={439} cy={228} r={4} fill="#ffffff" stroke="none" />
        <ellipse cx={262} cy={220} rx={18} ry={17} fill="#e82c3a" stroke={INK} strokeWidth={5.5} />
        <path d="M 252 212 Q 260 207 268 211" fill="none" stroke="#ff8a80" strokeWidth={4} />
      </g>
    );
  }

  if (id === 'head_chef') {
    const cid = `${uid}-chef`;
    const puffD =
      'M -112 -34 C -142 -38 -150 -82 -124 -98 C -126 -132 -84 -150 -56 -134 C -36 -162 22 -164 42 -138 C 72 -154 118 -134 116 -102 C 146 -88 142 -44 112 -34 Z';
    return (
      <g transform="translate(405 186) rotate(12)">
        <defs>
          <clipPath id={cid}>
            <path d={puffD} />
          </clipPath>
        </defs>
        <path d={puffD} fill="#ffffff" stroke="none" />
        <g clipPath={`url(#${cid})`}>
          <path
            d="M -146 -58 C -110 -34 -40 -30 10 -34 C 70 -38 120 -30 146 -62 L 150 0 L -150 0 Z"
            fill="#d5dfe9"
            stroke="none"
          />
          <path
            d="M -56 -130 C -48 -108 -50 -78 -56 -44 M 42 -134 C 34 -110 36 -80 40 -44"
            fill="none"
            stroke="#c4d1de"
            strokeWidth={4.5}
          />
          <path d="M -114 -100 C -106 -120 -82 -132 -64 -126" fill="none" stroke="#ffffff" strokeWidth={6} />
        </g>
        <path d={puffD} fill="none" stroke={INK} strokeWidth={6} />
        <rect x={-118} y={-46} width={236} height={48} rx={12} fill="#f8fafc" stroke={INK} strokeWidth={6} />
        <path d="M -70 -38 V -6 M -24 -38 V -6 M 24 -38 V -6 M 70 -38 V -6" stroke="#d5dde6" strokeWidth={4} />
        <rect x={-118} y={-46} width={236} height={48} rx={12} fill="none" stroke={INK} strokeWidth={6} />
      </g>
    );
  }

  if (id === 'head_viking') {
    const cid = `${uid}-viking`;
    const domeD = 'M -122 0 C -124 -98 -66 -130 0 -130 C 66 -130 124 -98 122 0 Z';
    return (
      <g transform="translate(404 190) rotate(12)">
        <defs>
          <clipPath id={cid}>
            <path d={domeD} />
          </clipPath>
        </defs>
        <path d="M -102 4 C -152 0 -180 -42 -168 -102 C -156 -72 -132 -56 -94 -48 Z" fill="#f4ecd6" stroke={INK} strokeWidth={6} />
        <path d="M -128 -18 L -146 -32 M -110 -40 L -128 -54" stroke="#cbbd96" strokeWidth={5} />
        <path d="M 102 4 C 152 0 180 -42 168 -102 C 156 -72 132 -56 94 -48 Z" fill="#f4ecd6" stroke={INK} strokeWidth={6} />
        <path d="M 128 -18 L 146 -32 M 110 -40 L 128 -54" stroke="#cbbd96" strokeWidth={5} />
        <path d={domeD} fill="#b8c4d0" stroke="none" />
        <g clipPath={`url(#${cid})`}>
          <path d="M -124 4 L -82 4 C -86 -68 -48 -116 4 -130 L -128 -130 Z" fill="#7e8c9c" stroke="none" />
          <path d="M 36 -114 C 78 -106 104 -80 110 -38" fill="none" stroke="#eef3f8" strokeWidth={10} opacity={0.85} />
        </g>
        <path d={domeD} fill="none" stroke={INK} strokeWidth={6.5} />
        <rect x={-13} y={-132} width={26} height={118} rx={6} fill="#8d9aa8" stroke={INK} strokeWidth={5} />
        {[-108, -80, -50].map((y) => (
          <circle key={y} cx={0} cy={y} r={4} fill="#e7eef5" stroke="none" />
        ))}
        <path d="M -14 8 L 14 8 L 11 46 Q 0 52 -11 46 Z" fill="#95a3b3" stroke={INK} strokeWidth={5.5} />
        <rect x={-128} y={-20} width={256} height={28} rx={10} fill="#95a3b3" stroke={INK} strokeWidth={6} />
        <path d="M -116 -12 L 116 -12" stroke="#dbe4ee" strokeWidth={4} />
        {[-104, -70, -35, 0, 35, 70, 104].map((x) => (
          <circle key={x} cx={x} cy={-2} r={4.2} fill="#e7eef5" stroke={INK} strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  if (id === 'head_crown') {
    const cid = `${uid}-crown`;
    const crownD =
      'M -102 20 L -102 -50 L -96 -60 L -72 -44 L -48 -80 L -24 -44 L 0 -98 L 24 -44 L 48 -80 L 72 -44 L 96 -60 L 102 -50 L 102 20 Z';
    const tips: Array<[number, number]> = [
      [-96, -60],
      [-48, -80],
      [0, -98],
      [48, -80],
      [96, -60],
    ];
    return (
      <g transform="translate(405 174) rotate(12)">
        <defs>
          <clipPath id={cid}>
            <path d={crownD} />
          </clipPath>
        </defs>
        <path d={crownD} fill="#ffcc29" stroke="none" />
        <g clipPath={`url(#${cid})`}>
          <rect x={-106} y={-6} width={212} height={30} fill="#e59a00" stroke="none" />
          <path d="M -100 -50 L -72 -44 L -48 -80 L -40 -64 L -20 -40 L -20 22 L -106 22 L -106 -50 Z" fill="#ffd95e" opacity={0.55} stroke="none" />
        </g>
        <path d={crownD} fill="none" stroke={INK} strokeWidth={6} />
        {tips.map(([x, y]) => (
          <g key={x}>
            <circle cx={x} cy={y - 2} r={8} fill="#ffcc29" stroke={INK} strokeWidth={4.5} />
            <circle cx={x - 2} cy={y - 4} r={2.4} fill="#fff6b3" stroke="none" />
          </g>
        ))}
        <rect x={-106} y={8} width={212} height={20} rx={8} fill="#f7b500" stroke={INK} strokeWidth={5.5} />
        {[
          [-68, '#1db954'],
          [-34, '#ef2b2d'],
          [0, '#ef2b2d'],
          [34, '#1db954'],
          [68, '#ef2b2d'],
        ].map(([x, color], i) => (
          <g key={i} transform={`translate(${x} ${i === 2 ? -12 : -10})`}>
            <polygon
              points={i === 2 ? '0,-12 11,0 0,12 -11,0' : '0,-9 8,0 0,9 -8,0'}
              fill={String(color)}
              stroke={INK}
              strokeWidth={3}
            />
            <circle cx={-2} cy={-3} r={2} fill="#ffffff" stroke="none" />
          </g>
        ))}
      </g>
    );
  }

  return null;
}

function renderEyes(id: string | null | undefined) {
  if (!id) return null;

  return (
    <g transform="rotate(11 414 368)">
      {id === 'eyes_round' && (
        <g>
          <path d="M 317 362 L 286 344 M 511 362 L 538 350" stroke={INK} strokeWidth={10} fill="none" />
          <path d="M 317 362 L 286 344 M 511 362 L 538 350" stroke="#f7b500" strokeWidth={5} fill="none" />
          <path d="M 405 360 Q 414 348 423 360" stroke={INK} strokeWidth={9} fill="none" />
          <path d="M 405 360 Q 414 348 423 360" stroke="#f7b500" strokeWidth={4.5} fill="none" />
          {LENS_CENTERS.map((cx) => (
            <g key={cx}>
              <circle cx={cx} cy={368} r={46} fill="#dff3ff" fillOpacity={0.18} stroke={INK} strokeWidth={9} />
              <circle cx={cx} cy={368} r={46} fill="none" stroke="#f7b500" strokeWidth={4.5} />
              <path d={`M ${cx - 26} 348 L ${cx - 14} 336`} stroke="#ffffff" strokeWidth={5} opacity={0.8} />
              <circle cx={cx - 8} cy={334} r={2.8} fill="#ffffff" opacity={0.8} stroke="none" />
            </g>
          ))}
        </g>
      )}

      {id === 'eyes_cool' && (
        <g>
          <path d="M 316 330 L 282 322 L 280 340 L 314 350 Z" fill="#15181f" stroke={INK} strokeWidth={5} />
          <path d="M 512 330 L 546 322 L 548 340 L 514 350 Z" fill="#15181f" stroke={INK} strokeWidth={5} />
          <path d={`M 400 340 Q 414 330 428 340 L 424 350 L 404 350 Z`} fill="#15181f" stroke={INK} strokeWidth={4} />
          {LENS_CENTERS.map((cx) => {
            const cy = 368;
            const outer = `M ${cx - 49} ${cy - 38} Q ${cx - 49} ${cy - 46} ${cx - 38} ${cy - 46} L ${cx + 38} ${cy - 46} Q ${cx + 49} ${cy - 46} ${cx + 49} ${cy - 36} L ${cx + 42} ${cy + 20} Q ${cx + 38} ${cy + 39} ${cx + 22} ${cy + 40} L ${cx - 22} ${cy + 40} Q ${cx - 38} ${cy + 39} ${cx - 42} ${cy + 20} Z`;
            const inner = `M ${cx - 40} ${cy - 35} L ${cx + 40} ${cy - 35} L ${cx + 33} ${cy + 17} Q ${cx + 30} ${cy + 30} ${cx + 19} ${cy + 31} L ${cx - 19} ${cy + 31} Q ${cx - 30} ${cy + 30} ${cx - 33} ${cy + 17} Z`;
            return (
              <g key={cx}>
                <path d={outer} fill="#15181f" stroke={INK} strokeWidth={5.5} />
                <path d={inner} fill="#1e2638" fillOpacity={0.82} />
                <polygon
                  points={`${cx - 26},${cy + 20} ${cx + 8},${cy - 28} ${cx + 20},${cy - 28} ${cx - 14},${cy + 22}`}
                  fill="#ffffff"
                  opacity={0.78}
                />
                <polygon
                  points={`${cx + 6},${cy + 22} ${cx + 28},${cy - 12} ${cx + 32},${cy - 4} ${cx + 14},${cy + 24}`}
                  fill="#ffffff"
                  opacity={0.5}
                />
                <circle cx={cx - 40} cy={cy - 38} r={2.8} fill="#cfd6de" stroke="none" />
                <circle cx={cx + 40} cy={cy - 38} r={2.8} fill="#cfd6de" stroke="none" />
              </g>
            );
          })}
        </g>
      )}

      {id === 'eyes_pixel' && (
        <g shapeRendering="crispEdges" stroke="none">
          <rect x={276} y={340} width={18} height={24} fill="#101216" />
          <rect x={534} y={340} width={18} height={24} fill="#101216" />
          <path
            d="M 294 332 H 534 V 392 H 522 V 404 H 438 V 392 H 426 V 356 H 402 V 392 H 390 V 404 H 306 V 392 H 294 Z"
            fill="#101216"
          />
          {[0, 132].map((dx) => (
            <g key={dx} fill="#ffffff" opacity={0.92}>
              <rect x={318 + dx} y={356} width={24} height={12} />
              <rect x={306 + dx} y={368} width={24} height={12} />
              <rect x={318 + dx} y={380} width={12} height={12} />
            </g>
          ))}
        </g>
      )}

      {id === 'eyes_star' && (
        <g>
          <path d="M 306 362 L 280 348 M 522 362 L 548 350" stroke={INK} strokeWidth={10} fill="none" />
          <path d="M 306 362 L 280 348 M 522 362 L 548 350" stroke="#f7b500" strokeWidth={5} fill="none" />
          <path d="M 404 352 Q 414 342 424 352" stroke={INK} strokeWidth={9} fill="none" />
          <path d="M 404 352 Q 414 342 424 352" stroke="#f7b500" strokeWidth={4.5} fill="none" />
          {LENS_CENTERS.map((cx) => (
            <g key={cx}>
              <path d={starD(cx, 366, 60, 31)} fill="#ffcc29" stroke={INK} strokeWidth={5.5} strokeLinejoin="round" />
              <path d={starD(cx, 366, 49, 25)} fill="#ff5fa2" stroke={INK} strokeWidth={4} strokeLinejoin="round" />
              <path d={starD(cx, 366, 39, 20)} fill="#ffe3f1" fillOpacity={0.24} stroke="none" strokeLinejoin="round" />
              <path d={sparkleD(cx - 22, 348, 7)} fill="#ffffff" opacity={0.9} stroke="none" />
            </g>
          ))}
        </g>
      )}
    </g>
  );
}

export function Mascot(props: MascotProps): JSX.Element {
  const { equipped, size = 180, mood = 'idle', line, className, popKey } = props;
  const uidRaw = useId();
  const uid = `m${uidRaw.replace(/[^a-zA-Z0-9]/g, '')}`;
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

  const eq = equipped ?? {};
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
        <img className="mascot-base" src="./img/icon.png" alt="Огурчик" draggable={false} />
        <svg
          viewBox="0 0 640 640"
          className="mascot-svg"
          xmlns="http://www.w3.org/2000/svg"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <defs>
            <filter id={`${uid}-neon-glow`} x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="7" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id={`${uid}-soft-glow`} x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          {renderAura(eq.aura, uid)}
          {renderNeck(eq.neck)}
          {renderPet(eq.pet, uid)}
          {renderHands(eq.hand, uid)}
          {renderHead(eq.head, uid)}
          {renderEyes(eq.eyes)}
        </svg>
      </div>
    </div>
  );
}

export default Mascot;
