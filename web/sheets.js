// Page « Fiches » : toutes les fiches d'entretien, création, import et export (JSON).
import { db, care } from "./db.js";
import { FIELDS, TOXICITY, SCHEDULE, isEmpty, hasSchedule, scheduleValue, mountCare } from "./care.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------- Champs d'une fiche, dans l'ordre du JSON ----------
const KEYS = [
  "species", "commonName", ...FIELDS.filter((f) => f.key !== "tips").map((f) => f.key),
  "toxicity", "toxicityNote", "tips", ...SCHEDULE.map((f) => f.key),
];
const SCHEDULE_TYPE = new Map(SCHEDULE.map((f) => [f.key, f.type]));
const norm = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, "");

// Explications écrites en commentaire au-dessus de chaque champ du modèle
const GUIDE = {
  species: ["Nom scientifique de l'espèce : OBLIGATOIRE.",
    "Le même que celui affiché après l'identification. Ex. \"Ocimum basilicum\""],
  commonName: ["Nom courant. Ex. \"Basilic\""],
  exposure: ["Exposition : \"Plein soleil\", \"Soleil à mi-ombre\", \"Mi-ombre\" ou \"Ombre\" (ou un texte libre)"],
  watering: ["Conseil d'arrosage, en texte. Ex. \"Garder la terre fraîche, arroser le matin\""],
  soil: ["Sol / substrat. Ex. \"Terreau léger et drainant\""],
  temperature: ["Température, résistance au froid. Ex. \"Craint le froid, rentrer sous 10 °C\""],
  flowering: ["Période de floraison. Ex. \"Juillet à septembre\""],
  pruning: ["Conseil de taille. Ex. \"Pincer les tiges pour éviter la floraison\""],
  fertilizer: ["Conseil d'engrais. Ex. \"Engrais liquide toutes les 3 semaines\""],
  toxicity: ["Toxicité, une de ces valeurs :",
    "  \"none\" = non toxique        \"pets\" = toxique pour les animaux",
    "  \"humans\" = pour l'humain    \"all\" = pour l'humain et les animaux",
    "  \"unknown\" = je ne sais pas"],
  toxicityNote: ["Précision sur la toxicité. Ex. \"Baies et feuilles, troubles digestifs\""],
  tips: ["Conseils libres : rempotage, bouturage, maladies… Pour aller à la ligne, écrire \\n"],
  waterSummer: ["",
    "----- Calendrier d'entretien : utilisé pour les rappels -----",
    "Des NOMBRES sans guillemets, ou null si vous ne savez pas.",
    "Repris automatiquement quand vous suivez une plante de cette espèce.",
    "",
    "Arroser tous les N jours en été (avril à septembre). Ex. 3"],
  waterWinter: ["Arroser tous les N jours en hiver (octobre à mars). Ex. 7"],
  fertilizeEvery: ["Mettre de l'engrais tous les N jours. Ex. 14"],
  fertilizeFrom: ["Premier mois d'engrais : 1 = janvier, 2 = février … 12 = décembre. Ex. 3 (mars)"],
  fertilizeTo: ["Dernier mois d'engrais (1 à 12). Ex. 9 (septembre)"],
  repotMonth: ["Mois de rempotage, chaque année (1 à 12). Ex. 3 (mars)"],
  pruneMonth: ["Mois de taille, chaque année (1 à 12). Ex. 2 (février)"],
};

/** Modèle JSON vide, avec une explication en commentaire au-dessus de chaque champ. */
function templateText() {
  const lines = [
    "// Modèle de fiche d'entretien Floria",
    "// 1. Remplissez les valeurs. Laissez \"\" (texte) ou null (nombre) si vous ne savez pas.",
    "// 2. Les lignes qui commencent par // sont des explications : inutile de les effacer.",
    "// 3. Dans Floria : onglet Fiches, puis « Coller du JSON » (ou « Importer » pour un fichier .json).",
    "// Plusieurs fiches d'un coup : mettez-les entre [ ] en les séparant par une virgule.",
    "{",
  ];
  KEYS.forEach((k, i) => {
    for (const g of GUIDE[k] || []) lines.push(g ? `  // ${g}` : "");
    const value = k === "toxicity" ? "\"unknown\"" : SCHEDULE_TYPE.has(k) ? "null" : "\"\"";
    lines.push(`  "${k}": ${value}${i < KEYS.length - 1 ? "," : ""}`);
  });
  lines.push("}");
  return lines.join("\n");
}

