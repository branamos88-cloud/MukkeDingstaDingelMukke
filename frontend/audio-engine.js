export const palette = {
  vocals: ['Vocals', '#ff625f', 'mic'], drums: ['Drums', '#ffac41', 'drum'],
  bass: ['Bass', '#b183fa', 'audio-waveform'], guitar: ['Gitarre', '#599fff', 'guitar'],
  piano: ['Piano', '#45d49d', 'piano'], other: ['Synths', '#4cc9ec', 'audio-lines'],
  no_vocals: ['Instrumental', '#4cc9ec', 'music-2'], master: ['Master', '#ff6947', 'audio-lines'],
};

export function audioTask(type, data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(globalThis.MukkeApp?.audioWorker || '/audio-worker.js', { type: 'module' });
    worker.onmessage = event => {
      worker.terminate();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.result);
    };
    worker.onerror = () => { worker.terminate(); reject(new Error('Audio-Worker konnte nicht gestartet werden.')); };
    worker.postMessage({ type, data, lameModuleUrl: globalThis.MukkeApp?.lameModuleUrl });
  });
}

// Positive and negative peaks across all channels. A single full-scale impulse
// is not hard clipping; a sustained run of samples at the rail is.
export function measureAudio(buffer, bins = 12288) {
  if (!Number.isFinite(buffer.duration) || buffer.duration <= 5) throw new Error('Die Aufnahme muss länger als 5 Sekunden sein.');
  const peaks = [new Float32Array(bins), new Float32Array(bins)];
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const pcm = buffer.getChannelData(c);
    let clipped = 0;
    for (let i = 0; i < pcm.length; i++) {
      const sample = pcm[i], amplitude = Math.abs(sample);
      if (!Number.isFinite(sample)) throw new Error('Ungültige Audiodaten.');
      clipped = amplitude >= 0.9999 ? clipped + 1 : 0;
      if (clipped >= 8) throw new Error('Digitales Hard-Clipping erkannt. Pegel reduzieren.');
      peak = Math.max(peak, amplitude);
      const j = Math.floor(i * bins / pcm.length);
      if (sample >= 0) peaks[0][j] = Math.max(peaks[0][j], sample);
      else peaks[1][j] = Math.min(peaks[1][j], sample);
    }
  }
  if (peak < 0.0001) throw new Error('Keine hörbaren Audiodaten.');
  return { peaks, peak };
}

export async function decodeParts(parts) {
  const decoded = [];
  for (const part of parts) {
    if (part.blob.size <= 10240) throw new Error('Audio muss größer als 10 KB sein.');
    const data = await part.blob.arrayBuffer();
    // Android grants temporary access to a selected document. Store owned bytes
    // instead of depending on that grant still existing on the next launch.
    const blob = globalThis.MukkeApp && part.blob instanceof File ? new Blob([data], { type: part.blob.type }) : part.blob;
    const header = new DataView(data);
    const rate = header.getUint32(0) === 0x52494646 ? header.getUint32(24, true) : 44100;
    const decoder = new OfflineAudioContext(1, 1, rate >= 8000 && rate <= 96000 ? rate : 44100);
    let buffer;
    try { buffer = await decoder.decodeAudioData(data); }
    catch { throw new Error('Diese Audiodatei ist beschädigt oder nicht lesbar.'); }
    const analysis = part.peaks ? {} : measureAudio(buffer);
    const [label, color, icon] = palette[part.id] || palette.master;
    decoded.push({ label, color, icon, ...part, blob, ...analysis, buffer });
  }
  const duration = Math.max(...decoded.map(p => p.buffer.duration));
  if (decoded.some(p => duration - p.buffer.duration > 0.1)) {
    throw new Error('Gleichzeitig geladene Spuren benötigen dieselbe Länge.');
  }
  return decoded;
}

export function channels(buffer) {
  return { rate: buffer.sampleRate, channels: Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)) };
}

// WaveSurfer is only the display. Starting six HTMLMediaElements independently
// drifts on mobile; every bus here is scheduled against one AudioContext time.
export class AudioEngine {
  tracks = [];
  duration = 0;
  position = 0;
  volume = 0.8;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  playing = false;
  rate = 1;
  pitch = 0;
  sources = [];

  load(parts, settings = {}) {
    this.pause();
    this.position = 0;
    this.loop = false;
    this.loopStart = 0;
    this.duration = this.loopEnd = parts.length ? Math.max(...parts.map(p => p.buffer.duration)) : 0;
    this.tracks = parts.map((part, i) => ({ gain: 0.86, muted: false, solo: false, ...part, ...settings[i] }));
  }

  gainFor(track) {
    const audible = !track.muted && (!this.tracks.some(t => t.solo) || track.solo);
    return audible ? track.gain : 0;
  }

  updateGains() {
    for (const { gain, track } of this.sources) {
      gain.gain.setTargetAtTime(this.gainFor(track) * this.volume, this.ctx.currentTime, 0.008);
    }
  }

  get time() {
    if (!this.playing) return this.position;
    const elapsed = (this.ctx.currentTime - this.started) * this.rate * 2 ** (this.pitch / 12);
    const t = Math.max(0, elapsed) + this.position;
    if (this.loop && t >= this.loopEnd) return this.loopStart + ((t - this.loopStart) % (this.loopEnd - this.loopStart));
    return Math.min(this.duration, t);
  }

  async play() {
    if (!this.tracks.length || this.playing) return;
    this.ctx ||= new AudioContext();
    await this.ctx.resume();
    if (this.playing || !this.tracks.length) return;
    if (this.position >= this.duration || (this.loop && this.position >= this.loopEnd)) this.position = this.loop ? this.loopStart : 0;
    this.started = this.ctx.currentTime + 0.03;
    for (const track of this.tracks) {
      const source = this.ctx.createBufferSource();
      source.buffer = track.buffer;
      source.detune.value = this.pitch * 100;
      source.playbackRate.value = this.rate;
      source.loop = this.loop;
      source.loopStart = this.loopStart;
      source.loopEnd = this.loopEnd;
      const gain = this.ctx.createGain();
      gain.gain.value = this.gainFor(track) * this.volume;
      source.connect(gain).connect(this.ctx.destination);
      source.start(this.started, this.position);
      this.sources.push({ source, track, gain });
    }
    this.playing = true;
  }

  pause() {
    this.position = this.time;
    this.playing = false;
    for (const { source, gain } of this.sources) {
      source.stop(); source.disconnect(); gain.disconnect();
    }
    this.sources = [];
  }

  seek(seconds) {
    const resume = this.playing;
    this.pause();
    this.position = Math.min(this.duration, Math.max(0, seconds));
    if (resume) return this.play();
  }

  async mix() {
    if (!this.tracks.some(t => this.gainFor(t))) throw new Error('Keine hörbare Spur ausgewählt.');
    const target = new OfflineAudioContext(2, Math.ceil(44100 * this.duration), 44100);
    for (const track of this.tracks) {
      const source = target.createBufferSource();
      source.buffer = track.buffer;
      const gain = target.createGain();
      gain.gain.value = this.gainFor(track);
      source.connect(gain).connect(target.destination);
      source.start(0);
    }
    const buffer = await target.startRendering();
    // Prevent conversion to PCM16 from clipping a hot sum. Monitor volume is not a mix fader.
    const pcm = channels(buffer);
    let peak = 1;
    for (const ch of pcm.channels) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
    if (peak > 1) for (const ch of pcm.channels) for (let i = 0; i < ch.length; i++) ch[i] *= 0.985 / peak;
    return pcm;
  }
}
