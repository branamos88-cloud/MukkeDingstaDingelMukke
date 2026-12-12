import { all, get, put, remove, stageAudio } from './vault.js';
import { announce } from './fastclaw-bridge.js';

const SHELL = 'tunee-shell-v5';
const MEDIA = 'tunee-media-v1';
const submissions = new Map();
const assets = [
  '/', '/manifest.webmanifest', '/studio.css', '/dual-pane-app.js', '/mixer.js', '/ui.js', '/vault.js',
  '/scripter.js', '/synth.js', '/wav.js', '/audio-engine.js', '/audio-tools.js', '/audio-worker.js', '/visuals.js',
  '/fastclaw-bridge.js', '/webgpu-worker.js', '/assets/mark.svg', '/assets/drive.webp', '/assets/resonance.webp',
  '/assets/icon-192.png', '/assets/icon-512.png', '/vendor/icons.svg', '/vendor/inter.woff2',
  '/vendor/wavesurfer.js', '/vendor/fflate.js', '/vendor/lamejs.js', '/vendor/three.js',
  '/vendor/loaders/GLTFLoader.js', '/vendor/controls/OrbitControls.js', '/vendor/utils/BufferGeometryUtils.js',
];
const request = (path, init) => fetch(path, { ...init, signal: AbortSignal.timeout(300000), redirect: 'error' });
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(SHELL);
  await cache.addAll(assets.map(path => new Request(path, { signal: AbortSignal.timeout(300000) })));
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('tunee-shell-') && key !== SHELL) await caches.delete(key);
  await self.clients.claim();
})()));

async function defer(job) {
  await self.registration.sync?.register('tunee-render').catch(() => {});
  const wait = { status: 'offline', job_id: job.id };
  announce(job.id, 'offline');
  return json(wait, 202);
}

function announceServer(result) {
  if (result.status === 'queued') announce(result.job_id, 'queued');
  if (result.status === 'running') announce(result.job_id, 'synthesizing_audio');
  // Only the tab that decodes and publishes the validated audio can emit completed.
}

async function enqueue(job, offline = false) {
  // The sync event and the active tab can wake up simultaneously.
  if (!submissions.has(job.id)) {
    submissions.set(job.id, submit(job, offline).finally(() => submissions.delete(job.id)));
  }
  return (await submissions.get(job.id)).clone();
}

async function submit(job, offline) {
  // The same idempotency key survives an offline retry, a lost HTTP reply and
  // even an SW eviction between the server committing and this tab seeing it.
  await put('queue', job);
  if (offline || !navigator.onLine) return defer(job);
  let response;
  try {
    response = await request('/api/studio/render-audio', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': job.id,
        'X-Studio-Adapter': job.adapter || 'adapter_local_onnx_or_server' },
      body: JSON.stringify(job.dispatch),
    });
  } catch { return defer(job); }
  if (!response.ok) {
    if ([502, 503, 504].includes(response.status)) return defer(job);
    await remove('queue', job.id);
    return response;
  }
  const result = await response.json();
  await put('queue', { ...job, accepted: true });
  announceServer(result);
  return json(result, 202);
}

async function stream(id, wait) {
  const existing = await get('pending', id);
  if (existing) return json(existing.result);
  const job = await get('queue', id);
  if (!job) return json({ detail: 'Kein lokaler Auftrag für diese ID.' }, 404);
  if (!navigator.onLine) return json({ status: 'offline', job_id: job.id }, 202);
  if (!job.accepted) {
    const response = await enqueue(job);
    if (!response.ok || (await response.clone().json()).status === 'offline') return response;
  }
  const response = await request(`/api/studio/jobs/${id}?wait=${wait}`);
  if (!response.ok) return response;
  const result = await response.json();
  if (result.status === 'completed') {
    if (result.job_id !== id || result.project_id !== job.dispatch.project_id ||
        result.audio_url !== `/media/projects/${result.project_id}/master_${id}.wav`) {
      return json({ detail: 'Die Audio-Antwort gehört nicht zu diesem Projekt.' }, 422);
    }
    const media = await request(result.audio_url);
    if (!media.ok || !media.body) return json({ detail: 'Audiostream nicht abrufbar.' }, media.status === 404 ? 410 : 502);
    announce(id, 'streaming_chunks');
    const blob = await media.blob();
    const { title, bpm, style_prompt_en, structured_lyrics, project_id } = job.dispatch;
    await stageAudio({ id, blob, result, title, bpm, project_id, style_prompt: style_prompt_en,
      lyrics: structured_lyrics, timestamp: Date.now() });
  }
  if (result.status === 'failed') await remove('queue', id);
  announceServer(result);
  return json(result);
}

async function retry() {
  for (const job of await all('queue')) {
    if (!job.accepted) {
      const response = await enqueue(job);
      if (response.ok && (await response.json()).status === 'offline') throw new Error('Offline');
    }
  }
}
self.addEventListener('sync', e => { if (e.tag === 'tunee-render') e.waitUntil(retry()); });
self.addEventListener('message', e => { if (e.data === 'retry' && navigator.onLine) e.waitUntil(retry()); });

async function serve(req, path) {
  if (path === '/sw-bridge/generate' && req.method === 'POST') {
    const { id, dispatch, adapter, offline } = await req.json();
    if (!/^[a-f0-9]{32}$/.test(id) || !/^[a-zA-Z0-9_-]{2,64}$/.test(dispatch?.project_id ?? '')) return json({ detail: 'Ungültiger Auftrag.' }, 400);
    return enqueue({ id, dispatch, adapter }, offline);
  }
  const match = path.match(/^\/sw-bridge\/stream\/([a-f0-9]{32})$/);
  if (match) return stream(match[1], new URL(req.url).searchParams.has('wait') ? 15 : 0);
  if (req.method !== 'GET' || req.headers.has('Range')) return request(req);
  const media = path.startsWith('/media/');
  const cache = await caches.open(media ? MEDIA : SHELL);
  const cached = await cache.match(req);
  if (cached && (!navigator.onLine || media || path.startsWith('/vendor/') || path.startsWith('/assets/'))) return cached;
  try {
    const response = await request(req);
    if (response.status === 200 && (assets.includes(path) || media || path.startsWith('/vendor/'))) {
      await cache.put(req, response.clone()).catch(() => {});
    }
    return response;
  } catch (error) {
    if (cached) return cached;
    if (req.mode === 'navigate') return cache.match('/');
    throw error;
  }
}
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(serve(event.request, url.pathname).catch(error => {
    if (error.name === 'QuotaExceededError') return json({ detail: 'Speicher im lokalen Tresor erschöpft.' }, 507);
    return json({ detail: 'Gateway nicht erreichbar.' }, 503);
  }));
});
