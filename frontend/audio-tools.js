import { $, busy, button, device, download, el, mediaLink, notify, onForm, report, view } from './ui.js';
import { api, request } from './fastclaw-bridge.js';
import { audioTask, channels } from './audio-engine.js';
import { mixer } from './mixer.js';

async function upload(projectId, file) {
  const form = new FormData();
  form.append('project_id', projectId);
  form.append('file', file, 'master.wav'); // actual codec is detected by the gateway
  const result = await api('/api/studio/upload', form);
  return result.source_url;
}
async function source(track, mixdown = false) {
  if (!track) throw new Error('Bitte zuerst einen Track laden.');
  if (track.url && !mixdown) return track.url;
  const blob = !mixdown && track.parts.length === 1 ? track.parts[0].blob : await audioTask('WAV', await mixer.mix());
  return upload(track.project_id, blob);
}
async function exportFile(type, track, project) {
  if (!track) throw new Error('Kein Track ausgewählt.');
  let file;
  if (type === 'json') {
    file = new Blob([JSON.stringify({ ...track.spec, source: track.origin, timestamp: track.timestamp,
      storyboard: project.scenes, mixer: mixer.tracks.map(({ id, label, gain, muted, solo }) => ({ id, label, gain, muted, solo })) }, null, 2)],
    { type: 'application/json' });
  } else if (type === 'zip') {
    file = await audioTask('ZIP', mixer.tracks.map(t => ({ ...channels(t.buffer), id: t.id })));
  } else file = await audioTask(type.toUpperCase(), await mixer.mix());
  await download(file, `${track.title}.${type}`);
}

