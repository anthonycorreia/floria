// Section « Rappels » d'une plante de l'herbier : réglage des tâches d'entretien.
import { TASKS, MONTHS, remindersFromSheet, nextDue, relative, markDone, dayKey } from "./schedule.js";
import { care } from "./db.js";

const monthSelect = (name, value) => `<select name="${name}">${MONTHS.map((m, i) =>
  `<option value="${i + 1}" ${Number(value) === i + 1 ? "selected" : ""}>${m}</option>`).join("")}</select>`;
const num = (name, value) =>
  `<input type="number" name="${name}" value="${value}" min="1" max="365" inputmode="numeric">`;
const dateInput = (name, value) =>
  `<input type="date" name="${name}" value="${value || ""}" max="${dayKey(new Date())}">`;

function taskHtml(type, t) {
  const meta = TASKS[type];
  let body = "";
  if (type === "water") {
    body = `<p>Tous les ${num("summer", t.summer)} jours en été <small>(avril à septembre)</small></p>
            <p>Tous les ${num("winter", t.winter)} jours en hiver</p>`;
  } else if (type === "fertilize") {
    body = `<p>Tous les ${num("every", t.every)} jours,</p>
            <p>de ${monthSelect("from", t.from)} à ${monthSelect("to", t.to)}</p>`;
  } else {
    body = `<p>Chaque année en ${monthSelect("month", t.month)}</p>`;
  }
  const due = nextDue(type, t);
  return `
    <fieldset class="task ${t.on ? "on" : ""}" data-task="${type}" style="--task:${meta.color}">
      <label class="task-head">
        <input type="checkbox" name="on" ${t.on ? "checked" : ""}>
        <span class="dot"></span><strong>${meta.label}</strong>
        ${due ? `<span class="next">${relative(due)}</span>` : ""}
      </label>
      <div class="task-body">
        ${body}
        <p class="last">Dernière fois : ${dateInput("lastDone", t.lastDone)}
          <button type="button" class="btn ghost small" data-rem="done">Fait aujourd'hui</button></p>
      </div>
    </fieldset>`;
}

/**
 * @param {HTMLElement} el
 * @param {object} entry      plante de l'herbier
 * @param {() => Promise} save enregistre l'entrée
 */
export function mountReminders(el, entry, save, toast = () => {}) {
  const draw = () => {
    const r = entry.reminders;
    if (!r?.enabled) {
      el.innerHTML = `
        <div class="care-empty">
          <p class="muted">Suivez cette plante pour recevoir des rappels d'arrosage, d'engrais, de rempotage et de taille.</p>
          <button class="btn primary small" data-rem="enable">Suivre cette plante</button>
        </div>`;
      return;
    }
    el.innerHTML = `
      <form class="reminders">
        <label class="nickname">Surnom <input name="nickname" value="${(entry.nickname || "").replace(/"/g, "&quot;")}"
          placeholder="Ex. Basilic du balcon" autocomplete="off"></label>
        <p class="rem-source muted small">${r.fromSheet
          ? "Valeurs reprises de la fiche d'entretien. Vous pouvez les modifier ici pour cette plante."
          : "La fiche de cette espèce n'a pas de calendrier d'entretien : valeurs par défaut, modifiables."}</p>
        ${Object.entries(r.tasks).map(([type, t]) => taskHtml(type, t)).join("")}
        <div class="rem-actions">
          <button type="button" class="btn ghost small" data-rem="resync">Reprendre les valeurs de la fiche</button>
          <button type="button" class="btn ghost small stop" data-rem="disable">Ne plus suivre</button>
        </div>
      </form>`;
  };

  el.addEventListener("click", async (e) => {
    const act = e.target.closest("[data-rem]")?.dataset.rem;
    if (!act) return;
    if (act === "enable" || act === "resync") {
      const sheet = await care.get(entry.species.scientificName).catch(() => null);
      if (act === "resync" && !remindersFromSheet(sheet).fromSheet) {
        toast("La fiche n'a pas de calendrier d'entretien à reprendre");
        return;
      }
      entry.reminders = remindersFromSheet(sheet, entry.reminders);
      await save();
      toast(act === "resync" ? "Valeurs de la fiche reprises"
        : entry.reminders.fromSheet ? "Suivi activé avec les valeurs de la fiche" : "Suivi activé");
    } else if (act === "disable") {
      if (!confirm("Ne plus suivre cette plante ? Ses rappels disparaîtront du calendrier.")) return;
      entry.reminders.enabled = false;
      await save(); toast("Rappels désactivés");
    } else if (act === "done") {
      const type = e.target.closest("[data-task]").dataset.task;
      markDone(entry.reminders.tasks[type]);
      await save(); toast(`${TASKS[type].label} noté`);
    }
    draw();
  });

  el.addEventListener("change", async (e) => {
    const input = e.target;
    if (input.name === "nickname") {
      entry.nickname = input.value.trim();
    } else {
      const fs = input.closest("[data-task]");
      if (!fs) return;
      const t = entry.reminders.tasks[fs.dataset.task];
      if (input.type === "checkbox") t.on = input.checked;
      else if (input.name === "lastDone") { t.lastDone = input.value || null; t.snoozeUntil = null; }
      else t[input.name] = Number(input.value);
    }
    await save();
    draw();
  });

  draw();
}
