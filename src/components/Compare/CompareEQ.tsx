import { useMemo, useState } from "react";
import { SPECTRUM_FREQS, type LoudnessAnalysis } from "./utils/loudness";
import type { TrackEntry } from "./MultiTrackView";

interface Props {
  tracks: TrackEntry[];
  activeTrackId: string;
  analyses: Record<string, LoudnessAnalysis | undefined>;
  referenceId: string | null;
  onReferenceChange: (id: string) => void;
}

const F_MIN = 20, F_MAX = 20000;
const W = 1000;
const TOP_H = 150, DIFF_H = 96, GAP = 18, PAD_L = 34, PAD_B = 18;
const DIFF_RANGE = 12;
/** Within ±3 dB the tone is about the same; beyond ±6 dB it differs a lot (the thresholds Expose uses). */
const CLOSE_DB = 3, BIG_DB = 6;

const REGIONS = [
  { name: "Lows", lo: 20, hi: 120 },
  { name: "Low mids", lo: 120, hi: 500 },
  { name: "Mids", lo: 500, hi: 2000 },
  { name: "High mids", lo: 2000, hi: 6000 },
  { name: "Highs", lo: 6000, hi: 20000 },
];

const xOf = (f: number) => PAD_L + ((Math.log10(f) - Math.log10(F_MIN)) / (Math.log10(F_MAX) - Math.log10(F_MIN))) * (W - PAD_L);
const freqLabel = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(f >= 10000 ? 0 : 1)}k` : `${Math.round(f)}`);

function path(values: ArrayLike<number>, y: (v: number) => number) {
  let d = "";
  for (let i = 0; i < values.length; i++) d += `${i ? "L" : "M"}${xOf(SPECTRUM_FREQS[i]).toFixed(1)},${y(values[i]).toFixed(1)}`;
  return d;
}

function regionDiff(diff: Float32Array, lo: number, hi: number) {
  let s = 0, n = 0;
  SPECTRUM_FREQS.forEach((f, i) => { if (f >= lo && f < hi) { s += diff[i]; n++; } });
  return n ? s / n : 0;
}

/**
 * Compare EQ: the average tonal balance of the version you hear against a
 * reference version, level-matched so only the tone counts.
 */
export default function CompareEQ({ tracks, activeTrackId, analyses, referenceId, onReferenceChange }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const others = tracks.filter((t) => t.id !== activeTrackId);
  const refId = others.some((t) => t.id === referenceId) ? referenceId : others[0]?.id ?? null;
  const active = analyses[activeTrackId]?.spectrum;
  const ref = refId ? analyses[refId]?.spectrum : undefined;
  const activeLabel = tracks.find((t) => t.id === activeTrackId)?.label ?? "";

  const diff = useMemo(() => (active && ref ? active.map((v, i) => v - ref[i]) : null), [active, ref]);
  const [yMin, yMax] = useMemo(() => {
    const vals = [...(active ?? []), ...(ref ?? [])].filter((v) => Number.isFinite(v));
    if (!vals.length) return [-30, 10];
    return [Math.floor(Math.max(-60, Math.min(...vals)) / 10) * 10, Math.ceil(Math.max(...vals) / 10) * 10];
  }, [active, ref]);
  const yTop = (v: number) => 6 + (1 - (v - yMin) / (yMax - yMin || 1)) * (TOP_H - 6);
  const diffTop = TOP_H + GAP;
  const yDiff = (v: number) => diffTop + (1 - (Math.max(-DIFF_RANGE, Math.min(DIFF_RANGE, v)) + DIFF_RANGE) / (2 * DIFF_RANGE)) * DIFF_H;
  const H = diffTop + DIFF_H + PAD_B;

  if (others.length === 0) {
    return <div className="compare-eq compare-eq--empty">Add a second version to compare their tone.</div>;
  }

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    if (x < PAD_L) { setHover(null); return; }
    let best = 0;
    SPECTRUM_FREQS.forEach((f, i) => { if (Math.abs(xOf(f) - x) < Math.abs(xOf(SPECTRUM_FREQS[best]) - x)) best = i; });
    setHover(best);
  };
  const ticks = [50, 100, 200, 500, 1000, 2000, 5000, 10000];

  return (
    <div className="compare-eq">
      <div className="compare-eq__chart">
        <div className="compare-eq__legend">
          <span className="compare-eq__key compare-eq__key--active" /> <span className="compare-eq__name">{activeLabel}</span>
          <span className="compare-eq__vs">vs</span>
          <span className="compare-eq__key compare-eq__key--ref" />
          <select
            className="compare-eq__select"
            value={refId ?? ""}
            onChange={(e) => onReferenceChange(e.target.value)}
            aria-label="Reference version"
          >
            {others.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          {hover !== null && active && ref && diff && (
            <span className="compare-eq__readout">
              {freqLabel(SPECTRUM_FREQS[hover])} Hz · {diff[hover] >= 0 ? "+" : ""}{diff[hover].toFixed(1)} dB
            </span>
          )}
        </div>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="compare-eq__svg"
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
          role="img"
          aria-label="Average tonal balance of both versions and their difference"
        >
          {/* Tone curves */}
          {ticks.map((f) => <line key={f} x1={xOf(f)} x2={xOf(f)} y1={0} y2={diffTop + DIFF_H} className="compare-eq__grid" />)}
          {active && <path d={path(active, yTop)} className="compare-eq__line compare-eq__line--active" />}
          {ref && <path d={path(ref, yTop)} className="compare-eq__line compare-eq__line--ref" />}
          <text x={4} y={12} className="compare-eq__axis">{yMax} dB</text>
          <text x={4} y={TOP_H} className="compare-eq__axis">{yMin}</text>

          {/* Difference, with the ±3 dB (close) and ±6 dB (big) bands */}
          <rect x={PAD_L} width={W - PAD_L} y={yDiff(BIG_DB)} height={yDiff(-BIG_DB) - yDiff(BIG_DB)} className="compare-eq__band-big" />
          <rect x={PAD_L} width={W - PAD_L} y={yDiff(CLOSE_DB)} height={yDiff(-CLOSE_DB) - yDiff(CLOSE_DB)} className="compare-eq__band-close" />
          <line x1={PAD_L} x2={W} y1={yDiff(0)} y2={yDiff(0)} className="compare-eq__zero" />
          {diff && <path d={path(diff, yDiff)} className="compare-eq__line compare-eq__line--diff" />}
          <text x={4} y={yDiff(BIG_DB) + 4} className="compare-eq__axis">+6</text>
          <text x={4} y={yDiff(-BIG_DB) + 4} className="compare-eq__axis">−6</text>

          {ticks.map((f) => <text key={f} x={xOf(f)} y={H - 4} className="compare-eq__axis" textAnchor="middle">{freqLabel(f)}</text>)}
          {hover !== null && <line x1={xOf(SPECTRUM_FREQS[hover])} x2={xOf(SPECTRUM_FREQS[hover])} y1={0} y2={diffTop + DIFF_H} className="compare-eq__cursor" />}
        </svg>
      </div>
      <div className="compare-eq__regions">
        {REGIONS.map((r) => {
          const d = diff ? regionDiff(diff, r.lo, r.hi) : null;
          const level = d === null ? "pending" : Math.abs(d) >= BIG_DB ? "big" : Math.abs(d) >= CLOSE_DB ? "some" : "close";
          return (
            <div key={r.name} className={`compare-eq__region compare-eq__region--${level}`}>
              <span className="compare-eq__region-name">{r.name}</span>
              <span className="compare-eq__region-value">{d === null ? "…" : `${d >= 0 ? "+" : ""}${d.toFixed(1)} dB`}</span>
              <span className="compare-eq__region-word">
                {d === null ? "" : level === "close" ? "about the same" : d > 0 ? "more" : "less"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
