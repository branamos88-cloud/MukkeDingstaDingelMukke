import WaveSurfer from './vendor/wavesurfer.js';
import { AudioEngine } from './audio-engine.js';
import { timedLyrics } from './scripter.js';
import { $, button, clock, el, icon, notify, onForm, report } from './ui.js';

export const mixer = new AudioEngine();
let waves = [];
let captions = [];
let zoom = 1;
let frame;
let persist, updateTime;
let previousVolume = mixer.volume;
const timeline = $('timeline');
const viewport = $('waveScroll');
const playButton = $('btnMixerPlayPause');

function styleSlider(slider) { slider.style.setProperty('--level', `${Number(slider.value) * 100 / Number(slider.max)}%`); }
function applyGains() {
  mixer.updateGains();
  mixer.tracks.forEach((track, i) => {
    const state = waves[i];
    state.mute.setAttribute('aria-pressed', track.muted);
    state.solo.setAttribute('aria-pressed', track.solo);
    state.row.classList.toggle('silent', mixer.gainFor(track) === 0);
    state.gain.value = track.gain;
    state.value.textContent = track.gain ? `${(20 * Math.log10(track.gain)).toFixed(1)} dB` : '−∞ dB';
    state.gain.setAttribute('aria-valuetext', state.value.textContent);
    styleSlider(state.gain);
  });
}
function changed() {
  applyGains();
  persist(mixer.tracks.map(({ gain, muted, solo }) => ({ gain, muted, solo })));
}
function makeRow(track) {
  const controls = el('div', 'track');
  const row = el('div', 'wave-row');
  const slot = el('div', 'wave-slot');
  controls.style.setProperty('--tone', track.color);
  row.style.setProperty('--tone', track.color);
  const heading = el('div', 'inline');
  const badge = el('span', 'track-kind');
  badge.append(icon(track.icon));
  const label = el('span', 'clip-name', track.label);
  label.title = track.label;
  const mute = button(null, 'M', () => { track.muted = !track.muted; changed(); }, 'ms', `${track.label} stummschalten`);
  const solo = button(null, 'S', () => { track.solo = !track.solo; changed(); }, 'ms solo', `${track.label} solo`);
  heading.append(badge, label, mute, solo);
  const level = el('div', 'level inline');
  const gain = el('input');
  Object.assign(gain, { type: 'range', min: 0, max: 1, step: 0.01 });
  gain.setAttribute('aria-label', `Pegel ${track.label}`);
  const value = el('output');
  gain.oninput = () => { track.gain = Number(gain.value); applyGains(); };
  gain.onchange = changed;
  level.append(gain, value);
  controls.append(heading, level);
  $('stemsContainer').append(controls);
  row.append(slot);
  $('waveforms').append(row);
  const ws = WaveSurfer.create({
    url: URL.createObjectURL(track.blob), container: slot, height: 'auto', interact: false, cursorWidth: 0, hideScrollbar: true,
    peaks: track.peaks, duration: track.buffer.duration, waveColor: track.color, progressColor: track.color,
    barHeight: 1 / track.peak,
  });
  ws.getMediaElement().preload = 'none';
  ws.on('error', error => { if (error) report(error); });
  return { ws, row, mute, solo, gain, value };
}

function ruler() {
  const width = viewport.clientWidth;
  const divisions = (width < 246 ? 2 : width < 480 ? 4 : 8) * zoom;
  timeline.style.setProperty('--divisions', divisions);
  const ticks = [];
  for (let i = 0; i <= divisions; i++) {
    const tick = el('span', '', clock(mixer.duration * i / divisions, mixer.duration / divisions < 1));
    tick.style.left = `${100 * i / divisions}%`;
    ticks.push(tick);
  }
  $('ruler').replaceChildren(...ticks);
  timeline.setAttribute('aria-valuemax', mixer.duration);
  $('zoomIn').disabled = zoom >= 4;
  $('zoomOut').disabled = zoom <= 1;
}
function setZoom(value) {
  zoom = value;
  viewport.classList.toggle('zoomed', zoom > 1);
  timeline.style.width = `${100 * zoom}%`;
  if (mixer.duration) viewport.scrollLeft = timeline.clientWidth * mixer.time / mixer.duration - viewport.clientWidth / 2;
  ruler();
}

export function loadMixer(parts, settings) {
  mixer.load(parts, settings);
  waves.forEach(w => w.ws.destroy());
  $('waveforms').replaceChildren(); $('stemsContainer').replaceChildren();
  $('playhead').hidden = !parts.length;
  $('mixEmpty').hidden = !!parts.length;
  $('mixMessage').textContent = 'Audio importieren oder im Chat einen Track erstellen.';
  $('mixEmpty').querySelector('button').hidden = false;
  $('btnExport').disabled = playButton.disabled = !parts.length;
  $('stemCount').textContent = `${parts.length} ${parts.length === 1 ? 'Spur' : 'Spuren'}`;
  $('tabMixer').style.setProperty('--n', parts.length || 1);
  $('mixerLength').textContent = clock(mixer.duration);
  setZoom(1);
  waves = mixer.tracks.map(makeRow);
  applyGains();
  updateLoop();
  refresh();
}

