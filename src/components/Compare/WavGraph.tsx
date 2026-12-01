import { useEffect, useRef, useState, forwardRef, useImperativeHandle } from "react";
import WaveformCanvas, { type WaveformContextInfo } from "./WaveformCanvas";
import { createAudioEngine, createMixerEngine, type AudioEngine } from "./utils/audioEngine";
import type { CompareMixer } from "./utils/compareMixer";
import { analyzeInBackground } from "./utils/analyzeInBackground";
import type { LoudnessAnalysis } from "./utils/loudness";

export type { WaveformContextInfo };

export interface AudioPlayerHandle {
  play: () => void;
  pause: () => void;
  seekTo: (time: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  isPlaying: boolean;
}

interface AudioPlayerProps {
  audioUrl: string;
  selectedRange?: { start: number; end: number } | null;
  pxPerSec: number;
  scrollLeft: number;
  currentTime: number;
  height?: number;
  onTimeUpdate?: (time: number) => void;
  onDurationChange?: (duration: number) => void;
  onPlayStateChange?: (playing: boolean) => void;
  onPeaksReady?: (peaks: Float32Array) => void;
  onSeek?: (time: number) => void;
  onRangeSelect?: (start: number, end: number) => void;
  onClearRange?: () => void;
  onWaveformContextMenu?: (info: WaveformContextInfo) => void;
  loopRange?: { start: number; end: number } | null;
  onLoopRangeChange?: (range: { start: number; end: number } | null) => void;
  onLoadError?: (err: unknown) => void;
  heightScale?: number;
  globalDuration?: number;
  trackLabel?: string;
  isActiveTrack?: boolean;
  onSelectTrack?: () => void;
  onDeleteTrack?: () => void;
  /** Fetchable URL for the same audio, used to decode peaks (see AudioEngine.load). */
  peaksUrl?: string;
  /** Loudness stats, once the file has been analysed. */
  onAnalysis?: (analysis: LoudnessAnalysis) => void;
  /** Play through a shared mixer (seamless A/B) as track `trackId`, instead of an own <audio>. */
  mixer?: CompareMixer;
  trackId?: string;
}

const AudioPlayer = forwardRef<AudioPlayerHandle, AudioPlayerProps>(
  (
    {
      audioUrl,
      selectedRange,
      pxPerSec,
      scrollLeft,
      currentTime,
      height = 300,
      onTimeUpdate,
      onDurationChange,
      onPlayStateChange,
      onPeaksReady,
      onSeek,
      onRangeSelect,
      onClearRange,
      onWaveformContextMenu,
      loopRange,
      onLoopRangeChange,
      onLoadError,
      heightScale = 1,
      globalDuration,
      trackLabel,
      isActiveTrack,
      onSelectTrack,
      onDeleteTrack,
      peaksUrl,
      onAnalysis,
      mixer,
      trackId,
    },
    ref
  ) => {
    const engineRef = useRef<AudioEngine | null>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [peaks, setPeaks] = useState<Float32Array>(new Float32Array(0));
    const [analysis, setAnalysis] = useState<LoudnessAnalysis | null>(null);
    const onAnalysisRef = useRef(onAnalysis);
    onAnalysisRef.current = onAnalysis;

    // Stable callback refs
    const onTimeUpdateRef = useRef(onTimeUpdate);
    onTimeUpdateRef.current = onTimeUpdate;
    const onPlayStateChangeRef = useRef(onPlayStateChange);
    onPlayStateChangeRef.current = onPlayStateChange;
    const onDurationChangeRef = useRef(onDurationChange);
    onDurationChangeRef.current = onDurationChange;
    const onPeaksReadyRef = useRef(onPeaksReady);
    onPeaksReadyRef.current = onPeaksReady;
    const onLoadErrorRef = useRef(onLoadError);
    onLoadErrorRef.current = onLoadError;

    useImperativeHandle(ref, () => ({
      play: () => {
        engineRef.current?.play();
        setIsPlaying(true);
        onPlayStateChangeRef.current?.(true);
      },
      pause: () => {
        engineRef.current?.pause();
        setIsPlaying(false);
        onPlayStateChangeRef.current?.(false);
      },
      seekTo: (time: number) => {
        engineRef.current?.seekTo(time);
      },
      getCurrentTime: () => engineRef.current?.getCurrentTime() ?? 0,
      getDuration: () => engineRef.current?.getDuration() ?? 0,
      get isPlaying() {
        return engineRef.current?.isPlaying() ?? isPlaying;
      },
    }));

    // Initialize audio engine
    useEffect(() => {
      const engine = mixer ? createMixerEngine(mixer, trackId ?? audioUrl) : createAudioEngine();
      engineRef.current = engine;

      const unsubTime = engine.onTimeUpdate((t) => {
        onTimeUpdateRef.current?.(t);
      });

      const unsubEnded = engine.onEnded(() => {
        setIsPlaying(false);
        onPlayStateChangeRef.current?.(false);
      });

      let cancelled = false;
      engine.load(audioUrl, peaksUrl).then(({ peaks: p, duration: d, buffer }) => {
        setPeaks(p);
        onDurationChangeRef.current?.(d);
        onPeaksReadyRef.current?.(p);
        if (buffer) {
          analyzeInBackground(buffer).then((a) => {
            if (cancelled) return;
            setAnalysis(a);
            onAnalysisRef.current?.(a);
          }).catch((err) => console.warn("[Compare] Loudness analysis failed:", err));
        }
      }).catch((err) => {
        onLoadErrorRef.current?.(err);
      });

      return () => {
        cancelled = true;
        unsubTime();
        unsubEnded();
        engine.destroy();
      };
    }, [audioUrl, peaksUrl, mixer, trackId]);

    const handleSeek = (time: number) => {
      onSeek?.(time);
    };

    return (
      <WaveformCanvas
        peaks={peaks}
        duration={engineRef.current?.getDuration() ?? 0}
        pxPerSec={pxPerSec}
        scrollLeft={scrollLeft}
        currentTime={currentTime}
        selectedRange={selectedRange}
        height={height * heightScale}
        globalDuration={globalDuration}
        trackLabel={trackLabel}
        isActiveTrack={isActiveTrack}
        loudnessCurve={analysis?.curve}
        loudnessStep={analysis?.curveStep}
        onSelectTrack={onSelectTrack}
        onDeleteTrack={onDeleteTrack}
        onSeek={handleSeek}
        onRangeSelect={onRangeSelect}
        onClearRange={onClearRange}
        onWaveformContextMenu={onWaveformContextMenu}
        loopRange={loopRange}
        onLoopRangeChange={onLoopRangeChange}
      />
    );
  }
);

export default AudioPlayer;
