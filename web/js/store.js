// Everything stays in this browser: settings + parsed documents in localStorage,
// original bill files (PDFs, photos) in IndexedDB.
const KEY = 'warranty-vault.v1';
const EMPTY = () => ({ docs: {}, overrides: {}, settings: { clientId: '', scanDays: 365, notify: false, lastScan: null }, sent: {}, folds: {} });

export function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!raw || typeof raw !== 'object' || typeof raw.docs !== 'object') return EMPTY();
    const base = EMPTY();
    return { ...base, ...raw, settings: { ...base.settings, ...(raw.settings || {}) } };
  } catch {
    return EMPTY();
  }
}

export function saveState(state) {
  try { localStorage.setItem(KEY, JSON.stringify(state)); return true; } catch { return false; }
}

export function resetState() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  return EMPTY();
}

// ---------------------------------------------------------------- files
let dbp;
function db() {
  dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('warranty-vault', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('files', mode);
    const out = fn(t.objectStore('files'));
    t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => reject(t.error);
  });
}

export const files = {
  put: (rec) => tx('readwrite', (s) => s.put(rec)), // {id, name, type, blob, docId}
  get: (id) => tx('readonly', (s) => s.get(id)),
  all: () => tx('readonly', (s) => s.getAll()),
  clear: () => tx('readwrite', (s) => s.clear()),
};
