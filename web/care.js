// Fiches d'entretien rédigées à la main, une par espèce.
import { care } from "./db.js";
import { MONTHS } from "./schedule.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const ICONS = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  drop: '<path d="M12 3c3.5 4.5 6 7.8 6 11a6 6 0 01-12 0c0-3.2 2.5-6.5 6-11z"/>',
  soil: '<path d="M3 10h18M3 15h18M3 20h18"/><path d="M12 10V4m0 2c-2 0-3.5-1-4-2.5 2 0 3.5.8 4 2.5zm0 0c2 0 3.5-1 4-2.5-2 0-3.5.8-4 2.5z"/>',
  temp: '<path d="M10 14V5a2 2 0 014 0v9a4 4 0 11-4 0z"/><path d="M12 9v7"/>',
  alert: '<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17v.5"/>',
  flower: '<circle cx="12" cy="9" r="2.5"/><path d="M12 6.5c0-2 1-3.5 2.5-3.5S16 5.5 14.4 7.6M14.5 9.5c2 0 3.5 1 3.5 2.5s-2.5 1.5-4.6-.1M9.5 9.5c-2 0-3.5 1-3.5 2.5s2.5 1.5 4.6-.1M9.6 7.6C8 5.5 8 3 9.5 3S12 4.5 12 6.5"/><path d="M12 11.5V21"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.5 7.5L20 18M8.5 16.5L20 6"/>',
  leaf: '<path d="M5 19c0-9 5-14 15-14 0 10-5 15-14 15"/><path d="M5 19l8-8"/>',
  note: '<path d="M5 4h14v16H5z"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  cal: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

export const EXPOSURES = ["Plein soleil", "Soleil à mi-ombre", "Mi-ombre", "Ombre"];
export const TOXICITY = [
  ["none", "Non toxique"],
  ["pets", "Toxique pour les animaux"],
  ["humans", "Toxique pour l'humain"],
  ["all", "Toxique pour l'humain et les animaux"],
  ["unknown", "Je ne sais pas"],
];

// Champs de la fiche : clé, libellé, icône, type, aide à la saisie
export const FIELDS = [
  { key: "exposure", label: "Exposition", icon: "sun", type: "select", options: EXPOSURES },
  { key: "watering", label: "Arrosage", icon: "drop", hint: "Ex. 1 fois par semaine en été, très peu en hiver" },
  { key: "soil", label: "Sol / substrat", icon: "soil", hint: "Ex. terreau drainant, sol calcaire" },
  { key: "temperature", label: "Température", icon: "temp", hint: "Ex. résiste jusqu'à -15 °C, rentrer l'hiver" },
  { key: "flowering", label: "Floraison", icon: "flower", hint: "Ex. de mars à octobre" },
  { key: "pruning", label: "Taille", icon: "scissors", hint: "Ex. couper les fleurs fanées" },
  { key: "fertilizer", label: "Engrais", icon: "leaf", hint: "Ex. engrais liquide tous les 15 jours au printemps" },
  { key: "tips", label: "Conseils", icon: "note", type: "textarea", hint: "Rempotage, multiplication, maladies fréquentes…" },
];

// Calendrier d'entretien : valeurs chiffrées reprises par les rappels quand on suit une plante
export const SCHEDULE = [
  { key: "waterSummer", label: "Arrosage été (jours)", type: "days" },
  { key: "waterWinter", label: "Arrosage hiver (jours)", type: "days" },
  { key: "fertilizeEvery", label: "Engrais (jours)", type: "days" },
  { key: "fertilizeFrom", label: "Engrais à partir de", type: "month" },
  { key: "fertilizeTo", label: "Engrais jusqu'à", type: "month" },
  { key: "repotMonth", label: "Mois de rempotage", type: "month" },
  { key: "pruneMonth", label: "Mois de taille", type: "month" },
];
export const hasSchedule = (sheet) => !!sheet && SCHEDULE.some((f) => sheet[f.key]);

