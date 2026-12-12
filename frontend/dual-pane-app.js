import { $, button, device, el, icon, initUI, notify, onForm, report, showDialog, uid, view } from './ui.js';
import { audioTask, decodeParts } from './audio-engine.js';
import { initMixer, loadMixer, mixer, setCaptions } from './mixer.js';
import { buildScenes, followMixer, initVisuals, showScenes, syncScenes } from './visuals.js';
import { initTools } from './audio-tools.js';
import { announce, api, followJob, installBridge, jobEvents, submitJob } from './fastclaw-bridge.js';
import { audioDNA, breakSaga, compileTrackSpec, countLyrics, detectBpm, detectGenre, enforceStyle, keys, structureLyrics, tags, toDispatch } from './scripter.js';
import * as vault from './vault.js';

const starterId = 'atze030_saga_01';
const engineNames = Object.fromEntries([...$('engineSelect').options].map(o => [o.value, o.text]));
const bridgeReady = !device && installBridge();
const jobStatus = el('div');
jobStatus.id = 'jobStatus'; jobStatus.hidden = true; jobStatus.setAttribute('role', 'status');
$('composer').before(jobStatus);
const welcome = $('welcome');
const prompt = $('chatPromptInput');
let project;
let track;
let caps = {};
let processing = false;
let embedWorker;
let editing = -1;
let searchIndex = [];
let following;
let loadVersion = 0;

