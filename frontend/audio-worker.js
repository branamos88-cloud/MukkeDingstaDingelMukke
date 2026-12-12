import { encodeWave, int16 } from './wav.js';

async function encode(type, data, lameModuleUrl) {
  if (type === 'SCORE') {
    const { renderScore } = await import('./synth.js');
    return renderScore(data);
  }
  if (type === 'ZIP') {
    const { zipSync } = await import('./vendor/fflate.js');
    const files = {};
    for (const part of data) {
      const blob = encodeWave(part.channels, part.rate);
      files[`${part.id}.wav`] = new Uint8Array(await blob.arrayBuffer());
    }
    return new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' });
  }
  if (type === 'WAV') return encodeWave(data.channels, data.rate);
  if (type !== 'MP3') throw new Error('Unbekanntes Dateiformat.');
  const { Mp3Encoder } = await import(lameModuleUrl || './vendor/lamejs.js');
  const tracks = data.channels.map(int16);
  const encoder = new Mp3Encoder(tracks.length, data.rate, 320);
  const bytes = [];
  for (let i = 0; i < tracks[0].length; i += 1152) {
    const chunk = encoder.encodeBuffer(...tracks.map(ch => ch.subarray(i, i + 1152)));
    if (chunk.length) bytes.push(chunk);
  }
  bytes.push(encoder.flush());
  return new Blob(bytes, { type: 'audio/mpeg' });
}

self.onmessage = async ({ data: { type, data, lameModuleUrl } }) => {
  try { self.postMessage({ result: await encode(type, data, lameModuleUrl) }); }
  catch (error) { self.postMessage({ error: error.message }); }
};
