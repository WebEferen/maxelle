const invoke = globalThis.__TAURI__?.core?.invoke;
export const native = typeof invoke === 'function';
let connection;

function previewDatabase() {
  if (connection) return connection;
  connection = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('Local storage is unavailable. Open Jinx in its desktop application.'));
      return;
    }
    const request = indexedDB.open('jinx-desktop-preview', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('workspace');
      request.result.createObjectStore('receipts');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => { connection = undefined; throw error; });
  return connection;
}

// Read, compare and write under the same IndexedDB transaction across all tabs.
async function transact(storeName, mode, perform) {
  const db = await previewDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    let value, failure;
    const finish = result => { value = result; };
    const fail = error => { failure = error; tx.abort(); };
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(failure || tx.error || new Error('The save was interrupted.'));
    perform(tx.objectStore(storeName), finish, fail);
  });
}

export async function loadWorkspace() {
  if (native) return invoke('load_workspace');
  return transact('workspace', 'readonly', (store, finish) => {
    const request = store.get('main');
    request.onsuccess = () => finish(request.result ?? { revision: 0, workspace: null });
  });
}

export async function saveWorkspace(workspace, expectedRevision) {
  if (native) return invoke('save_workspace', { expectedRevision, workspace });
  return transact('workspace', 'readwrite', (store, finish, fail) => {
    const request = store.get('main');
    request.onsuccess = () => {
      const revision = request.result?.revision ?? 0;
      if (revision !== expectedRevision) { fail(new Error('revision_conflict')); return; }
      store.put({ workspace, revision: revision + 1 }, 'main');
      finish({ revision: revision + 1 });
    };
  });
}

function desktopOnly() {
  if (!native) throw new Error('This feature needs the Jinx desktop application.');
}

export async function providerStatus() {
  return native ? invoke('provider_status') : { hasKey: false };
}

export async function setApiKey(key) {
  desktopOnly();
  return invoke('set_api_key', { key });
}

export async function forgetApiKey() {
  desktopOnly();
  return invoke('forget_api_key');
}

export async function reply({ provider, model, messages }) {
  desktopOnly();
  const result = await integrationRequest('POST', '/v1/models/reply', { provider, model, messages });
  return result.text;
}

export async function requestNotifications() {
  if (native) return invoke('request_notifications');
  if (!('Notification' in globalThis)) return 'denied';
  const permission = await Notification.requestPermission();
  return permission === 'default' ? 'prompt' : permission;
}

export async function notifyReminder({ reminderId, title, body }) {
  if (native) return invoke('notify_reminder', { reminderId, title, body });
  if (globalThis.Notification?.permission !== 'granted') throw new Error('Notification permission has not been granted.');
  return transact('receipts', 'readwrite', (store, finish, fail) => {
    const request = store.get(reminderId);
    request.onsuccess = () => {
      if (request.result) { finish(false); return; }
      try {
        new Notification(title, { body, tag: reminderId });
        store.put(true, reminderId);
        finish(true);
      } catch (error) { fail(error); }
    };
  });
}

export async function integrationRequest(method, path, body) {
  desktopOnly();
  return invoke('runtime_request', { method, path, body: body ?? null });
}

export async function voiceStart() { desktopOnly(); return invoke('voice_start'); }
export async function voiceStop() { desktopOnly(); return invoke('voice_stop'); }
export async function voiceDiscard() { desktopOnly(); return invoke('voice_discard'); }
export async function voiceTranscribe() { desktopOnly(); return invoke('voice_transcribe'); }
