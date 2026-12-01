import { useMemo, useState } from "react";
import { ChevronDown, Eye, EyeOff } from "lucide-react";
import { SPECTRUM_FREQS, type LoudnessAnalysis } from "./utils/loudness";
import type { TrackEntry } from "./MultiTrackView";
import { trackColor } from "./trackColors";

interface Props {
  tracks: TrackEntry[];
  activeTrackId: string;
  analyses: Record<string, LoudnessAnalysis | undefined>;
  /** "average" or a track id: the curve drawn as the flat 0 dB line. */
  referenceId: string;
  onReferenceChange: (id: string) => void;
  onHide: () => void;
}

const F_MIN = 20, F_MAX = 20000;
const W = 1000, H = 260, PAD_L = 40, PAD_T = 8, PAD_B = 22;
const RANGE_DB = 10;
/** Within ±3 dB the tone is about the same (the threshold Expose uses). */
const CLOSE_DB = 3;

const xOf = (f: number) => PAD_L + ((Math.log10(f) - Math.log10(F_MIN)) / (Math.log10(F_MAX) - Math.log10(F_MIN))) * (W - PAD_L);
const yOf = (db: number) => PAD_T + (1 - (Math.max(-RANGE_DB, Math.min(RANGE_DB, db)) + RANGE_DB) / (2 * RANGE_DB)) * (H - PAD_T - PAD_B);
const freqLabel = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(f >= 10000 ? 0 : 1)}k` : `${Math.round(f)}`);

/** Display smoothing: Gaussian over bands (about 2/3 octave), averaged as power so dips don't dominate. */
const SMOOTH_SIGMA_BANDS = 2;
export function smoothSpectrum(values: ArrayLike<number>): Float32Array {
  const n = values.length;
  const out = new Float32Array(n);
  const reach = Math.ceil(SMOOTH_SIGMA_BANDS * 3);
  for (let i = 0; i < n; i++) {
    let sum = 0, wsum = 0;
    for (let k = Math.max(0, i - reach); k <= Math.min(n - 1, i + reach); k++) {
      const w = Math.exp(-((k - i) ** 2) / (2 * SMOOTH_SIGMA_BANDS ** 2));
      sum += w * Math.pow(10, values[k] / 10);
      wsum += w;
    }
    out[i] = 10 * Math.log10(sum / wsum);
  }
  return out;
}

/** A smooth curve through the band points (Catmull-Rom as cubic Béziers). */
function path(values: ArrayLike<number>) {
  const pts = Array.from({ length: values.length }, (_, i) => [xOf(SPECTRUM_FREQS[i]), yOf(values[i])] as const);
  if (!pts.length) return "";
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

/**
 * Compare EQ, like a mastering analyser: every version's average tonal balance
 * as its own coloured curve, relative to a reference (the average of all
 * versions, or one of them) drawn as the flat 0 dB line. Level-matched, so
 * only the tone counts.
 */
export default function CompareEQ({ tracks, activeTrackId, analyses, referenceId, onReferenceChange, onHide }: Props) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<number | null>(null);

  const smoothed = useMemo(() => {
    const m = new Map<string, Float32Array>();
    for (const t of tracks) {
      const s = analyses[t.id]?.spectrum;
      if (s) m.set(t.id, smoothSpectrum(s));
    }
    return m;
  }, [tracks, analyses]);

  const refIsTrack = tracks.some((t) => t.id === referenceId);
  const reference = useMemo(() => {
    if (refIsTrack) return smoothed.get(referenceId) ?? null;
    const all = [...smoothed.values()];
    if (!all.length) return null;
    return Float32Array.from(SPECTRUM_FREQS, (_, i) => all.reduce((a, s) => a + s[i], 0) / all.length);
  }, [smoothed, referenceId, refIsTrack]);

  const curves = tracks.map((t, i) => {
    const s = smoothed.get(t.id);
    return {
      track: t,
      color: trackColor(i),
      values: s && reference ? s.map((v, k) => v - reference[k]) : null,
    };
  });

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    if (x < PAD_L) { setHover(null); return; }
    let best = 0;
    SPECTRUM_FREQS.forEach((f, i) => { if (Math.abs(xOf(f) - x) < Math.abs(xOf(SPECTRUM_FREQS[best]) - x)) best = i; });
    setHover(best);
  };
  const toggle = (id: string) => setHidden((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const ticks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  const gridDb = [-10, -6, -3, 0, 3, 6, 10];
  // Draw the active version last, so it sits on top.
  const drawOrder = [...curves].sort((a, b) => Number(a.track.id === activeTrackId) - Number(b.track.id === activeTrackId));

  return (
    <div className="compare-eq">
      <div className="compare-eq__title">Compare EQ</div>
      <button type="button" className="compare-eq__hide" onClick={onHide} aria-label="Hide Compare EQ" title="Hide Compare EQ">
        <ChevronDown size={15} aria-hidden />
        <span>Hide</span>
      </button>
      <div className="compare-eq__legend">
        <label className="compare-eq__ref">
          <span>0 dB =</span>
          <select value={refIsTrack ? referenceId : "average"} onChange={(e) => onReferenceChange(e.target.value)} aria-label="Reference for 0 dB">
            <option value="average">Average of all versions</option>
            {tracks.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
        {curves.map(({ track, color, values }) => {
          const off = hidden.has(track.id);
          const v = hover !== null && values ? values[hover] : null;
          return (
            <button
              key={track.id}
              type="button"
              className={`compare-eq__item${off ? " is-off" : ""}${track.id === activeTrackId ? " is-active" : ""}`}
              onClick={() => toggle(track.id)}
              aria-pressed={!off}
              title={off ? "Show this curve" : "Hide this curve"}
            >
              <span className="compare-eq__swatch" style={{ background: color }} />
              <span className="compare-eq__item-label">{track.label}</span>
              {v !== null && !off && <span className="compare-eq__item-value">{v >= 0 ? "+" : ""}{v.toFixed(1)}</span>}
              {off ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
            </button>
          );
        })}
        {hover !== null && <div className="compare-eq__freq">{freqLabel(SPECTRUM_FREQS[hover])} Hz</div>}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="compare-eq__svg"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
        role="img"
        aria-label="Average tonal balance of each version against the reference"
      >
        <rect x={PAD_L} width={W - PAD_L} y={yOf(CLOSE_DB)} height={yOf(-CLOSE_DB) - yOf(CLOSE_DB)} className="compare-eq__band-close" />
        {gridDb.map((db) => <line key={db} x1={PAD_L} x2={W} y1={yOf(db)} y2={yOf(db)} className={db === 0 ? "compare-eq__zero" : "compare-eq__grid"} />)}
        {ticks.map((f) => <line key={f} x1={xOf(f)} x2={xOf(f)} y1={PAD_T} y2={H - PAD_B} className="compare-eq__grid" />)}
        {drawOrder.map(({ track, color, values }) => values && !hidden.has(track.id) && (
          <path
            key={track.id}
            d={path(values)}
            className={`compare-eq__line${track.id === activeTrackId ? " compare-eq__line--active" : ""}`}
            style={{ stroke: color }}
          />
        ))}
        {hover !== null && <line x1={xOf(SPECTRUM_FREQS[hover])} x2={xOf(SPECTRUM_FREQS[hover])} y1={PAD_T} y2={H - PAD_B} className="compare-eq__cursor" />}
      </svg>
      {/* Axis labels as HTML so they don't stretch with the chart. */}
      <div className="compare-eq__yaxis" aria-hidden>
        {[10, 0, -10].map((db) => <span key={db} style={{ top: `${(yOf(db) / H) * 100}%` }}>{db > 0 ? `+${db}` : db === 0 ? "0 dB" : db}</span>)}
      </div>
      <div className="compare-eq__xaxis" aria-hidden>
        {ticks.map((f) => <span key={f} style={{ left: `${(xOf(f) / W) * 100}%` }}>{freqLabel(f)}</span>)}
      </div>
    </div>
  );
}