// Retire les commentaires (// … et /* … */) et les virgules en trop, sans toucher au texte entre guillemets.
function relaxJson(text) {
  let out = "", inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inStr = false;
    } else if (c === '"') { inStr = true; out += c; }
    else if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; }
    else if (c === "/" && text[i + 1] === "*") { i = text.indexOf("*/", i + 2); if (i < 0) break; i++; }
    else out += c;
  }
  // Virgule juste avant } ou ] (hors texte : les guillemets ont été conservés tels quels)
  let res = ""; inStr = false;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (inStr) { res += c; if (c === "\\") res += out[++i] ?? ""; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; res += c; continue; }
    if (c === ",") {
      let j = i + 1;
      while (/\s/.test(out[j] || "")) j++;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    res += c;
  }
  return res;
}

// Toxicité : accepte la clé (« pets »), le libellé (« Toxique pour les animaux ») ou un texte libre
function parseToxicity(v) {
  const n = norm(v);
  if (!n) return "unknown";
  const exact = TOXICITY.find(([k, l]) => norm(k) === n || norm(l) === n);
  if (exact) return exact[0];
  const humans = /humain|homme|enfant/.test(n), pets = /animau|chat|chien|animal/.test(n);
  if (/^non|nontox|aucun/.test(n)) return "none";
  if (humans && pets) return "all";
  if (humans) return "humans";
  if (pets) return "pets";
  return /tox/.test(n) ? "all" : "unknown";
}

function download(name, content, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ---------- JSON et presse-papiers ----------
/** Fiche au format JSON « propre » : toutes les rubriques, dans l'ordre, sans champs internes. */
function jsonSheet(s) {
  const out = {};
  for (const k of KEYS) {
    out[k] = k === "toxicity" ? (s.toxicity || "unknown")
      : SCHEDULE_TYPE.has(k) ? (s[k] || null) : (s[k] || "");
  }
  return out;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);   // HTTPS ou localhost
    return true;
  } catch {
    // Secours (ex. téléphone en http://192.168…) : ancienne méthode
    const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
    ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { /* refusé */ }
    ta.remove();
    return ok;
  }
}

/** Copie le JSON ; si le navigateur refuse, l'affiche pour une copie manuelle. */
async function copyJson(data, box, toast, message) {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  if (await copyText(text)) { toast(message); box.innerHTML = ""; return; }
  box.innerHTML = `<div class="json-box"><p class="muted small">Copie automatique impossible : sélectionnez le texte puis copiez-le.</p>
    <textarea rows="10" readonly spellcheck="false">${esc(text)}</textarea></div>`;
  const ta = box.querySelector("textarea");
  ta.focus();
  ta.select();
}

