import { motion, AnimatePresence } from "motion/react";
import { Volume2, BarChart2, Radio, Activity } from "lucide-react";
import type { LoudnessAnalysis } from "./utils/loudness";
import type { TrackEntry } from "./MultiTrackView";
import { trackFlex, TRACK_SPRING } from "./MultiTrackView";
import { trackColor } from "./trackColors";

interface Props {
  tracks: TrackEntry[];
  activeTrackId: string;
  analyses: Record<string, LoudnessAnalysis | undefined>;
  onSelect: (trackId: string) => void;
  onDelete?: (trackId: string) => void;
}

const fmt = (v: number, digits = 1) => (Number.isFinite(v) ? v.toFixed(digits) : "-∞");

type Tone = "hot" | "ok";

function Tile({ icon, tone, title, lines, children }: {
  icon: React.ReactNode;
  tone: Tone | null;
  title: string;
  lines?: [value: string, unit: string, hot?: boolean][];
  children?: React.ReactNode;
}) {
  return (
    <div className={`stat-tile${tone ? ` stat-tile--${tone}` : " stat-tile--pending"}`} title={title}>
      <div className="stat-tile__icon">{icon}</div>
      <div className="stat-tile__values">
        {children ?? lines?.map(([value, unit, hot], i) => (
          <div key={i} className={`stat-tile__line${hot ? " stat-tile__line--hot" : ""}`}>
            <span className="stat-tile__value">{value}</span>
            <span className="stat-tile__unit">{unit}</span>
          </div>
        ))}
      </div>
      <div className="stat-tile__bar" />
    </div>
  );
}

/** Correlation (-1..+1) and balance as two thin meters, like a mastering analyser. */
function StereoMeter({ a }: { a: LoudnessAnalysis }) {
  const corr = (a.correlation + 1) / 2;
  const bal = (a.balance + 1) / 2;
  return (
    <div className="stereo-meter">
      <div className="stereo-meter__labels"><span>L</span><span>R</span></div>
      <div className="stereo-meter__track"><div className="stereo-meter__mark" style={{ left: `${bal * 100}%` }} /></div>
      <div className="stereo-meter__labels stereo-meter__labels--value"><span>-1</span><span>{fmt(a.correlation, 2)}</span><span>+1</span></div>
      <div className="stereo-meter__track stereo-meter__track--corr"><div className="stereo-meter__fill" style={{ width: `${corr * 100}%` }} /></div>
    </div>
  );
}

function Stats({ a }: { a: LoudnessAnalysis | undefined }) {
  const pending = !a;
  const dash: [string, string][] = [["…", ""], ["…", ""]];
  return (
    <div className="track-stats__tiles">
      <Tile
        icon={<Volume2 size={18} strokeWidth={1.75} />}
        tone={pending ? null : a.integrated > -9 ? "hot" : "ok"}
        title={"Loudness\nINT: integrated loudness of the whole preview (LUFS)\nST: loudest 3 second stretch (LUFS)\nStreaming services play back around -14 LUFS."}
        lines={pending ? dash : [[fmt(a.integrated), "INT"], [fmt(a.shortTermMax), "ST", a.shortTermMax > -9]]}
      />
      <Tile
        icon={<BarChart2 size={18} strokeWidth={1.75} />}
        tone={pending ? null : a.truePeak > -1 ? "hot" : "ok"}
        title={"Peaks\ndBTP: true peak, including peaks between samples\ndB: highest sample\nAbove -1 dBTP can clip after MP3/AAC encoding."}
        lines={pending ? dash : [[fmt(a.truePeak, 2), "dBTP", a.truePeak > -1], [fmt(a.samplePeak, 2), "dB"]]}
      />
      <Tile
        icon={<Radio size={18} strokeWidth={1.75} />}
        tone={pending ? null : a.correlation < 0 ? "hot" : "ok"}
        title={"Stereo\nTop: left/right balance\nBottom: correlation, +1 mono, 0 wide, below 0 phase problems"}
      >
        {pending ? <span className="stat-tile__value">…</span> : <StereoMeter a={a} />}
      </Tile>
      <Tile
        icon={<Activity size={18} strokeWidth={1.75} />}
        tone={pending ? null : a.plr < 8 ? "hot" : "ok"}
        title={"Dynamics\nPLR: true peak minus integrated loudness (dB), lower = more squashed\nLU: loudness range, how much louder the loud parts are than the quiet ones"}
        lines={pending ? dash : [[fmt(a.plr), "PLR", a.plr < 8], [fmt(a.lra), "LU"]]}
      />
    </div>
  );
}

/** Expose-style stats for each track, row for row next to the waveforms. */
export default function TrackStats({ tracks, activeTrackId, analyses, onSelect, onDelete }: Props) {
  return (
    <div className="track-stats">
      <div className="track-stats__rows">
        <AnimatePresence initial={false}>
          {tracks.map((t, i) => {
            const active = t.id === activeTrackId;
            return (
              <motion.div
                key={t.id}
                className={`track-stats__row${active ? " track-stats__row--active" : ""}`}
                initial={{ flex: 0, opacity: 0 }}
                animate={{ flex: trackFlex(active, tracks.length), opacity: 1 }}
                exit={{ flex: 0, opacity: 0 }}
                transition={TRACK_SPRING}
                onClick={() => onSelect(t.id)}
              >
                <div className="track-stats__header">
                  <span className={`track-stats__dot${active ? " track-stats__dot--on" : ""}`} />
                  <span className="track-stats__swatch" style={{ background: trackColor(i) }} title="This version's colour in Compare EQ" />
                  <span className="track-stats__label">{t.label}</span>
                  {onDelete && tracks.length > 1 && (
                    <button
                      type="button"
                      className="track-stats__delete"
                      title="Remove from comparison"
                      aria-label="Remove from comparison"
                      onClick={(e) => { e.stopPropagation(); onDelete(t.id); }}
                    >
                      ×
                    </button>
                  )}
                </div>
                <Stats a={analyses[t.id]} />
                {i < tracks.length - 1 && <div className="multi-track-separator" />}
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
      <div className="track-stats__ruler-spacer" />
    </div>
  );
}
