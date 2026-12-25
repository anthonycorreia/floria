import { db, care, migrateLocal, forgetAll } from "./db.js";
import { api, AuthError, photoUrl } from "./api.js";
import { openLightbox, closeLightbox } from "./lightbox.js";
import { mountCare } from "./care.js";
import { mountReminders } from "./reminders.js";
import { renderCalendar, dueCount } from "./calendar.js";
import { nextDue, relative } from "./schedule.js";
import { renderSheetsList, renderSheetPage } from "./sheets.js";

// ---------- Utilitaires ----------
const $ = (sel, root = document) => root.querySelector(sel);
const view = $("#view");
const MAX_PHOTOS = 5;
const ORGANS = [
  ["auto", "Auto"], ["flower", "Fleur"], ["leaf", "Feuille"],
  ["fruit", "Fruit"], ["bark", "Écorce"],
];
const organLabel = (o) => (ORGANS.find(([k]) => k === o) || ORGANS[0])[1];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const uid = () => (crypto.randomUUID ? crypto.randomUUID()
  : Date.now().toString(36) + Math.random().toString(36).slice(2));

const pct = (score) => Math.round((score || 0) * 100);
const fmtDate = (t) => new Date(t).toLocaleDateString("fr-FR",
  { day: "numeric", month: "long", year: "numeric" });

function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove("show"), 2800);
}

// URL d'objets créées pour la vue courante (libérées au changement de vue)
let viewUrls = [];
const blobUrl = (blob) => { const u = URL.createObjectURL(blob); viewUrls.push(u); return u; };
// Photo enregistrée sur le serveur (id) ou pas encore envoyée (blob)
const photoSrc = (p) => (p.id ? photoUrl(p.id) : blobUrl(p.blob));

// ---------- État de l'identification en cours ----------
const state = {
  photos: [],      // { blob, url, organ }
  results: null,   // espèces normalisées
  loading: false,
  error: null,
};

// ---------- Images ----------
async function resizeImage(file, max = 1280) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85));
}

const blobToBase64 = (blob) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(",")[1]);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(blob);
});

async function addFiles(files) {
  for (const file of files) {
    if (state.photos.length >= MAX_PHOTOS) { toast(`${MAX_PHOTOS} photos maximum`); break; }
    try {
      const blob = await resizeImage(file);
      state.photos.push({ blob, url: URL.createObjectURL(blob), organ: "auto" });
    } catch {
      toast("Impossible de lire cette image");
    }
  }
  state.results = null;
  state.error = null;
  render();
}

for (const id of ["cameraInput", "galleryInput"]) {
  $("#" + id).addEventListener("change", (e) => {
    addFiles([...e.target.files]);
    e.target.value = "";
  });
}

// ---------- API ----------
function normalize(r) {
  const sp = r.species || {};
  return {
    scientificName: sp.scientificNameWithoutAuthor || "Espèce inconnue",
    author: sp.scientificNameAuthorship || "",
    genus: sp.genus?.scientificNameWithoutAuthor || "",
    family: sp.family?.scientificNameWithoutAuthor || "",
    commonNames: sp.commonNames || [],
    score: r.score || 0,
    gbifId: r.gbif?.id || null,
    powoId: r.powo?.id || null,
    images: (r.images || []).slice(0, 8).map((im) => ({
      url: im.url?.m || im.url?.s || im.url?.o,
      big: im.url?.o || im.url?.m || null,
      organ: im.organ, author: im.author, license: im.license,
    })).filter((im) => im.url),
  };
}

async function identify() {
  if (!state.photos.length || state.loading) return;
  state.loading = true;
  state.error = null;
  render();
  try {
    const images = await Promise.all(state.photos.map(async (p) =>
      ({ data: await blobToBase64(p.blob), organ: p.organ })));
    const data = await api("POST", "identify", { images, lang: "fr" });
    state.results = (data.results || []).map(normalize);
  } catch (e) {
    state.error = e.message === "serveur injoignable" ? "Pas de connexion au serveur" : e.message;
  } finally {
    state.loading = false;
    render();
  }
}

