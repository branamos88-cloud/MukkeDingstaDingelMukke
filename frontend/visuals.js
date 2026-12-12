import { $, button, clock, device, el, notify, onForm, report, showDialog, view } from './ui.js';
import { api, request } from './fastclaw-bridge.js';
import { mixer, playFrom, stop } from './mixer.js';
import { planScenes } from './scripter.js';

const motionNames = { lip_sync_performance: 'Gesang · Lip-Sync', b_roll_cinematic: 'Cinematic B-Roll', dance_choreography: 'Choreografie' };
const video = $('storyboardVideo');
let localVideo;
let editing;
let project, track, persist;
let previous;

function updateHUD(time) {
  const scene = project()?.scenes.find(s => time >= s.time_start && time < s.time_end);
  if (previous === scene) return;
  previous = scene;
  $('videoHud').hidden = !scene;
  if (scene) {
    $('hudMotionType').textContent = motionNames[scene.motion_type];
    $('hudCamera').textContent = scene.camera_motion;
  }
  for (const card of $('storyboardCards').children) card.classList.toggle('active', Number(card.dataset.scene) === scene?.scene_number);
}
// The mixer already has one animation clock. Reuse it for play, pause,
// seek, keyboard control and loop wrap rather than creating a second loop.
export function followMixer(time) {
  if (!localVideo && $('tabStoryboard').classList.contains('active')) updateHUD(time);
}
function jump(scene) {
  if (localVideo) {
    if (scene.time_start >= video.duration) return notify('Die Szene liegt nach dem Videoende.');
    video.currentTime = scene.time_start;
    video.play().catch(report);
  } else if (mixer.duration > scene.time_start) {
    playFrom(scene.time_start).catch(report);
  } else updateHUD(scene.time_start);
}
export function showScenes(scenes, reset = false) {
  if (reset) {
    if (localVideo) URL.revokeObjectURL(localVideo);
    localVideo = null;
    video.pause(); video.removeAttribute('src'); video.load(); video.hidden = true;
    $('videoEmpty').hidden = false;
  }
  previous = null;
  $('sceneCount').textContent = `${scenes.length} ${scenes.length === 1 ? 'Szene' : 'Szenen'}`;
  const cards = scenes.map((s, i) => {
    const card = el('div', 'scene-card');
    card.dataset.scene = s.scene_number;
    const jumpBtn = button(null, `Szene ${s.scene_number} · ${clock(s.time_start, true)}–${clock(s.time_end, true)}`, () => jump(s));
    jumpBtn.append(el('small', '', `${motionNames[s.motion_type]} · ${s.camera_motion}`), el('p', '', s.visual_prompt));
    card.append(jumpBtn, button('pencil', '', () => editScene(i), 'icon-button', 'Szene bearbeiten'));
    return card;
  });
  if (!scenes.length) cards.push(el('p', 'hint', 'Erstelle eine Szene oder teile den Track in Taktgruppen auf.'));
  $('storyboardCards').replaceChildren(...cards);
  updateHUD(localVideo ? video.currentTime : mixer.time);
}

async function updateScenes(scenes) {
  if (scenes.length > 256) throw new Error('Maximal 256 Szenen pro Projekt.');
  scenes.sort((a, b) => a.time_start - b.time_start);
  scenes = scenes.map((scene, i) => ({ ...scene, scene_number: i + 1 }));
  if (scenes.some((scene, i) => scene.time_start >= scene.time_end || (i && scenes[i - 1].time_end > scene.time_start))) {
    throw new Error('Start und Ende prüfen. Szenen dürfen sich nicht überschneiden.');
  }
  const current = project();
  current.scenes = scenes;
  current.scenesDirty = !device;
  showScenes(scenes);
  persist();
  $('sceneDialog').close();
  try { await syncScenes(current); }
  catch { notify('Storyboard lokal gespeichert. Mit dem Gateway später synchronisieren.'); }
}
export async function syncScenes(target) {
  if (!target.scenesDirty) return;
  const scenes = target.scenes;
  await api(`/api/storyboard/${target.id}`, { storyboard: scenes }, 'PUT');
  if (project() === target && target.scenes === scenes) { target.scenesDirty = false; persist(); }
}
function editScene(index) {
  editing = index;
  const scenes = project().scenes;
  const scene = scenes[index];
  const start = scene?.time_start ?? scenes.at(-1)?.time_end ?? 0;
  $('sceneStart').value = start;
  $('sceneEnd').value = scene?.time_end ?? +(start + 960 / (track()?.spec.bpm || 120)).toFixed(3);
  $('motion').value = scene?.motion_type || 'b_roll_cinematic';
  $('camera').value = scene?.camera_motion || 'Statische Kamera';
  $('scenePrompt').value = scene?.visual_prompt || '';
  $('deleteScene').hidden = !scene;
  showDialog('sceneDialog');
}
export async function buildScenes(prompt) {
  const spec = track()?.spec;
  if (spec && !spec.bpm) throw new Error('Für den Taktplan zunächst die BPM im Stem-Mixer einstellen.');
  const duration = localVideo && Number.isFinite(video.duration) ? video.duration : mixer.duration || 64;
  const scenes = planScenes(spec?.bpm || 120, duration, prompt || spec?.title || project().name, spec?.time_signature);
  view('tabStoryboard');
  return updateScenes(scenes);
}

