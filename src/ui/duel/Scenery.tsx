// The battlefield: a courtyard paved in rings around the mark of a fallen star. Decoration only.
const W = 1000;
const H = 600;
const CX = W / 2;
const CY = H / 2;
const STEP = 58;

/** The paving stones, laid out once from a fixed sequence so every match looks the same. */
function stones(): { d: string; fill: string }[] {
  let seed = 11;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const point = (r: number, t: number) =>
    `${(CX + r * Math.cos(t)).toFixed(1)} ${(CY + r * Math.sin(t)).toFixed(1)}`;
  const out: { d: string; fill: string }[] = [];
  for (let r = 0; r < Math.hypot(W, H) / 2; r += STEP) {
    const outer = r + STEP;
    const n = Math.max(6, Math.round((2 * Math.PI * (r + STEP / 2)) / (STEP * 1.9)));
    const offset = next() * 6.28;
    for (let i = 0; i < n; i++) {
      const t0 = offset + (i / n) * 2 * Math.PI;
      const t1 = offset + ((i + 1) / n) * 2 * Math.PI;
      out.push({
        d: `M${point(r, t0)}A${r} ${r} 0 0 1 ${point(r, t1)}L${point(outer, t1)}A${outer} ${outer} 0 0 0 ${point(outer, t0)}Z`,
        fill: `hsl(${Math.round(232 + next() * 16)} 22% ${Math.round(15 + next() * 6)}%)`,
      });
    }
  }
  return out;
}

const STONES = stones();

export function Scenery() {
  return (
    <div className="scenery" aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice">
        <g stroke="#11121f" strokeWidth="3">
          {STONES.map((s, i) => (
            <path key={i} d={s.d} fill={s.fill} />
          ))}
        </g>
        <g fill="none" stroke="#b9a6ff" strokeOpacity="0.2" strokeWidth="2">
          <circle cx={CX} cy={CY} r="190" />
          <circle cx={CX} cy={CY} r="168" strokeDasharray="3 9" />
          <circle cx={CX} cy={CY} r="96" />
          <path d="M500 132L526 274 668 300 526 326 500 468 474 326 332 300 474 274Z" />
        </g>
      </svg>
    </div>
  );
}

const CRYSTALS = ['dusk', 'tide', 'ember', 'grove'] as const;

/** A crystal in each corner of the desktop table. */
export function Crystals() {
  return (
    <>
      {CRYSTALS.map((f, i) => (
        <svg
          key={f}
          className={`crystal crystal--${i} faction-${f}`}
          viewBox="-50 -50 100 90"
          aria-hidden="true"
        >
          <ellipse cy="26" rx="46" ry="12" fill="#000" opacity="0.45" />
          <g fill="var(--faction)">
            <path d="M-6-46L14-8 4 26-18 20-20-14Z" opacity="0.85" />
            <path d="M-6-46L14-8-2-6Z" fill="#fff" opacity="0.45" />
            <path d="M18-20L34 6 28 26 10 24Z" opacity="0.6" />
            <path d="M-32-6L-18 4-14 26-36 24Z" opacity="0.5" />
          </g>
        </svg>
      ))}
    </>
  );
}