/** Convertit une valeur saisie ou importée (« 3 », « mars », « 03 ») en nombre, ou "" si vide/invalide. */
export function scheduleValue(type, raw) {
  const v = String(raw ?? "").trim().toLowerCase();
  if (!v) return "";
  let n = Number(v);
  if (type === "month" && !Number.isInteger(n)) {
    const plain = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    n = MONTHS.findIndex((m) => plain(m).startsWith(plain(v).slice(0, 4)) && plain(v).length >= 3) + 1;
  }
  if (!Number.isFinite(n) || n < 1) return "";
  return type === "month" ? (n <= 12 ? Math.round(n) : "") : Math.min(365, Math.round(n));
}

export const isEmpty = (sheet) => !sheet || (![...FIELDS.map((f) => f.key), "toxicityNote"]
  .some((k) => sheet[k]) && (!sheet.toxicity || sheet.toxicity === "unknown") && !hasSchedule(sheet));

function scheduleText(s) {
  const m = (n) => MONTHS[n - 1];
  const parts = [];
  if (s.waterSummer || s.waterWinter) {
    parts.push(`Arrosage tous les ${s.waterSummer || s.waterWinter} j en été, ${s.waterWinter || s.waterSummer} j en hiver`);
  }
  if (s.fertilizeEvery) {
    const from = m(s.fertilizeFrom || 3);
    parts.push(`Engrais tous les ${s.fertilizeEvery} j, ${/^[aeiou]/.test(from) ? "d'" : "de "}${from} à ${m(s.fertilizeTo || 9)}`);
  }
  if (s.repotMonth) parts.push(`Rempotage en ${m(s.repotMonth)}`);
  if (s.pruneMonth) parts.push(`Taille en ${m(s.pruneMonth)}`);
  return parts.join("\n");
}

function viewHtml(sheet) {
  const tox = TOXICITY.find(([k]) => k === sheet.toxicity);
  const toxHtml = tox && tox[0] !== "unknown" ? `
    <div class="care-tox ${tox[0] === "none" ? "safe" : "danger"}">
      ${icon("alert")}<div><strong>${esc(tox[1])}</strong>
      ${sheet.toxicityNote ? `<p>${esc(sheet.toxicityNote)}</p>` : ""}</div>
    </div>` : "";
  const rows = FIELDS.filter((f) => sheet[f.key]).map((f) => `
    <div class="care-row ${f.type === "textarea" ? "wide" : ""}">
      <span class="care-icon">${icon(f.icon)}</span>
      <div><dt>${f.label}</dt><dd>${esc(sheet[f.key])}</dd></div>
    </div>`).join("");
  const sched = scheduleText(sheet);
  const schedRow = sched ? `
    <div class="care-row wide">
      <span class="care-icon">${icon("cal")}</span>
      <div><dt>Calendrier d'entretien</dt><dd>${esc(sched)}</dd></div>
    </div>` : "";
  const date = sheet.updatedAt ? new Date(sheet.updatedAt).toLocaleDateString("fr-FR") : "";
  return `
    ${toxHtml}
    <dl class="care-grid">${rows}${schedRow}</dl>
    <div class="care-foot">
      <span class="muted small">${date ? `Modifiée le ${date}` : ""}</span>
      <button class="btn ghost small" data-care="edit">Modifier</button>
    </div>`;
}