// ---------- Wikipédia (description) ----------
const wikiCache = new Map();
async function fetchWiki(species) {
  const titles = [species.scientificName, ...species.commonNames.slice(0, 1)];
  for (const t of titles) {
    if (wikiCache.has(t)) return wikiCache.get(t);
    try {
      const r = await fetch("https://fr.wikipedia.org/api/rest_v1/page/summary/" +
        encodeURIComponent(t.replace(/ /g, "_")));
      if (!r.ok) continue;
      const d = await r.json();
      if (d.type === "disambiguation" || !d.extract) continue;
      const wiki = { extract: d.extract, url: d.content_urls?.desktop?.page, title: d.title };
      wikiCache.set(t, wiki);
      return wiki;
    } catch { /* hors ligne */ }
  }
  return null;
}

// ---------- Vues ----------
function renderIdentify() {
  const { photos, results, loading, error } = state;

  if (!photos.length) {
    view.innerHTML = `
      <section class="empty-hero">
        <div class="hero-art" aria-hidden="true">
          <svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="56"/>
            <path d="M60 96V58"/><path d="M60 74c-14 0-22-8-24-20 13 0 22 7 24 20z"/>
            <path d="M60 66c12 0 19-7 21-17-11 0-19 6-21 17z"/>
            <g class="petals"><circle cx="60" cy="40" r="7"/><circle cx="51" cy="33" r="6"/>
            <circle cx="69" cy="33" r="6"/><circle cx="54" cy="24" r="6"/><circle cx="66" cy="24" r="6"/></g>
            <circle class="heart" cx="60" cy="31" r="5"/></svg>
        </div>
        <h2>Quelle est cette plante ?</h2>
        <p>Photographiez une fleur, une feuille ou un fruit. Plusieurs photos d'organes différents améliorent la précision.</p>
        <div class="actions">
          <button class="btn primary big" data-act="camera">
            <svg viewBox="0 0 24 24"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>
            Prendre une photo</button>
          <button class="btn ghost" data-act="gallery">Importer depuis la galerie</button>
        </div>
        <ul class="tips">
          <li>Cadrez un seul organe, net et bien éclairé</li>
          <li>Évitez les arrière-plans chargés</li>
          <li>Ajoutez fleur + feuille quand c'est possible</li>
        </ul>
      </section>`;
    return;
  }

  const tiles = photos.map((p, i) => `
    <div class="photo-tile">
      <img src="${p.url}" alt="Photo ${i + 1}">
      <button class="remove" data-act="remove" data-i="${i}" aria-label="Retirer la photo">×</button>
      <select data-act="organ" data-i="${i}" aria-label="Organe photographié">
        ${ORGANS.map(([k, l]) => `<option value="${k}" ${k === p.organ ? "selected" : ""}>${l}</option>`).join("")}
      </select>
    </div>`).join("");

  const addTile = photos.length < MAX_PHOTOS ? `
    <button class="photo-tile add" data-act="camera" aria-label="Ajouter une photo">
      <span>+</span><small>Ajouter</small></button>` : "";

  let resultsHtml = "";
  if (loading) {
    resultsHtml = `<div class="loading"><div class="spinner"></div><p>Analyse botanique en cours…</p></div>`;
  } else if (error) {
    resultsHtml = `<div class="notice error"><strong>Identification impossible</strong><p>${esc(error)}</p></div>`;
  } else if (results && !results.length) {
    resultsHtml = `<div class="notice"><strong>Aucune espèce reconnue</strong>
      <p>Essayez une photo plus nette, plus proche, ou d'un autre organe.</p></div>`;
  } else if (results) {
    resultsHtml = `<h3 class="section-title">Résultats</h3>
      <ol class="result-list">${results.map((r, i) => resultCard(r, i)).join("")}</ol>`;
  }

  view.innerHTML = `
    <section class="identify">
      <div class="photo-grid">${tiles}${addTile}</div>
      <div class="row">
        <button class="btn ghost small" data-act="gallery">Galerie</button>
        <button class="btn ghost small" data-act="reset">Recommencer</button>
      </div>
      ${results ? "" : `<button class="btn primary big wide" data-act="identify" ${loading ? "disabled" : ""}>
        ${loading ? "Analyse…" : "Identifier"}</button>`}
      ${resultsHtml}
    </section>`;
}

