// Takes are kept on the phone in IndexedDB: the list (small records) and the audio separately.
const DB = 'piano-transcriber', VER = 1;
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('takes')) d.createObjectStore('takes', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('audio')) d.createObjectStore('audio');
      if (!d.objectStoreNames.contains('bpraw')) d.createObjectStore('bpraw');
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
function req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    let out;
    Promise.resolve(fn(t.objectStore(store))).then(v => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Storage was refused (the phone may be out of space).'));
  });
}

export const listTakes = () => tx('takes', 'readonly', s => req(s.getAll())).then(a => a.sort((x, y) => y.created - x.created));
export const getTake = id => tx('takes', 'readonly', s => req(s.get(id)));
export const putTake = take => tx('takes', 'readwrite', s => req(s.put(take)));
export const getAudio = id => tx('audio', 'readonly', s => req(s.get(id)));
export const putAudio = (id, a44) => tx('audio', 'readwrite', s => req(s.put(a44, id)));
export const getBpRaw = id => tx('bpraw', 'readonly', s => req(s.get(id)));
export const putBpRaw = (id, raw) => tx('bpraw', 'readwrite', s => req(s.put(raw, id)));
export async function deleteTake(id) {
  await tx('takes', 'readwrite', s => req(s.delete(id)));
  await tx('audio', 'readwrite', s => req(s.delete(id)));
  await tx('bpraw', 'readwrite', s => req(s.delete(id)));
}
export const getSetting = (k, dflt) => tx('kv', 'readonly', s => req(s.get(k))).then(v => v === undefined ? dflt : v).catch(() => dflt);
export const setSetting = (k, v) => tx('kv', 'readwrite', s => req(s.put(v, k))).catch(() => {});
