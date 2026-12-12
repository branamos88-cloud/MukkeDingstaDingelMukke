// Shared by the window and service worker. Sessions never contain decoded PCM.
let database;
function openVault() {
  database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('tunee_clone_vault', 1);
    request.onupgradeneeded = () => {
      for (const store of ['projects', 'tracks', 'saga_manifest.json', 'queue', 'pending']) {
        request.result.createObjectStore(store, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

async function transact(stores, mode, execute) {
  const db = await openVault();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    tx.onabort = () => reject(tx.error || new Error('Tresor-Transaktion abgebrochen.'));
    try {
      const request = execute(name => tx.objectStore(name));
      tx.oncomplete = () => resolve(request?.result);
    } catch (error) { tx.abort(); reject(error); }
  });
}
export const get = (store, id) => transact([store], 'readonly', use => use(store).get(id));
export const all = store => transact([store], 'readonly', use => use(store).getAll());
export const put = (store, value) => transact([store], 'readwrite', use => use(store).put(value));
export const remove = (store, id) => transact([store], 'readwrite', use => use(store).delete(id));

export async function readVaultContext(project, takeNumber) {
  const saga = await get('saga_manifest.json', project.id);
  const takes = saga?.tracks || project.takes;
  if (takeNumber !== undefined) {
    const selected = takes[Number(takeNumber) - 1];
    if (!selected) throw new Error('Diesen Take gibt es in diesem Projekt noch nicht.');
    return selected;
  }
  return takes.find(t => t.id === (saga?.active ?? project.active));
}

// Build a candidate snapshot without touching the active session. Publishing it
// can still fail, e.g. if storing a large WAV would exhaust the browser quota.
export function withTake(current, summary) {
  const { id } = summary;
  const takes = [...current.takes];
  const index = takes.findIndex(t => t.id === id);
  if (index === -1) takes.push(summary); else takes[index] = summary;
  const next = { ...current, active: id, levels: { ...current.levels }, takes, updatedAt: Date.now() };
  // Explicitly clear the matching job in both IndexedDB and Object.assign's
  // target. Importing a different audio file must not forget an ongoing job.
  if (next.job?.id === id) next.job = null;
  if (current.active && current.active !== id) {
    next.lyricDrafts = { ...current.lyricDrafts, [current.active]: current.lyrics };
  }
  return next;
}

export function stageAudio(record) {
  return transact(['pending', 'queue'], 'readwrite', use => {
    use('pending').put(record);
    use('queue').delete(record.id);
  });
}

function activateProject(use, project) {
  use('projects').put(project);
  use('saga_manifest.json').put({ id: project.id, active: project.active, tracks: project.takes });
}
export function activate(project) {
  return transact(['projects', 'saga_manifest.json'], 'readwrite', use => activateProject(use, project));
}

// Publish only AFTER the browser decoder and sample checks have passed. Quota
// errors keep the pending stream and the previous playable project intact.
export function publish(project, track) {
  return transact(['projects', 'tracks', 'pending', 'queue', 'saga_manifest.json'], 'readwrite', use => {
    activateProject(use, project);
    use('tracks').put(track);
    use('pending').delete(track.id);
    use('queue').delete(track.id);
  });
}
