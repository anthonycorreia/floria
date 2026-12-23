// Données de l'utilisateur connecté, enregistrées sur le serveur :
//  - db   : les plantes de son herbier (photos envoyées à part, une par une)
//  - care : les fiches d'entretien, communes à tous les comptes
//
// IndexedDB (le stockage du navigateur) ne sert plus qu'à récupérer les données
// créées avant les comptes, pour les envoyer au serveur une seule fois.
import { api, AuthError } from "./api.js";

// ---------- Cache mémoire court (évite les requêtes en rafale) ----------
function memoList(load) {
  let memo = null, at = 0, pending = null;
  return {
    async get() {
      if (memo && Date.now() - at < 1500) return memo;
      pending ??= load()
        .then((list) => { memo = list; at = Date.now(); return memo; })
        .finally(() => { pending = null; });
      return pending;
    },
    set(list) { memo = list; at = Date.now(); },
    peek: () => memo,
    clear() { memo = null; },
  };
}

// ---------- Plantes ----------
const plantsMemo = memoList(async () => {
  const { plants } = await api("GET", "plants");
  return new Map(plants.map((p) => [p.id, p]));
});

export const db = {
  all: async () => [...(await plantsMemo.get()).values()].sort((a, b) => b.createdAt - a.createdAt),
  get: async (id) => (await plantsMemo.get()).get(id),

  /** Enregistre une plante ; les nouvelles photos (avec `blob`) sont d'abord envoyées. */
  put: async (entry) => {
    for (const photo of entry.photos || []) {
      if (photo.blob && !photo.id) photo.id = (await api("POST", "photos", photo.blob)).id;
    }
    entry.photos = (entry.photos || []).map(({ id, organ }) => ({ id, organ }));
    const saved = await api("PUT", "plants/" + encodeURIComponent(entry.id), entry);
    plantsMemo.peek()?.set(saved.id, saved);
    return saved;
  },

  remove: async (id) => {
    await api("DELETE", "plants/" + encodeURIComponent(id));
    plantsMemo.peek()?.delete(id);
  },
};

// ---------- Fiches d'entretien (communes à tous les comptes) ----------
// La dernière liste reçue est gardée pour pouvoir lire les fiches si le serveur
// est injoignable (lecture seule dans ce cas).
const CARE_CACHE = "floria.careCache";
const careMemo = memoList(async () => {
  try {
    const { sheets } = await api("GET", "care");
    try { localStorage.setItem(CARE_CACHE, JSON.stringify(sheets)); } catch { /* stockage plein */ }
    return new Map(sheets.map((s) => [s.species, s]));
  } catch (e) {
    const cached = JSON.parse(localStorage.getItem(CARE_CACHE) || "null");
    if (!cached || e instanceof AuthError) throw new Error(`Fiches indisponibles : ${e.message}`);
    return new Map(cached.map((s) => [s.species, s]));
  }
});

export const care = {
  all: async () => [...(await careMemo.get()).values()],
  get: async (species) => (await careMemo.get()).get(species),
  put: async (sheet) => {
    const saved = await api("PUT", "care/" + encodeURIComponent(sheet.species), sheet);
    careMemo.peek()?.set(saved.species, saved);
    return saved;
  },
  remove: async (species) => {
    await api("DELETE", "care/" + encodeURIComponent(species));
    careMemo.peek()?.delete(species);
  },
};

/** À la déconnexion : rien de l'ancien compte ne doit rester en mémoire. */
export function forgetAll() {
  plantsMemo.clear();
  careMemo.clear();
  localStorage.removeItem(CARE_CACHE);
}

// ---------- Ancien stockage du navigateur (avant les comptes) ----------
function openLocal() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("floria", 2);
    req.onupgradeneeded = (e) => {
      const d = req.result;
      if (e.oldVersion < 1) d.createObjectStore("plants", { keyPath: "id" }).createIndex("createdAt", "createdAt");
      if (e.oldVersion < 2) d.createObjectStore("care", { keyPath: "species" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function local(store, mode, fn) {
  const d = await openLocal();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => { d.close(); resolve(req?.result); };
    tx.onerror = () => { d.close(); reject(tx.error); };
  });
}

/**
 * Envoie au compte connecté les plantes (avec photos) et les fiches restées dans ce
 * navigateur, puis les efface du navigateur. Une fiche plus récente sur le serveur
 * n'est pas écrasée.
 * @returns {Promise<{plants: number, sheets: number}>}
 */
export async function migrateLocal() {
  const result = { plants: 0, sheets: 0 };
  const plants = await local("plants", "readonly", (s) => s.getAll());
  if (plants?.length) {
    const existing = new Set((await db.all()).map((p) => p.id));
    for (const p of plants) {
      if (!existing.has(p.id)) { await db.put(p); result.plants++; }
      await local("plants", "readwrite", (s) => s.delete(p.id));   // une par une : reprise possible
    }
  }
  const sheets = await local("care", "readonly", (s) => s.getAll());
  if (sheets?.length) {
    const remote = new Map((await care.all()).map((s) => [s.species, s]));
    for (const s of sheets) {
      const other = remote.get(s.species);
      if (!other || (s.updatedAt || 0) > (other.updatedAt || 0)) { await care.put(s); result.sheets++; }
    }
    await local("care", "readwrite", (s) => s.clear());
  }
  return result;
}