function resultCard(r, i) {
  const name = r.commonNames[0] || r.scientificName;
  const thumb = r.images[0]?.url;
  const level = r.score >= 0.5 ? "high" : r.score >= 0.2 ? "mid" : "low";
  return `
    <li><a class="result-card" href="#/result/${i}">
      <div class="thumb">${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy">` : ""}</div>
      <div class="info">
        <strong>${esc(name)}</strong>
        <em>${esc(r.scientificName)}</em>
        <small>${esc(r.family)}</small>
        <div class="meter ${level}"><span style="width:${pct(r.score)}%"></span></div>
      </div>
      <div class="score">${pct(r.score)}<small>%</small></div>
    </a></li>`;
}

let sheetPhotos = []; // photos de la fiche affichée, pour la visionneuse

function renderSheet(sp, { entry = null, resultIndex = null } = {}) {
  const name = sp.commonNames[0] || sp.scientificName;
  const userPhotos = entry
    ? entry.photos.map((p) => ({ src: photoSrc(p), cap: `Ma photo · ${organLabel(p.organ)}` }))
    : state.photos.map((p) => ({ src: p.url, cap: `Ma photo · ${organLabel(p.organ)}` }));
  const refPhotos = sp.images.map((im) => ({
    src: im.url, big: im.big, cap: [organLabel(im.organ), im.author].filter(Boolean).join(" · "),
  }));
  const hero = userPhotos[0] || refPhotos[0];
  sheetPhotos = [...userPhotos, ...refPhotos];
  const others = sp.commonNames.slice(1, 5);

  const links = [
    sp.gbifId && `<a href="https://www.gbif.org/species/${esc(sp.gbifId)}" target="_blank" rel="noopener">GBIF</a>`,
    sp.powoId && `<a href="https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:${esc(sp.powoId)}" target="_blank" rel="noopener">POWO (Kew)</a>`,
  ].filter(Boolean).join("");

  const alternatives = entry?.alternatives?.filter((a) => a.scientificName !== sp.scientificName) || [];

  view.innerHTML = `
    <article class="sheet">
      ${hero ? `<figure class="hero"><button class="zoom" data-act="zoom" data-i="0" aria-label="Agrandir la photo"><img src="${esc(hero.src)}" alt="${esc(name)}"></button></figure>` : ""}
      <header class="sheet-head">
        <h2>${esc(name)}</h2>
        <p class="latin"><em>${esc(sp.scientificName)}</em> ${esc(sp.author)}</p>
        ${others.length ? `<p class="aka">Aussi appelée : ${others.map(esc).join(", ")}</p>` : ""}
        <div class="chips">
          ${sp.family ? `<span class="chip"><b>Famille</b> ${esc(sp.family)}</span>` : ""}
          ${sp.genus ? `<span class="chip"><b>Genre</b> <em>${esc(sp.genus)}</em></span>` : ""}
          <span class="chip score-chip"><b>Confiance</b> ${pct(sp.score)} %</span>
        </div>
        ${entry ? `
        <label class="purchase">Date d'achat
          <input type="date" id="purchaseDate" value="${esc(entry.purchaseDate || "")}" max="${new Date().toISOString().slice(0, 10)}">
          <small class="muted">facultatif</small>
        </label>` : ""}
      </header>

      ${entry ? "" : `
        <div class="save-box">
          <button class="btn primary big wide" data-act="save" data-i="${resultIndex}">Ajouter à mes plantes</button>
        </div>`}

      ${entry ? `
      <section class="block rem">
        <h3>Rappels</h3>
        <div id="reminders"></div>
      </section>` : ""}

      <section class="block care">
        <h3>Entretien <a class="h-link" href="#/fiches">Toutes mes fiches</a></h3>
        <div id="care"></div>
      </section>

      <section class="block">
        <h3>Description</h3>
        <div id="wiki" class="wiki"><p class="muted">Chargement de la description…</p></div>
      </section>

      ${userPhotos.length + refPhotos.length > 1 ? `
      <section class="block">
        <h3>Photos</h3>
        <div class="gallery">
          ${sheetPhotos.map((p, i) => `
            <figure><button class="zoom" data-act="zoom" data-i="${i}" aria-label="Agrandir : ${esc(p.cap)}"><img src="${esc(p.src)}" alt="" loading="lazy"></button><figcaption>${esc(p.cap)}</figcaption></figure>`).join("")}
        </div>
      </section>` : ""}

      ${alternatives.length ? `
      <section class="block">
        <h3>Autres possibilités</h3>
        <p class="muted small">Si l'identification vous semble fausse, choisissez une autre espèce.</p>
        <ul class="alt-list">${alternatives.map((a) => `
          <li><button data-act="swap" data-name="${esc(a.scientificName)}">
            <span><strong>${esc(a.commonNames[0] || a.scientificName)}</strong> <em>${esc(a.scientificName)}</em></span>
            <span class="muted">${pct(a.score)} %</span></button></li>`).join("")}
        </ul>
      </section>` : ""}

      <section class="block links">
        <h3>En savoir plus</h3>
        <div class="link-row" id="links">${links}</div>
      </section>

      ${entry ? `<button class="btn danger wide" data-act="delete">Supprimer de mes plantes</button>` : ""}
    </article>`;

  mountCare($("#care"), sp.scientificName, toast, { commonName: sp.commonNames[0] });
  if (entry) mountReminders($("#reminders"), entry, async () => { await db.put(entry); updateBadge(); }, toast);

  // Description Wikipédia (mise en cache dans l'entrée de l'herbier)
  const showWiki = (w) => {
    const box = $("#wiki");
    if (!box) return;
    if (!w) { box.innerHTML = `<p class="muted">Aucune description disponible pour cette espèce.</p>`; return; }
    box.innerHTML = `<p>${esc(w.extract)}</p>`;
    if (w.url) $("#links")?.insertAdjacentHTML("afterbegin",
      `<a href="${esc(w.url)}" target="_blank" rel="noopener">Wikipédia</a>`);
  };
  if (entry?.wiki) showWiki(entry.wiki);
  else fetchWiki(sp).then(async (w) => {
    showWiki(w);
    if (entry && w) { entry.wiki = w; await db.put(entry); }
  });

  if (entry) {
    $("#purchaseDate").addEventListener("change", async (e) => {
      entry.purchaseDate = e.target.value || null;
      await db.put(entry);
      toast(entry.purchaseDate ? "Date d'achat enregistrée" : "Date d'achat effacée");
    });
  }
}

async function renderHerbier() {
  const items = await db.all();
  const withCare = new Set((await care.all().catch(() => [])).map((c) => c.species));
  if (!items.length) {
    view.innerHTML = `
      <section class="empty-hero small">
        <h2>Aucune plante pour l’instant</h2>
        <p>Chaque plante identifiée et enregistrée apparaîtra ici, avec vos photos et vos rappels.</p>
        <a class="btn primary" href="#/identify">Identifier une plante</a>
      </section>`;
    return;
  }
  view.innerHTML = `
    <section class="herbier">
      <div class="search">
        <input type="search" id="q" placeholder="Rechercher (nom, famille…)" autocomplete="off">
        <span class="count">${items.length} plante${items.length > 1 ? "s" : ""}</span>
      </div>
      <div class="card-grid" id="grid"></div>
    </section>`;

  const grid = $("#grid");
  const cards = items.map((it) => {
    const sp = it.species;
    const name = it.nickname || sp.commonNames[0] || sp.scientificName;
    const img = it.photos[0] ? photoSrc(it.photos[0]) : sp.images[0]?.url;
    const hay = [name, sp.scientificName, sp.family, ...sp.commonNames].join(" ").toLowerCase();
    return { hay, html: `
      <a class="plant-card" href="#/plant/${esc(it.id)}">
        <div class="img">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ""}</div>
        <div class="body">
          <strong>${esc(name)}</strong>
          <em>${esc(sp.scientificName)}</em>
          <small>${it.purchaseDate ? `Achetée le ${fmtDate(it.purchaseDate + "T00:00")}` : `Ajoutée le ${fmtDate(it.createdAt)}`}</small>
          ${withCare.has(sp.scientificName) ? `<span class="care-badge">Fiche d'entretien</span>` : ""}
          ${(() => { const d = it.reminders?.enabled && nextDue("water", it.reminders.tasks.water);
            return d ? `<span class="care-badge water">Arrosage ${relative(d)}</span>` : ""; })()}
        </div>
      </a>` };
  });
  const draw = (q = "") => {
    const list = cards.filter((c) => c.hay.includes(q.toLowerCase().trim()));
    grid.innerHTML = list.length ? list.map((c) => c.html).join("")
      : `<p class="muted center">Aucun résultat</p>`;
  };
  draw();
  $("#q").addEventListener("input", (e) => draw(e.target.value));
}

// ---------- Actions ----------
view.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act]");
  if (!el || el.tagName === "SELECT") return;
  const i = Number(el.dataset.i);
  switch (el.dataset.act) {
    case "camera": $("#cameraInput").click(); break;
    case "retry": render(); break;
    case "gallery": $("#galleryInput").click(); break;
    case "identify": identify(); break;
    case "zoom": openLightbox(sheetPhotos, i); break;
    case "remove":
      URL.revokeObjectURL(state.photos[i].url);
      state.photos.splice(i, 1);
      state.results = null;
      render();
      break;
    case "reset": resetIdentify(); render(); break;
    case "save": await saveResult(i, el); break;
    case "delete": {
      const id = currentRoute().id;
      if (confirm("Supprimer cette plante ? Ses photos et rappels seront effacés.")) {
        await db.remove(id);
        toast("Plante supprimée");
        location.hash = "#/herbier";
      }
      break;
    }
    case "swap": {
      const entry = await db.get(currentRoute().id);
      const alt = entry.alternatives.find((a) => a.scientificName === el.dataset.name);
      if (alt) {
        entry.species = alt;
        entry.wiki = null;
        await db.put(entry);
        toast("Identification corrigée");
        render();
      }
      break;
    }
  }
});

view.addEventListener("change", (e) => {
  if (e.target.dataset.act === "organ") {
    state.photos[Number(e.target.dataset.i)].organ = e.target.value;
  }
});

function resetIdentify() {
  state.photos.forEach((p) => URL.revokeObjectURL(p.url));
  Object.assign(state, { photos: [], results: null, error: null, loading: false });
}

async function saveResult(i, btn) {
  const sp = state.results?.[i];
  if (!sp) return;
  btn.disabled = true;
  btn.textContent = "Enregistrement…";
  const entry = {
    id: uid(),
    createdAt: Date.now(),
    photos: state.photos.map((p) => ({ blob: p.blob, organ: p.organ })),
    species: sp,
    alternatives: state.results.slice(0, 5),
    purchaseDate: null,
    wiki: wikiCache.get(sp.scientificName) || null,
  };
  try {
    await db.put(entry);
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "Ajouter à mes plantes";
    toast(`Enregistrement impossible : ${e.message}`);
    return;
  }
  resetIdentify();
  toast("Ajoutée à vos plantes");
  location.hash = `#/plant/${entry.id}`;
}