function newSession(id, name) {
  return { id, name, engine: 'synth', fast: true, takes: [], active: null, levels: {}, messages: [],
    scenes: [], updatedAt: Date.now(), lyrics: '', style: '', draft: '' };
}
function persist() {
  if (!project) return;
  project.updatedAt = Date.now();
  vault.put('projects', structuredClone(project)).catch(report);
}
function updateMeta(spec, origin) {
  $('trackTitle').textContent = spec?.title || project.name;
  $('trackTitle').title = spec?.title || project.name;
  $('editTrack').disabled = !spec;
  const details = $('songDetails');
  if (spec && !spec.bpm) {
    details.replaceChildren(el('span', '', origin), el('span', '', 'BPM nicht gesetzt'));
  } else if (spec) {
    const tempo = el('span', '', `${spec.bpm} BPM`);
    tempo.prepend(icon('audio-lines'));
    details.replaceChildren(tempo, el('span', '', spec.time_signature));
    if (spec.key) details.append(el('span', '', `${spec.key}-Moll`));
    if (origin) details.append(el('span', '', engineNames[origin] || origin));
  } else details.replaceChildren(el('span', '', 'Noch kein Take'));
  $('miniPlayer').querySelector('span').textContent = spec ? `${spec.title} · Stem-Mixer` : 'Zum Stem-Mixer';
  $('cover').replaceChildren(icon('disc-3'));
  if (origin === 'synth') {
    const img = el('img'); img.alt = ''; img.src = $('miniPlayer').querySelector('img').src;
    $('cover').replaceChildren(img);
  }
  $('miniPlayer').querySelector('img').hidden = origin !== 'synth';
  $('clearanceTitle').value = spec?.title || project.name;
  $('clearanceAudioPath').value = track?.url || '';
  for (const id of ['clearanceResult', 'voiceResult', 'midiResult']) $(id).replaceChildren();
}
function status(message) {
  jobStatus.hidden = !message;
  if (message) jobStatus.replaceChildren(icon('audio-lines'), message);
  else jobStatus.replaceChildren();
}
function jobUpdate(data) {
  if (!data || project?.job?.id !== data.job_id) return;
  const label = {
    queued: 'In der Warteschlange', running: 'Audio-Worker läuft …', synthesizing_audio: 'Audio-Worker läuft …',
    streaming_chunks: 'Audio wird übertragen …', completed: 'Audio wird geprüft …',
    offline: 'Offline · Auftrag im Tresor gespeichert', failed: 'Auftrag fehlgeschlagen',
  }[data.status];
  if (label) status(label);
}
function commitAudio(stored, decoded) {
  loadVersion++;
  track = stored;
  loadMixer(decoded, project.levels[stored.id]);
  updateMeta(stored.spec, stored.origin);
  status('');
}
async function setTrack({ parts, origin, spec, title, id = uid(), stemSet, url, timestamp = Date.now() }) {
  const target = project;
  // Imported files do not implicitly have the tempo and key of the starter score.
  spec ||= { project_id: target.id, version: 1, title: title || target.name, bpm: null, key: null,
    time_signature: '4/4', structured_lyrics: '', style_prompt_en: '' };
  const decoded = await decodeParts(parts);
  if (target !== project) throw new Error('Projekt zwischenzeitlich gewechselt.');
  const stored = { id, project_id: target.id, title: spec.title, spec, origin, url, stemSet, timestamp,
    style_prompt: spec.style_prompt_en, lyrics: spec.structured_lyrics, bpm: spec.bpm,
    parts: decoded.map(({ buffer, ...part }) => part) };
  const summary = { id, title: spec.title, origin, timestamp, dna: spec.bpm ? audioDNA(spec) : null };
  const updated = vault.withTake(target, summary);
  if (origin === 'synth') {
    // Start with the lead forward and the plucked/pad accompaniment behind the beat.
    updated.levels[id] = [0.89, 0.81, 0.74, 0.62, 0.72, 0.57].map(gain => ({ gain }));
  }
  if (target.active !== id && origin !== 'Demucs') {
    updated.lyrics = countLyrics(spec.structured_lyrics).lines ? spec.structured_lyrics : '';
  }
  await vault.publish(updated, stored);
  if (project !== target) return;
  Object.assign(project, updated);
  $('lyricText').value = project.lyrics;
  $('lyricStyle').value = project.style;
  lyricCount();
  commitAudio(stored, decoded);
}
async function synthesize(spec, id = uid()) {
  const session = project;
  status('Lokaler Synth · sechs Spuren werden berechnet …');
  announce(id, 'synthesizing_audio');
  const parts = await audioTask('SCORE', spec);
  if (project !== session) return;
  await setTrack({ id, parts, spec, origin: 'synth' });
  announce(id, 'completed');
}
async function loadTake(id) {
  const version = ++loadVersion;
  const target = project;
  const saved = await vault.get('tracks', id);
  if (!saved) throw new Error('Der Take wurde im Tresor nicht gefunden.');
  const decoded = await decodeParts(saved.parts);
  if (project !== target || version !== loadVersion) return;
  if (project.active && project.active !== id) {
    project.lyricDrafts ||= {};
    project.lyricDrafts[project.active] = project.lyrics;
    const text = project.lyricDrafts[id] ?? saved.lyrics;
    project.lyrics = $('lyricText').value = countLyrics(text).lines ? text : '';
    lyricCount();
  }
  project.active = id;
  project.updatedAt = Date.now();
  commitAudio(saved, decoded);
  await vault.activate(project);
}
function lyricCount() {
  setCaptions($('lyricText').value);
  const { lines, syllables } = countLyrics($('lyricText').value);
  $('lyricCount').textContent = `${lines} Zeilen · ca. ${syllables} Silben`;
}
const isAdapter = engine => engine.startsWith('adapter_');
const enabled = engine => engine === 'synth' || caps.engines?.[engine] || caps.adapters?.[engine];
function confirmTool(engine, externalChat) {
  const dialog = $('toolConsent');
  const transfers = [];
  if (externalChat) transfers.push('Der konfigurierte Chat-Dienst erhält den Gesprächsverlauf, den Songtext und die Stilvorgaben.');
  if (isAdapter(engine)) transfers.push(`${engineNames[engine]} kann Titel, Text und musikalische Vorgaben an einen externen Dienst senden.`);
  $('toolInfo').textContent = [...transfers, 'Diesen Auftrag freigeben?'].join(' ');
  dialog.returnValue = '';
  $('allowTool').onclick = () => dialog.close('send');
  $('skipTool').onclick = () => dialog.close('cancel');
  showDialog('toolConsent');
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'send'), { once: true }));
}
function showEngine() {
  const engine = $('engineSelect').value;
  $('engineName').textContent = engineNames[engine];
  if (project) project.engine = engine;
  if (!enabled(engine)) {
    $('orchestratorMode').textContent = 'Modell nicht eingerichtet';
  } else $('orchestratorMode').textContent = engine !== 'synth' && caps.orchestrator ? 'vLLM' : 'Lokaler Skripter';
}
async function openSession(session, first = false) {
  mixer.pause();
  project = session; track = null; editing = -1;
  $('projectName').textContent = project.name;
  $('settingsId').value = project.id;
  $('engineSelect').value = project.engine;
  $('chkFastMode').checked = project.fast;
  $('lyricText').value = project.lyrics;
  $('lyricStyle').value = project.style;
  prompt.value = project.draft;
  $('voiceId').value = $('voiceModel').value = $('voiceIndex').value = $('reference').value = '';
  localStorage.setItem('tunee:active', project.id);
  $('chatStream').replaceChildren();
  if (project.messages.length) project.messages.forEach(renderMessage);
  else $('chatStream').append(welcome);
  showEngine(); lyricCount(); showScenes(project.scenes, true);
  if (first) {
    const spec = compileTrackSpec({ title: 'Midnight Drive', prompt: 'Synthwave, 120 BPM', project_id: session.id });
    updateMeta(spec, 'synth');
    try { await synthesize(spec); }
    catch (error) { loadMixer([]); updateMeta(null); status(''); throw error; }
  } else {
    loadMixer([]); updateMeta(null); status('');
    if (project.active) await loadTake(project.active);
    if (project.job) resumeJob().catch(report);
  }
}

