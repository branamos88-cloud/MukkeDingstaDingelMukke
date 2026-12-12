// Package only the browser files we use. No CDN or remote fonts at runtime.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const folder = 'frontend/vendor';
async function vendor(source, dest) {
  await mkdir(dirname(`${folder}/${dest}`), { recursive: true });
  await copyFile(`node_modules/${source}`, `${folder}/${dest}`);
}
await vendor('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'inter.woff2');
await vendor('wavesurfer.js/dist/wavesurfer.esm.js', 'wavesurfer.js');
await vendor('fflate/esm/browser.js', 'fflate.js');
await vendor('@breezystack/lamejs/dist/lamejs.js', 'lamejs.js');
await vendor('three/build/three.module.min.js', 'three.js');
for (const addon of ['loaders/GLTFLoader.js', 'controls/OrbitControls.js', 'utils/BufferGeometryUtils.js']) {
  const text = await readFile(`node_modules/three/examples/jsm/${addon}`, 'utf8');
  await mkdir(`${folder}/${dirname(addon)}`, { recursive: true });
  await writeFile(`${folder}/${addon}`, text.replaceAll("from 'three'", "from '../three.js'"));
}
for (const file of ['transformers.min.js', 'ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm']) {
  await vendor(`@huggingface/transformers/dist/${file}`, file);
}
const names = `folder folder-open folder-plus chevron-down chevron-right check check-check circle-check arrow-up
  settings settings-2 download upload refresh-cw cloud-off sparkles history square-pen plus minus circle-plus
  music music-2 music-4 audio-waveform audio-lines waves file-audio file-music square-activity mic mic-vocal
  zap pencil pen-line notebook-pen text file-text list-music clapperboard box shield-check film sliders-vertical
  sliders-horizontal maximize minimize layers zoom-in zoom-out guitar piano drum keyboard-music repeat skip-back
  skip-forward play pause square volume-2 volume-x volume-1 volume-off clock-3 gauge timer rotate-ccw
  ellipsis ellipsis-vertical info circle-alert triangle-alert cpu hard-drive wand-sparkles split x trash-2
  video image move-3d save copy search headphones folder-clock disc-3 pointer file-down panels-top-left
  archive external-link tags rewind fast-forward wrench chart-no-axes-column`.trim().split(/\s+/);
let sprite = '<svg xmlns="http://www.w3.org/2000/svg">';
for (const name of names) {
  const data = await readFile(`node_modules/lucide-static/icons/${name}.svg`, 'utf8');
  sprite += `<symbol id="${name}" viewBox="0 0 24 24">${data.split(/<svg[^>]+>/)[1].split('</svg>')[0]}</symbol>`;
}
await writeFile(`${folder}/icons.svg`, `${sprite}</svg>`);
const { dependencies } = JSON.parse(await readFile('package.json'));
for (const name of Object.keys(dependencies)) {
  await vendor(`${name}/LICENSE`, `licenses/${name.replace('/', '_')}.txt`);
}
