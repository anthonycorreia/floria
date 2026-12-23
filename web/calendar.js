// Onglet « Calendrier » : vue mensuelle des rappels, tâches du jour, conseil du jour.
import { db, care } from "./db.js";
import {
  TASKS, agenda, dueToday, markDone, snooze, startOfDay, addDays, dayKey, fromKey, relative,
} from "./schedule.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const plantName = (e) => e.nickname || e.species.commonNames[0] || e.species.scientificName;

// Mois affiché et jour sélectionné (gardés entre deux rendus)
const ui = { month: null, selected: null };

/** Nombre de tâches en retard ou du jour (pour le badge de l'onglet). */
export async function dueCount() {
  return dueToday(await db.all()).length;
}

export async function renderCalendar(view, { toast, blobUrl, onChange }) {
  const today = startOfDay(new Date());
  ui.month ??= new Date(today.getFullYear(), today.getMonth(), 1);
  ui.selected ??= dayKey(today);

  const entries = await db.all();
  const followed = entries.filter((e) => e.reminders?.enabled);
  const sheets = new Map((await care.all().catch(() => [])).map((c) => [c.species, c]));

  if (!followed.length) {
    view.innerHTML = `
      <section class="empty-hero small">
        <h2>Aucune plante suivie</h2>
        <p>Ouvrez une plante de votre herbier et touchez « Suivre cette plante » pour planifier arrosage, engrais, rempotage et taille.</p>
        <a class="btn primary" href="#/herbier">Ouvrir mon herbier</a>
      </section>`;
    return;
  }

  // Grille du mois (semaines commençant le lundi)
  const first = ui.month;
  const gridStart = addDays(first, -((first.getDay() + 6) % 7));
  const gridEnd = addDays(gridStart, 41);
  const byDay = new Map();
  for (const it of agenda(followed, gridStart, gridEnd, today)) {
    const k = dayKey(it.date);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(it);
  }
  // Les tâches en retard s'affichent aujourd'hui
  const due = dueToday(followed, today);
  byDay.set(dayKey(today), [...due, ...(byDay.get(dayKey(today)) || []).filter((it) =>
    !due.some((d) => d.entry === it.entry && d.type === it.type))]);

  const cells = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) {
    const k = dayKey(d);
    const types = [...new Set((byDay.get(k) || []).map((it) => it.type))];
    cells.push(`
      <button class="day ${d.getMonth() !== first.getMonth() ? "out" : ""} ${k === dayKey(today) ? "today" : ""} ${k === ui.selected ? "sel" : ""}"
        data-cal="day" data-day="${k}" aria-label="${d.toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}">
        <span>${d.getDate()}</span>
        <i>${types.map((t) => `<b style="background:${TASKS[t].color}"></b>`).join("")}</i>
      </button>`);
  }

  // Tâches du jour sélectionné
  const selDate = fromKey(ui.selected);
  const isToday = ui.selected === dayKey(today);
  const list = byDay.get(ui.selected) ?? agenda(followed, selDate, selDate, today);
  const taskItem = (it) => {
    const e = it.entry;
    const sheet = sheets.get(e.species.scientificName);
    const tip = sheet?.[TASKS[it.type].careField];
    const img = e.photos[0] ? blobUrl(e.photos[0].blob) : e.species.images[0]?.url;
    const late = isToday && it.date < today;
    return `
      <li class="task-item" style="--task:${TASKS[it.type].color}">
        <a class="thumb" href="#/plant/${esc(e.id)}">${img ? `<img src="${esc(img)}" alt="">` : ""}</a>
        <div class="info">
          <strong>${TASKS[it.type].verb} · ${esc(plantName(e))}</strong>
          ${late ? `<small class="late">${relative(it.date, today)}</small>` : ""}
          ${tip ? `<p>${esc(tip)}</p>` : ""}
        </div>
        ${isToday ? `<div class="acts">
          <button class="btn primary small" data-cal="done" data-id="${esc(e.id)}" data-type="${it.type}">Fait</button>
          <button class="btn ghost small" data-cal="snooze" data-id="${esc(e.id)}" data-type="${it.type}">Demain</button>
        </div>` : ""}
      </li>`;
  };

  // Conseil du jour : un conseil de vos fiches, différent chaque jour
  const tips = followed.flatMap((e) => {
    const s = sheets.get(e.species.scientificName);
    return s?.tips ? [{ e, text: s.tips }] : [];
  });
  const tip = tips.length ? tips[Math.floor(today / 86400000) % tips.length] : null;

  const title = first.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const selLabel = isToday ? "Aujourd'hui"
    : selDate.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });

  view.innerHTML = `
    <section class="calendar">
      ${tip ? `
      <aside class="tip-card">
        <small>Conseil du jour · ${esc(plantName(tip.e))}</small>
        <p>${esc(tip.text)}</p>
      </aside>` : ""}

      <div class="cal-head">
        <button class="icon-btn" data-cal="prev" aria-label="Mois précédent"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>
        <h2>${title}</h2>
        <button class="icon-btn" data-cal="next" aria-label="Mois suivant"><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button>
      </div>
      <div class="cal-grid">
        ${["L", "M", "M", "J", "V", "S", "D"].map((d) => `<span class="dow">${d}</span>`).join("")}
        ${cells.join("")}
      </div>
      <div class="legend">${Object.values(TASKS).map((t) =>
        `<span><b style="background:${t.color}"></b>${t.label}</span>`).join("")}</div>

      <h3 class="section-title">${selLabel}</h3>
      ${list.length ? `<ul class="task-list">${list.map(taskItem).join("")}</ul>`
        : `<p class="muted">${isToday ? "Rien à faire aujourd'hui. Profitez de vos plantes !" : "Aucun rappel ce jour-là."}</p>`}
      ${!isToday ? `<button class="btn ghost small" data-cal="today">Revenir à aujourd'hui</button>` : ""}
    </section>`;

  view.onclick = async (e) => {
    const btn = e.target.closest("[data-cal]");
    if (!btn) return;
    const act = btn.dataset.cal;
    if (act === "prev" || act === "next") {
      ui.month = new Date(ui.month.getFullYear(), ui.month.getMonth() + (act === "next" ? 1 : -1), 1);
    } else if (act === "day") {
      ui.selected = btn.dataset.day;
    } else if (act === "today") {
      ui.selected = dayKey(today);
      ui.month = new Date(today.getFullYear(), today.getMonth(), 1);
    } else if (act === "done" || act === "snooze") {
      const entry = await db.get(btn.dataset.id);
      const t = entry.reminders.tasks[btn.dataset.type];
      if (act === "done") markDone(t, today); else snooze(t, today);
      await db.put(entry);
      toast(act === "done" ? `${TASKS[btn.dataset.type].label} noté` : "Reporté à demain");
    }
    await renderCalendar(view, { toast, blobUrl, onChange });
    onChange?.();
  };
}

