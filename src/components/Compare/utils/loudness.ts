/**
 * Loudness analysis of a decoded preview, after ITU-R BS.1770-4 / EBU R128:
 * integrated, short-term and momentary loudness (LUFS), loudness range (LU),
 * true peak (dBTP, 4x oversampled), sample peak, PLR and stereo correlation.
 * Pure functions: runs in a worker (see loudness.worker.ts) or in tests.
 */

export interface LoudnessAnalysis {
  /** Integrated loudness, LUFS (gated). -Infinity for silence. */
  integrated: number;
  /** Loudest short-term (3 s) loudness, LUFS. */
  shortTermMax: number;
  /** Loudest momentary (400 ms) loudness, LUFS. */
  momentaryMax: number;
  /** Loudness range, LU. */
  lra: number;
  /** True peak, dBTP. */
  truePeak: number;
  /** Sample peak, dBFS. */
  samplePeak: number;
  /** Peak to loudness ratio: true peak minus integrated, dB. */
  plr: number;
  /** Stereo correlation, -1..+1 (1 for mono). */
  correlation: number;
  /** L/R balance, -1 (all left) .. +1 (all right). */
  balance: number;
  /** Short-term loudness over time, centred on each step, LUFS. */
  curve: Float32Array;
  /** Seconds between curve points. */
  curveStep: number;
  /** Average tonal balance: level per band (dB), centred so the 50 Hz–16 kHz mean is 0. */
  spectrum: Float32Array;
}

// ── Tonal balance ("mix EQ") ───────────────────────────────────────────────
// Long-term average spectrum of the mid (L+R) signal, Hann windowed, in
// 1/6-octave bands from 20 Hz to 20 kHz. Centred on its own mean, so two
// versions compare by shape (tone), not by how loud they are.
const FFT_SIZE = 4096;
const BANDS_PER_OCTAVE = 6;
const F_LOW = 20;
const F_HIGH = 20000;

/** Centre frequencies of the tonal-balance bands. */
export const SPECTRUM_FREQS: Float32Array = (() => {
  const n = Math.floor(Math.log2(F_HIGH / F_LOW) * BANDS_PER_OCTAVE) + 1;
  return Float32Array.from({ length: n }, (_, i) => F_LOW * Math.pow(2, i / BANDS_PER_OCTAVE));
})();