// Pastille sur l'onglet Calendrier : nombre de tâches du jour ou en retard
async function updateBadge() {
  const n = await dueCount().catch(() => 0);
  const b = $("#dueBadge");
  b.textContent = n;
  b.hidden = !n;
}

// ---------- Routeur ----------
function currentRoute() {
  const [, name = "identify", id] = location.hash.replace(/^#\/?/, "#/").split("/");
  return { name, id };
}

async function render() {
  if (!currentUser) return showLogin();
  try {
    await renderRoute();
  } catch (e) {
    if (e instanceof AuthError) return;   // l'écran de connexion prend le relais
    view.innerHTML = `
      <section class="empty-hero small">
        <h2>Oups</h2>
        <p>${esc(e.message)}. Vérifiez que le serveur Floria est lancé.</p>
        <button class="btn primary" data-act="retry">Réessayer</button>
      </section>`;
  }
}

async function renderRoute() {
  viewUrls.forEach(URL.revokeObjectURL);
  viewUrls = [];
  const { name, id } = currentRoute();
  const back = $("#backBtn");
  let title = "Floria", tab = name, showBack = false;

  if (name === "herbier") {
    title = "Mes plantes";
    await renderHerbier();
  } else if (name === "fiches") {
    title = "Fiches d'entretien";
    await renderSheetsList(view, { toast });
  } else if (name === "fiche" && id) {
    title = "Fiche d'entretien"; tab = "fiches"; showBack = true;
    await renderSheetPage(view, decodeURIComponent(id), { toast });
  } else if (name === "calendrier") {
    title = "Calendrier";
    await renderCalendar(view, { toast, photoSrc, onChange: updateBadge });
  } else if (name === "result" && state.results?.[Number(id)]) {
    title = "Fiche plante"; tab = "identify"; showBack = true;
    renderSheet(state.results[Number(id)], { resultIndex: Number(id) });
  } else if (name === "plant") {
    const entry = await db.get(id);
    if (!entry) { location.hash = "#/herbier"; return; }
    title = "Fiche plante"; tab = "herbier"; showBack = true;
    renderSheet(entry.species, { entry });
  } else {
    tab = "identify";
    if (name !== "identify") { history.replaceState(null, "", "#/identify"); }
    renderIdentify();
  }

  $("#title").textContent = title;
  updateBadge();
  back.hidden = !showBack;
  document.querySelectorAll(".tabbar a").forEach((a) =>
    a.classList.toggle("active", a.dataset.tab === tab));
}

$("#backBtn").addEventListener("click", () => {
  const { name } = currentRoute();
  if (name === "result") location.hash = "#/identify";
  else if (history.length > 1) history.back();
  else location.hash = "#/herbier";
});

window.addEventListener("hashchange", () => { closeLightbox(); render(); window.scrollTo(0, 0); });

// ---------- Compte ----------
let currentUser = null;

function applyUser() {
  document.body.classList.toggle("logged-out", !currentUser);
  const btn = $("#accountBtn");
  btn.hidden = !currentUser;
  if (currentUser) {
    btn.textContent = currentUser.charAt(0).toUpperCase();
    btn.title = `Connecté : ${currentUser}`;
  }
}

function showLogin(message = "") {
  $("#title").textContent = "Floria";
  $("#backBtn").hidden = true;
  view.innerHTML = `
    <section class="login">
      <img src="icon.svg" alt="" class="login-logo">
      <h2>Bienvenue</h2>
      <p class="muted">Connectez-vous pour retrouver vos plantes, vos rappels et les fiches d'entretien.</p>
      <form id="loginForm">
        <label>Nom d'utilisateur
          <input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
        <label>Mot de passe
          <input type="password" name="password" autocomplete="current-password" required></label>
        <p class="login-error" id="loginError" ${message ? "" : "hidden"}>${esc(message)}</p>
        <button class="btn primary big wide">Se connecter</button>
      </form>
    </section>`;
  const form = $("#loginForm");
  form.username.focus();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button");
    btn.disabled = true;
    try {
      const me = await api("POST", "login", {
        username: form.username.value.trim(), password: form.password.value,
      });
      currentUser = me.name;
      applyUser();
      await render();
      importLocalData();
    } catch (err) {
      const box = $("#loginError");
      box.textContent = err.message;
      box.hidden = false;
      btn.disabled = false;
      form.password.select();
    }
  });
}

