// Stockage local (IndexedDB) pour l'herbier ; fiches d'entretien sur le serveur.
//  - plants : les observations de l'herbier (photos, notes, lieu)
//  - care   : ancien emplacement des fiches d'entretien (désormais sur le serveur ;
//             ce magasin ne sert plus qu'à envoyer les anciennes fiches au serveur)

const DB_NAME = "floria";
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = (e) => {
        const db = req.result;
        if (e.oldVersion < 1) {
          db.createObjectStore("plants", { keyPath: "id" }).createIndex("createdAt", "createdAt");
        }
        if (e.oldVersion < 2) {
          db.createObjectStore("care", { keyPath: "species" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}

export const db = {
  all: async () => {
    const items = await run("plants", "readonly", (s) => s.getAll());
    return items.sort((a, b) => b.createdAt - a.createdAt);
  },
  get: (id) => run("plants", "readonly", (s) => s.get(id)),
  put: (item) => run("plants", "readwrite", (s) => s.put(item)),
  remove: (id) => run("plants", "readwrite", (s) => s.delete(id)),
};

// ---------- Fiches d'entretien : enregistrées sur le serveur (data/care.json) ----------
// Une copie de la dernière liste reçue est gardée dans le navigateur pour pouvoir
// consulter les fiches si le serveur est injoignable (lecture seule dans ce cas).
const CARE_CACHE = "floria.careCache";
let careMemo = null, careLoadedAt = 0, careLoading = null;

async function careApi(method, path = "", body) {
  let resp;
  try {
    resp = await fetch("api/care" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("serveur injoignable");
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `erreur ${resp.status}`);
  return data;
}

function remember(list) {
  careMemo = new Map(list.map((s) => [s.species, s]));
  careLoadedAt = Date.now();
  try { localStorage.setItem(CARE_CACHE, JSON.stringify(list)); } catch { /* stockage plein */ }
}

async function loadSheets() {
  if (careMemo && Date.now() - careLoadedAt < 1500) return careMemo;   // évite les requêtes en rafale
  careLoading ??= careApi("GET")
    .then((d) => { remember(d.sheets || []); return careMemo; })
    .catch((e) => {
      if (careMemo) return careMemo;
      const cached = JSON.parse(localStorage.getItem(CARE_CACHE) || "null");
      if (!cached) throw new Error(`Fiches indisponibles : ${e.message}`);
      careMemo = new Map(cached.map((s) => [s.species, s]));
      return careMemo;
    })
    .finally(() => { careLoading = null; });
  return careLoading;
}

function updateCache() {
  try { localStorage.setItem(CARE_CACHE, JSON.stringify([...careMemo.values()])); } catch { /* ignoré */ }
}

export const care = {
  all: async () => [...(await loadSheets()).values()],
  get: async (species) => (await loadSheets()).get(species),
  put: async (sheet) => {
    const saved = await careApi("PUT", "/" + encodeURIComponent(sheet.species), sheet);
    (careMemo ??= new Map()).set(saved.species, saved);
    updateCache();
    return saved;
  },
  remove: async (species) => {
    await careApi("DELETE", "/" + encodeURIComponent(species));
    careMemo?.delete(species);
    updateCache();
  },
};

/**
 * Envoie au serveur les fiches créées avant le stockage serveur (restées dans ce navigateur),
 * puis les efface du navigateur. Une fiche plus récente sur le serveur n'est pas écrasée.
 * @returns {Promise<number>} nombre de fiches envoyées
 */
export async function migrateLocalCare() {
  const local = await run("care", "readonly", (s) => s.getAll());
  if (!local?.length) return 0;
  const remote = (await careApi("GET")).sheets || [];
  const byName = new Map(remote.map((s) => [s.species, s]));
  let sent = 0;
  for (const sheet of local) {
    const other = byName.get(sheet.species);
    if (!other || (sheet.updatedAt || 0) > (other.updatedAt || 0)) {
      await careApi("PUT", "/" + encodeURIComponent(sheet.species), sheet);
      sent++;
    }
  }
  await run("care", "readwrite", (s) => s.clear());
  careMemo = null;
  return sent;
}