function fftMagnitudes(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

export function tonalBalance(channels: Float32Array[], fs: number): Float32Array {
  const n = channels[0]?.length ?? 0;
  const power = new Float64Array(FFT_SIZE / 2 + 1);
  const win = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  const re = new Float64Array(FFT_SIZE), im = new Float64Array(FFT_SIZE);
  let frames = 0;
  for (let start = 0; start + FFT_SIZE <= n; start += FFT_SIZE / 2) {
    for (let i = 0; i < FFT_SIZE; i++) {
      let v = 0;
      for (const ch of channels) v += ch[start + i];
      re[i] = (v / channels.length) * win[i];
      im[i] = 0;
    }
    fftMagnitudes(re, im);
    for (let k = 0; k <= FFT_SIZE / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  const out = new Float32Array(SPECTRUM_FREQS.length);
  if (frames === 0) return out;
  const binHz = fs / FFT_SIZE;
  const half = Math.pow(2, 1 / (2 * BANDS_PER_OCTAVE));
  for (let b = 0; b < SPECTRUM_FREQS.length; b++) {
    const lo = SPECTRUM_FREQS[b] / half, hi = SPECTRUM_FREQS[b] * half;
    // Bands narrower than one bin (lowest octaves) borrow the nearest bins.
    const k0 = Math.max(1, Math.floor(lo / binHz));
    let k1 = Math.min(FFT_SIZE / 2, Math.ceil(hi / binHz));
    if (k1 <= k0) k1 = k0 + 1;
    let sum = 0;
    for (let k = k0; k < k1; k++) sum += power[k];
    const mean = sum / (k1 - k0) / frames;
    out[b] = mean > 0 ? 10 * Math.log10(mean) : -120;
  }
  // Centre on the 50 Hz–16 kHz mean so only the shape counts.
  let ref = 0, count = 0;
  for (let b = 0; b < out.length; b++) {
    if (SPECTRUM_FREQS[b] >= 50 && SPECTRUM_FREQS[b] <= 16000) { ref += out[b]; count++; }
  }
  ref /= Math.max(1, count);
  for (let b = 0; b < out.length; b++) out[b] -= ref;
  return out;
}

const HOP_S = 0.1;
const ABS_GATE = -70;
const SILENCE = -Infinity;

type Biquad = [b0: number, b1: number, b2: number, a1: number, a2: number];

/** The two K-weighting filter stages for a sample rate (BS.1770 pre-filter + RLB), as libebur128 derives them. */
export function kWeightingFilters(fs: number): Biquad[] {
  // Stage 1: high shelf, +4 dB above ~1.7 kHz
  let K = Math.tan((Math.PI * 1681.974450955533) / fs);
  let Q = 0.7071752369554196;
  const Vh = Math.pow(10, 3.999843853973347 / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf: Biquad = [
    (Vh + (Vb * K) / Q + K * K) / a0,
    (2 * (K * K - Vh)) / a0,
    (Vh - (Vb * K) / Q + K * K) / a0,
    (2 * (K * K - 1)) / a0,
    (1 - K / Q + K * K) / a0,
  ];
  // Stage 2: high pass at ~38 Hz
  K = Math.tan((Math.PI * 38.13547087602444) / fs);
  Q = 0.5003270373238773;
  a0 = 1 + K / Q + K * K;
  const hp: Biquad = [1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
  return [shelf, hp];
}

function applyBiquad(x: Float32Array, [b0, b1, b2, a1, a2]: Biquad): Float32Array {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    y[i] = yi;
    x2 = x1; x1 = xi; y2 = y1; y1 = yi;
  }
  return y;
}

const toLufs = (meanSquare: number) => (meanSquare > 0 ? -0.691 + 10 * Math.log10(meanSquare) : SILENCE);
const toDb = (amp: number) => (amp > 0 ? 20 * Math.log10(amp) : SILENCE);

/** Sum of K-weighted squares per 100 ms hop, all channels added (L/R/C weight 1). */
function hopEnergies(channels: Float32Array[], fs: number): { sums: Float64Array; hopLen: number } {
  const hopLen = Math.max(1, Math.round(fs * HOP_S));
  const n = channels[0]?.length ?? 0;
  const hops = Math.floor(n / hopLen);
  const sums = new Float64Array(hops);
  const [shelf, hp] = kWeightingFilters(fs);
  for (const ch of channels) {
    const k = applyBiquad(applyBiquad(ch, shelf), hp);
    for (let h = 0; h < hops; h++) {
      let s = 0;
      const start = h * hopLen;
      for (let i = start; i < start + hopLen; i++) s += k[i] * k[i];
      sums[h] += s;
    }
  }
  return { sums, hopLen };
}

/** Mean square of every window of `w` hops, stepping one hop. */
function windowMeans(sums: Float64Array, hopLen: number, w: number): Float64Array {
  const count = sums.length - w + 1;
  if (count <= 0) {
    // Shorter than one window: treat the whole thing as one block.
    if (sums.length === 0) return new Float64Array(0);
    let s = 0;
    for (const v of sums) s += v;
    return Float64Array.of(s / (sums.length * hopLen));
  }
  const out = new Float64Array(count);
  let run = 0;
  for (let i = 0; i < w; i++) run += sums[i];
  for (let i = 0; i < count; i++) {
    out[i] = run / (w * hopLen);
    if (i + w < sums.length) run += sums[i + w] - sums[i];
  }
  return out;
}

function gatedLoudness(blocks: Float64Array): number {
  const abs = Array.from(blocks).filter((ms) => toLufs(ms) > ABS_GATE);
  if (abs.length === 0) return SILENCE;
  const rel = toLufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const kept = abs.filter((ms) => toLufs(ms) > rel);
  if (kept.length === 0) return SILENCE;
  return toLufs(kept.reduce((a, b) => a + b, 0) / kept.length);
}

function loudnessRange(shortTerm: Float64Array): number {
  const abs = Array.from(shortTerm).filter((ms) => toLufs(ms) > ABS_GATE);
  if (abs.length === 0) return 0;
  const rel = toLufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 20;
  const kept = abs.map(toLufs).filter((l) => l > rel).sort((a, b) => a - b);
  if (kept.length < 2) return 0;
  const at = (p: number) => kept[Math.min(kept.length - 1, Math.max(0, Math.round(p * (kept.length - 1))))];
  return at(0.95) - at(0.1);
}

// 4x oversampling interpolator for true peak: windowed sinc, 12 taps per phase.
const OS = 4;
const TAPS_PER_PHASE = 12;
const PHASES: Float64Array[] = (() => {
  const half = TAPS_PER_PHASE / 2;
  const out: Float64Array[] = [];
  for (let p = 1; p < OS; p++) {
    const frac = p / OS;
    const taps = new Float64Array(TAPS_PER_PHASE);
    for (let k = 0; k < TAPS_PER_PHASE; k++) {
      const t = k - (half - 1) - frac; // sample offset from the interpolated point
      const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      const win = 0.5 * (1 + Math.cos((Math.PI * t) / (half + 0.5))); // Hann
      taps[k] = sinc * win;
    }
    out.push(taps);
  }
  return out;
})();

/** Largest absolute value between samples, checked near the loudest samples only. */
function truePeakOf(ch: Float32Array, samplePeak: number): number {
  let peak = samplePeak;
  if (samplePeak <= 0) return 0;
  // An inter-sample peak only beats the sample peak near large samples.
  const floor = samplePeak * 0.5;
  const half = TAPS_PER_PHASE / 2;
  for (let n = half - 1; n < ch.length - half; n++) {
    const a = ch[n] < 0 ? -ch[n] : ch[n];
    const b = ch[n + 1] < 0 ? -ch[n + 1] : ch[n + 1];
    if (a < floor && b < floor) continue;
    for (const taps of PHASES) {
      let s = 0;
      const base = n - (half - 1);
      for (let k = 0; k < TAPS_PER_PHASE; k++) s += taps[k] * ch[base + k];
      if (s < 0) s = -s;
      if (s > peak) peak = s;
    }
  }
  return peak;
}

/** Full analysis of a decoded file. `channels` are the per-channel samples. */
export function analyzeLoudness(channels: Float32Array[], sampleRate: number): LoudnessAnalysis {
  const chs = channels.slice(0, 2);
  const { sums, hopLen } = hopEnergies(chs, sampleRate);

  const momentary = windowMeans(sums, hopLen, 4);
  const shortTerm = windowMeans(sums, hopLen, 30);
  const integrated = gatedLoudness(momentary);
  let momentaryMax = SILENCE;
  for (const ms of momentary) momentaryMax = Math.max(momentaryMax, toLufs(ms));
  let shortTermMax = SILENCE;
  for (const ms of shortTerm) shortTermMax = Math.max(shortTermMax, toLufs(ms));

  // Curve: short-term loudness centred on each hop.
  const curve = new Float32Array(sums.length);
  for (let h = 0; h < sums.length; h++) {
    const i = Math.max(0, Math.min(shortTerm.length - 1, h - 15));
    curve[h] = shortTerm.length ? toLufs(shortTerm[i]) : SILENCE;
  }

  let samplePeakAmp = 0;
  for (const ch of chs) for (let i = 0; i < ch.length; i++) {
    const v = ch[i] < 0 ? -ch[i] : ch[i];
    if (v > samplePeakAmp) samplePeakAmp = v;
  }
  let truePeakAmp = 0;
  for (const ch of chs) truePeakAmp = Math.max(truePeakAmp, truePeakOf(ch, samplePeakAmp));

  let correlation = 1;
  let balance = 0;
  if (chs.length === 2) {
    const [l, r] = chs;
    let lr = 0, ll = 0, rr = 0;
    for (let i = 0; i < l.length; i++) { lr += l[i] * r[i]; ll += l[i] * l[i]; rr += r[i] * r[i]; }
    correlation = ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : 1;
    balance = ll + rr > 0 ? (rr - ll) / (ll + rr) : 0;
  }

  const truePeak = toDb(truePeakAmp);
  return {
    integrated,
    shortTermMax,
    momentaryMax,
    lra: loudnessRange(shortTerm),
    truePeak,
    samplePeak: toDb(samplePeakAmp),
    plr: Number.isFinite(integrated) && Number.isFinite(truePeak) ? truePeak - integrated : 0,
    correlation,
    balance,
    curve,
    curveStep: HOP_S,
    spectrum: tonalBalance(chs, sampleRate),
  };
}