export function initTools({ project, track, setTrack, capabilities }) {
  $('exportDialog').addEventListener('beforeopen', () => {
    $('exportInfo').textContent = `${track()?.title} · Pegel, Mute und Solo werden im Mixdown berücksichtigt.`;
    $('exportTracks').replaceChildren(...mixer.tracks.map(part => {
      const option = button('download', part.label, () => busy(option, async () => {
        await download(await audioTask('WAV', channels(part.buffer)), `${track().title} - ${part.label}.wav`);
      }));
      option.append(el('small', '', 'WAV'));
      return option;
    }));
  });
  for (const btn of document.querySelectorAll('[data-file]')) btn.onclick = () => busy(btn, async () => {
    const label = btn.querySelector('small');
    const original = label.textContent;
    label.textContent = 'Export läuft …';
    try { await exportFile(btn.dataset.file, track(), project()); }
    finally { label.textContent = original; }
  });

  async function loadManifest(set, url) {
    const session = project();
    const path = `/api/audio/stems/${session.id}/manifest`;
    const manifest = await api(set ? `${path}?stem_set=${encodeURIComponent(set)}` : path);
    const parts = [];
    for (const stem of manifest.stems) {
      const blob = await (await request(stem.url)).blob();
      parts.push({ id: stem.id, color: stem.color, blob });
    }
    if (!parts.length || session !== project()) throw new Error('Keine passenden Spuren gefunden.');
    await setTrack({ parts, origin: 'Demucs', spec: track()?.spec, stemSet: manifest.stem_set, url });
    $('tools').close(); view('tabMixer');
  }
  $('tools').addEventListener('beforeopen', () => {
    $('demucsStatus').textContent = capabilities().demucs ? '' : 'Demucs ist am Gateway noch nicht eingerichtet.';
  });
  $('loadManifest').onclick = () => busy($('loadManifest'), () => loadManifest());
  $('btnTriggerDemucs').onclick = () => busy($('btnTriggerDemucs'), async () => {
    if (!capabilities().demucs) throw new Error('Demucs fehlt auf dem Gateway. Geprüfte Modelle installieren und synchronisieren.');
    const count = Number($('demucsCount').value);
    const url = await source(track());
    const status = $('demucsStatus');
    status.textContent = 'Trennung mit Demucs angefordert …';
    try {
      const result = await api('/api/demucs/separate', { project_id: project().id, audio_rel_path: url, stem_count: count });
      await loadManifest(result.stem_set, url);
    } finally { status.textContent = ''; }
  });

  $('voiceDialog').addEventListener('beforeopen', () => { $('consent').checked = false; });
  onForm('voiceForm', async () => {
    if (!$('consent').checked) throw new Error('Einwilligung fehlt.');
    if (!capabilities().rvc) throw new Error('RVC ist nicht eingerichtet oder es fehlen freigegebene Datei-Hashes.');
    if (!track()?.stemSet) throw new Error('Bitte erst die Demucs-Trennung laden.');
    const pth = $('voiceModel').files[0];
    if (pth) {
      const form = new FormData();
      form.append('profile_name', $('voiceName').value.trim() || 'Stimmprofil');
      form.append('consent_confirmed', 'true');
      form.append('pth_file', pth);
      if ($('voiceIndex').files[0]) form.append('index_file', $('voiceIndex').files[0]);
      const result = await api('/api/voice/upload-profile', form);
      $('voiceId').value = result.voice_profile_id;
      $('voiceModel').value = $('voiceIndex').value = '';
    }
    if (!$('voiceId').value.trim()) throw new Error('Profil-ID oder Modell angeben.');
    const result = await api('/api/voice/convert', {
      project_id: project().id, stem_set: track().stemSet, voice_profile_id: $('voiceId').value.trim(),
      pitch_shift: Number($('voicePitch').value), f0_method: $('f0').value, consent_confirmed: $('consent').checked,
    });
    $('voiceResult').replaceChildren(mediaLink('Gesang · WAV', result.cloned_vocals_url), mediaLink('Remix · MP3', result.master_remix_url));
  });
  onForm('midiForm', async () => {
    if (!capabilities().basic_pitch) throw new Error('Basic Pitch ist nicht installiert.');
    const ref = $('reference').files[0];
    if (ref && !capabilities().matchering) throw new Error('Matchering ist nicht installiert.');
    const data = await api('/api/voice/midi-and-master', {
      project_id: project().id, target_audio_rel_path: await source(track()),
      reference_audio_rel_path: ref ? await upload(project().id, ref) : null,
    });
    $('midiResult').replaceChildren(mediaLink('MIDI herunterladen', data.midi_url));
    if (data.mastered_url) $('midiResult').append(mediaLink('Master · WAV', data.mastered_url));
  });
  onForm('clearanceForm', async () => {
    const id = project().id;
    const result = $('clearanceResult');
    result.replaceChildren();
    const fields = {
      project_id: id, title: $('clearanceTitle').value.trim(), artist_name: $('clearanceArtist').value.trim(),
      country_code: $('country').value.trim(), registrant_code: $('registrant').value.trim(),
    };
    if (!fields.title || !fields.artist_name) throw new Error('Titel und Rechteinhaber eintragen.');
    let data, save;
    if (device) {
      const master = await audioTask('WAV', await mixer.mix());
      data = await device.certificate(fields, master);
      save = button('download', 'PDF speichern', () => busy(save, data.save), 'secondary');
    } else {
      const path = $('clearanceAudioPath').value.trim() || await source(track(), true);
      data = await api('/api/clearance/generate', { ...fields, audio_rel_path: path });
      save = mediaLink('PDF herunterladen', data.certificate_url);
    }
    if (project().id === id) result.replaceChildren(`ISRC-Entwurf: ${data.isrc}\nSHA-256: ${data.sha256}\n`, save);
  });

  async function importAudio(files) {
    if (!files.length) return;
    if (files.length > 6) throw new Error('Höchstens sechs zeitsynchrone Spuren wählen.');
    if (files.some(f => f.size > 96 * 1024 * 1024)) throw new Error('Maximale Größe je Datei: 96 MB.');
    const name = file => file.name.replace(/\.[^.]+$/, '').trim().slice(0, 120) || 'Aufnahme';
    const colors = ['#ff635e', '#ffac41', '#b183fa', '#599fff', '#45d49d', '#4cc9ec'];
    const parts = files.map((file, i) => ({ id: files.length === 1 ? 'master' : `track_${i + 1}`,
      label: files.length === 1 ? 'Master' : name(file), blob: file, color: colors[i] }));
    await setTrack({ parts, origin: 'Import', title: name(files[0]) });
    view('tabMixer'); notify('Audio geprüft und lokal gespeichert.');
  }
  for (const btn of document.querySelectorAll('[data-import]')) btn.onclick = () => $('importAudio').click();
  $('importAudio').onchange = e => {
    importAudio([...e.target.files]).catch(report);
    e.target.value = '';
  };
  const grid = $('mixGrid');
  grid.ondragover = e => { e.preventDefault(); grid.classList.add('dropping'); };
  grid.ondragleave = () => grid.classList.remove('dropping');
  grid.ondrop = e => {
    e.preventDefault(); grid.classList.remove('dropping');
    importAudio([...e.dataTransfer.files]).catch(report);
  };
}