function formHtml(sheet = {}) {
  sheet ??= {};
  const num = (k) => `<input type="number" name="${k}" value="${sheet[k] || ""}" min="1" max="365" inputmode="numeric" placeholder="—">`;
  const month = (k) => `<select name="${k}"><option value="">—</option>${MONTHS.map((m, i) =>
    `<option value="${i + 1}" ${Number(sheet[k]) === i + 1 ? "selected" : ""}>${m}</option>`).join("")}</select>`;
  const field = (f) => {
    const v = sheet[f.key] || "";
    let input;
    if (f.type === "select") {
      const opts = v && !f.options.includes(v) ? [...f.options, v] : f.options;
      input = `<select name="${f.key}"><option value="">—</option>
        ${opts.map((o) => `<option ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
    } else if (f.type === "textarea") {
      input = `<textarea name="${f.key}" rows="3" placeholder="${esc(f.hint)}">${esc(v)}</textarea>`;
    } else {
      input = `<input name="${f.key}" value="${esc(v)}" placeholder="${esc(f.hint)}" autocomplete="off">`;
    }
    return `<label class="care-field"><span>${icon(f.icon)}${f.label}</span>${input}</label>`;
  };
  return `
    <form class="care-form">
      ${FIELDS.slice(0, 1).map(field).join("")}
      <label class="care-field"><span>${icon("alert")}Toxicité</span>
        <select name="toxicity">
          ${TOXICITY.map(([k, l]) => `<option value="${k}" ${k === (sheet.toxicity || "unknown") ? "selected" : ""}>${l}</option>`).join("")}
        </select>
        <input name="toxicityNote" value="${esc(sheet.toxicityNote || "")}" placeholder="Précision : quelles parties, symptômes…" autocomplete="off">
      </label>
      ${FIELDS.slice(1).map(field).join("")}
      <fieldset class="care-sched">
        <legend>${icon("cal")}Calendrier d'entretien</legend>
        <p class="muted small">Repris automatiquement quand vous suivez une plante de cette espèce.</p>
        <p>Arrosage tous les ${num("waterSummer")} jours en été, ${num("waterWinter")} jours en hiver</p>
        <p>Engrais tous les ${num("fertilizeEvery")} jours, de ${month("fertilizeFrom")} à ${month("fertilizeTo")}</p>
        <p>Rempotage en ${month("repotMonth")}</p>
        <p>Taille en ${month("pruneMonth")}</p>
      </fieldset>
      <div class="care-actions">
        ${isEmpty(sheet) ? "" : `<button type="button" class="btn danger small" data-care="delete">Supprimer la fiche</button>`}
        <span class="spacer"></span>
        <button type="button" class="btn ghost small" data-care="cancel">Annuler</button>
        <button type="submit" class="btn primary small">Enregistrer</button>
      </div>
    </form>`;
}

/**
 * Affiche la fiche d'entretien d'une espèce dans `el` (lecture, création, modification).
 * @param {HTMLElement} el      conteneur
 * @param {string} species      nom scientifique (clé de la fiche)
 * @param {(msg:string)=>void} toast
 * @param {{commonName?: string}} meta  nom commun à mémoriser avec la fiche
 */
export async function mountCare(el, species, toast = () => {}, meta = {}) {
  let sheet;
  try {
    sheet = await care.get(species);
  } catch (err) {
    el.innerHTML = `<p class="muted">${esc(err.message)}. Vérifiez que le serveur Floria est lancé.</p>`;
    return;
  }

  const show = (mode) => {
    if (mode === "edit") {
      el.innerHTML = formHtml(sheet);
      el.querySelector("input, select, textarea")?.focus({ preventScroll: true });
    } else if (isEmpty(sheet)) {
      el.innerHTML = `
        <div class="care-empty">
          <p class="muted">Pas encore de fiche d'entretien pour cette espèce.</p>
          <button class="btn primary small" data-care="edit">Créer la fiche</button>
        </div>`;
    } else {
      el.innerHTML = viewHtml(sheet);
    }
  };

  el.addEventListener("click", async (e) => {
    const act = e.target.closest("[data-care]")?.dataset.care;
    if (act === "edit") show("edit");
    else if (act === "cancel") show("view");
    else if (act === "delete" && confirm("Supprimer la fiche d'entretien de cette espèce ?")) {
      try {
        await care.remove(species);
      } catch (err) {
        toast(`Suppression impossible : ${err.message}`);
        return;
      }
      sheet = null;
      toast("Fiche d'entretien supprimée");
      show("view");
    }
  });

  el.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = Object.fromEntries([...new FormData(e.target)].map(([k, v]) => [k, String(v).trim()]));
    for (const f of SCHEDULE) data[f.key] = scheduleValue(f.type, data[f.key]);
    data.species = species;
    data.commonName = sheet?.commonName || meta.commonName || "";
    // En cas d'échec, le formulaire reste ouvert : rien de ce qui a été saisi n'est perdu
    try {
      if (isEmpty(data)) {
        await care.remove(species);
        sheet = null;
      } else {
        sheet = await care.put(data);
      }
    } catch (err) {
      toast(`Enregistrement impossible : ${err.message}`);
      return;
    }
    toast("Fiche d'entretien enregistrée");
    show("view");
  });

  show("view");
}
