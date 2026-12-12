// Android's WebView has no network permission. Create one document rather than
// enabling file:// access, spinning up a loopback server or requiring a first sync.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const assets = 'build/android/assets';
const text = path => readFile(path, 'utf8');
const frontend = path => text(`frontend/${path}`);
async function bundle(entry, define = {}) {
  const { outputFiles } = await build({
    entryPoints: [entry], bundle: true, write: false, target: 'chrome100',
    format: 'iife', minify: true, legalComments: 'inline', define,
  });
  return outputFiles[0].text;
}
const worker = await bundle('frontend/audio-worker.js');
const lame = await frontend('vendor/lamejs.js');
const script = await bundle('android/mobile.js', { __STUDIO_AUDIO_WORKER__: JSON.stringify(worker) });
const digest = createHash('sha256').update(script).digest('base64');
const policy = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'", `script-src 'sha256-${digest}' blob:`,
  "style-src 'unsafe-inline'", 'font-src data:', 'worker-src blob:', 'media-src blob:',
  'img-src data: blob:', 'connect-src blob: data:',
].join('; ');

// Namespace the inlined sprite: names such as 'settings' are also dialog IDs.
const icons = (await frontend('vendor/icons.svg'))
  .replace('<svg ', '<svg style="position:absolute;width:0;height:0" aria-hidden="true" ')
  .replaceAll('<symbol id="', '<symbol id="mukke-icon-');
const iconData = `data:image/svg+xml;base64,${Buffer.from(await frontend('assets/mark.svg')).toString('base64')}`;
const css = (await frontend('studio.css')).replace("content:'Tunee'", "content:'Mukke Studio'").replaceAll("url('/assets/mark.svg')", `url('${iconData}')`);
let html = (await frontend('index.html'))
  .replace('<title>Tunee // Workbench</title>', `<title>Mukke Studio</title>\n  <meta http-equiv="Content-Security-Policy" content="${policy}">`)
  .replace(/^  <(?:link |script ).*\n/gm, '')
  .replace('</head>', () => `<style>${css}</style>\n</head>`)
  .replace('<body>', () => `<body>${icons}`);
for (const [asset, mime] of [
  ['vendor/inter.woff2', 'font/woff2'], ['assets/mark.svg', 'image/svg+xml'],
  ['assets/resonance.webp', 'image/webp'], ['assets/drive.webp', 'image/webp'],
]) {
  const bytes = await readFile(`frontend/${asset}`);
  html = html.replaceAll(`/${asset}`, `data:${mime};base64,${bytes.toString('base64')}`);
}

const { dependencies } = JSON.parse(await text('package.json'));
let notices = await text('android/NOTICE.txt');
for (const [name, version] of Object.entries(dependencies)) {
  if (name === '@huggingface/transformers') continue; // no embedding runtime in the APK
  notices += `\n${name} ${version}\n${await frontend(`vendor/licenses/${name.replace('/', '_')}.txt`)}\n`;
}
for (const file of ['LGPL-3.0']) notices += `\n${await text(`android/licenses/${file}.txt`)}`;
const escaped = notices.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
html = html.replace(/(<dialog id="settings"[\s\S]*?)<\/dialog>/, (_, settings) =>
  `${settings}<details><summary>Lizenzen &amp; Quellcode</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere;user-select:text">${escaped}</pre></details></dialog>`);
if (/(?:href|src)="\/|url\(['"]?\/|<script\b/i.test(html) || /<\/script/i.test(script)) {
  throw new Error('Unexpected resource or script in Android document');
}
html = html.replace('</body>', () => `<script>${script}</script></body>`);
await mkdir(assets, { recursive: true });
await writeFile(`${assets}/studio.html`, html);
await writeFile(`${assets}/lamejs-1.2.7.js`, lame);
console.log(`Android-Studio: ${Buffer.byteLength(html)} Bytes, LAME separat austauschbar, keine externen Ressourcen.`);
