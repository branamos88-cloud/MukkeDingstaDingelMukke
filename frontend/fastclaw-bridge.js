// Same-origin FastAPI adapter. No secrets, user-supplied upstream URLs or
// inference engine imports are allowed at the browser boundary.
import * as vault from './vault.js';

// Only real stage transitions cross tabs. Never broadcast prompts, URLs or audio.
export const jobEvents = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tunee-jobs') : null;
export function announce(job_id, status) {
  jobEvents?.postMessage({ job_id, status });
}

export async function installBridge() {
  if (!navigator.serviceWorker) return false;
  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { type: 'module', scope: '/', updateViaCache: 'none' });
    const installing = registration.installing;
    if (!registration.active && installing) {
      await new Promise((resolve, reject) => {
        const check = () => {
          if (installing.state === 'activated') resolve();
          if (installing.state === 'redundant') reject(new Error('Installation fehlgeschlagen.'));
        };
        installing.addEventListener('statechange', check); check();
      });
    }
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
    navigator.serviceWorker.controller?.postMessage('retry');
    return true;
  } catch { return false; }
}

export async function request(path, options = {}) {
  if (!/^\/(?:api|media|sw-bridge)\//.test(path) || path.includes('..')) throw new Error('Ungültiger Gateway-Pfad.');
  let response;
  try {
    response = await fetch(path, { ...options, signal: AbortSignal.timeout(300000), redirect: 'error' });
  } catch { throw Object.assign(new Error('Gateway nicht erreichbar oder Zeitlimit überschritten.'), { status: 503 }); }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const detail = Array.isArray(data.detail) ? data.detail.map(d => d.msg).join(' · ') : data.detail;
    const error = new Error(detail || `Gateway-Fehler ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response;
}
export const api = async (path, payload, method = 'POST') => {
  const options = payload === undefined ? {} : payload instanceof FormData ? { method, body: payload } :
    { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
  return (await request(path, options)).json();
};

export function submitJob(id, dispatch, adapter) {
  if (!navigator.serviceWorker?.controller) throw new Error('Für Audio-Jobs muss der Service Worker aktiv sein.');
  return api('/sw-bridge/generate', { id, dispatch, adapter, offline: !navigator.onLine });
}
export async function followJob(id, update, isCurrent) {
  // A bounded long poll can be resumed on a new page. No synthetic progress.
  let query = '';
  while (isCurrent()) {
    const result = await api(`/sw-bridge/stream/${id}${query}`);
    if (!isCurrent()) return null;
    query = '?wait=15';
    update(result);
    if (result.status === 'offline') return null;
    if (result.status === 'failed') throw new Error(result.error || 'Auftrag fehlgeschlagen.');
    if (result.status === 'completed') {
      const staged = await vault.get('pending', id);
      if (!staged) throw new Error('Kein Audiostream im lokalen Tresor.');
      return staged;
    }
  }
}
