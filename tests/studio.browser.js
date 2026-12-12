// Run against a running gateway. A fresh, disposable Chromium context is used.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { readFile, stat } from 'node:fs/promises';

const origin = process.env.STUDIO_URL || 'http://localhost:7860';
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
const page = await context.newPage();
const failures = [];
page.on('pageerror', error => failures.push(error.message));
page.on('request', request => {
  const url = new URL(request.url());
  if (/^https?:$/.test(url.protocol) && url.origin !== new URL(origin).origin) failures.push(url.origin);
});
const text = selector => page.locator(selector).innerText();
const ready = () => page.waitForSelector('#btnExport:not([disabled])');
const tab = name => page.click(`.tabs [data-view="${name}"]`);

try {
  await page.goto(origin);
  await ready();
  await page.waitForFunction(() => navigator.serviceWorker?.controller);
  assert.equal(await page.locator('.track').count(), 6);
  assert.equal(await text('#mixerLength'), '01:04');
  await page.click('#btnMixerPlayPause');
  await page.waitForFunction(() => document.querySelector('#mixerClock').textContent !== '00:00.0');
  await page.click('#btnMixerStop');
  await page.click('[data-open="playSettings"]');
  await page.selectOption('#rate', '1.5');
  await page.fill('#pitch', '-3');
  await page.fill('#loopStart', '1');
  await page.fill('#loopEnd', '2');
  await page.check('#loopEnabled');
  await page.click('#playForm .primary');
  assert.ok(await page.isVisible('#loopArea'));
  await page.click('#btnMixerPlayPause');
  const transport = await page.evaluate(async () => {
    const { mixer } = await import('/mixer.js');
    return mixer.sources.map(({ source }) => [source.playbackRate.value, source.detune.value, source.loopStart, source.loopEnd]);
  });
  assert.deepEqual(transport, Array(6).fill([1.5, -300, 1, 2]));
  await page.click('#btnMixerStop');
  await page.click('#btnLoop');
  await page.locator('.ms:not(.solo)').first().click();
  assert.equal(await page.locator('.wave-row.silent').count(), 1);
  await page.locator('.ms:not(.solo)').first().click();
  await page.locator('.ms.solo').first().click();
  assert.equal(await page.locator('.wave-row.silent').count(), 5);
  await page.locator('.ms.solo').first().click();
  await tab('lyrics');
  await page.fill('#lyricText', '[00:00.00]Nacht\n[00:12.25]Stadt');
  await page.click('#structure');
  assert.equal(await text('#timedLine'), 'Nacht');
  await page.click('#timeline');
  assert.equal(await text('#timedLine'), 'Stadt');
  await tab('chat');
  await page.fill('#chatPromptInput', 'Drill „Abendlicht“ mit 150 BPM');
  await page.click('#btnSendTurn');
  await page.waitForSelector('.chat-msg.assistant');
  assert.equal(await text('#trackTitle'), 'Abendlicht');
  assert.match(await text('#songDetails'), /150 BPM/);
  await page.click('#btnExport');
  for (const type of ['json', 'wav', 'mp3', 'zip']) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click(`[data-file="${type}"]`)]);
    const path = await download.path();
    assert.ok(download.suggestedFilename().endsWith(`.${type}`));
    if (type === 'json') assert.equal(JSON.parse(await readFile(path, 'utf8')).bpm, 150);
    else assert.ok((await stat(path)).size > 10240);
    await download.delete();
  }
  await page.keyboard.press('Escape');
  await context.setOffline(true);
  await page.setViewportSize({ width: 360, height: 760 });
  await page.reload();
  await ready();
  assert.match(await text('#chatStream'), /Abendlicht/);
  await page.click('.mobile-nav [data-view="tabMixer"]');
  await page.locator('.wave-slot canvas').first().waitFor({ state: 'attached' });
  assert.equal(await text('#trackTitle'), 'Abendlicht');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
  await page.click('#btnMixerPlayPause');
  await page.waitForFunction(() => document.querySelector('#mixerClock').textContent !== '00:00.0');
  assert.deepEqual(failures, []);
  console.log('Studio: Playback, Loop, Rate/Pitch, Mute/Solo, LRC, Chat, 4 Exporte und mobiler Offline-Neustart erfolgreich.');
} finally { await browser.close(); }
