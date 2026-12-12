/** The offline studio instrument. An editable 32-bar score, not a model fallback.
 * Six independent PCM buses share a clock. No samples, remote assets or visual
 * envelopes are loaded; the mixer measures the same PCM that goes to the DAC.
 */
import { keys } from './scripter.js';
import { encodeWave } from './wav.js';

export const sampleRate = 24000;
const table = Float32Array.from({ length: 8192 }, (_, i) => Math.sin(Math.PI * i / 4096));
const sin = phase => table[Math.floor(phase * 8192) & 8191];
const frequency = midi => 440 * 2 ** ((midi - 69) / 12);

function seededRandom(text) {
  let state = 2166136261;
  for (const c of text) state = Math.imul(state ^ c.charCodeAt(0), 16777619);
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}

export function renderScore(spec) {
  const random = seededRandom(spec.title + spec.genre + spec.structured_lyrics);
  const noise = seededRandom('noise:' + spec.title);
  const beat = 60 / spec.bpm;
  const frames = Math.round(32 * 4 * beat * sampleRate);
  const key = 33 + ((keys.indexOf(spec.key) - 9 + 18) % 12) - 6;
  const dark = spec.mix.includes('dark');
  const halfTime = ['Drill', 'Lo-Fi'].includes(spec.genre);
  const ambient = spec.genre === 'Ambient';
  const [voice, drums, bass, guitar, piano, pad] = Array.from({ length: 6 }, () => new Float32Array(frames));

  // Step times are rounded from the absolute musical clock, not incrementally.
  // Resynthesize each distinct articulation only once. Velocity and timing are
  // applied separately, which keeps the first render inexpensive on a phone.
  const articulations = new Map();
  function note(bus, at, length, amplitude, timbre, tone, attack = 0.004) {
    const start = Math.round(at * beat * sampleRate);
    const count = Math.round(length * beat * sampleRate);
    const gain = amplitude * (0.79 + random() * 0.21);
    const token = `${timbre}/${count}`;
    let samples = articulations.get(token);
    if (!samples) {
      samples = new Float32Array(count);
      const fadeIn = 1 / (attack * sampleRate);
      const fadeOut = 1 / Math.max(1, Math.min(count * 0.3, 0.115 * sampleRate));
      for (let i = 0; i < count; i++) {
        samples[i] = Math.min(i * fadeIn, 1, (count - i) * fadeOut) * tone(i / sampleRate, i / count);
      }
      articulations.set(token, samples);
    }
    const end = Math.min(frames - start, count);
    for (let i = 0; i < end; i++) bus[i + start] += gain * samples[i];
  }
  function kick(at, velocity) {
    note(drums, at, 0.83, velocity, 'kick', t => {
      const env = Math.exp(-11 * t);
      return env * (sin(49 * t - 1.9 * Math.exp(-60 * t)) + 0.19 * Math.exp(-52 * t) * (noise() * 2 - 1));
    }, 0.001);
  }
  function hat(at, length, velocity) {
    let previous = 0;
    note(drums, at, length, velocity, 'hat', (t, u) => {
      const hit = noise() - 0.5;
      const value = (hit - previous) * (1 - u) ** 3;
      previous = hit;
      return value;
    }, 0.001);
  }
  function snare(at, velocity) {
    note(drums, at, 0.63, velocity, 'snare', t => (0.56 * sin(178 * t) * Math.exp(-32 * t) +
      (noise() * 2 - 1) * Math.exp(-16 * t)), 0.001);
  }
  function sing(at, midi, length, level) {
    const f = frequency(midi - (spec.persona.startsWith('deep') ? 12 : 0));
    // Additive vowel synth with vibrato and formants. This is not a sampled human voice.
    const vowel = random() > 0.5;
    note(voice, at, length, level, `voice:${f}:${vowel}`, (t, u) => {
      const p = f * t - 0.065 * Math.exp(-36 * t) + 0.035 * sin(5.2 * t);
      const wave = sin(p) * 0.45 + sin(2 * p) * (vowel ? 0.35 : 0.17) + sin(3 * p) * 0.21 +
        sin(4 * p) * (vowel ? 0.08 : 0.2) + sin(p * 7) * 0.045 + sin(p * 1.003) * 0.28;
      return wave * (1 - u * 0.49) * (0.85 + 0.15 * sin(4.8 * t));
    }, 0.075);
  }

  // Root offsets in natural minor; each row carries the complete chord voicing.
  const chords = [[0, 3, 7, 10], [-4, 0, 3, 7], [3, 7, 10, 14], [-2, 2, 5, 10], [5, 8, 12, 15]];
  const progressions = [[0, 1, 2, 3], [1, 2, 0, 3], [0, 4, 1, 3], [1, 3, 0, 0]];
  const section = [0, 0, 1, 1, 2, 1, 1, 3];
  const melody = [[0, 3, 7, 10, 7, 5], [3, 7, 8, 7, 3, 0], [10, 12, 15, 14, 12, 7], [5, 7, 10, 7, 5, 2]];
  const motif = Math.floor(random() * 4);
  for (let bar = 0; bar < 32; bar++) {
    const at = bar * 4;
    const chord = chords[progressions[section[bar >> 2]][bar % 4]];
    const chorus = (bar >= 8 && bar < 16) || (bar >= 22 && bar < 29);
    const breakdown = bar === 7 || bar === 16 || bar === 17 || bar === 30;
    const intensity = (chorus ? 1 : breakdown ? 0.42 : 0.77) * (0.82 + random() * 0.18);
    const root = key + chord[0];
    const last = bar === 31;
    if (!breakdown && !last) {
      const kicks = halfTime ? [0, 1.75, 3.5] : [0, 1, 2, 3];
      for (const p of kicks) kick(at + p, (ambient ? 0.35 : 1) * (p === 0 ? 1.09 : 0.9));
      if (!ambient) for (const p of halfTime ? [2] : [1, 3]) snare(at + p + 0.012, 0.75 * intensity);
      for (let i = 0; i < 16; i++) {
        if (i % 2 && (!chorus || random() > 0.6)) continue;
        hat(at + i / 4 + (halfTime && i % 2 ? 0.05 : 0), i % 4 === 2 ? 0.42 : 0.15,
          (i % 4 === 2 ? 0.38 : 0.19) * intensity);
      }
      if (bar % 4 === 3) for (const p of [3.25, 3.5, 3.75]) snare(at + p, 0.35 + (p - 3) * 0.36);
    } else {
      kick(at, 0.72);
      if (!last) hat(at + 3, 1.0, 0.34);
    }
    const bassPattern = last || breakdown ? [0] : halfTime ? [0, 1.75, 2.5, 3.5] :
      chorus ? [0, 0.5, 1.5, 2, 2.5, 3.25, 3.5] : [0, 0.75, 1.5, 2.5, 3];
    for (const [i, offset] of bassPattern.entries()) {
      const freq = frequency(root + (i === 3 && bar % 2 ? 12 : 0));
      note(bass, at + offset, ((bassPattern[i + 1] ?? 4) - offset) * 0.89, 0.95 * intensity, `bass:${freq}`,
        (t, u) => (sin(freq * t) + 0.26 * sin(freq * 2 * t) + 0.09 * sin(3 * freq * t)) * (1 - 0.52 * u));
    }
    for (const [j, d] of chord.entries()) {
      const f = frequency(key + 24 + d);
      const times = last ? [0] : chorus ? [0, 1.5, 2.75] : bar % 2 ? [0.5, 2.25] : [0, 2.5];
      for (const pos of times) {
        note(piano, at + pos + j * 0.013, last ? 4 : 1.85, (chorus ? 0.36 : 0.55) * (pos === 0 ? 1 : 0.75), `piano:${f}`, t => {
          const e = Math.exp(-3.8 * t);
          return (sin(f * t + e * sin(2 * f * t) * 0.26) + 0.32 * e * sin(3.004 * f * t)) * Math.exp(-2.9 * t);
        });
      }
      note(pad, at, 4.32, (0.29 + 0.12 * sin(bar / 11)) * (ambient ? 1 : intensity), `pad:${f}`, (t, u) => {
        const pump = ambient ? 1 : 0.68 - 0.24 * sin(t / beat + 0.12);
        return (sin(f * t) + sin(0.996 * f * t) + 0.4 * sin(f * t * 2.003)) * pump * sin(u * 0.5);
      }, 0.18);
    }
    if (bar !== 16 && bar !== 3 && !last) {
      const rhythm = chorus ? [0, 0.5, 0.75, 1.5, 2, 2.75, 3.5] : [0, 0.75, 1.5, 2.5, 3.25];
      for (const [i, pos] of rhythm.entries()) {
        const f = frequency(key + 24 + chord[(i * 3 + motif) % 4] + (chorus && i % 2 ? 12 : 0));
        note(guitar, at + pos, 1.14, (random() * 0.5 + 0.7) * (breakdown ? 0.75 : intensity), `guitar:${f}`, t => {
          const e = Math.exp(-6 * t);
          return (sin(f * t) + 0.52 * sin(f * t * 2.001) + 0.37 * sin(f * t * 3.003) * e +
            (noise() - 0.5) * Math.exp(-130 * t)) * e;
        }, 0.002);
      }
    }
    if (bar > 0 && ![4, 7, 16, 17, 21, 29, 31].includes(bar)) {
      const line = melody[(bar + motif) % 4];
      const positions = chorus ? [0, 0.75, 1.25, 2, 3, 3.5] : bar % 3 === 1 ? [0.5, 1.5, 2.25] : [0, 1, 1.5, 2.5];
      for (const [i, pos] of positions.entries()) {
        const length = ((positions[i + 1] ?? (chorus || bar % 2 ? 3.9 : 3.45)) - pos) * 0.98;
        sing(at + pos, key + 24 + line[i], length, (0.65 + random() * 0.5) * (chorus ? 1 : 0.79));
      }
    }
  }
  // Tempo-synchronous delay, high-frequency damping and per-bus headroom.
  const buses = { vocals: voice, drums, bass, guitar, piano, other: pad };
  const targets = [0.16, 0.32, 0.22, 0.13, 0.14, 0.12];
  const delay = Math.round(sampleRate * beat * 0.75);
  return Object.entries(buses).map(([id, pcm], index) => {
    const echo = [0.21, 0, 0, 0.3, 0.12, 0.16][index];
    let peak = 0, last = 0;
    for (let i = 0; i < frames; i++) {
      const x = pcm[i] + (i >= delay ? pcm[i - delay] * echo : 0);
      last += (dark || ambient ? 0.31 : 0.78) * (x - last);
      pcm[i] = last * Math.min(1, (frames - i) / (sampleRate * 1.15));
      peak = Math.max(peak, Math.abs(pcm[i]));
    }
    const gain = targets[index] / peak;
    for (let i = 0; i < frames; i++) pcm[i] *= gain;
    return { id, blob: encodeWave([pcm], sampleRate) };
  });
}