// Browser-side rule compilation always precedes a dispatch. No model is silently
// replaced by the local instrument when the configured worker is unavailable.
async function resumeJob() {
  const target = project;
  const job = target.job;
  if (!job || following === target) return;
  if (!await bridgeReady) throw new Error('Service Worker nicht aktiv. HTTPS und Browserrechte prüfen.');
  if (following === target || project !== target) return;
  following = target;
  try {
    if (!await vault.get('queue', job.id) && !await vault.get('pending', job.id)) {
      const event = await submitJob(job.id, job.dispatch, job.adapter);
      jobUpdate(event);
      if (event.status === 'offline') return;
    }
    const staged = await followJob(job.id, jobUpdate, () => project === target);
    if (!staged || project !== target) return;
    await setTrack({ id: job.id, parts: [{ id: 'master', blob: staged.blob }], origin: staged.result.engine,
      spec: job.spec, url: staged.result.audio_url, timestamp: staged.timestamp });
    announce(job.id, 'completed');
    if (project !== target) return;
    append('assistant', `„${job.spec.title}“ ist geprüft und im Mixer verfügbar.`, false);
  } catch (error) {
    if (project !== target) return;
    if ([502, 503, 504].includes(error.status)) { status('Auftrag gespeichert · mit Synchronisieren fortsetzen'); return; }
    if (error.status !== 507 && error.name !== 'QuotaExceededError') {
      await vault.remove('pending', job.id);
      await vault.remove('queue', job.id);
      delete target.job;
      await vault.put('projects', target);
    }
    announce(job.id, 'error');
    if (project === target) { status(''); append('assistant', error.message, false); }
  } finally { if (following === target) following = null; }
}
function renderMessage(message, i) {
  const item = el('div', `chat-msg ${message.role}`, message.content);
  if (message.role === 'user') {
    const actions = el('div', 'inline');
    actions.append(button('pencil', 'Bearbeiten', () => {
      editing = i; prompt.value = message.content; prompt.focus();
    }), button('rotate-ccw', 'Neu erstellen', () => {
      editing = -1; prompt.value = message.content; $('composer').requestSubmit();
    }));
    item.append(actions);
  }
  $('chatStream').append(item);
  $('chatStream').scrollTop = $('chatStream').scrollHeight;
}
function append(role, content, context = true) {
  welcome.remove();
  const message = { role, content, context };
  project.messages.push(message);
  renderMessage(message, project.messages.length - 1);
  persist();
}
async function sendTurn() {
  const text = prompt.value.trim();
  if (!text) { prompt.focus(); return; }
  if (processing) return;
  if (project.job) throw new Error('Ein Auftrag ist noch aktiv. Den Status über „Synchronisieren“ abrufen.');
  processing = true;
  const target = project;
  const id = uid();
  const engine = project.engine;
  const guided = caps.orchestrator && engine !== 'synth';
  const externalChat = guided && caps.external_chat;
  const storyboard = /^(?:plane |erstelle |erstelle ein |erstelle ein neues )?(?:ein )?(storyboard|musikvideo|szenen?)(?:\b|:)/i.test(text);
  if (!storyboard && (isAdapter(engine) || externalChat) && !await confirmTool(engine, externalChat)) {
    processing = false;
    return;
  }
  prompt.value = project.draft = '';
  if (editing >= 0) {
    delete project.pendingIdea;
    project.messages.length = editing;
    $('chatStream').replaceChildren(); project.messages.forEach(renderMessage);
    editing = -1;
  }
  append('user', text);
  if (embedWorker) embedWorker.postMessage({ type: 'EMBED', text, id: project.id });
  try {
    const idea = [project.pendingIdea, text].filter(Boolean).join('\n');
    delete project.pendingIdea;
    if (storyboard) {
      await buildScenes(text);
      if (project !== target) return;
      append('assistant', `${project.scenes.length} Szenen auf dem Taktraster geplant. Du kannst die Kamera und die Zeitmarken im Storyboard bearbeiten.`);
      return;
    }
    const selected = idea.match(/\b(?:track|take)\s*(\d+)\b(?!\s*bpm)/i)?.[1];
    const parent = await vault.readVaultContext(target, selected);
    if (target !== project) return;
    const model = isAdapter(engine) ? undefined : engine;
    const followUp = !breakSaga(idea) && parent?.dna && (selected || /gleich|wie zuvor|weiter|nochmal|folge|schneller|langsamer/i.test(idea));
    const instructions = `${idea} ${project.style}`;
    const genre = detectGenre(instructions), bpm = detectBpm(instructions);
    if (!guided && !project.fast && !followUp && (!genre || !bpm)) {
      project.pendingIdea = idea;
      append('assistant', genre ? `Welches Tempo soll der ${genre}-Track haben? Gib die BPM an.` :
        bpm ? `Welches Genre passt zu deinen ${bpm} BPM?` :
          'Welches Genre und welches Tempo passen zu deiner Idee? Nenne zum Beispiel „Lo-Fi, 84 BPM“.');
      return;
    }
    const lyricsAt = idea.search(/\[(?:intro|verse|hook|chorus)\b/i);
    const userPrompt = lyricsAt >= 0 ? idea.slice(0, lyricsAt).trim() || 'Neuer Track' : idea;
    const reset = breakSaga(userPrompt);
    const useExisting = !reset && (parent?.id !== project.active || project.lyrics === track?.lyrics);
    const draft = useExisting && project.lyricDrafts?.[parent?.id] !== undefined
      ? project.lyricDrafts[parent.id] : project.lyrics;
    const lyrics = lyricsAt >= 0 ? idea.slice(lyricsAt) : reset && project.lyrics === track?.lyrics ? '' : draft;
    announce(id, 'compiling_lyrics');
    let spec = compileTrackSpec({ project_id: project.id, prompt: userPrompt, style: reset ? '' : project.style, lyrics,
      previous: parent?.dna, inheritIntro: lyricsAt < 0 && useExisting,
      title: selected ? `${parent.title} · Take ${project.takes.length + 1}` : null });
    if (engine === 'synth') {
      await synthesize(spec, id);
      if (target === project) append('assistant', `„${spec.title}“ · ${spec.genre}, ${spec.bpm} BPM, ${spec.key}-Moll.\nDer lokale Synth hat sechs Spuren erzeugt. Die Vokalspur ist ein Vokal-Synth ohne gesungenen Text.`, false);
      return;
    }
    if (guided) {
      status('Orchestrator wird abgefragt …');
      const history = project.messages.filter(m => m.context).slice(-50).map(({ role, content }) => ({ role, content }));
      const hints = [`Stilvorschlag des Skripters (keine explizite Nutzerangabe): ${spec.style_prompt_en}`];
      if (project.style && !reset) hints.push(`Stilvorgabe: ${project.style}`);
      if (countLyrics(spec.structured_lyrics).lines) hints.push(spec.structured_lyrics);
      history.at(-1).content = [lyricsAt >= 0 ? userPrompt : text, ...hints].join('\n');
      const contract = await api('/api/chat/turn', { history, project_id: project.id, engine: model, fast_mode: project.fast });
      if (target !== project) return;
      append('assistant', [contract.assistant_reply, ...contract.follow_up_questions].join('\n'));
      if (contract.mode === 'conversation') return;
      const d = contract.dispatch;
      spec = { ...spec, title: d.title, bpm: d.bpm, time_signature: d.time_signature, structured_lyrics: d.structured_lyrics,
        style_prompt_en: enforceStyle(d.style_prompt_en, d.bpm, spec.genre) };
      project.scenes = d.storyboard;
      project.scenesDirty = false;
      showScenes(project.scenes);
    }
    if (!enabled(engine) && navigator.onLine) {
      if (guided) {
        project.lyrics = $('lyricText').value = spec.structured_lyrics;
        project.style = $('lyricStyle').value = spec.style_prompt_en;
        lyricCount();
      }
      throw new Error(`${engineNames[engine]} ist nicht eingerichtet. Modell am Gateway konfigurieren oder „Lokaler Synth“ wählen.`);
    }
    if (!await bridgeReady) throw new Error('Service Worker ist nicht aktiv. Studio über HTTPS öffnen.');
    if (target !== project) return;
    project.job = { id, spec, adapter: isAdapter(engine) ? engine : 'adapter_local_onnx_or_server',
      dispatch: toDispatch(spec, model, project.scenes) };
    try { await vault.put('projects', target); }
    catch (error) { delete target.job; throw error; }
    if (project === target) resumeJob().catch(report);
  } catch (error) {
    announce(id, 'error');
    if (target === project) append('assistant', error.message, false);
  } finally {
    if (project === target && !project.job) status('');
    processing = false;
  }
}

function setupChat() {
  onForm('composer', sendTurn);
  prompt.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); }
  };
  prompt.oninput = () => { if (!prompt.value) editing = -1; project.draft = prompt.value; persist(); };
  $('engineSelect').onchange = () => {
    showEngine(); persist();
    if (!enabled(project.engine)) notify('Diese Engine ist am Gateway nicht eingerichtet.', true);
  };
  $('chkFastMode').onchange = e => { project.fast = e.target.checked; persist(); notify(project.fast ? 'Fast Mode: direkt erstellen' : 'Rückfragen bei fehlenden Angaben aktiviert'); };
  for (const btn of document.querySelectorAll('[data-start]')) btn.onclick = () => {
    if (btn.dataset.start === 'lyrics') { view('lyrics'); $('lyricText').focus(); return; }
    prompt.value = btn.dataset.start === 'song' ? 'Erstelle einen Synthwave-Track mit 120 BPM und warmem Bass.' : 'Plane ein Storyboard: ';
    prompt.focus();
    if (btn.dataset.start === 'song') prompt.select();
  };
  function storeLyrics() {
    project.lyrics = $('lyricText').value;
    project.style = $('lyricStyle').value;
    lyricCount(); persist();
  }
  const text = $('lyricText');
  text.oninput = $('lyricStyle').oninput = storeLyrics;
  for (const tag of tags) $('sectionTags').append(button(null, `[${tag}]`, () => {
    const prefix = text.selectionStart && text.value[text.selectionStart - 1] !== '\n' ? '\n' : '';
    text.setRangeText(`${prefix}[${tag}]\n`, text.selectionStart, text.selectionEnd, 'end');
    text.focus(); storeLyrics();
  }));
  $('sectionTags').append(button('upload', 'LRC / TXT', () => $('lyricFile').click(), '', 'Zeitmarken oder Text laden'));
  $('lyricFile').onchange = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 120000) return notify('Songtext zu lang.', true);
    const content = await file.text();
    if (content.length > text.maxLength) return notify('Songtext zu lang.', true);
    text.value = content;
    storeLyrics();
  };
  $('structure').onclick = () => { text.value = structureLyrics(text.value); storeLyrics(); };
  $('useLyrics').onclick = () => {
    if (!text.value.trim()) return notify('Zuerst einen Songtext eingeben.');
    $('structure').click(); view('chat');
    prompt.value = `Vertone meinen Songtext: ${project.style || 'Synthwave, 120 BPM'}`;
    prompt.focus();
  };
}

