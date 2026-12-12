export function int16(samples) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  return pcm;
}

export function encodeWave(channels, sampleRate) {
  const frames = channels[0].length;
  const n = channels.length;
  const bytes = 2 * n * frames;
  const view = new DataView(new ArrayBuffer(44 + bytes));
  function chars(offset, str) {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  }
  chars(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); chars(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, n, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * n * 2, true);
  view.setUint16(32, 2 * n, true); view.setUint16(34, 16, true);
  chars(36, 'data'); view.setUint32(40, bytes, true);
  for (let c = 0; c < n; c++) {
    const pcm = int16(channels[c]);
    for (let i = 0; i < frames; i++) view.setInt16(44 + (i * n + c) * 2, pcm[i], true);
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}
