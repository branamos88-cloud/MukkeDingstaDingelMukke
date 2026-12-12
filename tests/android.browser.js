import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { encodeWave } from '../frontend/wav.js';
import { chromium } from 'playwright-core';

const html = await readFile('build/android/assets/studio.html', 'utf8');
const lame = await readFile('build/android/assets/lamejs-1.2.7.js', 'utf8');
const requests = [];
const server = createServer((req, res) => {
  if (req.url !== '/') { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
});
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const url = `http://127.0.0.1:${server.address().port}/`;
const executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch({ ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
const context = await browser.newContext({ viewport: { width: 360, height: 760 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
await page.addInitScript(source => {
  globalThis.__MukkeSaved = [];
  globalThis.__MukkePending = null;
  globalThis.MukkeFiles = {
    lameModule: () => source,
    begin(name, size) { globalThis.__MukkePending = { name, size, chunks: [] }; return true; },
    append(chunk) { if (!globalThis.__MukkePending) return false; globalThis.__MukkePending.chunks.push(chunk); return true; },
    save() {
      const current = globalThis.__MukkePending; if (!current) return false;
      const item = { name: current.name, size: current.size, base64: current.chunks.join('') };
      if (Math.floor(item.base64.length * 3 / 4) - (item.base64.endsWith('==') ? 2 : item.base64.endsWith('=') ? 1 : 0) !== item.size) return false;
      globalThis.__MukkeSaved.push(item); globalThis.__MukkePending = null; return true;
    },
    cancel() { globalThis.__MukkePending = null; },
  };
}, lame);
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
page.on('request', request => { if (new URL(request.url()).origin !== url.slice(0, -1)) errors.push(`external request ${request.url()}`); });
await page.route('**/*', route => {
  const request = route.request();
  if (new URL(request.url()).origin !== new URL(url).origin) {
    errors.push(`network request ${request.url()}`); return route.abort();
  }
  if (request.url() === url && request.method() === 'GET') { requests.push(request.url()); return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }); }
  return route.abort();
});

try {
  await page.goto(url);
  await page.waitForSelector('#btnExport:not([disabled])', { timeout: 60000 });
  assert.equal(await page.locator('.track').count(), 6);
  assert.equal(await page.locator('#engineSelect option').count(), 1);
  assert.equal(await page.locator('[data-open="tools"]').isVisible(), false);
  assert.equal(await page.locator('#btnSyncAll').isVisible(), false);
  assert.equal(await page.locator('#apiBaseUrl').isVisible(), false);
  assert.match(await page.locator('#gatewayStatus').innerText(), /Lokal auf diesem Gerät/);
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker?.controller), false);
  assert.equal(await page.evaluate(() => ['indexedDB', 'crypto', 'AudioContext', 'OfflineAudioContext'].every(k => !!globalThis[k])), true);
  await page.click('.studio-topbar button.icon-button[data-open="settings"]');
  const settings = await page.locator('#settings').innerText();
  assert.match(settings, /offline/i);
  assert.match(settings, /Lizenzen & Quellcode/);
  assert.doesNotMatch(settings, /http:\/\/127\.0\.0\.1|http:\/\/localhost/);
  await page.keyboard.press('Escape');

  const sampleRate = 44100, seconds = 6;
  const pcm = new Float32Array(sampleRate * seconds);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(2 * Math.PI * 440 * i / sampleRate) * 0.28;
  const wav = Buffer.from(await encodeWave([pcm], sampleRate).arrayBuffer());
  assert.ok(wav.length > 10_000);
  await page.locator('#importAudio').setInputFiles({ name: 'Offline-Mix.wav', mimeType: 'audio/wav', buffer: wav });
  await page.waitForFunction(() => document.querySelector('#trackTitle').textContent === 'Offline-Mix');
  assert.equal(await page.locator('.track').count(), 1);

  await page.click('#btnExport');
  async function exported(ext) {
    const before = await page.evaluate(() => globalThis.__MukkeSaved.length);
    await page.click(`[data-file="${ext}"]`);
    await page.waitForFunction(count => globalThis.__MukkeSaved.length === count + 1, before, { timeout: 30000 });
    const result = await page.evaluate(() => ({
      name: globalThis.__MukkeSaved.at(-1).name,
      size: globalThis.__MukkeSaved.at(-1).size,
      base64: globalThis.__MukkeSaved.at(-1).base64,
    }));
    assert.ok(result.name.endsWith(`.${ext}`));
    assert.ok(result.size > (ext === 'json' ? 0 : 10_240));
    return Buffer.from(result.base64, 'base64');
  }
  const mix = await exported('wav');
  assert.equal(mix.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(mix.subarray(8, 12).toString('ascii'), 'WAVE');
  const mp3 = await exported('mp3');
  assert.ok(mp3.length > 10_240);
  assert.ok(mp3.includes(Buffer.from('Lavf')) || mp3[0] === 0xff || mp3.subarray(0, 3).toString('ascii') === 'ID3');
  const zip = await exported('zip');
  assert.equal(zip.subarray(0, 2).toString('ascii'), 'PK');
  const spec = await exported('json');
  const parsed = JSON.parse(spec.toString('utf8'));
  assert.equal(parsed.title, 'Offline-Mix');
  assert.equal(parsed.project_id, 'atze030_saga_01');

  await page.keyboard.press('Escape');
  await page.click('.mobile-nav [data-view="tabClearance"]');
  await page.fill('#clearanceTitle', 'Offline-Mix');
  await page.fill('#clearanceArtist', 'Atze030');
  await page.click('#btnIssueIsrc');
  await page.waitForFunction(() => document.querySelector('#clearanceResult').textContent.includes('SHA-256:'));
  const resultText = await page.locator('#clearanceResult').innerText();
  assert.match(resultText, /ISRC-Entwurf: DE-ATZ-\d{2}-\d{5}/);
  const sha = /SHA-256: ([a-f0-9]{64})/.exec(resultText)?.[1];
  assert.ok(sha);
  const expected = await page.evaluate(async base64 => {
    const raw = atob(base64), input = Uint8Array.from(raw, ch => ch.charCodeAt(0));
    const digest = await crypto.subtle.digest('SHA-256', input);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }, mix.toString('base64'));
  assert.equal(sha, expected, 'the PDF fingerprint must match the exact exported master');
  const beforePdf = await page.evaluate(() => globalThis.__MukkeSaved.length);
  await page.locator('#clearanceResult button').click();
  await page.waitForFunction(count => globalThis.__MukkeSaved.length > count, beforePdf);
  const pdf = await page.evaluate(() => ({ name: globalThis.__MukkeSaved.at(-1).name, base64: globalThis.__MukkeSaved.at(-1).base64 }));
  assert.ok(pdf.name.endsWith('.pdf'));
  const pdfBytes = Buffer.from(pdf.base64, 'base64'), pdfText = pdfBytes.toString('ascii');
  assert.ok(pdfText.startsWith('%PDF-1.4'));
  assert.match(pdfText, /ISRC DRAFT: DE-ATZ-\d{2}-\d{5}/);
  assert.match(pdfText, new RegExp(sha));
  const xref = Number(/startxref\n(\d+)\n/.exec(pdfText)?.[1]);
  assert.equal(pdfText.slice(xref, xref + 5), 'xref\n');

  const stored = await page.evaluate(async () => {
    const db = await new Promise((ok, no) => { const r = indexedDB.open('tunee_clone_vault', 1); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    const tx = db.transaction(['projects', 'tracks'], 'readonly');
    const projects = await new Promise((ok, no) => { const r = tx.objectStore('projects').getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    const tracks = await new Promise((ok, no) => { const r = tx.objectStore('tracks').getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    return { projects: projects.length, tracks: tracks.length, active: projects.find(p => p.id === 'atze030_saga_01')?.active };
  });
  assert.equal(stored.tracks, 2);
  assert.ok(stored.active);

  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector('#btnExport:not([disabled])', { timeout: 45000 });
  assert.equal(await page.locator('#trackTitle').innerText(), 'Offline-Mix');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
  assert.equal(await page.evaluate(() => ({
    internet: performance.getEntriesByType('resource').some(r => /^https?:/.test(r.name) && !r.name.startsWith(location.origin)),
    serviceWorker: !!navigator.serviceWorker?.controller,
  })).then(result => result.internet || result.serviceWorker), false);
  assert.equal(errors.length, 0, errors.join('\n'));
  assert.equal(requests.length, 2, 'only the bundled HTML (initial launch and offline reload) may be requested');
  console.log('Android-Paket im Chromium-WebView-Modus: Synth, 1 Spureinspielung, PCM/WAV, MP3, ZIP, JSON, PDF/ISRC, IndexedDB, 360×760, Offline-Reload und keine Drittserverzugriffe erfolgreich. Kein physischer Gerätetest.');
} finally {
  await context.close();
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