function displayProjects(query = '', vector) {
  const items = searchIndex.map(p => {
    const exact = [p.name, p.id, ...p.messages.map(m => m.content)].join('\n').toLowerCase().includes(query.toLowerCase());
    const score = exact ? 1 : vector && p.embedding ? vector.reduce((sum, v, i) => sum + v * p.embedding[i], 0) : 0;
    return { p, score };
  }).filter(item => item.score > 0.5).sort((a, b) => b.score - a.score);
  $('projectList').replaceChildren(...items.map(({ p }) => {
    const btn = button(p.id === project.id ? 'check' : 'folder', p.name, () => {
      $('projectDialog').close();
      if (p.id !== project.id) openSession(p).catch(report);
    }, p.id === project.id ? 'current' : '');
    btn.append(el('small', '', `${p.takes.length} Takes`));
    return btn;
  }));
  if (!items.length) $('projectList').append(el('small', '', 'Keine passenden Projekte.'));
}
async function showHistory() {
  searchIndex = (await vault.all('projects')).sort((a, b) => b.updatedAt - a.updatedAt);
  $('searchProjects').value = '';
  displayProjects();
  $('takeList').replaceChildren(...project.takes.map((take, i) => {
    const btn = button('disc-3', `${i + 1}. ${take.title}`, () => {
      $('projectDialog').close(); loadTake(take.id).then(() => view('tabMixer')).catch(report);
    }, take.id === project.active ? 'current' : '');
    btn.append(el('small', '', engineNames[take.origin] || take.origin));
    return btn;
  }));
  if (!project.takes.length) $('takeList').append(el('small', '', 'Noch keine Aufnahmen.'));
  showDialog('projectDialog');
}
function setupProjects() {
  for (const name of ['projectPicker', 'btnHistory', 'cover']) $(name).onclick = () => showHistory().catch(report);
  $('searchProjects').oninput = e => {
    const text = e.target.value;
    displayProjects(text);
    if (text && embedWorker) embedWorker.postMessage({ type: 'EMBED', id: `?${text}`, text });
  };
  $('btnNewChat').onclick = () => showDialog('newProject');
  $('newProject').addEventListener('beforeopen', () => {
    $('newName').value = '';
    $('projectIdInput').value = `studio_${uid().slice(0, 10)}`;
  });
  onForm('projectForm', async () => {
    const id = $('projectIdInput').value;
    const name = $('newName').value.trim();
    if (!name || !/^[a-zA-Z0-9_-]{2,64}$/.test(id)) throw new Error('Name oder Projekt-ID prüfen.');
    if (await vault.get('projects', id)) throw new Error('Diese Projekt-ID existiert bereits.');
    const session = newSession(id, name);
    await vault.put('projects', session);
    await openSession(session); $('newProject').close(); view('chat'); prompt.focus();
  });
  $('editKey').add(new Option('Nicht gesetzt', ''));
  keys.forEach(k => $('editKey').add(new Option(`${k}-Moll`, k)));
  $('editTrack').onclick = () => {
    if (!track) return;
    $('editTitle').value = track.title;
    $('editBPM').value = track.bpm || '';
    $('editKey').options[0].disabled = track.origin === 'synth';
    $('editKey').value = track.spec.key || '';
    $('editStyle').value = track.spec.genre;
    $('scoreStyle').hidden = track.origin !== 'synth';
    $('trackSource').textContent = track.origin === 'synth' ? 'Lokaler Synth · Der Titel, das Tempo, die Tonart und der Stil bestimmen die Partitur. Änderungen erzeugen einen neuen Take.' : 'Diese Angaben ändern die Metadaten. Die Audiodatei bleibt unverändert.';
    showDialog('trackDialog');
  };
  onForm('trackForm', async () => {
    const spec = { ...track.spec, title: $('editTitle').value.trim(), bpm: +$('editBPM').value, key: $('editKey').value };
    if (!spec.title) throw new Error('Titel fehlt.');
    if (track.origin === 'synth') {
      await synthesize(compileTrackSpec({ ...spec, lyrics: spec.structured_lyrics, style: $('editStyle').value, previous: audioDNA(spec) }));
    } else {
      spec.style_prompt_en = enforceStyle(spec.style_prompt_en, spec.bpm);
      await setTrack({ ...track, spec });
    }
    $('trackDialog').close();
  });
}