// Create WebGL only in a visible viewport. GLB assets must be self-contained.
let model, renderer, controls;
async function openMesh(blob, name) {
  if (blob.size > 64 * 1024 * 1024) throw new Error('Maximale GLB-Größe: 64 MB.');
  const data = await blob.arrayBuffer();
  if (data.byteLength < 20 || new DataView(data).getUint32(0) !== 0x676C5446) throw new Error('Keine gültige GLB-Datei.');
  const [THREE, { GLTFLoader }, { OrbitControls }] = await Promise.all([
    import('./vendor/three.js'), import('./vendor/loaders/GLTFLoader.js'), import('./vendor/controls/OrbitControls.js'),
  ]);
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(url => {
    if (!/^(blob:|data:image\/)/.test(url)) throw new Error('Externe GLB-Ressourcen sind gesperrt.');
    return url;
  });
  const { scene: mesh } = await new GLTFLoader(manager).parseAsync(data, '');
  const box = new THREE.Box3().setFromObject(mesh);
  const size = box.getSize(new THREE.Vector3()).length();
  if (!Number.isFinite(size) || !size) throw new Error('Das Modell hat keine sichtbare Geometrie.');
  const vp = $('threeViewport');
  if (model) {
    model.traverse(o => {
      o.geometry?.dispose();
      for (const material of [o.material].flat()) {
        if (!material) continue;
        for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
        material.dispose();
      }
    });
    controls.dispose();
  }
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    vp.append(renderer.domElement);
    new ResizeObserver(() => renderer.redraw?.()).observe(vp);
  }
  $('threeEmpty').hidden = true;
  model = mesh;
  const scene = new THREE.Scene();
  mesh.position.sub(box.getCenter(new THREE.Vector3()));
  const camera = new THREE.PerspectiveCamera(45, 1, size / 100, size * 100);
  camera.position.set(0, size * 0.07, size * 1.4);
  const sun = new THREE.DirectionalLight(0xffefe4, 2.4);
  sun.position.set(3, 4, 5);
  scene.add(mesh, new THREE.HemisphereLight(0xffffff, 0x667799, 2), sun);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0);
  controls.update();
  renderer.redraw = () => {
    if (!vp.clientHeight || !vp.clientWidth) return;
    camera.aspect = vp.clientWidth / vp.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(vp.clientWidth, vp.clientHeight, false);
    renderer.render(scene, camera);
  };
  controls.addEventListener('change', () => renderer.render(scene, camera));
  renderer.redraw();
  $('glbDetails').textContent = `${name} · Ziehen zum Drehen · Scrollen zum Zoomen`;
}

export function initVisuals(context) {
  ({ project, track, persist } = context);
  $('addScene').onclick = () => editScene(project().scenes.length);
  $('buildScenes').onclick = () => buildScenes().catch(report);
  $('deleteScene').onclick = () => updateScenes(project().scenes.filter((_, i) => i !== editing)).catch(report);
  onForm('sceneForm', () => {
    const scenes = [...project().scenes];
    const motion = $('motion').value;
    scenes[editing] = { character_ids: [], ...scenes[editing], time_start: +$('sceneStart').value, time_end: +$('sceneEnd').value,
      motion_type: motion, is_lip_sync: motion === 'lip_sync_performance', camera_motion: $('camera').value,
      visual_prompt: $('scenePrompt').value };
    return updateScenes(scenes);
  });
  $('pickVideo').onclick = () => $('localVideo').click();
  $('localVideo').onchange = e => {
    const file = e.target.files[0];
    if (!file) return;
    if (localVideo) URL.revokeObjectURL(localVideo);
    video.src = localVideo = URL.createObjectURL(file);
    $('videoEmpty').hidden = true;
    video.hidden = false;
    e.target.value = '';
  };
  video.ontimeupdate = () => updateHUD(video.currentTime);
  video.onplay = stop;
  video.onerror = () => {
    if (!localVideo) return;
    showScenes(project().scenes, true);
    notify('Video kann nicht gelesen werden.', true);
  };
  $('tabStoryboard').addEventListener('reveal', () => followMixer(mixer.time));
  $('tabGallery3d').addEventListener('reveal', async () => {
    if (device) return;
    const select = $('characterSelect');
    try {
      const characters = await api('/api/characters');
      select.replaceChildren(new Option('Lokales Modell', ''));
      for (const char of characters) select.add(new Option(char.name, char.mesh_glb_path));
    } catch { /* Local GLB import also works offline. */ }
  });
  $('btnLoadGlb').onclick = async () => {
    const select = $('characterSelect');
    if (!select.value) return $('glbFile').click();
    try { await openMesh(await (await request(select.value)).blob(), select.selectedOptions[0].textContent); }
    catch (error) { report(error); }
  };
  $('glbFile').onchange = e => {
    const file = e.target.files[0];
    if (file) openMesh(file, file.name).catch(report);
    e.target.value = '';
  };
}