// ---------- Noms d'espèces ----------
// Rattache « bellis perennis » ou « Bellis perennis L. » à l'espèce connue « Bellis perennis »
function canonicalSpecies(raw, known) {
  const name = String(raw || "").trim().replace(/\s+/g, " ");
  if (!name) return "";
  const low = name.toLowerCase();
  const match = known.find((k) => k.toLowerCase() === low)
    || known.find((k) => low.startsWith(k.toLowerCase() + " "));
  return match || name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

async function knownSpecies() {
  const [plants, sheets] = await Promise.all([db.all(), care.all().catch(() => [])]);
  const map = new Map();
  for (const p of plants) map.set(p.species.scientificName, p.species.commonNames[0] || "");
  for (const s of sheets) if (!map.get(s.species)) map.set(s.species, s.commonName || "");
  return map; // nom scientifique -> nom commun
}

/** Importe un fichier JSON. Renvoie { created, updated, skipped }. */
async function importFile(file) {
  return importText(await file.text());
}

/** Importe du JSON (fiche seule, liste de fiches ou sauvegarde complète), commentaires acceptés. */
async function importText(text) {
  let data;
  try { data = JSON.parse(relaxJson(text.replace(/^\uFEFF/, ""))); }
  catch { throw new Error("JSON invalide : vérifiez les guillemets, virgules et accolades"); }
  let records = Array.isArray(data) ? data : data.sheets || (data.species !== undefined ? [data] : []);
  records = records.filter((r) => r && typeof r === "object");
  if (!records.length) throw new Error("aucune fiche trouvée (il faut au moins « species »)");
  if (records.every((r) => !String(r.species ?? "").trim())) throw new Error("« species » est vide : indiquez le nom scientifique");
  records = records.map((r) => ({ ...r, toxicity: r.toxicity ? parseToxicity(r.toxicity) : "unknown" }));

  const known = [...(await knownSpecies()).keys()];
  const result = { created: 0, updated: 0, skipped: 0 };
  for (const rec of records) {
    const species = canonicalSpecies(rec.species, known);
    if (!species) { result.skipped++; continue; }
    const existing = await care.get(species);
    const incoming = {};
    for (const k of KEYS) {
      if (k === "species" || k === "toxicity" || rec[k] == null || rec[k] === "") continue;
      const type = SCHEDULE_TYPE.get(k);
      const v = type ? scheduleValue(type, rec[k]) : String(rec[k]).trim();
      if (v !== "") incoming[k] = v;
    }
    if (rec.toxicity && rec.toxicity !== "unknown") incoming.toxicity = rec.toxicity;
    // Les champs vides du fichier ne remplacent pas ce qui existe déjà
    const sheet = { ...(existing || {}), ...incoming, species };
    if (isEmpty(sheet)) { result.skipped++; continue; }
    await care.put(sheet);
    existing ? result.updated++ : result.created++;
    if (!known.includes(species)) known.push(species);
  }
  return result;
}

// ---------- Vues ----------
export async function renderSheetsList(view, { toast }) {
  let sheets;
  try {
    sheets = await care.all();
  } catch (err) {
    view.innerHTML = `<section class="empty-hero small"><h2>Fiches indisponibles</h2>
      <p>${esc(err.message)}. Vérifiez que le serveur Floria est lancé, puis rechargez la page.</p></section>`;
    return;
  }
  const names = await knownSpecies();
  sheets.sort((a, b) => (a.commonName || a.species).localeCompare(b.commonName || b.species, "fr"));
  const missing = [...names.keys()].filter((s) => !sheets.some((c) => c.species === s));

  view.innerHTML = `
    <section class="sheets">
      <div class="sheet-tools">
        <button class="btn primary small" data-sh="new">Nouvelle fiche</button>
        <button class="btn ghost small" data-sh="import">Importer</button>
        <button class="btn ghost small" data-sh="paste">Coller du JSON</button>
        <details class="menu">
          <summary class="btn ghost small">Exporter</summary>
          <div>
            <button data-sh="copy-template">Copier le modèle (avec explications)</button>
            <button data-sh="template">Télécharger le modèle (.json)</button>
            <button data-sh="copy-all" ${sheets.length ? "" : "disabled"}>Copier toutes les fiches</button>
            <button data-sh="json" ${sheets.length ? "" : "disabled"}>Sauvegarde de toutes les fiches (.json)</button>
          </div>
        </details>
      </div>
      <input type="file" id="importInput" accept=".json,.jsonc,.txt,application/json" hidden>

      <form class="new-sheet" id="pasteForm" hidden>
        <label>Collez une fiche (ou une liste de fiches) au format JSON
          <textarea name="json" rows="10" spellcheck="false" placeholder='{ "species": "Ocimum basilicum", "commonName": "Basilic", "waterSummer": 3 }'></textarea></label>
        <p class="muted small">Collez le modèle rempli : les commentaires <code>//</code> sont ignorés.
          Pas de modèle ? <button type="button" class="link" data-sh="copy-template">Copier le modèle avec explications</button>.
          Une fiche existante est mise à jour, sans effacer ce que vous laissez vide.</p>
        <div class="row-end">
          <button type="button" class="btn ghost small" data-sh="paste-cancel">Annuler</button>
          <button class="btn primary small">Importer</button>
        </div>
      </form>
      <div id="jsonBox"></div>

      <form class="new-sheet" id="newSheet" hidden>
        <label>Nom scientifique de l'espèce
          <input name="species" list="speciesList" required placeholder="Ex. Ocimum basilicum" autocomplete="off"></label>
        <label>Nom commun <small class="muted">(facultatif)</small>
          <input name="commonName" placeholder="Ex. Basilic" autocomplete="off"></label>
        <datalist id="speciesList">${missing.map((s) => `<option value="${esc(s)}">${esc(names.get(s))}</option>`).join("")}</datalist>
        <div class="row-end">
          <button type="button" class="btn ghost small" data-sh="cancel">Annuler</button>
          <button class="btn primary small">Créer</button>
        </div>
      </form>

      ${sheets.length ? `
        <div class="search"><input type="search" id="q" placeholder="Rechercher une fiche" autocomplete="off">
          <span class="count">${sheets.length} fiche${sheets.length > 1 ? "s" : ""}</span></div>
        <ul class="sheet-list" id="list"></ul>` : `
        <div class="empty-hero small">
          <h2>Aucune fiche d'entretien</h2>
          <p>Créez une fiche, ou copiez le modèle JSON (menu « Exporter »), remplissez-le en suivant les explications, puis « Coller du JSON ».</p>
        </div>`}

      ${missing.length && sheets.length ? `<p class="muted small">${missing.length} espèce${missing.length > 1 ? "s" : ""} de votre herbier sans fiche.</p>` : ""}
    </section>`;

  const list = view.querySelector("#list");
  const draw = (q = "") => {
    if (!list) return;
    const n = q.toLowerCase().trim();
    const items = sheets.filter((s) => `${s.species} ${s.commonName || ""}`.toLowerCase().includes(n));
    list.innerHTML = items.map((s) => {
      const filled = FIELDS.filter((f) => s[f.key]).length + (s.toxicity && s.toxicity !== "unknown" ? 1 : 0)
        + (hasSchedule(s) ? 1 : 0);
      return `
        <li><a href="#/fiche/${encodeURIComponent(s.species)}">
          <span><strong>${esc(s.commonName || s.species)}</strong>
          ${s.commonName ? `<em>${esc(s.species)}</em>` : ""}</span>
          <small class="muted">${filled}/${FIELDS.length + 2} rubriques</small>
        </a></li>`;
    }).join("") || `<li class="muted center">Aucun résultat</li>`;
  };
  draw();
  view.querySelector("#q")?.addEventListener("input", (e) => draw(e.target.value));

  const input = view.querySelector("#importInput");
  input.addEventListener("change", async () => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    try {
      const r = await importFile(file);
      toast(`Import : ${r.created} créée(s), ${r.updated} mise(s) à jour${r.skipped ? `, ${r.skipped} ignorée(s)` : ""}`);
      renderSheetsList(view, { toast });
    } catch (e) {
      toast(`Import impossible : ${e.message}`);
    }
  });

  const pasteForm = view.querySelector("#pasteForm");
  pasteForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await importText(pasteForm.json.value.trim(), "collé.json");
      toast(`Import : ${r.created} créée(s), ${r.updated} mise(s) à jour${r.skipped ? `, ${r.skipped} ignorée(s)` : ""}`);
      renderSheetsList(view, { toast });
    } catch (err) {
      toast(`Import impossible : ${err.message}`);
    }
  });

  const form = view.querySelector("#newSheet");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const species = canonicalSpecies(form.species.value, [...names.keys()]);
    if (!species) return;
    const existing = await care.get(species);
    if (!existing) {
      // Fiche vide créée à la première sauvegarde du formulaire
      sessionStorage.setItem("floria.newCommonName", form.commonName.value.trim() || names.get(species) || "");
    }
    location.hash = `#/fiche/${encodeURIComponent(species)}`;
  });

  view.querySelector(".sheet-tools").parentElement.onclick = async (e) => {
    const act = e.target.closest("[data-sh]")?.dataset.sh;
    if (!act) return;
    if (act === "new") { form.hidden = false; pasteForm.hidden = true; form.species.focus(); }
    else if (act === "cancel") form.hidden = true;
    else if (act === "import") input.click();
    else if (act === "paste") { pasteForm.hidden = false; form.hidden = true; pasteForm.json.focus(); }
    else if (act === "paste-cancel") pasteForm.hidden = true;
    else if (act === "copy-template") await copyJson(templateText(), view.querySelector("#jsonBox"), toast, "Modèle copié, avec ses explications");
    else if (act === "copy-all") await copyJson(sheets.map(jsonSheet), view.querySelector("#jsonBox"), toast, "Toutes les fiches copiées");
    else if (act === "json") download("fiches-entretien.json",
      JSON.stringify({ app: "floria", version: 1, exportedAt: new Date().toISOString(), sheets: sheets.map(jsonSheet) }, null, 2),
      "application/json");
    else if (act === "template") download("modele-fiche-entretien.json", templateText(), "application/json");
    e.target.closest("details")?.removeAttribute("open");
  };
}

