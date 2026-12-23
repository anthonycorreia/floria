// Logique de planification des rappels (sans interface).
// Fonctions pures : réutilisables telles quelles par la future app mobile
// pour programmer les notifications locales (Capacitor LocalNotifications).

export const TASKS = {
  water:     { label: "Arrosage",  verb: "Arroser",   color: "#3b82c4", careField: "watering" },
  fertilize: { label: "Engrais",   verb: "Fertiliser", color: "#5d9a4a", careField: "fertilizer" },
  repot:     { label: "Rempotage", verb: "Rempoter",  color: "#a0703c", careField: "soil" },
  prune:     { label: "Taille",    verb: "Tailler",   color: "#8a5bb0", careField: "pruning" },
};

export const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet",
  "août", "septembre", "octobre", "novembre", "décembre"];

// Été = avril à septembre (fréquence d'arrosage « été »), hiver = le reste.
const SUMMER = new Set([4, 5, 6, 7, 8, 9]);

export function defaultReminders() {
  return {
    enabled: true,
    tasks: {
      water:     { on: true,  summer: 3, winter: 7, lastDone: null },
      fertilize: { on: false, every: 14, from: 3, to: 9, lastDone: null },
      repot:     { on: false, month: 3, lastDone: null },
      prune:     { on: false, month: 2, lastDone: null },
    },
  };
}

/**
 * Rappels construits à partir du calendrier d'entretien d'une fiche.
 * Les tâches sans valeur dans la fiche gardent les valeurs par défaut (arrosage actif, le reste inactif).
 * Les dates « dernière fois » d'un suivi précédent sont conservées.
 */
export function remindersFromSheet(sheet, previous) {
  const r = defaultReminders();
  const t = r.tasks, s = sheet || {};
  const n = (v) => Number(v) || 0;
  if (n(s.waterSummer) || n(s.waterWinter)) {
    t.water.summer = n(s.waterSummer) || n(s.waterWinter);
    t.water.winter = n(s.waterWinter) || n(s.waterSummer);
  }
  if (n(s.fertilizeEvery)) {
    Object.assign(t.fertilize, { on: true, every: n(s.fertilizeEvery) });
    if (n(s.fertilizeFrom)) t.fertilize.from = n(s.fertilizeFrom);
    if (n(s.fertilizeTo)) t.fertilize.to = n(s.fertilizeTo);
  }
  if (n(s.repotMonth)) Object.assign(t.repot, { on: true, month: n(s.repotMonth) });
  if (n(s.pruneMonth)) Object.assign(t.prune, { on: true, month: n(s.pruneMonth) });
  for (const [type, task] of Object.entries(t)) {
    const old = previous?.tasks?.[type];
    if (old?.lastDone) { task.lastDone = old.lastDone; task.history = old.history; }
  }
  r.fromSheet = [n(s.waterSummer), n(s.waterWinter), n(s.fertilizeEvery), n(s.repotMonth), n(s.pruneMonth)].some(Boolean);
  return r;
}

// ---------- Dates (au jour près, heure locale) ----------
export const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return startOfDay(x); };
export const dayKey = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
};
export const fromKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
export const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 86400000);

const month = (d) => d.getMonth() + 1;
const inRange = (m, from, to) => (from <= to ? m >= from && m <= to : m >= from || m <= to);

// Premier jour d'un mois actif à partir de `d` (inclus)
function nextActiveDay(d, from, to) {
  let x = startOfDay(d);
  for (let i = 0; i < 13 && !inRange(month(x), from, to); i++) {
    x = new Date(x.getFullYear(), x.getMonth() + 1, 1);
  }
  return x;
}

/** Date d'échéance suivant un passage effectué le jour `done` (null = jamais fait). */
function dueAfter(type, t, done, today) {
  switch (type) {
    case "water": {
      if (!done) return today;
      const every = SUMMER.has(month(done)) ? t.summer : t.winter;
      return addDays(done, Math.max(1, Number(every) || 1));
    }
    case "fertilize": {
      const base = done ? addDays(done, Math.max(1, Number(t.every) || 1)) : today;
      return nextActiveDay(base, Number(t.from), Number(t.to));
    }
    case "repot":
    case "prune": {
      // Le 1er du mois choisi, chaque année
      const m = Number(t.month) - 1;
      if (!done) {
        const thisYear = new Date(today.getFullYear(), m, 1);
        // Mois en cours ou passé depuis peu : à faire maintenant
        return month(today) === m + 1 ? today
          : thisYear > today ? thisYear : new Date(today.getFullYear() + 1, m, 1);
      }
      let y = done.getFullYear();
      while (new Date(y, m, 1) <= done) y++;
      return new Date(y, m, 1);
    }
  }
  return null;
}

/** Prochaine échéance d'une tâche (peut être dans le passé = en retard). */
export function nextDue(type, t, today = startOfDay(new Date())) {
  if (!t?.on) return null;
  const done = t.lastDone ? startOfDay(fromKey(t.lastDone)) : null;
  let due = dueAfter(type, t, done, today);
  if (t.snoozeUntil && fromKey(t.snoozeUntil) > due) due = fromKey(t.snoozeUntil);
  return due;
}

/** Toutes les échéances d'une tâche entre `from` et `to` (projection). */
export function occurrences(type, t, from, to, today = startOfDay(new Date())) {
  const out = [];
  let due = nextDue(type, t, today);
  for (let i = 0; due && due <= to && i < 400; i++) {
    if (due >= from) out.push(due);
    // Une échéance en retard est projetée comme faite aujourd'hui
    due = dueAfter(type, t, due < today ? today : due, today);
  }
  return out;
}

/**
 * Liste à plat des rappels de toutes les plantes suivies entre deux dates.
 * @returns {{date: Date, type: string, entry: object}[]} triée par date
 */
export function agenda(entries, from, to, today = startOfDay(new Date())) {
  const items = [];
  for (const entry of entries) {
    const r = entry.reminders;
    if (!r?.enabled) continue;
    for (const [type, t] of Object.entries(r.tasks)) {
      for (const date of occurrences(type, t, from, to, today)) items.push({ date, type, entry });
    }
  }
  return items.sort((a, b) => a.date - b.date);
}

/** Rappels en retard ou du jour. */
export function dueToday(entries, today = startOfDay(new Date())) {
  const items = [];
  for (const entry of entries) {
    const r = entry.reminders;
    if (!r?.enabled) continue;
    for (const [type, t] of Object.entries(r.tasks)) {
      const due = nextDue(type, t, today);
      if (due && due <= today) items.push({ date: due, type, entry, late: daysBetween(due, today) });
    }
  }
  return items.sort((a, b) => b.late - a.late);
}

/** Marque une tâche comme faite aujourd'hui (modifie `t`). */
export function markDone(t, today = new Date()) {
  t.lastDone = dayKey(today);
  t.snoozeUntil = null;
  t.history = [t.lastDone, ...(t.history || [])].slice(0, 60);
}

/** Reporte une tâche à demain (modifie `t`). */
export function snooze(t, today = new Date()) {
  t.snoozeUntil = dayKey(addDays(today, 1));
}

export function relative(date, today = startOfDay(new Date())) {
  const n = daysBetween(today, date);
  if (n === 0) return "aujourd'hui";
  if (n === 1) return "demain";
  if (n === -1) return "hier";
  if (n < 0) return `en retard de ${-n} j`;
  if (n < 7) return `dans ${n} j`;
  return date.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
}