function startEmbeddings() {
  if (!caps.embeddings) { $('webgpuStatus').textContent = 'WebGPU-Worker · lokales Embedding-Modell nicht installiert.'; return; }
  if (embedWorker) return;
  $('webgpuStatus').textContent = 'Embedding-Modell wird lokal geladen …';
  embedWorker = new Worker('/webgpu-worker.js', { type: 'module' });
  embedWorker.onerror = () => { $('webgpuStatus').textContent = 'Embedding-Worker konnte nicht gestartet werden.'; };
  embedWorker.onmessage = ({ data }) => {
    if (!data.ok) { $('webgpuStatus').textContent = 'Embeddings nicht verfügbar · lokale Textsuche aktiv.'; return; }
    $('webgpuStatus').textContent = `${data.device.toUpperCase()} · q8 · ${data.embedding.length} Dimensionen`;
    if (data.id === project?.id) { project.embedding = data.embedding; persist(); }
    if (data.id.startsWith('?') && data.id.slice(1) === $('searchProjects').value) displayProjects(data.id.slice(1), data.embedding);
  };
  embedWorker.postMessage({ type: 'EMBED', id: '!init', text: project?.name || 'Musikstudio' });
}
function showCaps() {
  const adapters = {};
  for (const option of $('engineSelect').options) {
    if (isAdapter(option.value)) {
      option.hidden = !enabled(option.value);
      if (!option.hidden) adapters[option.value] = true;
    }
  }
  const rows = { ...caps.engines, ...adapters, demucs: caps.demucs, 'RVC v2': caps.rvc, 'Basic Pitch': caps.basic_pitch,
    Matchering: caps.matchering, FFmpeg: caps.ffmpeg, 'vLLM-Adapter': caps.orchestrator };
  $('capabilities').replaceChildren(...Object.entries(rows).map(([name, configured]) => {
    const row = el('div', 'list-row');
    row.append(el('span', `status-dot ${configured ? 'ready' : ''}`), engineNames[name] || name,
      el('small', '', configured ? 'Eingerichtet' : 'Nicht eingerichtet'));
    return row;
  }));
}
async function sync(manual = false) {
  if ($('btnSyncAll').disabled) return;
  $('btnSyncAll').disabled = true; $('btnSyncAll').classList.add('busy');
  try {
    const health = await api('/api/health');
    if (health.status !== 'ok') throw new Error('Gateway offline.');
    caps = await api('/api/studio/capabilities');
    $('gatewayLed').classList.add('online'); $('gatewayStatus').textContent = 'Gateway online';
    showCaps(); showEngine(); startEmbeddings();
    navigator.serviceWorker?.controller?.postMessage('retry');
    if (project) {
      if (project.job) resumeJob().catch(report);
      if (project.scenesDirty) await syncScenes(project);
      else if (manual) {
        const target = project;
        const { storyboard } = await api(`/api/storyboard/${target.id}`);
        if (target === project && !target.scenesDirty) {
          target.scenes = storyboard; showScenes(storyboard); persist();
        }
      }
    }
    if (manual) notify('Workbench synchronisiert.');
  } catch (error) {
    $('gatewayLed').classList.remove('online'); $('gatewayStatus').textContent = 'Gateway offline';
    if (manual) report(error);
  } finally { $('btnSyncAll').disabled = false; $('btnSyncAll').classList.remove('busy'); }
}
async function start() {
  initUI();
  const context = { project: () => project, track: () => track, capabilities: () => caps, persist, setTrack };
  initMixer(values => { project.levels[track.id] = values; persist(); }, followMixer);
  initVisuals(context); initTools(context);
  setupChat(); setupProjects();
  if (jobEvents) jobEvents.onmessage = e => jobUpdate(e.data);
  if (!device) {
    $('apiBaseUrl').value = '/api · gleicher Ursprung';
    $('btnSyncAll').onclick = $('syncSettings').onclick = () => sync(true);
    window.addEventListener('online', () => sync());
    window.addEventListener('offline', () => {
      $('gatewayLed').classList.remove('online'); $('gatewayStatus').textContent = 'Offline · Tresor';
    });
    const webgpu = navigator.gpu ? 'WebGPU' : 'WASM';
    $('webgpuStatus').textContent = `Worker-Pfad: ${webgpu}`;
  }
  const active = localStorage.getItem('tunee:active') || starterId;
  const existing = await vault.get('projects', active);
  if (!device) sync();
  await openSession(existing || newSession(starterId, 'Atze030 Saga 01'), !existing);
}
start().catch(report);
