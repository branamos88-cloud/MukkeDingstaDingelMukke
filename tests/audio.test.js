import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine, measureAudio } from '../frontend/audio-engine.js';
import { renderScore, sampleRate } from '../frontend/synth.js';
import { compileTrackSpec } from '../frontend/scripter.js';

const audio = (data, duration = 6) => ({ numberOfChannels: 1, duration, getChannelData: () => data });
test('quality gate rejects silence, short files, corruption and digital hard clipping', () => {
  assert.throws(() => measureAudio(audio([0, 0, 0])));
  assert.throws(() => measureAudio(audio([0.1], 5)));
  assert.throws(() => measureAudio(audio([NaN])));
  assert.throws(() => measureAudio(audio(new Array(17).fill(1))));
  const result = measureAudio(audio([0, 0.5, -0.75, 0.125]), 2);
  assert.equal(result.peak, 0.75);
  assert.deepEqual(Array.from(result.peaks[0]), [0.5, 0.125]);
  assert.deepEqual(Array.from(result.peaks[1]), [0, -0.75]);
});

test('mute wins over solo and the clock wraps at the loop markers', () => {
  const audio = new AudioEngine();
  audio.load([{ buffer: { duration: 12 } }, { buffer: { duration: 12 } }]);
  const [a, b] = audio.tracks;
  a.solo = true;
  assert.equal(audio.gainFor(a), a.gain);
  assert.equal(audio.gainFor(b), 0);
  a.muted = true;
  assert.equal(audio.gainFor(a), 0);
  Object.assign(audio, { ctx: { currentTime: 19 }, started: 10, playing: true, loop: true, loopStart: 3, loopEnd: 7 });
  assert.equal(audio.time, 5);
});

test('the local score produces six distinct, audible, synchronized PCM tracks', async () => {
  const spec = compileTrackSpec({ project_id: 'p1', title: 'Instrument', prompt: 'House, 192 BPM' });
  const parts = renderScore(spec);
  assert.deepEqual(parts.map(t => t.id), ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other']);
  const levels = new Set();
  for (const part of parts) {
    const pcm = new Int16Array(await part.blob.arrayBuffer(), 44);
    assert.equal(pcm.length / sampleRate, 32 * 4 * 60 / 192);
    const samples = Float32Array.from(pcm, x => x / 32768);
    levels.add(measureAudio(audio(samples, samples.length / sampleRate)).peak);
  }
  assert.equal(levels.size, 6);
});