/** Page d'une fiche (lecture / modification), accessible sans passer par une plante. */
export async function renderSheetPage(view, species, { toast }) {
  const names = await knownSpecies();
  const pending = sessionStorage.getItem("floria.newCommonName");
  sessionStorage.removeItem("floria.newCommonName");
  const sheet = await care.get(species).catch(() => null);
  const commonName = sheet?.commonName || pending || names.get(species) || "";
  const plants = (await db.all()).filter((p) => p.species.scientificName === species);

  view.innerHTML = `
    <article class="sheet">
      <header class="sheet-head standalone">
        <h2>${esc(commonName || species)}</h2>
        ${commonName ? `<p class="latin"><em>${esc(species)}</em></p>` : ""}
        ${plants.length ? `<p class="aka">${plants.length} plante${plants.length > 1 ? "s" : ""} dans votre herbier :
          ${plants.map((p) => `<a href="#/plant/${esc(p.id)}">${esc(p.nickname || new Date(p.createdAt).toLocaleDateString("fr-FR"))}</a>`).join(", ")}</p>` : ""}
        <button class="btn ghost small" data-sh="copy-one">Copier le JSON</button>
      </header>
      <div id="jsonBox"></div>
      <section class="block care"><h3>Entretien</h3><div id="care"></div></section>
    </article>`;
  view.querySelector("[data-sh=copy-one]").onclick = async () => {
    const current = await care.get(species).catch(() => null);
    await copyJson(jsonSheet(current || { species, commonName }), view.querySelector("#jsonBox"), toast, "Fiche copiée");
  };
  await mountCare(view.querySelector("#care"), species, toast, { commonName });
  // Nouvelle fiche : ouvrir directement le formulaire
  if (!sheet) view.querySelector("[data-care=edit]")?.click();
}