function captionAt(seconds) {
  let left = 0, right = captions.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (captions[mid].time <= seconds) left = mid + 1; else right = mid;
  }
  const text = left ? captions[left - 1].text : '';
  if ($('timedLine').textContent !== text) $('timedLine').textContent = text;
}
export function setCaptions(lyrics) {
  captions = timedLyrics(lyrics);
  $('timedLine').hidden = !captions.length;
  captionAt(mixer.time);
}
function draw() {
  const t = mixer.time;
  updateTime?.(t);
  if (captions.length) captionAt(t);
  $('mixerClock').textContent = clock(t, true);
  timeline.setAttribute('aria-valuenow', t.toFixed(2));
  const progress = mixer.duration ? t / mixer.duration : 0;
  $('playhead').style.left = `${100 * progress}%`;
  if (!mixer.playing) return;
  if (zoom > 1) {
    const x = timeline.clientWidth * progress;
    if (x > viewport.scrollLeft + viewport.clientWidth || x < viewport.scrollLeft) viewport.scrollLeft = x;
  }
  if (t >= mixer.duration) { stop(); return; }
  frame = requestAnimationFrame(draw);
}
function refresh() {
  cancelAnimationFrame(frame);
  playButton.replaceChildren(icon(mixer.playing ? 'pause' : 'play'));
  const title = mixer.playing ? 'Pause' : 'Abspielen';
  playButton.title = `${title} (Leertaste)`;
  playButton.setAttribute('aria-label', title);
  draw();
}
export async function playFrom(seconds) {
  if (!mixer.duration) return;
  if (mixer.loop && (seconds < mixer.loopStart || seconds >= mixer.loopEnd)) {
    mixer.loop = false; updateLoop();
  }
  await mixer.seek(seconds);
  if (!mixer.playing) await mixer.play();
  refresh();
}
export function stop() {
  mixer.pause(); mixer.seek(0); viewport.scrollLeft = 0; refresh();
}
async function playPause() {
  if (mixer.playing) mixer.pause();
  else { $('storyboardVideo').pause(); await mixer.play(); }
  refresh();
}
async function seekTo(target) {
  await mixer.seek(target);
  refresh();
}
function updateLoop() {
  $('loopArea').hidden = !mixer.loop;
  $('btnLoop').setAttribute('aria-pressed', mixer.loop);
  if (mixer.duration) {
    $('loopArea').style.left = `${mixer.loopStart / mixer.duration * 100}%`;
    $('loopArea').style.width = `${(mixer.loopEnd - mixer.loopStart) / mixer.duration * 100}%`;
  }
}
function setVolume(v) {
  mixer.volume = v;
  mixer.updateGains();
  $('mainVolume').value = v * 100;
  styleSlider($('mainVolume'));
  $('volumeMute').replaceChildren(icon(v ? (v > 0.5 ? 'volume-2' : 'volume-1') : 'volume-x'));
}

export function initMixer(onPersist, onTime) {
  persist = onPersist; updateTime = onTime;
  new ResizeObserver(ruler).observe(viewport);
  $('zoomIn').onclick = () => setZoom(zoom * 2);
  $('zoomOut').onclick = () => setZoom(zoom / 2);
  playButton.onclick = () => playPause().catch(report);
  $('btnRewind').onclick = () => { viewport.scrollLeft = 0; seekTo(mixer.loop ? mixer.loopStart : 0); };
  $('btnMixerStop').onclick = stop;
  $('btnLoop').onclick = () => {
    if (!mixer.duration) return notify('Zuerst eine Aufnahme laden.');
    const time = mixer.time;
    mixer.loop = !mixer.loop;
    updateLoop();
    seekTo(time);
  };
  $('mainVolume').oninput = e => setVolume(Number(e.target.value) / 100);
  $('volumeMute').onclick = () => {
    if (mixer.volume) { previousVolume = mixer.volume; setVolume(0); }
    else setVolume(previousVolume);
  };
  setVolume(mixer.volume);
  // One pointer gesture moves all tracks, never independent media element seeks.
  let dragging = false, resume = false;
  function scrub(event) {
    const box = timeline.getBoundingClientRect();
    mixer.seek((event.clientX - box.left) / box.width * mixer.duration);
    refresh();
  }
  timeline.onpointerdown = e => {
    if (!mixer.duration) return;
    dragging = true; resume = mixer.playing;
    mixer.pause(); timeline.setPointerCapture(e.pointerId); scrub(e);
  };
  timeline.onpointermove = e => { if (dragging) scrub(e); };
  timeline.onlostpointercapture = () => {
    dragging = false;
    if (resume) playPause().catch(report);
  };
  timeline.onkeydown = e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); seekTo(mixer.time + (e.key === 'ArrowLeft' ? -1 : 1));
    }
  };
  document.addEventListener('keydown', e => {
    if (e.code === 'Space' && !e.repeat && !e.target.closest('button,input,textarea,select,dialog,video,a') && mixer.duration) {
      e.preventDefault(); playPause().catch(report);
    }
  });
  $('playSettings').addEventListener('beforeopen', () => {
    $('rate').value = mixer.rate; $('pitch').value = mixer.pitch;
    $('loopEnabled').checked = mixer.loop;
    $('loopStart').value = +mixer.loopStart.toFixed(3);
    $('loopEnd').value = +mixer.loopEnd.toFixed(3);
  });
  onForm('playForm', async () => {
    const start = Number($('loopStart').value), end = Number($('loopEnd').value);
    if (start >= end || end > mixer.duration + 0.001) throw new Error('Loop-Grenzen müssen innerhalb des Tracks liegen.');
    const resume = mixer.playing;
    mixer.pause();
    mixer.rate = Number($('rate').value); mixer.pitch = Number($('pitch').value);
    mixer.loopStart = start; mixer.loopEnd = Math.min(end, mixer.duration);
    mixer.loop = $('loopEnabled').checked;
    if (mixer.loop) mixer.seek(start);
    updateLoop();
    if (resume) await mixer.play();
    refresh(); $('playSettings').close();
  });
}
