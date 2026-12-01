import { useEffect, useState } from "react";
import { motion } from "motion/react";

const SEEN_KEY = "dawlab.compareTutorialSeen";

export function tutorialSeen(): boolean {
  try { return localStorage.getItem(SEEN_KEY) === "1"; } catch { return true; }
}

function markSeen() {
  try { localStorage.setItem(SEEN_KEY, "1"); } catch { /* private mode: show again next time */ }
}

const Key = ({ children }: { children: React.ReactNode }) => <kbd className="tutorial-kbd">{children}</kbd>;

const STEPS: { title: string; body: React.ReactNode }[] = [
  {
    title: "Compare versions",
    body: <>Every version you add gets its own row. The one with the filled dot is the one you hear.</>,
  },
  {
    title: "Loudness at a glance",
    body: (
      <>
        The waveform is coloured by loudness: <span className="tutorial-quiet">blue</span> is quiet, <span className="tutorial-loud">coral</span> is loud.
        On the left: integrated loudness (LUFS), true peak, stereo and dynamics. A coral bar under a tile means it's worth a look. Hover a tile for details.
      </>
    ),
  },
  {
    title: "Switch versions",
    body: <><Key>↑</Key> <Key>↓</Key> jump to the version above or below, at the same spot in the song. Clicking a row does the same.</>,
  },
  {
    title: "Move through the song",
    body: <><Key>←</Key> <Key>→</Key> move the playhead, hold <Key>Shift</Key> to go faster. <Key>Space</Key> plays and pauses. Drag across the waveform to pick a part to loop.</>,
  },
];

/** A short, skippable walkthrough shown the first time Compare opens. */
export default function CompareTutorial({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState(0);
  const last = step === STEPS.length - 1;
  const finish = () => { markSeen(); onDone(); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); finish(); }
      else if (e.key === "Enter" || e.key === "ArrowRight") {
        e.preventDefault(); e.stopImmediatePropagation();
        if (last) finish(); else setStep((s) => s + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault(); e.stopImmediatePropagation();
        setStep((s) => Math.max(0, s - 1));
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const s = STEPS[step];
  return (
    <div className="compare-tutorial" role="dialog" aria-label="How Compare works">
      <motion.div
        key={step}
        className="compare-tutorial__card"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16 }}
      >
        <div className="compare-tutorial__step">{step + 1} / {STEPS.length}</div>
        <h2 className="compare-tutorial__title">{s.title}</h2>
        <p className="compare-tutorial__body">{s.body}</p>
        <div className="compare-tutorial__actions">
          <button type="button" className="compare-tutorial__skip" onClick={finish}>Skip</button>
          <div className="compare-tutorial__dots">
            {STEPS.map((_, i) => <span key={i} className={i === step ? "on" : ""} />)}
          </div>
          <button type="button" className="compare-tutorial__next" onClick={() => (last ? finish() : setStep(step + 1))} autoFocus>
            {last ? "Got it" : "Next"}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
