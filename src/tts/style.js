/**
 * Speech tab - "Voice Studio" DSP.
 *
 * Honest scope: these helpers let a user match the *pace and pitch* of their
 * own voice, and pick style presets. They do not clone a voice and never
 * upload the recording. Pure functions - Node-testable.
 */

export const STYLE_PRESETS = [
  { id: 'natural', label: 'Natural', icon: '🌿', rate: 1, pitch: 0, bass: 0, treble: 0 },
  { id: 'deep', label: 'Deep', icon: '🎙️', rate: 0.95, pitch: -3, bass: 2, treble: 0 },
  { id: 'bright', label: 'Bright', icon: '✨', rate: 1.03, pitch: 1.5, bass: 0, treble: 2.5 },
  { id: 'calm', label: 'Calm', icon: '🌙', rate: 0.88, pitch: -1, bass: 1, treble: -1.5 },
  { id: 'energetic', label: 'Energetic', icon: '⚡', rate: 1.15, pitch: 1, bass: 0, treble: 1.5 },
  { id: 'narrator', label: 'Narrator', icon: '📖', rate: 0.92, pitch: -2, bass: 2, treble: 0.5 },
];

export function getPreset(id) {
  return STYLE_PRESETS.find((p) => p.id === id) || STYLE_PRESETS[0];
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function rms(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

/**
 * Median fundamental frequency of a mono PCM buffer (70-400 Hz), ignoring
 * silence. Returns 0 when no voiced frames are found.
 */
export function estimatePitch(pcm, sampleRate) {
  const sr = Number(sampleRate) || 22050;
  const frameSize = Math.round(sr * 0.04);
  const hop = Math.round(sr * 0.02);
  const minLag = Math.max(2, Math.floor(sr / 400));
  const maxLag = Math.min(frameSize - 1, Math.floor(sr / 70));
  if (pcm.length < frameSize) return 0;

  const candidates = [];
  for (let start = 0; start + frameSize <= pcm.length; start += hop) {
    const frame = pcm.subarray(start, start + frameSize);
    if (rms(frame) < 0.012) continue;

    let bestLag = 0;
    let bestScore = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let dot = 0;
      let e1 = 0;
      let e2 = 0;
      for (let i = 0; i + lag < frameSize; i++) {
        const a = frame[i];
        const b = frame[i + lag];
        dot += a * b;
        e1 += a * a;
        e2 += b * b;
      }
      const denom = Math.sqrt(e1 * e2) || 1;
      const score = dot / denom;
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
    if (bestScore >= 0.35 && bestLag > 0) candidates.push(sr / bestLag);
  }
  return Math.round(median(candidates) * 10) / 10;
}

/**
 * Rough syllable rate (peaks in the energy envelope per second). Useful for
 * matching a speaker's pace; speech typically lands around 3-6.
 */
export function estimateSyllableRate(pcm, sampleRate) {
  const sr = Number(sampleRate) || 22050;
  const frameSize = Math.round(sr * 0.02);
  const hop = Math.round(sr * 0.02);
  if (pcm.length < frameSize * 4) return 0;

  const env = [];
  for (let start = 0; start + frameSize <= pcm.length; start += hop) {
    env.push(rms(pcm.subarray(start, start + frameSize)));
  }
  const mean = env.reduce((a, b) => a + b, 0) / env.length;
  if (!mean) return 0;

  let peaks = 0;
  let lastPeak = -Infinity;
  for (let i = 1; i < env.length - 1; i++) {
    const v = env[i];
    if (v > mean * 1.2 && v >= env[i - 1] && v > env[i + 1] && i - lastPeak > 6) {
      peaks++;
      lastPeak = i;
    }
  }
  const seconds = pcm.length / sr;
  return seconds > 0 ? Math.round((peaks / seconds) * 10) / 10 : 0;
}

export function analyzePcm(pcm, sampleRate) {
  return {
    pitchHz: estimatePitch(pcm, sampleRate),
    syllableRate: estimateSyllableRate(pcm, sampleRate),
    seconds: pcm.length / (Number(sampleRate) || 22050),
  };
}

/**
 * Turn a recording + a reference sample into style settings.
 * - pitch: semitone offset needed to reach the recording's median pitch
 * - rate:  speaking-rate ratio
 * Everything is clamped so the result stays natural.
 */
export function matchStyle(recording, reference) {
  const rec = recording || {};
  const ref = reference || {};
  let semitones = 0;
  if (rec.pitchHz > 0 && ref.pitchHz > 0) {
    semitones = (12 * Math.log2(rec.pitchHz / ref.pitchHz));
    semitones = Math.max(-5, Math.min(5, Math.round(semitones * 2) / 2));
  }
  let rate = 1;
  if (rec.syllableRate > 0 && ref.syllableRate > 0) {
    const base = ref.syllableRate * (Number(ref.rate) || 1);
    rate = rec.syllableRate / base;
    rate = Math.max(0.75, Math.min(1.35, Math.round(rate * 20) / 20));
  }
  return { pitch: semitones, rate };
}

/**
 * FFmpeg audio filter chain for a pitch/EQ style. Returns '' when nothing is
 * needed (so callers can skip loading the encoder entirely).
 *
 * Pitch shift = resample (changes pitch+speed) then atempo (restores speed).
 * atempo only accepts 0.5-2, which is why pitch is limited to +/-9 semitones.
 */
export function styleChain({ pitch = 0, bass = 0, treble = 0 } = {}, sampleRate = 22050) {
  const filters = [];
  const semis = Math.max(-9, Math.min(9, Number(pitch) || 0));
  if (semis) {
    const factor = Math.pow(2, semis / 12);
    filters.push(`asetrate=${sampleRate}*${factor.toFixed(5)}`);
    filters.push(`aresample=${sampleRate}`);
    filters.push(`atempo=${(1 / factor).toFixed(5)}`);
  }
  if (bass) filters.push(`equalizer=f=250:t=q:w=1:g=${Number(bass).toFixed(1)}`);
  if (treble) filters.push(`equalizer=f=3500:t=q:w=1:g=${Number(treble).toFixed(1)}`);
  return filters.join(',');
}

export function describeStyle({ pitch = 0, bass = 0, treble = 0 } = {}) {
  const bits = [];
  if (pitch) bits.push(`${pitch > 0 ? '+' : ''}${pitch} st pitch`);
  if (bass) bits.push(`${bass > 0 ? '+' : ''}${bass} dB bass`);
  if (treble) bits.push(`${treble > 0 ? '+' : ''}${treble} dB treble`);
  return bits.join(' · ') || 'Natural';
}