$("#accountBtn").addEventListener("click", async () => {
  if (!confirm(`Connecté en tant que « ${currentUser} ».\n\nSe déconnecter de cet appareil ?`)) return;
  await api("POST", "logout").catch(() => {});
  loggedOut();
});

function loggedOut() {
  currentUser = null;
  forgetAll();
  resetIdentify();
  applyUser();
  showLogin();
}
window.addEventListener("floria:logged-out", () => { if (currentUser) loggedOut(); });

// Herbier et fiches créés dans ce navigateur avant les comptes : envoyés au compte
async function importLocalData() {
  try {
    const r = await migrateLocal();
    if (r.plants || r.sheets) {
      toast(`Ajouté à votre compte : ${r.plants} plante(s), ${r.sheets} fiche(s)`);
      render();
    }
  } catch { /* serveur injoignable : nouvel essai à la prochaine connexion */ }
}

// ---------- Démarrage ----------
fetch("api/status").then((r) => r.json()).then((s) => {
  $("#modeBadge").hidden = !s.mock;
}).catch(() => {});

if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

(async () => {
  try {
    currentUser = (await api("GET", "me")).name;
  } catch (e) {
    if (!(e instanceof AuthError)) {
      view.innerHTML = `<section class="empty-hero small"><h2>Serveur injoignable</h2>
        <p>Vérifiez que le serveur Floria est lancé, puis rechargez la page.</p></section>`;
      return;
    }
  }
  applyUser();
  await render();
  if (currentUser) importLocalData();
})();
