"use strict";

/* =====================================================================
   Trainingstagebuch – Oberfläche
   Aufbau dieser Datei:
     1. Hilfsfunktionen   HTML bauen, Zeiten und Zahlen formatieren
     2. Api               spricht mit dem Python-Server
     3. Zustand, Timers   Trainings- und Pausenuhr oben rechts
     4. Ansichten         Startseite, Starten, Nachtragen, Training, Übung,
                          Tauschen, Verwalten
     5. Router            zeigt je nach Adresse (#/...) die passende Ansicht
   ===================================================================== */


/* ---------------------------------------------------------------------
   1. Hilfsfunktionen
   --------------------------------------------------------------------- */

const $view = document.getElementById("view");
const numberFormat = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 });
const volumeFormat = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
const pad = (n) => String(n).padStart(2, "0");

/** Baut ein HTML-Element: h("div", { class: "box" }, "Text", weitereElemente).
 *  Texte werden dabei immer als Text eingesetzt (nie als HTML) – das schützt
 *  davor, dass eingegebene Namen Schaden anrichten können. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "style") el.style.cssText = value;   // über CSSOM: erlaubt auch mit strenger Sicherheitsrichtlinie
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

/** Wie h(), aber für SVG-Elemente (Diagramme). */
function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  for (const child of children.flat(Infinity)) if (child != null && child !== false) el.append(child);
  return el;
}

/** Datum als Schlüssel "2026-11-01" (in der Zeitzone des Nutzers). */
function dayKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "Sonntag, 1. November 2026" */
function formatDay(key) {
  return new Date(key + "T12:00:00").toLocaleDateString("de-DE", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
}

/** "09:42" */
function formatTime(iso) {
  return new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

/** Uhr-Anzeige: 00:12:34 (mit Stunden) oder 01:20 (nur Minuten und Sekunden). */
function formatClock(ms, withHours) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return withHours
    ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(Math.floor(total / 60))}:${pad(seconds)}`;
}

/** Gewicht eines Satzes: "60 kg", "KG (82 kg)" oder "KG (82 kg) + 5 kg" (KG = Körpergewicht, gekürzt wegen Platz).
 *  Das Körpergewicht steht dabei, wenn zu dem Zeitpunkt schon eins eingetragen war (set.body_kg). */
function formatLoad(set) {
  if (!set.bodyweight) return `${numberFormat.format(set.weight)} kg`;
  const body = set.body_kg ? `KG (${numberFormat.format(set.body_kg)} kg)` : "KG";
  return set.weight > 0 ? `${body} + ${numberFormat.format(set.weight)} kg` : body;
}

/** Sekunden als "0:45" bzw. "1:02:05". */
const formatDuration = (total) => {
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
};

/** Ein Satz als Text: "10 × 60 kg". Mit reduziertem Gewicht im selben Satz: "6 × 60 kg → 4 × 50 kg". */
const formatSet = (set) => set.seconds ? `${formatDuration(set.seconds)} min` : `${set.reps} × ${formatLoad(set)}`
  + (set.drops || []).map((d) => ` → ${d.reps} × ${formatLoad({ ...set, weight: d.weight })}`).join("");

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Sortiert eine Liste in Gruppen: groupBy(liste, eintrag => schlüssel). */
function groupBy(items, keyOf) {
  const groups = {};
  for (const item of items) (groups[keyOf(item)] ||= []).push(item);
  return groups;
}

/** Zeigt kurz eine Meldung am unteren Bildrand. */
function toast(message) {
  const el = h("div", { class: "toast", role: "status" }, message);
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

/** Verkleinert ein Foto (max. 900 px) und gibt es als Text (Data-URL) zurück. */
function resizeImage(file, maxSize = 900) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";                       // transparente PNGs: weißer Grund
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Das Bild konnte nicht geladen werden."));
    };
    img.src = url;
  });
}


/* ---------------------------------------------------------------------
   2. Api: Anfragen an den Server
   --------------------------------------------------------------------- */

class Api {
  /** Schickt eine "Anfrage" an die lokale Datenschicht (store.js). Es geht nichts
   *  über das Netzwerk. Fehler tragen eine lesbare Meldung. */
  static async request(path, method = "GET", body) {
    try {
      const result = await LocalServer.handle(method, path, body);
      return result === undefined ? null : result;
    } catch (error) {
      if (error instanceof AppError) throw error;
      console.error(error);
      throw new Error("Das hat nicht geklappt. Bitte die App neu öffnen.");
    }
  }

  static get(path) { return Api.request(path); }
  static post(path, body) { return Api.request(path, "POST", body); }
  static patch(path, body) { return Api.request(path, "PATCH", body); }
  static delete(path) { return Api.request(path, "DELETE"); }
}

/** Gibt dem Nutzer eine Datei: Auf dem iPhone über das Teilen-Menü ("In Dateien sichern"),
 *  sonst als normaler Download. */
async function saveFile(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (error) { if (error.name === "AbortError") return; }   // abgebrochen: nichts tun
  }
  const url = URL.createObjectURL(file);
  const link = h("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}


/* ---------------------------------------------------------------------
   3. Zustand und Uhren
   --------------------------------------------------------------------- */

const state = {
  openFolds: new Set(),   // geöffnete Bereiche der Startseite
  progressMetric: "weight", // Gewichtsentwicklung: "weight" oder "e1rm"
  progressExercise: null, // gewählte Übung bei der Gewichtsentwicklung
  editOrder: false,   // Reihenfolge/Supersätze bearbeiten (Training-Seite)
  session: null,                                  // laufendes Training (oder null)
  month: new Date(new Date().getFullYear(), new Date().getMonth(), 1),  // angezeigter Monat
  selectedDay: null,                              // im Kalender angetippter Tag
  timerReturn: null,                              // Seite, von der der Timer geöffnet wurde
  timerTab: "stopwatch",                          // Timer-Seite: "stopwatch" oder "interval"
  timerDraft: { name: "", repeats: 5, steps: [{ kind: "work", seconds: 40, name: "" }, { kind: "rest", seconds: 20, name: "" }] },   // Entwurf im Editor
  warmupOpen: false,                              // Aufwärmen-Formular auf der Trainingsseite aufgeklappt?
  boardScope: "all",                             // Bestenliste: "all" = Gesamt, "days" = letzte 30 Tage
  statsScope: "days",                             // Statistik: "last" = letztes Training, "days" = letzte 30 Tage, "all" = alles
};

class Timers {
  /** Aktualisiert beide Uhren. Läuft jede Sekunde und nach jedem Seitenwechsel.
   *  Die Zeiten werden aus den Zeitstempeln des Servers berechnet, deshalb laufen
   *  die Uhren auch nach einem Neuladen der Seite korrekt weiter. */
  static update() {
    const session = state.session;
    document.getElementById("timers").hidden = !session;
    if (!session) return;

    const now = Date.now();
    document.getElementById("timer-total").textContent =
      formatClock(now - new Date(session.started_at), true);

    // Pause = Zeit seit dem zuletzt eingetragenen Satz (startet bei jedem neuen Satz neu)
    const lastSet = session.sets[session.sets.length - 1];
    document.getElementById("timer-rest-box").hidden = !lastSet;
    if (lastSet) {
      document.getElementById("timer-rest").textContent =
        formatClock(now - new Date(lastSet.logged_at), false);
    }
  }
}


/* ---------------------------------------------------------------------
   4. Ansichten
   Jede Ansicht lädt ihre Daten und gibt eine Liste von Elementen zurück.
   --------------------------------------------------------------------- */

const backLink = (href, text) => h("a", { class: "back", href }, "‹ " + text);

/** Läuft das gezeigte Training gerade (und ist nicht nachgetragen)? */
const isLive = (session) => Boolean(state.session) && state.session.id === session.id;

/** Adresse der Übungsliste eines Trainings. */
const sessionHref = (session) => (isLive(session) ? "#/session" : `#/log/${session.id}`);

/** Adresse einer Übung innerhalb eines Trainings. */
const exerciseHref = (session, exerciseId) =>
  isLive(session) ? `#/exercise/${exerciseId}` : `#/log/${session.id}/exercise/${exerciseId}`;

/** Holt ein Training: das laufende aus dem Zustand, andere vom Server. */
const loadSession = (id) =>
  state.session && state.session.id === Number(id) ? state.session : Api.get(`/api/sessions/${id}`);

/** Führt eine Aktion aus und lädt danach die Ansicht neu. Fehler erscheinen als Meldung. */
async function perform(action) {
  try {
    await action();
    route();
  } catch (error) {
    toast(error.message);
  }
}

/** Meldet Ziele, die durch einen eben gespeicherten Satz automatisch abgehakt wurden. */
const announceGoals = (set) => {
  const parts = [];
  if (set?.pr) parts.push(`Neue Bestleistung: ${formatSet(set)}`);
  if (set?.reached?.length) parts.push(`Ziel erreicht: ${set.reached.join(", ")}`);
  if (set?.week_reached) parts.push(`Wochenziel erreicht (${set.week_reached})`);
  if (parts.length) toast(parts.join(" · "));
};

/** Hinweis und Knopf, wenn noch kein Workout existiert. */
const noWorkoutsHint = () => [
  h("p", { class: "empty" }, "Du hast noch kein Workout angelegt."),
  h("a", { class: "btn primary", href: "#/manage" }, "Workout anlegen"),
];

/* ----- Startseite: Kalender ----- */

/* ----- Info-Symbole: Erklärtexte nur bei Bedarf einblenden ----- */

/** Erzeugt ein kleines "i"-Symbol und den dazugehörigen Erklärtext (zunächst versteckt).
 *  Gibt [Symbol, Text] zurück: Das Symbol kommt neben die Überschrift, der Text darunter. */
function makeInfo(text) {
  const note = h("p", { class: "info-text", role: "note", hidden: true }, text);
  const button = h("button", {
    type: "button", class: "info-btn", "aria-label": "Hinweis anzeigen", "aria-expanded": "false",
    onclick: () => {
      note.hidden = !note.hidden;
      button.setAttribute("aria-expanded", String(!note.hidden));
    },
  }, "i");
  return [button, note];
}

/** Zeigt ein Element (meist eine Überschrift) mit Info-Symbol rechts daneben und dem Text darunter. */
function withInfo(content, text) {
  const [button, note] = makeInfo(text);
  return h("div", { class: "info-block" }, h("div", { class: "info-row" }, content, button), note);
}

/* ----- Aufklappbare Bereiche der Startseite ----- */

/** Ein Bereich, der sich per Tipp auf die Titelzeile auf- und zuklappen lässt.
 *  Welche Bereiche offen sind, merkt sich die App, solange sie läuft. */
function fold(id, title, content, { hint = null, badge = null } = {}) {
  // Ist content eine Funktion, wird der Inhalt erst beim ersten Aufklappen gebaut (spart Arbeit)
  const lazy = typeof content === "function";
  const body = h("div", { class: "fold-body" }, lazy ? null : content);
  const el = h("details", { class: "fold" },
    h("summary", {},
      h("span", { class: "fold-title" }, title),
      hint ? h("span", { class: "fold-hint" }, hint) : null,
      badge ? h("span", { class: "fold-badge" }, badge) : null),
    body);
  let built = !lazy;
  const ensureBuilt = () => {
    if (built) return;
    built = true;
    body.append(...[content()].flat(Infinity).filter(Boolean));
  };
  el.open = state.openFolds.has(id);
  if (el.open) ensureBuilt();
  el.addEventListener("toggle", () => {
    if (el.open) { state.openFolds.add(id); ensureBuilt(); } else state.openFolds.delete(id);
  });
  return el;
}

/** Abfrage-Teil für den gewählten Statistik-Zeitraum (letztes Training, die letzten 30 Tage oder alles). */
function scopeQuery() {
  if (state.statsScope === "last") return "?last=1";
  return state.statsScope === "days" ? "?days=30" : "";
}

async function renderHome() {
  const year = state.month.getFullYear();
  const month = state.month.getMonth();
  const monthKey = `${year}-${pad(month + 1)}`;

  const [sessions, stats, analysis, frequency, bodyWeight, weights, goals, exercises, week, warmupStats] = await Promise.all([
    Api.get(`/api/sessions?month=${monthKey}`),
    Api.get(`/api/sessions/stats${scopeQuery()}`),
    Api.get(`/api/sessions/analysis${scopeQuery()}`),
    state.statsScope === "last" ? null : Api.get(`/api/sessions/frequency${scopeQuery()}`),
    Api.get("/api/bodyweight"),
    Api.get("/api/sessions/weights"),
    Api.get("/api/goals"),
    Api.get("/api/exercises"),
    Api.get("/api/goals/week"),
    Api.get(`/api/sessions/warmup-stats${scopeQuery()}`),
  ]);
  const byDay = groupBy(sessions, (s) => dayKey(new Date(s.started_at)));   // neueste zuerst
  const selected = state.selectedDay && byDay[state.selectedDay] ? state.selectedDay : null;
  const details = selected
    ? await Promise.all(byDay[selected].map((s) => Api.get(`/api/sessions/${s.id}`)))
    : [];

  // Oben: laufendes Workout fortsetzen oder neues starten
  const top = state.session
    ? h("section", { class: "running" },
        h("div", {}, h("strong", {}, "Workout läuft"), h("span", { class: "muted" }, state.session.workout_name)),
        h("a", { class: "btn primary", href: "#/session" }, "Fortsetzen"))
    : h("a", { class: "btn primary big", href: "#/start" }, "Neues Workout starten");

  return [
    top,
    backupDue() ? h("div", { class: "backup-nudge" },
      h("span", { class: "grow" }, backup.lastBackupAt() ? "Die letzte Sicherung ist schon länger her." : "Noch keine Sicherung vorhanden."),
      h("button", { type: "button", class: "btn", onclick: () => perform(async () => {
        await saveFile(`trainingstagebuch-sicherung-${dayKey(new Date())}.json`, await backup.createFile(), "application/json");
      }) }, "Jetzt sichern")) : null,
    h("div", { class: "home-actions" },
      h("a", { class: "btn quiet", href: "#/backfill" }, "Training nachtragen"),
      h("a", { class: "btn quiet", href: "#/manage" }, "Workouts verwalten")),
    buildCalendar(year, month, byDay),
    buildLegend(sessions),
    selected ? buildDayDetail(selected, details) : null,
    h("div", { class: "folds" },
      fold("stats", "Statistik & Auswertung", buildStatsSections(stats, analysis, frequency, week, warmupStats)),
      fold("goals", "Ziele", buildGoals(goals, exercises), { hint: goals.some((g) => !g.achieved_at) ? `${goals.filter((g) => !g.achieved_at).length} offen` : null }),
      fold("weights", "Gewichtsentwicklung", buildWeightProgress(weights), { hint: "pro Übung" }),
      fold("bodyweight", "Körpergewicht", buildBodyWeight(bodyWeight),
        { hint: bodyWeight.length ? `${numberFormat.format(bodyWeight[0].kg)} kg` : "optional" })),
  ];
}

/* ----- Körpergewicht (optional) ----- */

/** Eingabe des Körpergewichts, Verlauf als Liniendiagramm und die letzten Einträge.
 *  Wer das Gewicht nicht erfassen möchte, ignoriert den Bereich einfach. */
function buildBodyWeight(entries) {            // entries: neueste zuerst
  const today = dayKey(new Date());
  const kgInput = h("input", {
    type: "number", inputmode: "decimal", step: "0.1", min: 20, max: 500,
    placeholder: "kg", "aria-label": "Körpergewicht in kg", required: true,
  });
  const dateInput = h("input", { type: "date", value: today, max: today, "aria-label": "Datum", required: true });

  const form = h("form", {
    class: "weight-form",
    onsubmit: (event) => {
      event.preventDefault();
      const kg = parseFloat(kgInput.value.replace(",", "."));
      perform(() => Api.post("/api/bodyweight", { kg, date: dateInput.value }));
    },
  }, kgInput, dateInput, h("button", { type: "submit", class: "btn primary" }, "Eintragen"));

  return h("section", { class: "bodyweight", "aria-label": "Körpergewicht" },
    withInfo(
      h("p", { class: "muted" }, entries.length
        ? `Zuletzt: ${numberFormat.format(entries[0].kg)} kg am ${formatDay(entries[0].day)}`
        : "Noch kein Eintrag"),
      "Optional: Trage dein Gewicht ein, um den Verlauf zu sehen. Pro Tag gibt es einen Eintrag, ein neuer am selben Tag ersetzt den alten."),
    form,
    buildWeightChart(entries),
    entries.length
      ? h("div", { class: "sheet" }, entries.slice(0, 5).map((entry) =>
          h("div", { class: "row" },
            h("span", { class: "grow" }, formatDay(entry.day)),
            h("strong", {}, `${numberFormat.format(entry.kg)} kg`),
            h("button", {
              type: "button", class: "btn quiet", "aria-label": `Eintrag vom ${formatDay(entry.day)} löschen`,
              onclick: () => confirm("Eintrag löschen?") && perform(() => Api.delete(`/api/bodyweight/${entry.id}`)),
            }, "Löschen"))))
      : null);
}

/** Macht ein Diagramm antippbar: Ein Tipp (oder Wischen) irgendwo auf dem Diagramm wählt den
 *  nächstgelegenen Wert. Der Wert wird hervorgehoben und onPick(index) aufgerufen.
 *  chart: das SVG-Element, width: Breite der viewBox, xs: x-Position jedes Werts in viewBox-Einheiten,
 *  marks: je Wert das Element, das hervorgehoben wird (Punkt oder Säule), cursor: Hilfslinie oder null.
 *  Senkrechtes Wischen scrollt weiter die Seite (touch-action im CSS). */
function enableChartPick(chart, width, xs, marks, onPick, cursor = null) {
  let picked = -1;
  const pick = (event) => {
    const box = chart.getBoundingClientRect();
    if (!box.width) return;
    const at = ((event.clientX - box.left) / box.width) * width;
    let nearest = 0;
    xs.forEach((x, i) => { if (Math.abs(x - at) < Math.abs(xs[nearest] - at)) nearest = i; });
    if (nearest === picked) return;
    marks[picked]?.classList.remove("picked");
    picked = nearest;
    marks[picked]?.classList.add("picked");
    if (cursor) { cursor.setAttribute("x1", xs[picked]); cursor.setAttribute("x2", xs[picked]); cursor.removeAttribute("hidden"); }
    onPick(picked);
  };
  chart.classList.add("pickable");
  chart.addEventListener("pointerdown", pick);
  chart.addEventListener("pointermove", (event) => { if (event.buttons) pick(event); });   // Maus nur bei gedrückter Taste
}

/** Liniendiagramm des Körpergewichts (älteste Werte links). Erst ab zwei Einträgen. */
function buildWeightChart(entries) {
  if (entries.length < 2) return null;
  const points = [...entries].reverse().slice(-60).map((p) => ({ day: p.day, value: p.kg }));   // letzte 60 Einträge
  return buildTrendChart(points, `Körpergewicht von ${numberFormat.format(points[0].value)} auf ${numberFormat.format(points[points.length - 1].value)} kg`, null, " kg");
}

/** Allgemeines Liniendiagramm über die Zeit. points: [{ day: "2026-11-08", value }], älteste zuerst.
 *  Mit onPick(point) sind die Punkte antippbar (auch per Tastatur). */
function buildTrendChart(points, ariaLabel, onPick, unit = "") {
  const W = 320, H = 150, left = 40, right = 12, top = 14, bottom = 28;
  const low = Math.min(...points.map((p) => p.value));
  const high = Math.max(...points.map((p) => p.value));
  const span = high - low || 1;
  const x = (i) => (points.length === 1 ? (left + W - right) / 2 : left + (i * (W - left - right)) / (points.length - 1));
  const y = (v) => (high === low ? (top + H - bottom) / 2 : H - bottom - ((v - low) / span) * (H - top - bottom));
  const shortDay = (key) => { const [, m, d] = key.split("-"); return `${d}.${m}.`; };
  const label = (text, attrs) => { const el = svg("text", { class: "chart-label", ...attrs }); el.textContent = text; return el; };

  const dots = points.map((p, i) => {
    const dot = svg("circle", { class: "chart-dot", cx: x(i), cy: y(p.value), r: onPick ? 5 : 3 });
    if (onPick) {
      dot.setAttribute("tabindex", "0");
      dot.setAttribute("role", "button");
      dot.setAttribute("aria-label", `${shortDay(p.day)}: ${numberFormat.format(p.value)}`);
      dot.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPick(p); }
      });
    }
    return dot;
  });

  const cursor = svg("line", { class: "chart-cursor", y1: top, y2: H - bottom, hidden: "" });
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": ariaLabel },
    svg("line", { class: "chart-grid", x1: left, x2: W - right, y1: y(high), y2: y(high) }),
    svg("line", { class: "chart-grid", x1: left, x2: W - right, y1: y(low), y2: y(low) }),
    label(numberFormat.format(high), { x: left - 6, y: y(high) + 4, "text-anchor": "end" }),
    high === low ? null : label(numberFormat.format(low), { x: left - 6, y: y(low) + 4, "text-anchor": "end" }),
    cursor,
    points.length > 1
      ? svg("polyline", { class: "chart-line", points: points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ") })
      : null,
    dots,
    label(shortDay(points[0].day), { x: left, y: H - 8, "text-anchor": "start" }),
    points.length > 1 ? label(shortDay(points[points.length - 1].day), { x: W - right, y: H - 8, "text-anchor": "end" }) : null);

  // Antippen: nächstgelegenen Wert wählen. Ohne eigene Anzeige (onPick) erscheint der Wert unter dem Diagramm.
  const readout = onPick ? null : h("p", { class: "muted", "aria-live": "polite" }, "Tippe auf das Diagramm, um die Werte zu sehen.");
  enableChartPick(chart, W, points.map((_, i) => x(i)), dots,
    (i) => (onPick ? onPick(points[i]) : (readout.textContent = `${formatDay(points[i].day)}: ${numberFormat.format(points[i].value)}${unit}`)), cursor);
  return readout ? h("div", {}, chart, readout) : chart;
}

/* ----- Gewichtsentwicklung pro Übung ----- */

/** Auf eine Nachkommastelle runden (für das geschätzte 1RM). */
const round1 = (value) => Math.round(value * 10) / 10;

/** Wähle eine Übung: Das Diagramm zeigt pro Trainingstag das höchste verwendete Gewicht.
 *  Ein Tipp auf einen Punkt zeigt Datum, Gewicht und Wiederholungen. */
function buildWeightProgress(list) {
  if (!list.length) {
    return h("p", { class: "empty" }, "Sobald du Sätze mit Gewicht einträgst, siehst du hier die Entwicklung pro Übung.");
  }
  const current = list.find((item) => item.exercise_id === state.progressExercise) || list[0];
  const detail = h("p", { class: "muted", "aria-live": "polite" });
  const oneRm = state.progressMetric === "e1rm";            // Anzeige: geschätztes 1RM statt höchstes Gewicht
  const showPoint = (p) => {
    detail.textContent = oneRm
      ? `${formatDay(p.day)}: ca. ${numberFormat.format(round1(p.e1rm))} kg (aus ${numberFormat.format(p.e1w)} kg × ${p.e1r} Wdh.)`
      : `${formatDay(p.day)}: ${numberFormat.format(p.weight)} kg × ${p.reps} Wdh.`;
  };
  const metricButton = (label, metric) => h("button", { type: "button", class: "seg" + ((state.progressMetric || "weight") === metric ? " active" : ""),
    onclick: () => { state.progressMetric = metric; route(); } }, label);

  const select = h("select", {
    "aria-label": "Übung wählen", class: "progress-select",
    onchange: () => { state.progressExercise = Number(select.value); route(); },
  }, list.map((item) => h("option", { value: item.exercise_id }, item.exercise_name)));
  select.value = String(current.exercise_id);

  // Punkte der gewählten Ansicht; beim 1RM nur Tage mit auswertbarem Satz (höchstens 12 Wdh.)
  const points = oneRm ? current.points.filter((p) => p.e1rm != null) : current.points;
  const metric = (p) => (oneRm ? p.e1rm : p.weight);
  const picker = h("div", { class: "stats-head" }, h("div", { class: "segmented" },
    metricButton("Gewicht", "weight"), metricButton("1RM geschätzt", "e1rm")));
  const info = oneRm
    ? "Geschätztes Maximum für eine Wiederholung nach Epley: Gewicht × (1 + Wdh. ÷ 30). Pro Tag zählt der beste Satz mit höchstens 12 Wiederholungen. Aufwärmsätze zählen nicht. Tippe auf einen Punkt für Details."
    : "Pro Trainingstag zählt das höchste Gewicht. Tippe auf einen Punkt, um Datum, Gewicht und Wiederholungen zu sehen.";
  if (!points.length) {
    return h("div", { class: "weight-progress" }, withInfo(select, info), picker,
      h("p", { class: "empty" }, "Für diese Übung gibt es noch keinen Satz mit höchstens 12 Wiederholungen."));
  }

  const first = points[0];
  const last = points[points.length - 1];
  const change = metric(last) - metric(first);
  const unit = (v) => `${numberFormat.format(oneRm ? round1(v) : v)} kg`;
  showPoint(last);

  return h("div", { class: "weight-progress" },
    withInfo(select, info), picker,
    buildTrendChart(points.map((p) => ({ ...p, value: metric(p) })),
      `${oneRm ? "Geschätztes 1RM" : "Gewicht"} für ${current.exercise_name}, zuletzt ${unit(metric(last))}`, showPoint),
    detail,
    h("p", { class: "muted small" },
      points.length > 1
        ? `Von ${unit(metric(first))} auf ${unit(metric(last))} (${change >= 0 ? "+" : "−"}${unit(Math.abs(change))}) in ${plural(points.length, "Training", "Trainings")}.`
        : "Bisher gibt es nur ein Training mit Gewicht."));
}

/* ----- Daten: CSV-Export und Sicherung ----- */

/** Zeigt, wann zuletzt gesichert wurde, und bietet Export, Sicherung und Wiederherstellung an.
 *  Die Daten liegen nur auf diesem Handy, deshalb erinnert die App an Sicherungen. */
/** Wurde nie oder vor mehr als 14 Tagen gesichert? */
function backupDue() {
  const last = backup.lastBackupAt();
  return !last || (Date.now() - Date.parse(last)) / 86400000 > 14;
}

/** Prüft, ob der Service Worker aktiv ist und alle App-Dateien im Speicher des Geräts liegen. */
async function checkOfflineReady() {
  try {
    if (!("serviceWorker" in navigator) || !("caches" in window)) return false;
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.active || !navigator.serviceWorker.controller) return false;
    for (const file of ["index.html", "app.js", "store.js", "style.css"]) {
      if (!(await caches.match(file))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function buildDataSection() {
  const last = backup.lastBackupAt();
  const days = last ? Math.floor((Date.now() - Date.parse(last)) / 86400000) : null;
  const status = last
    ? `Letzte Sicherung: ${formatDay(dayKey(new Date(last)))}${days > 14 ? " – das ist schon länger her." : "."}`
    : "Noch keine Sicherung gespeichert.";

  const fileInput = h("input", {
    type: "file", accept: ".json,application/json", hidden: true,
    onchange: async () => {
      const file = fileInput.files[0];
      fileInput.value = "";
      if (!file) return;
      if (!confirm("Die Sicherung ersetzt ALLE Daten in der App. Fortfahren?")) return;
      await perform(async () => {
        await backup.restore(await file.text());
        state.session = await Api.get("/api/sessions/active");
        toast("Sicherung eingelesen.");
      });
    },
  });

  // Zeigt, ob die App auf diesem Gerät auch ohne Internet startet (füllt sich, sobald geprüft)
  const offlineStatus = h("p", { class: "muted small" });
  checkOfflineReady().then((ready) => {
    offlineStatus.textContent = ready
      ? "Offline-Start: bereit. Die App startet auch ohne Internet."
      : "Offline-Start: noch nicht bereit. Öffne die App einmal mit Internet und danach noch einmal.";
  });

  return h("section", { class: "data" },
    h("p", { class: last && days <= 14 ? "muted" : "warn" }, status),
    offlineStatus,
    h("div", { class: "home-actions" },
      h("button", { type: "button", class: "btn primary", onclick: () => perform(async () => {
        await saveFile(`trainingstagebuch-sicherung-${dayKey(new Date())}.json`, await backup.createFile(), "application/json");
      }) }, "Sicherung speichern"),
      h("button", { type: "button", class: "btn quiet", onclick: () => fileInput.click() }, "Sicherung einlesen")),
    h("p", {}, h("button", { type: "button", class: "btn quiet", onclick: () => perform(async () => {
      await saveFile("trainingstagebuch.csv", "\ufeff" + sessionStore.exportCsv(), "text/csv");
    }) }, "Alle Sätze als CSV exportieren")),
    fileInput);
}

/* ----- Ausführliche Auswertung: Diagramme und Übungen ----- */

/** Tortendiagramm der Muskelgruppen (Anteil an allen Wiederholungen).
 *  Ein Tipp auf ein Tortenstück oder einen Eintrag der Legende zeigt darunter Prozent,
 *  Wiederholungen, Sätze und das bewegte Gewicht der Gruppe. */
function buildMusclePie(muscles) {
  // Gedämpfte, aber noch lebendige Farben
  const COLORS = ["#c14e44", "#338898", "#b87a2a", "#7866ae", "#428b65", "#b05a85",
    "#4e79c8", "#8d9436", "#d1a238", "#667b8b", "#d87888", "#44a59f"];
  const percentFormat = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });
  const total = muscles.reduce((sum, m) => sum + m.reps, 0);
  const R = 90, C = 100;                                          // Radius und Mittelpunkt (Bild 200 x 200)

  // Farbe, Name und Anteil je Gruppe vorbereiten
  let start = -Math.PI / 2;                                       // oben beginnen
  const slices = muscles.map((m, i) => {
    const share = m.reps / total;
    const slice = {
      ...m, share, start, end: start + share * 2 * Math.PI,
      name: m.muscle || "Nicht zugeordnet",
      color: m.muscle ? (COLORS[i] || `hsl(${(i * 47) % 360} 50% 50%)`) : "#a3a8ae",
    };
    start = slice.end;
    return slice;
  });

  const point = (angle, radius = R) => [C + radius * Math.cos(angle), C + radius * Math.sin(angle)];
  const shape = (slice) => {
    if (slice.share > 0.9999) return svg("circle", { cx: C, cy: C, r: R });          // 100 %: ganzer Kreis
    const [x1, y1] = point(slice.start), [x2, y2] = point(slice.end);
    const large = slice.end - slice.start > Math.PI ? 1 : 0;
    return svg("path", { d: `M ${C} ${C} L ${x1} ${y1} A ${R} ${R} 0 ${large} 1 ${x2} ${y2} Z` });
  };

  const detail = h("div", { class: "pie-detail", "aria-live": "polite" });          // leer, bis etwas gewählt ist
  const parts = [];                                               // [Tortenstück, Legendeneintrag]
  let selected = null;

  const select = (slice) => {
    selected = selected === slice ? null : slice;                 // nochmal tippen = abwählen
    parts.forEach(([piece, entry, s]) => {
      const active = s === selected;
      piece.classList.toggle("active", active);
      entry.classList.toggle("active", active);
      entry.setAttribute("aria-pressed", String(active));
      const mid = (s.start + s.end) / 2;                          // gewähltes Stück etwas herausschieben
      piece.setAttribute("transform", active && slices.length > 1
        ? `translate(${6 * Math.cos(mid)} ${6 * Math.sin(mid)})` : "");
    });
    detail.replaceChildren(selected
      ? h("div", { class: "pie-facts" },
          h("strong", {}, h("i", { class: "swatch", style: `background: ${selected.color}` }), selected.name),
          h("dl", {},
            h("dt", {}, "Anteil"), h("dd", {}, `${percentFormat.format(selected.share * 100)} %`),
            h("dt", {}, "Wiederholungen"), h("dd", {}, volumeFormat.format(selected.reps)),
            h("dt", {}, "Sätze"), h("dd", {}, volumeFormat.format(selected.sets)),
            h("dt", {}, "Gesamtgewicht"), h("dd", {}, `${volumeFormat.format(selected.volume)} kg`)))
      : []);
  };

  const pieces = slices.map((slice) => {
    const piece = svg("g", { class: "pie-slice", tabindex: 0, role: "button",
        "aria-label": `${slice.name}: ${percentFormat.format(slice.share * 100)} Prozent` },
      shape(slice));
    piece.firstChild.setAttribute("fill", slice.color);
    piece.addEventListener("click", () => select(slice));
    piece.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(slice); }
    });
    return piece;
  });

  const legend = h("ul", { class: "pie-legend" }, slices.map((slice, i) => {
    const entry = h("button", { type: "button", class: "legend-entry", "aria-pressed": "false", onclick: () => select(slice) },
      h("i", { class: "swatch", style: `background: ${slice.color}` }),
      h("span", { class: "grow" }, slice.name),
      h("span", { class: "muted" }, `${percentFormat.format(slice.share * 100)} %`));
    parts.push([pieces[i], entry, slice]);
    return h("li", {}, entry);
  }));

  return h("div", { class: "pie" },
    svg("svg", { viewBox: "-8 -8 216 216", class: "pie-chart", role: "group", "aria-label": "Anteile der Muskelgruppen" }, pieces),
    legend, detail);
}

/** Zeigt unter der Statistik (im gleichen Zeitraum): bewegtes Gewicht im Zeitverlauf
 *  als Säulendiagramm und pro Übung Wiederholungen, Sätze und bewegtes Gewicht. */
function buildAnalysis({ exercises, muscles, timeline }) {   // liefert { chart, muscles, exercises }   // timeline ist beim letzten Training leer
  if (!exercises.length) return null;
  const last = state.statsScope === "last";                       // nur das letzte Training: kein Zeitverlauf
  const perDay = state.statsScope === "days";
  const label = (text, attrs) => { const el = svg("text", { class: "chart-label", ...attrs }); el.textContent = text; return el; };
  const labelOf = (key) => {                                    // Beschriftung unter der Säule
    const [year, month, day] = key.split("-");
    return perDay ? String(Number(day)) : `${month}/${year.slice(2)}`;
  };

  // Säulendiagramm: bewegtes Gewicht pro Tag (Monat) bzw. pro Monat (Gesamt)
  const W = 320, H = 160, left = 8, right = 8, top = 22, bottom = 26;
  const max = Math.max(...timeline.map((t) => t.volume), 0) || 1;
  const slot = (W - left - right) / timeline.length;
  const barWidth = Math.max(2, slot * 0.7);
  const labelStep = Math.ceil(timeline.length / (perDay ? 8 : 6));    // nicht jede Säule beschriften
  // Hinterlegte Streifen je Säule (auch bei Wert 0): beim Antippen wird der gewählte Streifen hervorgehoben
  const marks = timeline.map((t, i) => svg("rect", { class: "bar-slot", x: left + i * slot, y: top - 6, width: slot, height: H - bottom - top + 6, rx: 3 }));
  const bars = timeline.map((t, i) => {
    const height = (t.volume / max) * (H - top - bottom);
    return [
      t.volume > 0 ? svg("rect", {
        class: "bar-v", x: left + i * slot + (slot - barWidth) / 2, y: H - bottom - height,
        width: barWidth, height, rx: 2 },
        svg("title", {}, `${labelOf(t.key)}: ${volumeFormat.format(t.volume)} kg`)) : null,
      i % labelStep === 0 ? label(labelOf(t.key), { x: left + i * slot + slot / 2, y: H - 8, "text-anchor": "middle" }) : null,
    ];
  });
  const sessionsTotal = timeline.reduce((sum, t) => sum + t.sessions, 0);

  // Pro Übung: Balken nach Wiederholungen
  const sizeOf = (e) => (e.timed ? e.seconds : e.reps);            // Balkenlänge: Zeit bzw. Wiederholungen
  const maxReps = Math.max(...exercises.filter((e) => !e.timed).map(sizeOf), 1);
  const maxSeconds = Math.max(...exercises.filter((e) => e.timed).map(sizeOf), 1);
  const barReadout = h("p", { class: "muted small", "aria-live": "polite" },
    `${plural(sessionsTotal, "Training", "Trainings")} in diesem Zeitraum. Tippe auf das Diagramm für einzelne Werte.`);
  const chart = last ? null : h("section", { class: "analysis", "aria-label": "Verlauf" },
      h("h3", {}, perDay ? "Bewegtes Gewicht pro Tag" : "Bewegtes Gewicht pro Monat"),
      svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img",
          "aria-label": `Bewegtes Gewicht, höchster Wert ${volumeFormat.format(max)} kg` },
        svg("line", { class: "chart-grid", x1: left, x2: W - right, y1: H - bottom, y2: H - bottom }),
        label(`max. ${volumeFormat.format(max)} kg`, { x: left, y: 12, "text-anchor": "start" }),
        marks, bars),
      barReadout);
  // Antippen: Datum, bewegtes Gewicht und Anzahl Trainings der gewählten Säule zeigen
  if (chart) {
    enableChartPick(chart.querySelector("svg"), W, timeline.map((_, i) => left + i * slot + slot / 2), marks, (i) => {
      const t = timeline[i];
      barReadout.textContent = `${perDay ? formatDay(t.key) : labelOf(t.key)}: ${volumeFormat.format(t.volume)} kg bewegt, ${plural(t.sessions, "Training", "Trainings")}`;
    });
  }

  const muscleView = h("section", { class: "analysis", "aria-label": "Muskelgruppen" },
    withInfo(h("h3", {}, "Anteil an den Wiederholungen"),
      "Tippe auf ein Stück der Torte oder auf einen Eintrag darunter, um Prozent, Wiederholungen, Sätze und Gesamtgewicht zu sehen."),
    buildMusclePie(muscles),
    h("p", { class: "muted small" },
      h("a", { href: "#/muscles" }, "Muskelgruppen der Übungen zuordnen"),
      muscles.some((m) => !m.muscle) ? " – einige Übungen sind noch nicht zugeordnet." : ""));

  const exerciseView = h("section", { class: "analysis", "aria-label": "Übungen" },
    h("div", { class: "sheet" }, exercises.map((e) =>
      h("div", { class: "ex-stat" },
        h("div", { class: "ex-stat-head" },
          h("strong", {}, e.exercise_name),
          h("span", {}, e.timed ? formatDuration(e.seconds) : `${volumeFormat.format(e.reps)} Wdh.`)),
        h("div", { class: "bar-track" }, h("i", { class: "bar-h", style: `width: ${Math.max(2, e.timed ? (e.seconds / maxSeconds) * 100 : (e.reps / maxReps) * 100)}%` })),
        h("span", { class: "muted small" },
          e.timed ? plural(e.sets, "Satz", "Sätze") : `${plural(e.sets, "Satz", "Sätze")} · ${volumeFormat.format(e.volume)} kg bewegt`)))));
  return { chart, muscles: muscleView, exercises: exerciseView };
}

function buildCalendar(year, month, byDay) {
  const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;   // Montag = 0
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayKey = dayKey(new Date());
  const isCurrentMonth = year === new Date().getFullYear() && month === new Date().getMonth();

  const changeMonth = (step) => {
    state.month = new Date(year, month + step, 1);
    state.selectedDay = null;
    route();
  };

  const cells = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(h("span"));      // leere Felder vor dem 1.

  for (let day = 1; day <= daysInMonth; day++) {
    const key = `${year}-${pad(month + 1)}-${pad(day)}`;
    const list = byDay[key] || [];

    // Farbe der Scheibe: eine Farbe, bei mehreren Workouts am Tag geteilt
    const colors = [...new Set(list.map((s) => s.color))];
    const plate = colors.length <= 1
      ? colors[0]
      : `conic-gradient(${colors.map((c, i) => `${c} ${(i * 100) / colors.length}% ${((i + 1) * 100) / colors.length}%`).join(", ")})`;

    const names = list.map((s) => s.workout_name).join(", ");
    cells.push(h("button", {
      type: "button",
      class: ["day", list.length && "has", key === todayKey && "today", key === state.selectedDay && "selected"]
        .filter(Boolean).join(" "),
      style: plate ? `--plate: ${plate}` : null,
      "aria-label": `${day}. ${names ? "– " + names : ""}`,
      onclick: list.length ? () => { state.selectedDay = key === state.selectedDay ? null : key; route(); } : null,
    }, h("span", { class: "num" }, day)));
  }

  return h("section", { "aria-label": "Kalender" },
    h("div", { class: "calendar-head" },
      h("button", { type: "button", class: "icon-btn", "aria-label": "Vorheriger Monat", onclick: () => changeMonth(-1) }, "‹"),
      h("h2", { class: "month-title" },
        state.month.toLocaleDateString("de-DE", { month: "long", year: "numeric" })),
      h("button", { type: "button", class: "icon-btn", "aria-label": "Nächster Monat", onclick: () => changeMonth(1) }, "›")),
    isCurrentMonth ? null : h("div", { class: "home-links" },
      h("button", {
        type: "button", class: "btn quiet",
        onclick: () => { state.month = new Date(new Date().getFullYear(), new Date().getMonth(), 1); state.selectedDay = null; route(); },
      }, "Zurück zu heute")),
    h("div", { class: "weekdays" }, ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((d) => h("span", {}, d))),
    h("div", { class: "grid" }, cells));
}

/** Farblegende: welche Farbe gehört zu welchem Workout (nur Workouts dieses Monats). */
function buildLegend(sessions) {
  const workouts = [...new Map(sessions.map((s) => [s.workout_id, s])).values()];
  if (!workouts.length) return null;
  return h("div", { class: "legend" }, workouts.map((s) =>
    h("span", {}, h("i", { class: "dot", style: `background: ${s.color}` }), s.workout_name)));
}

/** Details zu den Trainings eines angetippten Tages (neuestes oben). */
function buildDayDetail(key, sessions) {
  return h("section", { class: "detail" },
    h("h2", {}, formatDay(key)),
    sessions.map((session) => {
      // Sätze nach Übung zusammenfassen (Reihenfolge wie trainiert)
      const byExercise = new Map();
      for (const set of session.sets) {
        if (!byExercise.has(set.exercise_id)) byExercise.set(set.exercise_id, { name: set.exercise_name, sets: [] });
        byExercise.get(set.exercise_id).sets.push(set);
      }
      let timeText;
      if (session.backfilled) {
        timeText = `nachgetragen, ${formatTime(session.started_at)} Uhr`;
      } else if (session.ended_at) {
        const minutes = Math.max(1, Math.round((new Date(session.ended_at) - new Date(session.started_at)) / 60000));
        timeText = `${formatTime(session.started_at)} bis ${formatTime(session.ended_at)} Uhr, ${minutes} Min.`;
      } else {
        timeText = `ab ${formatTime(session.started_at)} Uhr, läuft noch`;
      }

      return h("article", { class: "detail-session" },
        h("div", { class: "detail-head" },
          h("i", { class: "dot lg", style: `background: ${session.color}` }),
          h("h3", {}, session.workout_name),
          h("span", { class: "muted small" }, timeText)),
        h("p", { class: "muted small" }, `Bewegtes Gewicht: ${volumeFormat.format(session.total_volume)} kg`),
        session.address ? h("p", { class: "muted small" }, `📍 ${session.address}`) : null,
        session.warmups?.length ? h("p", { class: "muted small" }, `Aufwärmen: ${session.warmups.map((w) =>
          [w.name, w.seconds ? `${formatDuration(w.seconds)} Min.` : null, w.reps ? `${w.reps} Wdh.` : null,
            w.weight ? `${numberFormat.format(w.weight)} kg` : null].filter(Boolean).join(" ")).join(", ")}`) : null,
        [...byExercise.values()].map(({ name, sets }) =>
          h("div", { class: "detail-ex" },
            h("strong", {}, name),
            h("div", { class: "setchips" }, sets.map((s) =>
              h("span", { class: "setchip" }, formatSet(s), s.note ? h("em", {}, ` – ${s.note}`) : null))))),
        h("div", { class: "detail-actions" },
          // Bei jedem beendeten Training: Öffnen, um z. B. das Workout nachträglich zuzuweisen (nachgetragene sind zusätzlich bearbeitbar)
          h("a", { class: "btn quiet", href: `#/log/${session.id}` }, session.backfilled ? "Bearbeiten" : "Workout zuweisen"),
          h("button", {
            type: "button", class: "btn quiet danger",
            onclick: () => confirm("Dieses Training mit allen Sätzen löschen?")
              && perform(() => Api.delete(`/api/sessions/${session.id}`)),
          }, "Training löschen")));
    }));
}

/** Statistik ganz unten: bewegtes Gewicht pro Workout (Wiederholungen × Gewicht). */
/** Inhalt von "Statistik & Auswertung": oben der Zeitraum, darunter Untermenüs für die einzelnen Auswertungen. */
function buildStatsSections(stats, analysis, frequency, week, warmupStats) {
  const parts = buildAnalysis(analysis);                               // null, solange es keine Sätze gibt
  const restView = buildRest(analysis.rest, { heading: false });
  const weekHint = week.goal ? `${week.done} von ${week.goal}` : null;
  return [
    buildStatsTabs(),
    fold("stats-weight", "Bewegtes Gewicht", [buildStats(stats), parts?.chart]),
    parts ? fold("stats-muscles", "Muskelgruppen", parts.muscles) : null,
    parts ? fold("stats-exercises", "Übungen", parts.exercises) : null,
    warmupStats.length ? fold("stats-warmup", "Aufwärmen", buildWarmupStats(warmupStats), { hint: plural(warmupStats.length, "Übung", "Übungen") }) : null,
    restView ? fold("stats-rest", "Pausenzeiten", restView, { hint: `Ø ${formatDuration(analysis.rest.average)}` }) : null,
    fold("stats-frequency", "Häufigkeit & Orte", buildFrequency(frequency, week), { hint: weekHint }),
  ];
}

/** Aufwärm-Übungen im Zeitraum: gleiche Namen sind über alle Workouts hinweg verknüpft. */
function buildWarmupStats(rows) {
  const details = (r) => [
    plural(r.count, "Eintrag", "Einträge"),
    r.seconds ? `gesamt ${formatDuration(r.seconds)} Min.` : null,
    r.longest ? `längste ${formatDuration(r.longest)} Min.` : null,
    r.reps ? `${r.reps} Wdh.` : null,
    r.best_weight ? `max. ${numberFormat.format(r.best_weight)} kg` : null,
  ].filter(Boolean).join(" · ");
  return h("div", { class: "sheet" }, rows.map((r) => h("div", { class: "row" },
    h("span", { class: "grow" }, h("strong", {}, r.name), h("span", { class: "muted small block" }, details(r))))));
}

/** Umschalter für den Zeitraum aller Auswertungen. */
function buildStatsTabs() {
  const switchButton = (label, scope) => h("button", {
    type: "button", class: "seg" + (state.statsScope === scope ? " active" : ""),
    onclick: () => { state.statsScope = scope; route(); },
  }, label);
  return h("div", { class: "stats-head" },
    h("div", { class: "segmented" },
      switchButton("Letztes Training", "last"), switchButton("Letzte 30 d", "days"), switchButton("Gesamt", "all")));
}

function buildStats(rows) {
  const total = rows.reduce((sum, row) => sum + row.volume, 0);
  const statsInfo = makeInfo("Bewegtes Gewicht = Wiederholungen × Gewicht. Bei Körpergewicht zählt dein zuletzt "
    + "eingetragenes Körpergewicht plus Zusatzgewicht; ohne eingetragenes Körpergewicht nur das Zusatzgewicht.");
  return h("section", { class: "stats", "aria-label": "Statistik" },
    h("div", { class: "info-row" }, h("h3", {}, "Pro Workout"), statsInfo[0]),
    rows.length
      ? h("div", { class: "sheet" },
          rows.map((row) => h("div", { class: "row" },
            h("i", { class: "dot lg", style: `background: ${row.color}` }),
            h("span", { class: "grow" },
              h("strong", {}, row.workout_name),
              h("span", { class: "muted small block" },
                state.statsScope === "last" ? formatDay(dayKey(new Date(row.last_at))) : plural(row.sessions, "Training", "Trainings"))),
            h("span", { class: "volume" }, `${volumeFormat.format(row.volume)} kg`))),
          rows.length > 1
            ? h("div", { class: "row total" },
                h("span", { class: "grow" }, h("strong", {}, "Alle Workouts")),
                h("span", { class: "volume" }, `${volumeFormat.format(total)} kg`))
            : null)
      : h("p", { class: "empty" }, "In diesem Zeitraum gibt es noch keine Trainings."),
    statsInfo[1]);
}

/* ----- Pausenzeiten ----- */

/** Durchschnittliche Zeit zwischen den Sätzen: insgesamt, pro Training und pro Übung.
 *  rest = { average, sessions: [{ id, started_at, workout_name, avg }], exercises: [{ exercise_id, exercise_name, avg }] } */
function buildRest(rest, { compact = false, heading = true } = {}) {
  if (!rest?.average) return null;
  const fmt = (seconds) => formatDuration(seconds);
  return h("section", { class: "rest-stats", "aria-label": "Zeit zwischen den Sätzen" },
    heading ? h("h3", {}, "Zeit zwischen den Sätzen") : null,
    h("p", { class: "muted small" }, `Ø ${fmt(rest.average)} min. Pro Pause sind 30 s für den Satz abgezogen. Abstände über 15 Minuten zählen nicht, nachgetragene Trainings auch nicht.`),
    !compact && rest.sessions.length > 1 ? h("div", { class: "sheet" },
      rest.sessions.slice(0, 10).map((s) => h("div", { class: "row" },
        h("span", { class: "grow" }, `${formatDay(dayKey(new Date(s.started_at)))} · ${s.workout_name}`),
        h("strong", {}, `Ø ${fmt(s.avg)}`)))) : null,
    rest.exercises.length ? h("div", { class: "sheet" },
      rest.exercises.map((e) => h("div", { class: "row" },
        h("span", { class: "grow" }, e.exercise_name),
        h("strong", {}, `Ø ${fmt(e.avg)}`)))) : null);
}

/* ----- Ziele ----- */

/** Ziele zu Übungen (Gewicht, Wiederholungen, Zeit) und freie Ziele. Ziele zu Übungen werden beim Eintragen
 *  eines passenden Satzes automatisch abgehakt; abhaken von Hand geht bei jedem Ziel. */
function buildGoals(goals, exercises) {
  const KINDS = { weight: "Gewicht (kg)", reps: "Wiederholungen", seconds: "Zeit (Sekunden)", free: "Freies Ziel" };
  const kind = h("select", { "aria-label": "Art des Ziels", onchange: sync },
    Object.entries(KINDS).map(([value, label]) => h("option", { value }, label)));
  const exercise = h("select", { "aria-label": "Übung" },
    exercises.map((ex) => h("option", { value: ex.id != null ? String(ex.id) : `p:${ex.name}` }, ex.name)));
  const target = h("input", { type: "number", inputmode: "decimal", min: 0, step: "any", placeholder: "Zielwert", "aria-label": "Zielwert" });
  const minReps = h("input", { type: "number", inputmode: "numeric", min: 1, step: 1, placeholder: "mind. Wdh. (optional)", "aria-label": "Mindestwiederholungen" });
  const text = h("input", { type: "text", maxlength: 120, placeholder: "z. B. 5 saubere Klimmzüge", "aria-label": "Ziel beschreiben" });

  /** Zeigt nur die Felder, die zur gewählten Art passen. */
  function sync() {
    const free = kind.value === "free";
    exercise.hidden = target.hidden = free;
    text.hidden = !free;
    minReps.hidden = kind.value !== "weight";
    target.placeholder = kind.value === "weight" ? "Zielgewicht in kg" : kind.value === "reps" ? "Wiederholungen" : "Sekunden";
    target.step = kind.value === "weight" ? "any" : 1;
    target.inputMode = kind.value === "weight" ? "decimal" : "numeric";
  }

  const form = h("form", {
    class: "goal-form",
    onsubmit: (event) => {
      event.preventDefault();
      const body = { kind: kind.value };
      if (kind.value === "free") body.text = text.value;
      else {
        body.target = Number(String(target.value).replace(",", "."));
        const chosen = exercise.value;
        if (chosen.startsWith("p:")) { body.name = chosen.slice(2); body.muscle = exercises.find((e) => e.id == null && e.name === body.name)?.muscle ?? null; }
        else body.exercise_id = Number(chosen);
        if (kind.value === "weight" && minReps.value) body.min_reps = Number(minReps.value);
      }
      perform(() => Api.post("/api/goals", body));
    },
  }, kind, exercise, target, minReps, text, h("button", { type: "submit", class: "btn primary" }, "Ziel anlegen"));
  form.hidden = true;                                       // erst nach "Neues Ziel setzen" sichtbar
  const openButton = h("button", { type: "button", class: "btn quiet", onclick: () => {
    form.hidden = !form.hidden;
    openButton.textContent = form.hidden ? "Neues Ziel setzen" : "Abbrechen";
  } }, "Neues Ziel setzen");
  sync();

  const row = (goal) => h("div", { class: "row goal-row" + (goal.achieved_at ? " done" : "") },
    h("label", { class: "goal-check" },
      h("input", { type: "checkbox", checked: Boolean(goal.achieved_at), "aria-label": `${goal.label} abhaken`,
        onchange: () => perform(() => Api.post(`/api/goals/${goal.id}/toggle`)) }),
      h("span", { class: "grow" }, h("strong", {}, goal.label),
        h("span", { class: "muted small block" },
          goal.achieved_at ? `Erreicht am ${new Date(goal.achieved_at).toLocaleDateString("de-DE")}${goal.auto ? " (automatisch)" : ""}`
            : goal.best ? `Bisher: ${goal.best}` : "Noch offen"))),
    h("button", { type: "button", class: "icon-x", "aria-label": `${goal.label} löschen`,
      onclick: () => confirm(`Ziel „${goal.label}“ löschen?`) && perform(() => Api.delete(`/api/goals/${goal.id}`)) }, "✕"));

  return h("section", { class: "goals", "aria-label": "Ziele" },
    goals.length ? h("div", { class: "sheet" }, goals.map(row)) : h("p", { class: "empty" }, "Noch keine Ziele."),
    h("p", {}, openButton),
    form);
}

/* ----- Trainingshäufigkeit und Orte ----- */

/** Wie oft wurde trainiert (gesamt, pro Woche) und wo. Orte lassen sich per Antippen benennen. */
/** Wochenziel: Fortschritt der laufenden Woche und Serie. Festlegen und Ändern per Antippen. */
function buildWeekGoal(week) {
  const edit = () => {
    const input = prompt("Wie viele Trainings pro Woche? (1 bis 14, leer = Wochenziel entfernen)", week.goal ?? "3");
    if (input === null) return;
    perform(() => Api.post("/api/goals/week", { target: input.trim() ? Number(input) : null }));
  };
  if (!week.goal) {
    return h("p", {}, h("button", { type: "button", class: "btn quiet", onclick: edit }, "Wochenziel festlegen"));
  }
  const met = week.done >= week.goal;
  return h("div", { class: "week-goal" },
    h("div", { class: "ex-stat-head" },
      h("strong", {}, "Diese Woche"),
      h("span", {}, `${week.done} von ${week.goal}${met ? " ✓" : ""}`)),
    h("div", { class: "bar-track" }, h("i", { class: "bar-h", style: `width: ${Math.min(100, Math.max(2, (week.done / week.goal) * 100))}%` })),
    h("div", { class: "week-foot" },
      h("span", { class: "muted small" }, week.streak ? `Serie: ${plural(week.streak, "Woche", "Wochen")} in Folge` : "Wochenziel"),
      h("button", { type: "button", class: "btn quiet", onclick: edit }, "Ändern")));
}

function buildFrequency(data, week) {
  const hasData = Boolean(data && data.sessions);          // beim letzten Training gibt es nur das Wochenziel
  const perWeek = hasData ? numberFormat.format(Math.round(data.per_week * 10) / 10) : "";
  const info = makeInfo("Der Standort wird beim Start eines Trainings gespeichert, wenn du ihn erlaubst. "
    + "Die Koordinaten bleiben auf deinem Gerät; nur für die Adresse werden sie (auf ca. 10 m gerundet) einmalig "
    + "an OpenStreetMap geschickt, sobald du online bist. Trainings in der Nähe (ca. 150 m) zählen als derselbe Ort. "
    + "Tippe einen Ort an, um ihm einen Namen zu geben.");
  const placeRow = (place) => h("button", {
    type: "button", class: "row place-row",
    onclick: () => {
      const name = prompt("Name für diesen Ort (leer = Namen entfernen):", place.name ?? "");
      if (name !== null) perform(() => Api.post("/api/places", { lat: place.lat, lon: place.lon, name }));
    },
  },
    h("span", { class: "grow place-text" },
      h("span", {}, place.name ?? place.address ?? "Adresse wird ermittelt …"),
      place.name && place.address ? h("span", { class: "muted small block" }, place.address) : null),
    h("span", { class: "muted small" }, plural(place.sessions, "Training", "Trainings")));

  return h("section", { class: "frequency", "aria-label": "Trainingshäufigkeit" },
    h("div", { class: "info-row" }, h("span", { class: "muted small grow" }, "Wochenziel und Orte"), info[0]),
    buildWeekGoal(week),
    !hasData ? null : h("p", { class: "muted small" }, `${plural(data.sessions, "Training", "Trainings")} · Ø ${perWeek} pro Woche`),
    !hasData ? null : data.places.length || data.without < data.sessions ? h("div", { class: "sheet" },
      data.places.map(placeRow),
      data.without ? h("div", { class: "row" },
        h("span", { class: "grow muted" }, "Ohne Standort"),
        h("span", { class: "muted small" }, plural(data.without, "Training", "Trainings"))) : null)
      : h("p", { class: "muted small" }, "Der Standort wird ab dem nächsten Trainingsstart gespeichert."),
    info[1]);
}

/** Fragt den ungefähren Standort ab und speichert ihn beim Training. Läuft im Hintergrund:
 *  Der Start wird nicht aufgehalten, und ohne Erlaubnis oder Empfang passiert einfach nichts. */
function saveLocation(sessionId) {
  if (!Settings.get("locationOn") || !("geolocation" in navigator)) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => Api.post(`/api/sessions/${sessionId}/location`, { lat: pos.coords.latitude, lon: pos.coords.longitude })
      .then(() => Geocoder.fillMissing()).catch(() => {}),
    () => {},
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60 * 1000 });
}

/** Ermittelt zu gespeicherten Standorten die Adresse über OpenStreetMap (Nominatim). Das klappt nur online;
 *  ohne Verbindung bleibt der Standort einfach ohne Adresse und wird später beim Öffnen der Startseite nachgeholt. */
class Geocoder {
  static busy = false;

  /** Koordinaten -> "Name, Straße Nr., PLZ Ort"; null bei Netzfehler, "" wenn nichts gefunden wurde. */
  static async lookup(lat, lon) {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=de&lat=${lat}&lon=${lon}`;
    let data;
    try {
      const response = await fetch(url, { headers: { Accept: "application/json" } });
      if (!response.ok) return null;
      data = await response.json();
    } catch { return null; }
    const a = data?.address;
    if (!a) return "";
    const road = a.road || a.pedestrian || a.footway || a.path || "";
    const street = [road, a.house_number].filter(Boolean).join(" ");
    const city = [a.postcode, a.city || a.town || a.village || a.municipality || a.suburb].filter(Boolean).join(" ");
    const place = data.name && data.name !== road ? data.name : "";
    return [place, street, city].filter(Boolean).join(", ") || String(data.display_name || "").split(",").slice(0, 3).join(",").trim();
  }

  /** Holt fehlende Adressen nacheinander (Nominatim erlaubt höchstens eine Anfrage pro Sekunde). */
  static async fillMissing() {
    if (Geocoder.busy || !Settings.get("locationOn") || !navigator.onLine) return;
    Geocoder.busy = true;
    let changed = false;
    try {
      for (const item of await Api.get("/api/sessions/needing-address")) {
        const address = await Geocoder.lookup(item.lat, item.lon);
        if (address === null) break;                           // offline oder gesperrt: später erneut versuchen
        await Api.post(`/api/sessions/${item.id}/address`, { address });
        changed = true;
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
    } catch { /* später erneut versuchen */ }
    Geocoder.busy = false;
    if (changed && (location.hash || "#/") === "#/") route();
  }
}

/** Startet nach einem gespeicherten Satz die Satzpause, wenn sie in den Einstellungen eingeschaltet ist.
 *  Nachgetragene Trainings und bereits laufende Intervalle bleiben unberührt. */
function startAutoRest(session) {
  if (!Settings.get("autoRest") || session.backfilled) return;
  if (clock.run && !clock.run.done) return;
  clock.start([{ kind: "rest", seconds: Settings.get("restSeconds"), name: "Satzpause" }], 1);
}

/** Kurzes Aufleuchten eines Eingabefelds als Rückmeldung. */
function flash(input) {
  input.classList.add("changed");
  setTimeout(() => input.classList.remove("changed"), 220);
}


/* ----- Timer: Stoppuhr und Intervall-Timer ----- */

/** Töne für den Timer. Die Töne werden als kleine WAV-Dateien erzeugt und über Audio-Elemente abgespielt:
 *  Auf dem iPhone klingt das zuverlässiger als reines Web-Audio (das der Stumm-Schalter blockiert).
 *  Die Lautstärke wird direkt in die Töne gerechnet (iOS erlaubt keine Lautstärke am Audio-Element). */
class Beeper {
  static KEY = "clockVolume";

  constructor() {
    this.volume = this._load();         // 0 bis 1
    this.pool = [];                     // Audio-Elemente, die beim ersten Tipp freigeschaltet werden
    this.turn = 0;
    this.cache = new Map();
    this.context = null;                // Notlösung: Web-Audio, falls Audio-Elemente nicht abspielen
  }

  _load() {
    try { const v = Number(localStorage.getItem(Beeper.KEY)); return localStorage.getItem(Beeper.KEY) === null ? 1 : Math.min(1, Math.max(0, v)); }
    catch { return 1; }
  }

  setVolume(value) {
    this.volume = Math.min(1, Math.max(0, value));
    this.cache.clear();
    try { localStorage.setItem(Beeper.KEY, String(this.volume)); } catch { /* ohne Speicher weiter */ }
  }

  /** Muss bei einem Tipp des Nutzers aufgerufen werden (Start, Testton): erst dann erlaubt iOS Ton. */
  unlock() {
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch { /* nicht unterstützt */ }
    if (!this.pool.length) for (let i = 0; i < 3; i++) { const el = new Audio(); el.preload = "auto"; this.pool.push(el); }
    for (const el of this.pool) {
      el.src = this._wave(440, 30, 0);
      el.play().then(() => el.pause()).catch(() => {});
    }
    try {
      this.context ??= new (window.AudioContext || window.webkitAudioContext)();
      this.context.resume?.();
    } catch { /* ignorieren */ }
  }

  /** Spielt einen Ton mit der Frequenz freq (Hz) für ms Millisekunden. */
  play(freq, ms) {
    if (this.volume <= 0) return;
    const el = this.pool[this.turn++ % Math.max(1, this.pool.length)];
    if (!el) { this._webAudio(freq, ms); return; }
    el.src = this._wave(freq, ms, this.volume);
    el.currentTime = 0;
    el.play().catch(() => this._webAudio(freq, ms));
  }

  _webAudio(freq, ms) {
    if (!this.context) return;
    try {
      const osc = this.context.createOscillator(), gain = this.context.createGain(), now = this.context.currentTime;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(this.volume, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + ms / 1000);
      osc.connect(gain).connect(this.context.destination);
      osc.start();
      osc.stop(now + ms / 1000);
    } catch { /* ignorieren */ }
  }

  /** Erzeugt einen Sinuston als WAV (16 Bit, mono) und gibt ihn als data-Adresse zurück. */
  _wave(freq, ms, volume) {
    const key = `${freq}/${ms}/${volume}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const rate = 22050, count = Math.floor(rate * ms / 1000), fade = Math.min(count / 2, rate * 0.008);
    const bytes = new Uint8Array(44 + count * 2), view = new DataView(bytes.buffer);
    const text = (offset, value) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    text(0, "RIFF"); view.setUint32(4, 36 + count * 2, true); text(8, "WAVEfmt ");
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, "data"); view.setUint32(40, count * 2, true);
    for (let i = 0; i < count; i++) {
      const envelope = Math.min(1, i / fade, (count - i) / fade);               // kurzes Ein-/Ausblenden gegen Knacken
      view.setInt16(44 + i * 2, Math.sin(2 * Math.PI * freq * i / rate) * envelope * volume * 32000, true);
    }
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const uri = `data:audio/wav;base64,${btoa(binary)}`;
    this.cache.set(key, uri);
    return uri;
  }
}
const beeper = new Beeper();

/** Einstellungen dieses Geräts (localStorage). Fällt der Speicher aus, gelten sie bis zum Schließen der App. */
class Settings {
  static KEY = "settings";
  static DEFAULTS = { locationOn: true, autoRest: false, restSeconds: 90, background: "default", bgX: 50, bgY: 50, bgZoom: 1, bgAspect: null, glass: 50, look: null };
  static _mem = null;

  static all() {
    if (!Settings._mem) {
      let stored = {};
      try { stored = JSON.parse(localStorage.getItem(Settings.KEY) || "{}") || {}; } catch { /* Standardwerte */ }
      Settings._mem = { ...Settings.DEFAULTS, ...stored };
    }
    return Settings._mem;
  }

  static get(key) { return Settings.all()[key]; }

  static set(key, value) {
    Settings.all()[key] = value;
    try { localStorage.setItem(Settings.KEY, JSON.stringify(Settings._mem)); } catch { /* ohne Speicher weiter */ }
  }
}

/** Hintergrund der App: Standard (bisheriger Verlauf), ein Farbschema oder ein eigenes Bild.
 *  Die Wahl liegt in den Einstellungen (Gerät, nicht in der Sicherung). Farbschemas setzen nur das Attribut
 *  data-bg am <html>-Element, die Farben stehen in style.css. Ein eigenes Bild wird verkleinert (Speicherplatz)
 *  als JPEG im Browser-Speicher abgelegt und über die CSS-Variable --bg-image eingeblendet. */
class Background {
  static IMAGE_KEY = "backgroundImage";
  static MAX_SIZE = 1200;                                      // längste Seite des gespeicherten Bildes in Pixeln
  static THEMES = [
    { id: "default", name: "Standard" }, { id: "forest", name: "Wald" }, { id: "dusk", name: "Abend" },
    { id: "ember", name: "Glut" }, { id: "rose", name: "Rosé" }, { id: "graphite", name: "Graphit" },
    { id: "red", name: "Rot" }, { id: "orange", name: "Orange" }, { id: "yellow", name: "Gelb" }, { id: "turquoise", name: "Türkis" },
    { id: "blue", name: "Blau" }, { id: "violet", name: "Violett" }, { id: "brown", name: "Braun" },
  ];

  /** Gespeichertes Bild (Data-URL) oder null. */
  static image() {
    try { return localStorage.getItem(Background.IMAGE_KEY); } catch { return null; }
  }

  /** Aktuelle Wahl auf die Seite anwenden (beim Start und nach jeder Änderung). */
  static apply() {
    const mode = Settings.get("background");
    const image = mode === "image" ? Background.image() : null;
    const root = document.documentElement;
    root.dataset.bg = image ? "image" : (Background.THEMES.some((t) => t.id === mode) ? mode : "default");
    if (image) {
      root.style.setProperty("--bg-image", `url("${image}")`);
      Background.applyCrop(root.style, window.innerWidth, window.innerHeight);
    } else {
      for (const name of ["--bg-image", "--bg-size", "--bg-pos"]) root.style.removeProperty(name);
    }
    Background.useCachedLook();
    Background.schedule();
  }

  /** Seitenverhältnis (Breite / Höhe) des gespeicherten Bildes. Bei Bildern aus der ersten Version fehlt es:
   *  dann wird es einmal aus dem Bild gelesen und der Hintergrund danach neu angewendet. */
  static aspect() {
    const known = Settings.get("bgAspect");
    if (known) return known;
    const data = Background.image();
    if (data) {
      const img = new Image();
      img.onload = () => { Settings.set("bgAspect", img.naturalWidth / img.naturalHeight); Background.apply(); };
      img.src = data;
    }
    return 1;
  }

  /** Größe und Verschiebung des Bildes für eine Fläche von boxW × boxH (Pixel, nur das Verhältnis zählt).
   *  Zoom 1 = Bild füllt die Fläche gerade aus ("cover"); größerer Zoom vergrößert den Ausschnitt-Bereich.
   *  Liefert die CSS-Werte und den überstehenden Rand in Pixeln (so weit lässt sich das Bild verschieben). */
  static layout(boxW, boxH, aspect, zoom) {
    const wide = aspect > boxW / boxH;                             // Bild breiter als die Fläche: Höhe passt, Seiten werden beschnitten
    const width = (wide ? boxH * aspect : boxW) * zoom;
    const height = (wide ? boxH : boxW / aspect) * zoom;
    return {
      size: wide ? `auto ${zoom * 100}%` : `${zoom * 100}% auto`,
      position: `${Settings.get("bgX")}% ${Settings.get("bgY")}%`,
      width, height,                                              // tatsächliche Bildgröße in Pixeln
      overflowX: Math.max(0, width - boxW), overflowY: Math.max(0, height - boxH),
    };
  }

  /** Setzt die CSS-Variablen für Größe und Position des Bildes an einem Element. */
  static applyCrop(style, boxW, boxH) {
    const view = Background.layout(boxW, boxH, Background.aspect(), Settings.get("bgZoom"));
    style.setProperty("--bg-size", view.size);
    style.setProperty("--bg-pos", view.position);
  }

  /** Ausschnitt ändern (Anteil 0–100 je Richtung, Zoom 1–3) und sofort anzeigen. */
  static setCrop({ x = Settings.get("bgX"), y = Settings.get("bgY"), zoom = Settings.get("bgZoom") }) {
    Settings.set("bgX", Math.min(100, Math.max(0, x)));
    Settings.set("bgY", Math.min(100, Math.max(0, y)));
    Settings.set("bgZoom", Math.min(3, Math.max(1, zoom)));
    Background.apply();
  }

  // ----- Transparenz der Glasflächen (Karten, Listen, obere Leiste) -----
  // Basiswerte wie in style.css; bei Regler 50 bleibt alles unverändert (Standard).
  static GLASS_BASE = {
    light: { "--glass": [255, 255, 255, .34], "--glass-strong": [255, 255, 255, .66], "--bar": [242, 242, 247, .55] },
    dark: { "--glass": [72, 74, 94, .38], "--glass-strong": [52, 54, 70, .62], "--bar": [11, 11, 14, .5] },
  };

  /** Regler 0–100 -> Deckkraft: 50 = Standard, darunter durchsichtiger (bis fast klar), darüber deckender (bis 100 % = voll deckend). */
  static glassAlpha(base, level) {
    return level <= 50 ? Math.max(0.04, base * (level / 50)) : base + (1 - base) * ((level - 50) / 50);
  }

  /** Transparenz anwenden: überschreibt die Glasfarben am <html>-Element; bei 50 wieder die Werte aus style.css. */
  static applyGlass() {
    const level = Settings.get("glass");
    const root = document.documentElement;
    const scheme = root.dataset.scheme || Background.deviceScheme();
    for (const [name, [r, g, b, alpha]] of Object.entries(Background.GLASS_BASE[scheme])) {
      if (level === 50) root.style.removeProperty(name);
      else root.style.setProperty(name, `rgba(${r}, ${g}, ${b}, ${Background.glassAlpha(alpha, level).toFixed(3)})`);
    }
  }

  /** Transparenz-Stufe setzen (0–100) und sofort anzeigen. */
  static setGlass(level) {
    Settings.set("glass", Math.min(100, Math.max(0, Math.round(level))));
    Background.applyGlass();
    Background.schedule();
  }

  // ----- Automatische Lesbarkeit: Hell/Dunkel, Schleier und Nebentext passend zum Hintergrund -----
  // Die App prüft den Kontrast zwischen Schrift und den hellsten/dunkelsten Stellen des Hintergrunds (unter den
  // Glasflächen, mit der eingestellten Transparenz). Das Geräte-Schema wird bevorzugt; nur wenn der Kontrast
  // darunter bleibt (unter 5 : 1), wechselt die App auf das andere Schema.

  static MIN_CONTRAST = 5;                                      // Ziel (WCAG AA verlangt 4,5; etwas Reserve für Farbverläufe)
  static _run = 0;                                              // schützt vor veralteten, asynchronen Berechnungen
  static _timer = null;

  /** Dunkles oder helles Schema des Geräts. */
  static deviceScheme() { return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; }

  /** Farbe aus "rgb(...)", "rgba(...)" oder "#rrggbb" als [r, g, b, a]. */
  static parseColor(text) {
    const value = String(text).trim();
    if (value.startsWith("#")) {
      const hex = value.length === 4 ? value.slice(1).replace(/./g, "$&$&") : value.slice(1);
      return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(1);
    }
    if (!value) return [0, 0, 0, 0];                                               // Variable nicht gesetzt: völlig durchsichtig
    const [r, g, b, a = 1] = (value.match(/[\d.]+/g) || [0, 0, 0]).map(Number);
    return [r, g, b, a];
  }

  /** Relative Helligkeit (0 schwarz … 1 weiß) nach WCAG. */
  static luminance([r, g, b]) {
    const lin = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  /** Kontrastverhältnis zweier Farben (1 … 21). */
  static contrast(a, b) {
    const [hi, lo] = [Background.luminance(a), Background.luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }

  /** Farbe top (mit Deckkraft) über bottom gelegt -> [r, g, b]. */
  static over([r, g, b, a], bottom) { return [r, g, b].map((v, i) => v * a + bottom[i] * (1 - a)); }

  /** Aktuelle CSS-Variable als Farbe lesen. */
  static cssColor(name) { return Background.parseColor(getComputedStyle(document.documentElement).getPropertyValue(name)); }

  /** Hellste und dunkelste Stelle des Hintergrunds (ohne Glas): bei Farbschemas aus den Farbvariablen,
   *  bei eigenem Bild aus dem sichtbaren Bildausschnitt. Liefert eine Liste von [r, g, b]. */
  static async backdropColors() {
    if (document.documentElement.dataset.bg === "image") return Background.sampleImage();
    const base = Background.cssColor("--bg").slice(0, 3);
    const tintA = Background.over(Background.cssColor("--tint-a"), base), tintB = Background.over(Background.cssColor("--tint-b"), base);
    const hasTint = Background.cssColor("--tint-a")[3] > 0;
    const ground = hasTint ? tintA.map((v, i) => (v + tintB[i]) / 2) : base;      // Standard und Bild haben keinen Farbgrund
    const colors = hasTint ? [tintA, tintB] : [base];
    for (const name of ["--wash-a", "--wash-b", "--wash-c", "--wash-d"]) colors.push(Background.over(Background.cssColor(name), ground));
    return colors;
  }

  /** Eigenes Bild: sichtbaren Ausschnitt klein nachzeichnen, die 4 % dunkelsten und hellsten Bildpunkte liefern. */
  static async sampleImage() {
    const data = Background.image();
    if (!data) return [[128, 128, 128]];
    if (Background._imgData !== data) {
      const img = new Image();
      await new Promise((resolve) => { img.onload = img.onerror = resolve; img.src = data; });
      Background._img = img; Background._imgData = data;
    }
    const img = Background._img;
    if (!img.naturalWidth) return [[128, 128, 128]];
    const boxW = window.innerWidth, boxH = window.innerHeight;
    const view = Background.layout(boxW, boxH, img.naturalWidth / img.naturalHeight, Settings.get("bgZoom"));
    const f = 24 / boxW;                                                           // Probe: 24 Punkte breit
    const canvas = document.createElement("canvas");
    canvas.width = 24; canvas.height = Math.max(1, Math.round(boxH * f));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, (boxW - view.width) * (Settings.get("bgX") / 100) * f, (boxH - view.height) * (Settings.get("bgY") / 100) * f,
      view.width * f, view.height * f);
    const pixels = [];
    const raw = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < raw.length; i += 4) pixels.push([raw[i], raw[i + 1], raw[i + 2]]);
    pixels.sort((p, q) => Background.luminance(p) - Background.luminance(q));
    const at = (share) => pixels[Math.min(pixels.length - 1, Math.max(0, Math.round(share * (pixels.length - 1))))];
    return [at(0.04), at(0.96)];
  }

  /** Bewertet ein Schema: Schleier (nur Bild) so wählen, dass der Kontrast reicht; liefert { scheme, veil, worst, surfaces }. */
  static evaluate(scheme, colors) {
    const root = document.documentElement;
    root.dataset.scheme = scheme;
    Background.applyGlass();                                                       // Glasfarben des Schemas (inkl. Transparenz)
    const glass = Background.cssColor("--glass");
    const ink = Background.cssColor("--ink");
    const isImage = root.dataset.bg === "image";
    const veilColor = scheme === "dark" ? [0, 0, 0] : [255, 255, 255];
    // Text steht teils direkt auf dem Hintergrund (Überschriften), teils auf Glasflächen: beides prüfen
    const surfaces = (alpha) => colors.flatMap((c) => {
      const bare = Background.over([...veilColor, alpha], c);
      return [bare, Background.over(glass, bare)];
    });
    const worstOf = (list) => Math.min(...list.map((s) => Background.contrast(ink, s)));
    // Schleier: bei Bildern mindestens der bisherige Standard, bei Farbschemas nur wenn nötig; so lange verstärken, bis der Kontrast reicht
    let veil = isImage ? (scheme === "dark" ? 0.42 : 0.22) : 0;
    const target = Background.MIN_CONTRAST + (isImage ? 1 : 0);
    while (veil < 0.8 && worstOf(surfaces(veil)) < target) veil += 0.05;
    const list = surfaces(veil);
    return { scheme, veil, worst: worstOf(list), surfaces: list };
  }

  /** Neuberechnung (kurz verzögert, damit z. B. Ziehen im Ausschnitt-Editor nicht jedes Mal rechnet). */
  static schedule() {
    clearTimeout(Background._timer);
    Background._timer = setTimeout(() => Background.refresh().catch(() => {}), 60);
  }

  /** Hell/Dunkel, Schleier und Nebentext passend zum Hintergrund bestimmen und anwenden. */
  static async refresh() {
    const run = ++Background._run;
    const root = document.documentElement;
    const colors = await Background.backdropColors();
    if (run !== Background._run) return;
    const device = Background.deviceScheme();
    let best = Background.evaluate(device, colors);
    if (best.worst < Background.MIN_CONTRAST) {
      const other = Background.evaluate(device === "dark" ? "light" : "dark", colors);
      if (other.worst > best.worst) best = other;
    }
    root.dataset.scheme = best.scheme;
    Background.applyGlass();
    Background.setVeil(best.scheme, best.veil);
    // Nebentext: bei zu wenig Kontrast schrittweise zur Schriftfarbe hin abdunkeln bzw. aufhellen
    root.style.removeProperty("--muted");
    const muted = Background.cssColor("--muted"), ink = Background.cssColor("--ink");
    let mix = 0;
    const mixed = (t) => muted.slice(0, 3).map((v, i) => Math.round(v + (ink[i] - v) * t));
    while (mix < 1 && Math.min(...best.surfaces.map((s) => Background.contrast(mixed(mix), s))) < Background.MIN_CONTRAST) mix = Math.min(1, mix + 0.1);
    if (mix > 0) root.style.setProperty("--muted", `rgb(${mixed(mix).join(", ")})`);
    // Ergebnis merken: beim nächsten Start sofort ohne Aufblitzen anwenden
    Settings.set("look", { key: Background.lookKey(), scheme: best.scheme, veil: best.veil, muted: mix > 0 ? root.style.getPropertyValue("--muted") : null });
  }

  /** Schleier über dem Hintergrund setzen: weiß im hellen, schwarz im dunklen Schema; ohne Stärke entfällt er
   *  (bei einem Bild bleibt der Standard-Schleier aus style.css). */
  static setVeil(scheme, alpha) {
    const root = document.documentElement, v = scheme === "dark" ? 0 : 255;
    if (alpha > 0) root.style.setProperty("--veil", `rgba(${v}, ${v}, ${v}, ${alpha.toFixed(2)})`);
    else root.style.removeProperty("--veil");
  }

  /** Kennung der Einstellungen, von denen das Ergebnis abhängt (Hintergrund, Ausschnitt, Transparenz, Gerät). */
  static lookKey() {
    return [Settings.get("background"), Settings.get("bgX"), Settings.get("bgY"), Settings.get("bgZoom"), Settings.get("glass"),
      Background.deviceScheme(), window.innerWidth > window.innerHeight].join("|");
  }

  /** Letztes Ergebnis sofort anwenden, falls die Einstellungen gleich geblieben sind; sonst Schema des Geräts. */
  static useCachedLook() {
    const root = document.documentElement, look = Settings.get("look");
    const valid = look && look.key === Background.lookKey();
    root.dataset.scheme = valid ? look.scheme : Background.deviceScheme();
    Background.setVeil(root.dataset.scheme, valid ? look.veil : 0);
    if (valid && look.muted) root.style.setProperty("--muted", look.muted); else root.style.removeProperty("--muted");
    Background.applyGlass();
  }

  /** Farbschema oder Standard wählen. */
  static choose(id) {
    Settings.set("background", id);
    Background.apply();
  }

  /** Eigenes Bild übernehmen: verkleinern, als JPEG speichern, einschalten. */
  static async setImage(file) {
    if (!file || !file.type.startsWith("image/")) throw new AppError("Bitte ein Bild auswählen.", 422);
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new AppError("Das Bild konnte nicht gelesen werden.", 422));
        el.src = url;
      });
      const scale = Math.min(1, Background.MAX_SIZE / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/jpeg", 0.82);
      try { localStorage.setItem(Background.IMAGE_KEY, data); }
      catch { throw new AppError("Das Bild ist zu groß zum Speichern.", 507); }
      Settings.set("bgAspect", canvas.width / canvas.height);
      Settings.set("bgX", 50); Settings.set("bgY", 50); Settings.set("bgZoom", 1);       // neuer Ausschnitt: mittig, ohne Zoom
    } finally {
      URL.revokeObjectURL(url);
    }
    Background.choose("image");
  }

  /** Eigenes Bild löschen und zum Standard zurückkehren. */
  static removeImage() {
    try { localStorage.removeItem(Background.IMAGE_KEY); } catch { /* nichts zu löschen */ }
    Background.choose("default");
  }
}
Background.apply();                                             // gleich beim Start, damit nichts aufblitzt
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => Background.apply());   // Hell/Dunkel-Wechsel des Geräts
window.addEventListener("resize", () => { Background.apply(); });   // Drehen des Geräts: Ausschnitt und Kontrast neu berechnen

/** Wählrad wie beim iPhone: nach oben wischen erhöht, nach unten wischen verringert den Wert.
 *  Auch per Antippen von Vorgänger/Nachfolger, Mausrad und Pfeiltasten bedienbar. Keine Tastatur nötig. */
class Wheel {
  static ROW = 28;                                   // Wischstrecke in Pixeln pro Wert

  /** Mögliche Dauern in Sekunden: 5er-Schritte bis 2 min, 15er bis 10 min, danach 30er-Schritte. */
  static durations(max = 3600) {
    const list = [];
    for (let v = 5; v <= max; v += v < 120 ? 5 : v < 600 ? 15 : 30) list.push(v);
    return list;
  }

  /** values: aufsteigende Liste; value: Startwert (wird bei Bedarf ergänzt); onChange(wert) meldet jede Änderung. */
  constructor(values, value, onChange, { format = String, label = "" } = {}) {
    this.values = values.includes(value) ? [...values] : [...values, value].sort((a, b) => a - b);
    this.index = this.values.indexOf(value);
    this.onChange = onChange;
    this.format = format;
    this.above = h("span", { class: "wheel-side" });
    this.current = h("span", { class: "wheel-now" });
    this.below = h("span", { class: "wheel-side" });
    this.element = h("div", { class: "wheel", role: "spinbutton", tabindex: 0, "aria-label": label }, this.above, this.current, this.below);
    this._bind();
    this._draw();
  }

  get value() { return this.values[this.index]; }

  _move(to) {
    const index = Math.min(this.values.length - 1, Math.max(0, to));
    if (index === this.index) return false;
    this.index = index;
    this._draw();
    this.onChange(this.value);
    return true;
  }

  _draw() {
    const at = (i) => (this.values[i] === undefined ? "" : this.format(this.values[i]));
    this.above.textContent = at(this.index + 1);       // nach oben wischen = größere Werte erscheinen oben
    this.current.textContent = at(this.index);
    this.below.textContent = at(this.index - 1);
    this.element.setAttribute("aria-valuenow", String(this.value));
    this.element.setAttribute("aria-valuetext", this.format(this.value));
  }

  _bind() {
    const el = this.element;
    let startY = 0, startIndex = 0, dragging = false, moved = false, samples = [], momentum = null;

    el.addEventListener("pointerdown", (event) => {
      clearInterval(momentum);
      dragging = true; moved = false;
      startY = event.clientY; startIndex = this.index;
      samples = [{ y: event.clientY, t: event.timeStamp }];
      try { el.setPointerCapture(event.pointerId); } catch { /* ignorieren */ }
    });
    el.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const dy = startY - event.clientY;               // nach oben wischen = positiv
      if (Math.abs(dy) > 4) moved = true;
      this._move(startIndex + Math.round(dy / Wheel.ROW));
      samples.push({ y: event.clientY, t: event.timeStamp });
      if (samples.length > 6) samples.shift();
    });
    const end = (event) => {
      if (!dragging) return;
      dragging = false;
      if (!moved) {                                    // Antippen: oberer Teil = höher, unterer Teil = niedriger
        const rect = el.getBoundingClientRect();
        const part = (event.clientY - rect.top) / rect.height;
        if (part < 0.34) this._move(this.index + 1); else if (part > 0.66) this._move(this.index - 1);
        return;
      }
      // Schwung: schneller Wisch läuft noch ein Stück weiter
      const a = samples[0], b = samples[samples.length - 1];
      const speed = b.t > a.t ? (a.y - b.y) / (b.t - a.t) : 0;          // Pixel pro Millisekunde
      let extra = Math.max(-40, Math.min(40, Math.round(speed * 260 / Wheel.ROW)));
      if (Math.abs(extra) < 2) return;
      momentum = setInterval(() => {
        const dir = Math.sign(extra);
        if (!extra || !this._move(this.index + dir)) { clearInterval(momentum); return; }
        extra -= dir;
      }, 45);
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", () => { dragging = false; });

    let wheelSum = 0;
    el.addEventListener("wheel", (event) => {
      event.preventDefault();
      wheelSum += event.deltaY;
      while (Math.abs(wheelSum) >= 40) { this._move(this.index + Math.sign(wheelSum)); wheelSum -= 40 * Math.sign(wheelSum); }
    }, { passive: false });
    el.addEventListener("keydown", (event) => {
      const dir = { ArrowUp: 1, ArrowDown: -1, PageUp: 5, PageDown: -5 }[event.key];
      if (dir) { event.preventDefault(); this._move(this.index + dir); }
    });
  }
}

/** Die Uhr läuft unabhängig von der angezeigten Seite weiter (auch während eines Workouts).
 *  Alle Zeiten werden aus Zeitstempeln berechnet, nicht aus gezählten Ticks: So bleibt sie genau,
 *  auch wenn iOS die Seite kurz anhält. */
class IntervalClock {
  constructor() {
    this.watch = { running: false, startedAt: 0, elapsed: 0, laps: [] };   // Stoppuhr (elapsed in ms)
    this.run = null;          // laufende Abfolge: { phases, index, endAt, paused, remaining, done }
    this.view = null;         // Funktion der geöffneten Timer-Seite, wird bei jedem Tick aufgerufen
    this.ticker = null;
    this.wakeLock = null;
    this._lastBeep = null;
  }

  // ----- Stoppuhr -----
  watchMs() { return this.watch.elapsed + (this.watch.running ? Date.now() - this.watch.startedAt : 0); }

  toggleWatch() {
    this.unlockAudio();
    const w = this.watch;
    if (w.running) { w.elapsed = this.watchMs(); w.running = false; }
    else { w.startedAt = Date.now(); w.running = true; }
    this._sync();
  }

  lap() {
    const w = this.watch, total = this.watchMs();
    if (!w.running) return;
    w.laps.unshift({ total, split: total - (w.laps[0]?.total ?? 0) });
  }

  resetWatch() { this.watch = { running: false, startedAt: 0, elapsed: 0, laps: [] }; this._sync(); }

  // ----- Intervall-Abfolge -----
  /** Startet eine Abfolge: Schritte (Belastung/Pause) werden `repeats`-mal hintereinander gespielt. */
  start(steps, repeats) {
    this.unlockAudio();
    const phases = [];
    for (let round = 1; round <= repeats; round++) steps.forEach((s) => phases.push({ ...s, round, rounds: repeats }));
    this.run = { phases, index: 0, endAt: Date.now() + phases[0].seconds * 1000, paused: false, remaining: 0, done: false };
    this._lastBeep = null;
    this.beep(880, 350);
    this._sync();
  }

  stop() { this.run = null; this._sync(); }

  get phase() { return this.run && !this.run.done ? this.run.phases[this.run.index] : null; }

  remainingMs() {
    const r = this.run;
    if (!r || r.done) return 0;
    return r.paused ? r.remaining : Math.max(0, r.endAt - Date.now());
  }

  pauseResume() {
    const r = this.run;
    if (!r || r.done) return;
    if (r.paused) { r.endAt = Date.now() + r.remaining; r.paused = false; }
    else { r.remaining = Math.max(0, r.endAt - Date.now()); r.paused = true; }
    this._sync();
  }

  skip() { if (this.run && !this.run.done) { this.run.endAt = Date.now(); this.run.paused = false; this._tick(); } }

  /** Läuft irgendetwas? (dann tickt die Uhr und die Anzeige oben erscheint) */
  get active() { return this.watch.running || Boolean(this.run && !this.run.done); }

  // ----- Intern -----
  _sync() {
    if (this.active && !this.ticker) this.ticker = setInterval(() => this._tick(), 100);
    if (!this.active && this.ticker) { clearInterval(this.ticker); this.ticker = null; }
    this._wake(this.active);
    this._tick();
  }

  _tick() {
    const r = this.run;
    if (r && !r.done && !r.paused) {
      // Mehrere Schritte nachholen, falls die Seite zwischendurch angehalten war
      let changed = false;
      while (!r.done && Date.now() >= r.endAt) {
        r.index += 1;
        changed = true;
        if (r.index >= r.phases.length) { r.done = true; r.index = r.phases.length - 1; }
        else r.endAt += r.phases[r.index].seconds * 1000;
      }
      if (changed) {
        this._lastBeep = null;
        if (r.done) {
          this.beep(660, 250); setTimeout(() => this.beep(660, 250), 350); setTimeout(() => this.beep(990, 600), 700);
          navigator.vibrate?.([200, 100, 200, 100, 400]);
          this._sync();                                  // Uhr anhalten, die Anzeige bleibt stehen
        } else { this.beep(880, 350); navigator.vibrate?.(200); }
      } else {
        // Die letzten drei Sekunden eines Schritts: kurzer Piepton pro Sekunde
        const left = Math.ceil((r.endAt - Date.now()) / 1000);
        if (left >= 1 && left <= 3 && this._lastBeep !== left) { this._lastBeep = left; this.beep(660, 120); }
      }
    }
    this.view?.();
    clockPill();
  }

  /** Ton muss auf iOS bei einem Tipp freigeschaltet werden: passiert beim Start. */
  unlockAudio() { beeper.unlock(); }

  beep(freq, ms) { beeper.play(freq, ms); }

  /** Display wach halten, solange die Uhr läuft (wenn der Browser es unterstützt). */
  async _wake(on) {
    try {
      if (on && !this.wakeLock && navigator.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request("screen");
        this.wakeLock.addEventListener("release", () => { this.wakeLock = null; });
      } else if (!on && this.wakeLock) { await this.wakeLock.release(); this.wakeLock = null; }
    } catch { /* nicht verfügbar: kein Problem */ }
  }
}
const clock = new IntervalClock();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && clock.active) clock._wake(true); });

/** Stoppuhr-Format: "01:23.4". */
const formatWatch = (ms) => {
  const t = Math.floor(ms / 100), tenths = t % 10, s = Math.floor(t / 10) % 60, m = Math.floor(t / 600);
  return `${pad(m)}:${pad(s)}.${tenths}`;
};

/** Kleine Anzeige oben in der Leiste, solange der Timer läuft und man nicht auf der Timer-Seite ist. */
function clockPill() {
  const pill = document.getElementById("clock-pill");
  if (!pill) return;
  const onPage = (location.hash || "").startsWith("#/timer");
  pill.hidden = !clock.active || onPage;
  if (pill.hidden) return;
  pill.textContent = clock.run && !clock.run.done
    ? `${clock.phase?.kind === "rest" ? "Pause" : "Los"} ${formatDuration(Math.ceil(clock.remainingMs() / 1000))}`
    : formatWatch(clock.watchMs()).slice(0, -2);
}

const KIND_LABEL = { work: "Belastung", rest: "Pause" };
/** Anzeigename einer Phase: der eigene Name, sonst "Belastung" bzw. "Pause". */
const phaseName = (step) => step.name?.trim() || KIND_LABEL[step.kind];
const stepsTotal = (draft) => draft.steps.reduce((sum, s) => sum + s.seconds, 0) * draft.repeats;

async function renderTimer() {
  const presets = await Api.get("/api/timers");
  const tab = (label, value) => h("button", {
    type: "button", class: "seg" + (state.timerTab === value ? " active" : ""),
    onclick: () => { state.timerTab = value; route(); },
  }, label);

  return [
    backLink(state.timerReturn || (state.session ? "#/session" : "#/"), "Zurück"),
    h("h1", {}, "Timer"),
    h("div", { class: "segmented timer-tabs" }, tab("Stoppuhr", "stopwatch"), tab("Intervall", "interval")),
    state.timerTab === "stopwatch" ? buildStopwatch() : (clock.run ? buildIntervalRun() : buildIntervalEditor(presets)),
  ];
}

/** Stoppuhr mit Rundenzeiten. */
function buildStopwatch() {
  const display = h("div", { class: "clock-big" }, formatWatch(clock.watchMs()));
  const lapList = h("div", { class: "sheet laps" });
  const startBtn = h("button", { type: "button", class: "btn primary big", onclick: () => { clock.toggleWatch(); draw(); } });
  const lapBtn = h("button", { type: "button", class: "btn", onclick: () => { clock.lap(); draw(); } }, "Runde");
  const resetBtn = h("button", { type: "button", class: "btn quiet", onclick: () => { clock.resetWatch(); draw(); } }, "Zurücksetzen");

  function draw() {
    display.textContent = formatWatch(clock.watchMs());
    startBtn.textContent = clock.watch.running ? "Stopp" : clock.watch.elapsed ? "Weiter" : "Start";
    lapBtn.disabled = !clock.watch.running;
    resetBtn.disabled = clock.watch.running || !clock.watch.elapsed;
    lapList.hidden = !clock.watch.laps.length;
    if (lapList.childElementCount !== clock.watch.laps.length) {
      lapList.replaceChildren(...clock.watch.laps.map((l, i, all) => h("div", { class: "row" },
        h("span", { class: "grow muted" }, `Runde ${all.length - i}`),
        h("span", { class: "muted small" }, formatWatch(l.split)),
        h("strong", {}, formatWatch(l.total)))));
    }
  }
  clock.view = () => { if (display.isConnected) draw(); };
  draw();
  return h("section", { class: "clock-card" }, display, h("div", { class: "clock-actions" }, lapBtn, startBtn), resetBtn, lapList);
}

/** Einstellen einer Abfolge: beliebig viele Belastungs- und Pausenzeiten, Durchgänge, speichern. */
function buildIntervalEditor(presets) {
  const draft = state.timerDraft;
  const total = h("p", { class: "muted small" });
  const list = h("div", { class: "sheet steps" });

  const updateTotal = () => { total.textContent = `Gesamtdauer: ${formatDuration(stepsTotal(draft))}`; };
  const drawSteps = () => {
    list.replaceChildren(...draft.steps.map((step, index) => {
      const seconds = new Wheel(Wheel.durations(), step.seconds, (value) => { step.seconds = value; updateTotal(); },
        { format: formatDuration, label: `Dauer: ${KIND_LABEL[step.kind]}` });
      const name = h("input", {
        type: "text", maxlength: 30, placeholder: "Name (optional), z. B. Liegestütze", value: step.name ?? "", "aria-label": "Name der Phase",
        oninput: () => { step.name = name.value; },
      });
      return h("div", { class: "row step-row " + step.kind },
        h("button", { type: "button", class: "kind", onclick: () => { step.kind = step.kind === "work" ? "rest" : "work"; drawSteps(); } },
          KIND_LABEL[step.kind]),
        seconds.element,
        h("button", { type: "button", class: "icon-x", "aria-label": "Schritt entfernen",
          disabled: draft.steps.length < 2, onclick: () => { draft.steps.splice(index, 1); drawSteps(); } }, "✕"),
        name);
    }));
    updateTotal();
  };

  const repeats = new Wheel(Array.from({ length: 99 }, (_, i) => i + 1), draft.repeats,
    (value) => { draft.repeats = value; updateTotal(); }, { format: (v) => `${v} ×`, label: "Durchgänge" }).element;
  const nameInput = h("input", {
    type: "text", maxlength: 40, placeholder: "Name zum Speichern", value: draft.name, "aria-label": "Name der Abfolge",
    oninput: () => { draft.name = nameInput.value; },
  });

  drawSteps();
  return h("section", { class: "interval" },
    presets.length ? h("div", { class: "sheet presets" }, presets.map((p) =>
      h("div", { class: "row" },
        h("button", {
          type: "button", class: "preset grow",
          onclick: () => { state.timerDraft = { name: p.name, repeats: p.repeats, steps: p.steps.map((x) => ({ ...x })) }; route(); },
        }, h("strong", {}, p.name),
          h("span", { class: "muted small block" }, `${p.repeats} × ${p.steps.map((x) => `${phaseName(x)} ${formatDuration(x.seconds)}`).join(" · ")}`)),
        h("button", { type: "button", class: "icon-x", "aria-label": `${p.name} löschen`,
          onclick: () => confirm(`„${p.name}“ löschen?`) && perform(() => Api.delete(`/api/timers/${p.id}`)) }, "✕")))) : null,
    list,
    h("div", { class: "actions" },
      h("button", { type: "button", class: "btn quiet", onclick: () => { draft.steps.push({ kind: "work", seconds: 40, name: "" }); drawSteps(); } }, "+ Belastung"),
      h("button", { type: "button", class: "btn quiet", onclick: () => { draft.steps.push({ kind: "rest", seconds: 20, name: "" }); drawSteps(); } }, "+ Pause")),
    h("div", { class: "field" }, h("label", {}, "Durchgänge (die Abfolge wird so oft gespielt)"), repeats),
    total,
    h("button", { type: "button", class: "btn primary big", onclick: () => { clock.start(draft.steps.map((s) => ({ ...s })), draft.repeats); route(); } }, "Start"),
    h("div", { class: "inline-form" }, nameInput,
      h("button", { type: "button", class: "btn", onclick: () => {
        if (!draft.name.trim()) return toast("Bitte einen Namen eingeben.");
        perform(() => Api.post("/api/timers", { name: draft.name, repeats: draft.repeats, steps: draft.steps }));
      } }, "Speichern")));
}

/** Laufende Abfolge: große Restzeit, Schritt und Durchgang, Pause / Überspringen / Beenden. */
function buildIntervalRun() {
  const label = h("div", { class: "clock-phase" });
  const display = h("div", { class: "clock-big" });
  const info = h("p", { class: "muted small center" });
  const pauseBtn = h("button", { type: "button", class: "btn", onclick: () => { clock.pauseResume(); draw(); } });
  const skipBtn = h("button", { type: "button", class: "btn", onclick: () => clock.skip() }, "Überspringen");
  const card = h("section", { class: "clock-card" }, label, display, info,
    h("div", { class: "clock-actions" }, pauseBtn, skipBtn),
    h("button", { type: "button", class: "btn quiet", onclick: () => { clock.stop(); route(); } }, "Beenden"));

  function draw() {
    const r = clock.run;
    if (!r) return;
    const phase = r.phases[r.index];
    card.className = "clock-card " + (r.done ? "done" : phase.kind);
    label.textContent = r.done ? "Geschafft!" : phaseName(phase);
    display.textContent = r.done ? "0:00" : formatDuration(Math.ceil(clock.remainingMs() / 1000));
    const next = r.phases[r.index + 1];
    info.textContent = r.done ? `${phase.rounds} Durchgänge abgeschlossen`
      : `Durchgang ${phase.round} von ${phase.rounds}` + (next ? ` · danach ${phaseName(next)} ${formatDuration(next.seconds)}` : " · letzter Schritt");
    pauseBtn.textContent = r.paused ? "Weiter" : "Pause";
    pauseBtn.disabled = skipBtn.disabled = r.done;
  }
  clock.view = () => { if (display.isConnected) draw(); };
  draw();
  return card;
}

/** Eingabe für Zeitübungen (z. B. Handstand): Stoppuhr starten, die Zeit landet im Feld und lässt sich anpassen. */
function buildTimedSetPanel(session, exercise, doneHere) {
  const seconds = h("input", {
    type: "number", id: "field-seconds", inputmode: "numeric", min: 1, max: 86400, step: 1, required: true,
    "aria-label": "Zeit in Sekunden",
  });
  const display = h("div", { class: "clock-big small" }, "0:00");
  const note = h("input", { type: "text", maxlength: 200, autocomplete: "off", placeholder: "Anmerkung (optional)", "aria-label": "Anmerkung zum Satz" });
  const saveButton = h("button", { type: "submit", class: "btn primary" }, "Satz speichern");
  const warmup = h("input", { type: "checkbox", id: "field-warmup" });

  let startedAt = 0, ticker = null;
  const stopTimer = () => {
    clearInterval(ticker); ticker = null;
    seconds.value = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    display.textContent = formatDuration(Number(seconds.value));
  };
  const toggle = h("button", { type: "button", class: "btn primary big", onclick: () => {
    clock.unlockAudio();
    if (ticker) { stopTimer(); toggle.textContent = "Start"; clock.beep(880, 200); return; }
    startedAt = Date.now(); seconds.value = "";
    ticker = setInterval(() => {
      if (display.isConnected) display.textContent = formatDuration(Math.floor((Date.now() - startedAt) / 1000));
      else { clearInterval(ticker); ticker = null; }
    }, 200);
    toggle.textContent = "Stopp";
  } }, "Start");
  seconds.addEventListener("input", () => { display.textContent = formatDuration(Math.max(0, Math.floor(Number(seconds.value)) || 0)); });

  const panel = h("form", {
    class: "set-panel",
    onsubmit: (event) => {
      event.preventDefault();
      if (ticker) stopTimer();
      if (Settings.get("autoRest")) clock.unlockAudio();        // Ton darf nur nach einem Tipp starten
      saveButton.disabled = true;
      perform(async () => {
        const saved = announceGoals(await Api.post(`/api/sessions/${session.id}/sets`, {
          exercise_id: exercise.id, seconds: Math.floor(Number(seconds.value)), note: note.value.trim() || null,
          warmup: warmup.checked,
        }));
        startAutoRest(session);
        return saved;
      }).finally(() => { saveButton.disabled = false; });
    },
  },
    h("h2", {}, `Satz ${doneHere + 1}`),
    display,
    toggle,
    numberField(h("label", { for: "field-seconds" }, "Zeit in Sekunden (anpassbar)"), seconds, [1, 5, 10, -1, -5, -10], 0, "Sekunden"),
    h("label", { class: "check" }, warmup, "Aufwärmsatz"),
    note,
    saveButton);

  /** Übernimmt die Zeit eines früheren Satzes aus der Liste. */
  panel.applySet = (set) => {
    seconds.value = set.seconds;
    display.textContent = formatDuration(set.seconds);
    flash(seconds);
    panel.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  return panel;
}

/* ----- Workout auswählen (zum Starten und zum Nachtragen) ----- */

/** Liste der Workouts zum Antippen. Vorausgewählt ist das zuletzt verwendete
 *  Workout, sonst das zuletzt erstellte. onChange(workout) meldet jede Auswahl. */
function workoutChooser(workouts, onChange) {
  // Zuletzt verwendete zuerst; ohne Verwendung bleibt die Reihenfolge "neueste zuerst"
  const sorted = [...workouts].sort((a, b) =>
    (b.last_used_at ? Date.parse(b.last_used_at) : 0) - (a.last_used_at ? Date.parse(a.last_used_at) : 0));
  let selectedId = sorted[0].id;

  const options = sorted.map((w) => ({
    workout: w,
    label: h("label", { class: "choice" },
      h("input", { type: "radio", name: "workout", value: w.id, checked: w.id === selectedId, onchange: () => select(w.id) }),
      h("i", { class: "dot lg", style: `background: ${w.color}` }),
      h("span", { class: "choice-main" },
        h("strong", {}, w.name),
        h("span", { class: "muted small" },
          w.exercises.length ? plural(w.exercises.length, "Übung", "Übungen") : "Noch keine Übungen")),
      w.last_used_at
        ? h("span", { class: "muted small" }, "zuletzt " + new Date(w.last_used_at).toLocaleDateString("de-DE", { day: "numeric", month: "short" }))
        : null),
  }));

  function select(id) {
    selectedId = id;
    options.forEach((o) => o.label.classList.toggle("selected", o.workout.id === id));
    onChange(workouts.find((w) => w.id === id));
  }
  select(selectedId);

  return {
    element: h("div", { class: "sheet" }, options.map((o) => o.label)),
    get selectedId() { return selectedId; },
  };
}

/* ----- Training starten ----- */

async function renderStart() {
  if (state.session) { location.hash = "#/session"; return null; }

  const workouts = await Api.get("/api/workouts");
  const header = [backLink("#/", "Kalender"), h("h1", {}, "Workout starten")];
  if (!workouts.length) return [...header, ...noWorkoutsHint()];

  const startButton = h("button", {
    type: "button", class: "btn primary big",
    onclick: () => perform(async () => {
      const session = await Api.post("/api/sessions", { workout_id: chooser.selectedId });
      saveLocation(session.id);
      location.hash = "#/session";
    }),
  }, "Training starten");
  const chooser = workoutChooser(workouts, (w) => { startButton.disabled = !w.exercises.length; });

  return [...header, chooser.element, h("div", { class: "start-bar" }, startButton)];
}

/* ----- Training nachtragen ----- */

async function renderBackfill() {
  const workouts = await Api.get("/api/workouts");
  const header = [backLink("#/", "Kalender"), h("h1", {}, "Training nachtragen")];
  if (!workouts.length) return [...header, ...noWorkoutsHint()];

  const today = dayKey(new Date());
  const dateInput = h("input", { type: "date", id: "backfill-date", value: today, max: today, required: true });
  const timeInput = h("input", { type: "time", id: "backfill-time", value: new Date().toTimeString().slice(0, 5), required: true });
  const submit = h("button", { type: "submit", class: "btn primary big" }, "Training anlegen");
  const chooser = workoutChooser(workouts, (w) => { submit.disabled = !w.exercises.length; });

  const form = h("form", {
    onsubmit: (event) => {
      event.preventDefault();
      perform(async () => {
        const session = await Api.post("/api/sessions/backfill", {
          workout_id: chooser.selectedId, date: dateInput.value, time: timeInput.value,
        });
        location.hash = `#/log/${session.id}`;
      });
    },
  },
    chooser.element,
    h("div", { class: "fields when" },
      h("div", { class: "field" }, h("label", { for: "backfill-date" }, "Datum"), dateInput),
      h("div", { class: "field" }, h("label", { for: "backfill-time" }, "Uhrzeit"), timeInput)),
    withInfo(h("span", { class: "muted small" }, "Wann war das Training?"),
      "Danach trägst du die Sätze wie im normalen Training ein. Alle Sätze erhalten die gewählte Uhrzeit."),
    h("div", { class: "start-bar" }, submit));

  return [...header, form];
}

/* ----- Übungsliste eines Trainings (laufend oder nachgetragen) ----- */

async function renderLiveSession() {
  if (!state.session) { location.hash = "#/"; return null; }
  return buildSessionPage(state.session);
}

async function renderLoggedSession(sessionId) {
  const [session, workouts] = await Promise.all([loadSession(sessionId), Api.get("/api/workouts")]);
  return buildSessionPage(session, workouts);
}

/** Zeile, die sich von rechts nach links wischen lässt und dahinter einen "Löschen"-Knopf zeigt.
 *  Ein Tipp auf die Zeile funktioniert weiter normal; nach dem Wischen bleibt sie offen, bis man zurückwischt. */
function buildSwipeRow(content, onDelete) {
  const WIDTH = 96;                                          // Breite des Löschen-Knopfs in Pixeln
  const button = h("button", { type: "button", class: "swipe-delete", tabindex: -1, onclick: onDelete }, "Löschen");
  const wrap = h("div", { class: "swipe-wrap" }, button, content);
  let startX = 0, startY = 0, base = 0, offset = 0, dragging = false, horizontal = null;

  const show = (x, animate) => {
    offset = Math.max(-WIDTH, Math.min(0, x));
    content.classList.toggle("animate", animate);
    content.style.transform = offset ? `translateX(${offset}px)` : "";
    wrap.classList.toggle("swiped", offset < 0);
    button.tabIndex = offset < 0 ? 0 : -1;
  };

  content.addEventListener("dragstart", (event) => event.preventDefault());   // Links nicht als Datei "ziehen"
  content.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    dragging = true; horizontal = null;
    startX = event.clientX; startY = event.clientY; base = offset;
  });
  content.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    const dx = event.clientX - startX, dy = event.clientY - startY;
    if (horizontal === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) horizontal = Math.abs(dx) > Math.abs(dy);
    if (horizontal === false) { dragging = false; return; }   // senkrecht: normales Scrollen
    if (horizontal) {
      try { content.setPointerCapture(event.pointerId); } catch { /* ignorieren */ }
      show(base + dx, false);
    }
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    if (horizontal) show(offset < -WIDTH / 2 ? -WIDTH : 0, true);   // einrasten: offen oder zu
  };
  content.addEventListener("pointerup", end);
  content.addEventListener("pointercancel", end);
  // Nach einem Wisch soll der Link darunter nicht ausgelöst werden; ein Tipp auf die offene Zeile schließt sie
  content.addEventListener("click", (event) => {
    if (horizontal || offset < 0) { event.preventDefault(); event.stopPropagation(); if (!horizontal) show(0, true); }
    horizontal = null;
  }, true);
  return wrap;
}

/** Auswahl "Anderem Workout zuweisen" für beendete Trainings: benennt das Training um und färbt es neu. */
function buildReassign(session, workouts) {
  const select = h("select", { "aria-label": "Workout zuweisen" },
    workouts.map((w) => h("option", { value: w.id, selected: w.id === session.workout_id }, w.name)));
  return h("div", { class: "reassign" },
    h("span", { class: "muted small" }, "Workout"),
    select,
    h("button", { type: "button", class: "btn quiet", onclick: () => {
      const id = Number(select.value);
      if (id === session.workout_id) return;
      const name = select.selectedOptions[0].textContent;
      if (!confirm(`Dieses Training dem Workout „${name}“ zuweisen? Übungen ohne eingetragene Sätze entfallen.`)) return;
      perform(() => Api.post(`/api/sessions/${session.id}/workout`, { workout_id: id }));
    } }, "Zuweisen"));
}

function buildSessionPage(session, workouts = []) {
  const live = isLive(session);

  // Wie viele Sätze wurden pro Übung schon eingetragen?
  const counts = {};
  for (const set of session.sets) counts[set.exercise_id] = (counts[set.exercise_id] || 0) + 1;

  // Änderungen sind nur bei laufenden und nachgetragenen Trainings möglich
  const editable = live || session.backfilled;
  const move = (ex, direction) => perform(async () => {
    const updated = await Api.post(`/api/sessions/${session.id}/exercises/${ex.id}/move`, { direction });
    if (live) state.session = updated;
  });
  const link = (ex, linked) => perform(async () => {
    const updated = await Api.post(`/api/sessions/${session.id}/exercises/${ex.id}/link`, { linked });
    if (live) state.session = updated;
  });

  // Nummern: normale Übungen 1, 2, 3 ...; Supersatz-Übungen 2a, 2b ...
  const labels = [];
  let number = 0, letter = 0;
  session.exercises.forEach((ex, index) => {
    const joined = index > 0 && ex.superset != null && session.exercises[index - 1].superset === ex.superset;
    if (joined) letter += 1; else { number += 1; letter = 0; }
    const inSuperset = ex.superset != null;
    labels.push(inSuperset ? `${number}${String.fromCharCode(97 + letter)}` : String(number));
  });

  /** Entfernt eine Übung aus diesem Training (nach Wischen); eingetragene Sätze gehen dabei verloren. */
  const removeExercise = (ex) => {
    const count = counts[ex.id] || 0;
    const message = count
      ? `„${ex.name}“ mit ${plural(count, "eingetragenem Satz", "eingetragenen Sätzen")} aus diesem Training löschen?`
      : `„${ex.name}“ aus diesem Training entfernen?`;
    if (!confirm(message)) { route(); return; }
    perform(async () => {
      const updated = await Api.delete(`/api/sessions/${session.id}/exercises/${ex.id}`);
      if (live) state.session = updated;
    });
  };

  const finish = () => {
    const message = session.sets.length
      ? (live ? "Workout jetzt beenden?" : "Fertig mit dem Nachtragen?")
      : "Es wurde noch kein Satz eingetragen. Das Training wird verworfen. Fortfahren?";
    if (!confirm(message)) return;
    perform(async () => {
      await Api.post(`/api/sessions/${session.id}/finish`);
      DiaryLink.flush();                                   // Training ins Tagebuch melden (im Hintergrund)
      Leaderboard.publish();                               // Bestenliste aktualisieren (im Hintergrund)
      location.hash = "#/";
    });
  };

  return [
    live ? null : backLink("#/", "Kalender"),
    buildWarmupSection(session, editable),                          // Aufwärmen steht oberhalb des Workout-Namens
    h("h1", {}, session.workout_name),
    !live && workouts.length ? buildReassign(session, workouts) : null,
    live ? null : h("p", { class: "muted" },
      `Nachgetragen für ${formatDay(dayKey(new Date(session.started_at)))}, ${formatTime(session.started_at)} Uhr`),
    session.exercises.length
      ? h("ol", { class: "exercise-list sheet" }, session.exercises.map((ex, index) => {
          const before = session.exercises[index - 1];
          const after = session.exercises[index + 1];
          const joinedBefore = Boolean(before) && ex.superset != null && before.superset === ex.superset;
          const joinedAfter = Boolean(after) && ex.superset != null && after.superset === ex.superset;
          const item = h("div", { class: "exercise-item" },
              h("a", { class: "exercise-row", href: exerciseHref(session, ex.id) },
                h("span", { class: "no" }, labels[index]),
                h("span", { class: "name" }, ex.name),
                counts[ex.id]
                  ? h("span", { class: "chip" }, plural(counts[ex.id], "Satz", "Sätze"))
                  : h("span", { class: "chev" }, "›")),
              editable ? h("a", { class: "swap-link", href: `#/swap/${session.id}/${ex.id}`, "aria-label": `${ex.name} tauschen` }, "Tauschen") : null);
          return h("li", { class: "exercise-entry" + (ex.superset != null ? " superset" : "") + (joinedBefore ? " cont" : "") },
            editable ? buildSwipeRow(item, () => removeExercise(ex)) : item,
            editable && state.editOrder
              ? h("div", { class: "order-tools" },
                  h("button", { type: "button", class: "btn quiet", "aria-label": `${ex.name} nach oben`,
                    disabled: index === 0, onclick: () => move(ex, -1) }, "↑"),
                  h("button", { type: "button", class: "btn quiet", "aria-label": `${ex.name} nach unten`,
                    onclick: () => move(ex, 1) }, "↓"),
                  after ? h("button", { type: "button", class: "btn quiet", onclick: () => link(ex, !joinedAfter) },
                    joinedAfter ? "Superset trennen" : "Mit nächster als Superset") : null)
              : null);
        }))
      : h("p", { class: "empty" }, "Dieses Workout hat keine Übungen. Füge eine hinzu."),
    editable ? h("div", { class: "add-row" },
      session.exercises.length > 1
        ? h("button", { type: "button", class: "btn quiet",
            onclick: () => { state.editOrder = !state.editOrder; route(); } },
            state.editOrder ? "Fertig" : "Umsortieren")
        : null,
      h("a", { class: "btn quiet", href: `#/add/${session.id}` }, "Übung hinzufügen")) : null,
    buildRest(session.rest, { compact: true }),
    h("div", { class: "finish" },
      h("button", { type: "button", class: live ? "btn" : "btn primary", onclick: finish },
        live ? "Workout beenden" : "Fertig")),
  ];
}

/** Aufwärmen oberhalb der Übungen: beliebig viele Aufwärm-Übungen (Rudern, Laufen ...) mit optional
 *  Dauer, Wiederholungen und Gewicht. Sie zählen nicht zur Statistik. */
function buildWarmupSection(session, editable) {
  const DEFAULT_NAMES = ["Rudern", "Laufen", "Radfahren", "Seilspringen", "Dehnen", "Armkreisen"];
  const describe = (w) => [
    w.seconds ? `${formatDuration(w.seconds)} Min.` : null,
    w.reps && w.weight ? `${w.reps} × ${numberFormat.format(w.weight)} kg` : w.reps ? `${w.reps} Wdh.` : w.weight ? `${numberFormat.format(w.weight)} kg` : null,
  ].filter(Boolean).join(" · ");

  const list = session.warmups.length
    ? h("div", { class: "sheet" }, session.warmups.map((w) =>
        h("div", { class: "row" },
          h("span", { class: "grow" }, h("strong", {}, w.name), describe(w) ? h("span", { class: "muted small block" }, describe(w)) : null),
          editable ? h("button", { type: "button", class: "icon-x", "aria-label": `${w.name} entfernen`,
            onclick: () => perform(() => Api.delete(`/api/sessions/${session.id}/warmups/${w.id}`)) }, "✕") : null)))
    : null;

  // Formular zum Hinzufügen (bleibt nach dem Speichern offen, damit man mehrere hintereinander eintragen kann)
  const name = h("input", { type: "text", maxlength: 40, placeholder: "Eigener Name, z. B. Schulterkreisen", "aria-label": "Name der Aufwärm-Übung", autocomplete: "off" });
  const minutes = h("input", { type: "number", inputmode: "decimal", min: 0, step: "any", placeholder: "Min.", "aria-label": "Dauer in Minuten" });
  const reps = h("input", { type: "number", inputmode: "numeric", min: 1, step: 1, placeholder: "Wdh.", "aria-label": "Wiederholungen" });
  const weight = h("input", { type: "number", inputmode: "decimal", min: 0, step: "any", placeholder: "kg", "aria-label": "Gewicht in Kilogramm" });
  const chips = h("div", { class: "chip-row", "aria-label": "Vorschläge" });
  const chip = (text) => h("button", { type: "button", class: "btn quiet chip-btn", onclick: () => { name.value = text; name.focus(); } }, text);
  const fillChips = (used) => chips.replaceChildren(...[...new Set([...used, ...DEFAULT_NAMES])].slice(0, 12).map(chip));
  fillChips(DEFAULT_NAMES);
  Api.get("/api/warmups/names").then(fillChips).catch(() => {});

  const add = h("form", { class: "warmup-form", hidden: !state.warmupOpen, onsubmit: (event) => {
    event.preventDefault();
    const body = { name: name.value.trim() };
    if (Number(minutes.value) > 0) body.seconds = Math.max(1, Math.round(Number(minutes.value) * 60));
    if (Number(reps.value) > 0) body.reps = Math.floor(Number(reps.value));
    if (Number(weight.value) > 0) body.weight = Number(weight.value);
    if (!body.name) { name.focus(); return; }
    perform(() => Api.post(`/api/sessions/${session.id}/warmups`, body));
  } },
    chips, name,
    h("div", { class: "warmup-fields" }, minutes, reps, weight),
    h("p", { class: "muted small" }, "Dauer, Wiederholungen und Gewicht sind optional."),
    h("button", { type: "submit", class: "btn primary" }, "Hinzufügen"));

  if (!editable && !list) return null;
  const toggle = h("button", { type: "button", class: "btn quiet", "aria-expanded": String(state.warmupOpen),
    "aria-label": state.warmupOpen ? "Aufwärmen schließen" : "Aufwärmen hinzufügen",
    onclick: () => {
      state.warmupOpen = !state.warmupOpen;
      add.hidden = !state.warmupOpen;
      toggle.textContent = state.warmupOpen ? "−" : "+";            // + öffnet das Fenster, − schließt es wieder
      toggle.setAttribute("aria-expanded", String(state.warmupOpen));
      toggle.setAttribute("aria-label", state.warmupOpen ? "Aufwärmen schließen" : "Aufwärmen hinzufügen");
    } }, state.warmupOpen ? "−" : "+");
  return h("section", { class: "warmup", "aria-label": "Aufwärmen" },
    h("div", { class: "warmup-head" },
      h("h2", {}, "Aufwärmen"),
      editable ? toggle : null),
    list, editable ? add : null);
}

/* ----- Eine Übung: Sätze eintragen und Verlauf ansehen ----- */

async function renderLiveExercise(exerciseId) {
  if (!state.session) { location.hash = "#/"; return null; }
  return buildExercisePage(state.session, Number(exerciseId));
}

async function renderLoggedExercise(sessionId, exerciseId) {
  return buildExercisePage(await loadSession(sessionId), Number(exerciseId));
}

async function buildExercisePage(session, exerciseId) {
  const exercise = session.exercises.find((e) => e.id === exerciseId);
  if (!exercise) { location.hash = sessionHref(session); return null; }

  // Verlauf dieser Übung aus ALLEN Workouts, neueste Sätze zuerst
  const history = await Api.get(`/api/exercises/${exercise.id}/history`);
  const doneHere = history.filter((s) => s.session_id === session.id).length;
  const previous = history[0];                  // letzter Satz: dient als Vorgabe im Formular

  // --- Formular für den nächsten Satz ---
  const reps = h("input", {
    type: "number", id: "field-reps", inputmode: "numeric", min: 1, max: 1000, step: 1,
    required: true, value: previous ? previous.reps : null,
  });
  const weight = h("input", {
    type: "number", id: "field-weight", inputmode: "decimal", min: 0, max: 1000, step: "any",
    value: previous && !(previous.bodyweight && previous.weight === 0) ? previous.weight : null,
  });
  const bodyweight = h("input", {
    type: "checkbox", id: "field-bodyweight", checked: Boolean(previous && previous.bodyweight),
    onchange: syncWeightField,
  });
  const weightLabel = h("label", { for: "field-weight" });
  const note = h("input", {
    type: "text", id: "field-note", maxlength: 200, autocomplete: "off",
    placeholder: "Anmerkung (optional)", "aria-label": "Anmerkung zum Satz",
  });
  const saveButton = h("button", { type: "submit", class: "btn primary" }, "Satz speichern");
  const warmup = h("input", { type: "checkbox", id: "field-warmup" });

  // Optional: weitere Wiederholungen mit reduziertem Gewicht im selben Satz (auch mehrfach, z. B. Dropsätze).
  // Ohne Tipp auf den Knopf bleibt alles zugeklappt.
  const dropRows = [];                                  // je Reduzierung { reps, weight, row }
  const dropList = h("div", { class: "drop-list" });
  const dropToggle = h("button", { type: "button", class: "btn quiet", onclick: () => addDrop() },
    "Satz aufteilen");

  /** Wiederholungen des letzten Satzes insgesamt (inkl. dessen Teilsätze); 0 ohne Vorgänger. */
  const previousTotalReps = previous ? previous.reps + (previous.drops || []).reduce((n, d) => n + d.reps, 0) : 0;

  /** Fügt eine Zeile "Weitere Wdh. / Reduziert (kg)" hinzu.
   *  Vorbelegung: Gewicht des aktuellen Satzes (sonst des letzten Satzes); Wiederholungen = Gesamt-Wdh. des letzten Satzes
   *  minus bereits eingetragene Wdh. dieses Satzes (nur wenn die Differenz positiv ist). */
  function addDrop() {
    const reps = h("input", {
      type: "number", inputmode: "numeric", min: 1, max: 1000, step: 1, required: true,
      "aria-label": "Weitere Wiederholungen im aufgeteilten Satz", placeholder: "Wdh.",
    });
    const weight = h("input", {
      type: "number", inputmode: "decimal", min: 0, max: 1000, step: "any",
      "aria-label": "Gewicht des Teilsatzes in kg", placeholder: "kg",
    });
    // Gewicht: das im aktuellen Satz eingetragene, sonst das des letzten Satzes
    const typedWeight = document.getElementById("field-weight")?.value;
    if (typedWeight !== undefined && typedWeight !== "") weight.value = typedWeight;
    else if (previous && !(previous.bodyweight && previous.weight === 0)) weight.value = previous.weight;
    const entered = (Number(document.getElementById("field-reps")?.value) || 0)
      + dropRows.reduce((n, d) => n + (Number(d.reps.value) || 0), 0);
    if (previousTotalReps - entered > 0) reps.value = previousTotalReps - entered;
    const drop = { reps, weight };
    drop.row = h("div", { class: "drop-row" }, reps, weight,
      h("button", { type: "button", class: "icon-x", "aria-label": "Reduzierung entfernen", onclick: () => removeDrop(drop) }, "✕"));
    dropRows.push(drop);
    dropList.append(drop.row);
    syncWeightField();
    reps.focus();
    reps.select();
  }

  function removeDrop(drop) {
    dropRows.splice(dropRows.indexOf(drop), 1);
    drop.row.remove();
    updateDropToggle();
  }

  /** Nach der ersten Reduzierung heißt der Knopf "Weiter aufteilen". */
  function updateDropToggle() {
    dropToggle.textContent = dropRows.length ? "Weiter aufteilen" : "Satz aufteilen";
  }

  /** Bei "Körpergewicht" wird aus dem Gewicht ein optionales Zusatzgewicht. */
  function syncWeightField() {
    weightLabel.textContent = bodyweight.checked ? "Zusatzgewicht in kg (optional)" : "Gewicht in kg";
    weight.required = !bodyweight.checked;
    for (const drop of dropRows) drop.weight.required = !bodyweight.checked;
    updateDropToggle();
  }
  syncWeightField();

  // Zahlenfelder für Wiederholungen und Gewicht
  const fieldsBox = h("div", { class: "fields" },
    numberField(h("label", { for: "field-reps" }, "Wiederholungen"), reps, [-1, 1], 1, "Wiederholungen"),
    numberField(weightLabel, weight, [2.5, 5, 10, -2.5, -5, -10], 0, "Gewicht"));

  // Öffnet sich für die Anmerkung die Tastatur, scrollt iOS oft von selbst ganz nach unten. Wir richten die
  // Seite deshalb mehrmals neu aus, damit Wiederholungen und Gewicht oben sichtbar bleiben.
  note.addEventListener("focus", () => {
    const realign = () => { if (document.activeElement === note) fieldsBox.scrollIntoView({ block: "start" }); };
    [60, 350, 700].forEach((ms) => setTimeout(realign, ms));
    window.visualViewport?.addEventListener("resize", realign, { once: true });
  });

  const form = h("form", {
    class: "set-panel",
    onsubmit: (event) => {
      event.preventDefault();
      if (Settings.get("autoRest")) clock.unlockAudio();        // Ton darf nur nach einem Tipp starten
      saveButton.disabled = true;
      perform(async () => {
        const saved = announceGoals(await Api.post(`/api/sessions/${session.id}/sets`, {
          exercise_id: exercise.id,
          reps: Number(reps.value),
          weight: Number(weight.value) || 0,
          bodyweight: bodyweight.checked,
          warmup: warmup.checked,
          note: note.value.trim() || null,
          drops: dropRows.map((d) => ({ reps: Number(d.reps.value), weight: Number(d.weight.value) || 0 })),
        }));
        startAutoRest(session);
        return saved;
      }).finally(() => { saveButton.disabled = false; });
    },
  },
    h("h2", {}, `Satz ${doneHere + 1}`),
    fieldsBox,
    h("label", { class: "check" }, bodyweight, "Körpergewicht (z. B. Klimmzüge)"),
    h("label", { class: "check" }, warmup, "Aufwärmsatz"),
    dropList,
    dropToggle,
    note,
    saveButton);

  /** Übernimmt Wiederholungen und/oder Gewicht eines früheren Satzes aus der Liste ins Formular. */
  form.applySet = (set, part) => {
    if (part !== "weight") { reps.value = set.reps; flash(reps); }
    if (part !== "reps") {
      bodyweight.checked = Boolean(set.bodyweight);
      weight.value = set.bodyweight && set.weight === 0 ? "" : set.weight;
      syncWeightField();
      flash(weight);
    }
    form.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  const entryForm = exercise.timed ? buildTimedSetPanel(session, exercise, doneHere) : form;
  return [
    backLink(sessionHref(session), "Übungen"),
    h("div", { class: "title-row" },
      h("h1", {}, exercise.name),
      h("a", { class: "btn quiet", href: `#/swap/${session.id}/${exercise.id}` }, "Übung tauschen")),
    exercise.image_url ? h("img", { class: "hero", src: exercise.image_url, alt: exercise.name }) : null,
    buildProgressionHint(history),
    entryForm,
    buildProgressChart(history),
    buildHistory(history, session, entryForm),
  ];
}

/** Hinweis "Gewicht erhöhen": Waren bei den letzten 5 Trainings (alle innerhalb von 60 Tagen) die
 *  schwersten Sätze unverändert (gleiches Gewicht und gleiche Wiederholungszahl), wird eine
 *  Steigerung empfohlen. Wie viele Sätze verglichen werden, richtet sich nach den Trainings selbst:
 *  Es zählt die kleinste Satzzahl dieser 5 Trainings (immer 1 Satz: ein Satz, mal 3 und mal 5: die
 *  schwersten 3). Schwerster Satz = höchstes Gewicht, bei Gleichstand mehr Wiederholungen.
 *  Reine Körpergewichtsübungen (Gewicht 0) bekommen keinen Hinweis. */
function buildProgressionHint(history) {
  const NEEDED = 5, DAYS = 60;
  const trainings = Object.values(groupBy(history.filter((s) => !s.warmup), (s) => s.session_id)).map((sets) => ({
    sorted: [...sets].sort((a, b) => b.weight - a.weight || b.reps - a.reps),      // schwerster Satz zuerst
    at: Math.max(...sets.map((s) => new Date(s.logged_at).getTime())),
  })).sort((a, b) => b.at - a.at);                                                  // neuestes Training zuerst

  const last = trainings.slice(0, NEEDED);
  if (last.length < NEEDED) return null;
  const count = Math.min(...last.map((t) => t.sorted.length));                      // so viele Sätze werden verglichen
  const keyOf = (t) => t.sorted.slice(0, count).map((s) => `${s.weight}x${s.reps}`).join("|");
  const same = last.every((t) => t.sorted[0].weight > 0 && keyOf(t) === keyOf(last[0]));
  const recent = Date.now() - last[NEEDED - 1].at <= DAYS * 24 * 60 * 60 * 1000;
  if (!same || !recent) return null;

  const shown = last[0].sorted.slice(0, count).map((s) => `${numberFormat.format(s.weight)} kg × ${s.reps}`).join(", ");
  return h("p", { class: "progress-hint", role: "note" },
    h("strong", {}, "Zeit für mehr Gewicht? "),
    `Bei den letzten ${NEEDED} Trainings ${count === 1 ? "war dein schwerster Satz" : `waren deine ${count} schwersten Sätze`} `
    + `immer gleich: ${shown}. Probiere diesmal eine kleine Steigerung.`);
}

/** Zahlenfeld mit Tasten für feste Schritte (gut mit nassen Fingern zu treffen).
 *  amounts: die Schritte in der Reihenfolge der Tasten, z. B. [-1, 1] oder [2.5, 5, 10, -2.5, -5, -10].
 *  Alle Tasten sind gleichwertig; bei mehr als zwei Tasten stehen sie in zwei Reihen. */
function numberField(labelElement, input, amounts, min, name) {
  const MAX = 1000;
  const change = (amount) => {
    const next = (Number(input.value) || 0) + amount;
    input.value = Math.min(MAX, Math.max(min, Math.round(next * 100) / 100));
    input.classList.add("changed");                              // kurzes Aufleuchten als Rückmeldung
    setTimeout(() => input.classList.remove("changed"), 220);
  };
  // Beschriftung mit Vorzeichen und deutschem Komma: "+2,5", "−10"
  // (bei nur zwei Tasten, z. B. Wiederholungen, genügt "−" und "+")
  const caption = (amount) => `${amount > 0 ? "+" : "−"}${amounts.length > 2 ? numberFormat.format(Math.abs(amount)) : ""}`;

  return h("div", { class: "field" },
    labelElement,
    input,
    h("div", { class: "step-buttons", style: `grid-template-columns: repeat(${amounts.length > 2 ? Math.ceil(amounts.length / 2) : 2}, minmax(0, 1fr))` },
      amounts.map((amount) => h("button", {
        type: "button", class: "step" + (amounts.length > 2 ? " small" : ""),
        "aria-label": `${name} ${amount > 0 ? "plus" : "minus"} ${numberFormat.format(Math.abs(amount))}`,
        onclick: () => change(amount),
      }, caption(amount)))));
}

/** Fortschrittsdiagramm einer Übung: pro Trainingstag der beste Wert.
 *  Meist das höchste Gewicht; bei reinen Körpergewichtsübungen die meisten
 *  Wiederholungen. Erst ab zwei Trainingstagen sinnvoll, sonst kein Diagramm. */
function buildProgressChart(history) {
  const byDay = groupBy(history, (s) => dayKey(new Date(s.logged_at)));
  const days = Object.keys(byDay).sort();                     // älteste zuerst (links)
  if (days.length < 2) return null;

  const timed = history.some((s) => s.seconds);                 // Zeitübung: beste Zeit pro Tag
  const useWeight = history.some((s) => s.weight > 0);
  const valueOf = (set) => (timed ? set.seconds : useWeight ? set.weight : set.reps);
  const points = days.map((key) => ({ key, value: Math.max(...byDay[key].map(valueOf)) }));

  const W = 320, H = 150, left = 40, right = 12, top = 14, bottom = 28;
  const low = Math.min(...points.map((p) => p.value));
  const high = Math.max(...points.map((p) => p.value));
  const span = high - low || 1;                               // alle Werte gleich: Linie in der Mitte
  const x = (i) => left + (i * (W - left - right)) / (points.length - 1);
  const y = (v) => (high === low ? (top + H - bottom) / 2 : H - bottom - ((v - low) / span) * (H - top - bottom));
  const shortDay = (key) => { const [, m, d] = key.split("-"); return `${d}.${m}.`; };
  const label = (text, attrs) => { const el = svg("text", { class: "chart-label", ...attrs }); el.textContent = text; return el; };

  const best = points.reduce((a, b) => (b.value >= a.value ? b : a));
  const unit = useWeight ? "kg" : "Wdh.";
  const bestText = `Bestwert: ${numberFormat.format(best.value)} ${unit} (${shortDay(best.key)})`;
  const readout = h("p", { class: "muted small", "aria-live": "polite" }, bestText);
  const dots = points.map((p, i) => svg("circle", { class: "chart-dot", cx: x(i), cy: y(p.value), r: 4 }));
  const cursor = svg("line", { class: "chart-cursor", y1: top, y2: H - bottom, hidden: "" });
  const section = h("section", { class: "progress", "aria-label": "Fortschritt" },
    h("h3", {}, useWeight ? "Fortschritt: bestes Gewicht pro Tag" : "Fortschritt: meiste Wiederholungen pro Tag"),
    svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img",
        "aria-label": `Bestwert ${numberFormat.format(best.value)} ${unit} am ${shortDay(best.key)}` },
      svg("line", { class: "chart-grid", x1: left, x2: W - right, y1: y(high), y2: y(high) }),
      svg("line", { class: "chart-grid", x1: left, x2: W - right, y1: y(low), y2: y(low) }),
      label(numberFormat.format(high), { x: left - 6, y: y(high) + 4, "text-anchor": "end" }),
      high === low ? null : label(numberFormat.format(low), { x: left - 6, y: y(low) + 4, "text-anchor": "end" }),
      cursor,
      svg("polyline", { class: "chart-line", points: points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ") }),
      dots,
      label(shortDay(points[0].key), { x: left, y: H - 8, "text-anchor": "start" }),
      label(shortDay(points[points.length - 1].key), { x: W - right, y: H - 8, "text-anchor": "end" })),
    readout,
    buildOneRmLine(history));
  // Antippen: Wert des nächstgelegenen Tages zeigen
  enableChartPick(section.querySelector("svg"), W, points.map((_, i) => x(i)), dots,
    (i) => { readout.textContent = `${shortDay(points[i].key)}: ${numberFormat.format(points[i].value)} ${unit}`; }, cursor);
  return section;
}

/** Zeile "Geschätztes 1RM" unter dem Fortschrittsdiagramm: aktueller Wert (bester Satz des letzten Trainingstags)
 *  und Bestwert über alle Tage. Nur bei Gewichtsübungen, Aufwärmsätze und Sätze über 12 Wdh. zählen nicht. */
function buildOneRmLine(history) {
  if (history.some((s) => s.seconds)) return null;
  const perDay = new Map();                                  // Tag -> bestes 1RM dieses Tages
  for (const s of history) {
    if (s.warmup) continue;
    const estimate = SessionStore.oneRepMax(s.weight + (s.bodyweight ? s.body_kg ?? 0 : 0), s.reps);
    if (estimate == null) continue;
    const day = dayKey(new Date(s.logged_at));
    perDay.set(day, Math.max(perDay.get(day) ?? 0, estimate));
  }
  if (!perDay.size) return null;
  const days = [...perDay.keys()].sort();
  const now = perDay.get(days[days.length - 1]);
  const top = Math.max(...perDay.values());
  return h("p", { class: "muted small" },
    `Geschätztes 1RM: aktuell ca. ${numberFormat.format(round1(now))} kg, Bestwert ca. ${numberFormat.format(round1(top))} kg.`);
}

/** Alle bisherigen Sätze einer Übung, nach Datum gruppiert. Neuestes Datum und
 *  neuester Satz stehen oben, damit man möglichst wenig scrollen muss. */
/** Summenzeile unter den Sätzen: Gesamtwiederholungen und Gesamtgewicht (bei Zeitübungen die Gesamtzeit). */
function setTotals(sets) {
  const loadOf = (set, weight = set.weight) => weight + (set.bodyweight ? set.body_kg ?? 0 : 0);
  const reps = sets.reduce((sum, s) => sum + s.reps + (s.drops || []).reduce((n, d) => n + d.reps, 0), 0);
  const volume = sets.reduce((sum, s) => sum + s.reps * loadOf(s) + (s.drops || []).reduce((n, d) => n + d.reps * loadOf(s, d.weight), 0), 0);
  const seconds = sets.reduce((sum, s) => sum + (s.seconds || 0), 0);
  return h("div", { class: "row total" },
    h("span", { class: "grow" }, h("strong", {}, "Gesamt")),
    h("span", { class: "result" }, seconds
      ? formatDuration(seconds) + " min"
      : `${volumeFormat.format(reps)} Wdh.` + (volume > 0 ? ` · ${volumeFormat.format(volume)} kg` : "")));
}

/** Liste der bisherigen Sätze. Ein Tipp auf einen Satz klappt Aktionen auf: Wiederholungen und/oder Gewicht
 *  (bzw. die Zeit) gezielt ins Formular übernehmen oder den Satz als Aufwärmsatz markieren. */
function buildHistory(history, session, form) {
  if (!history.length) return null;

  const todayKey = dayKey(new Date());
  const groups = groupBy(history, (s) => dayKey(new Date(s.logged_at)));   // Server liefert neueste zuerst
  const days = Object.keys(groups).sort().reverse();
  let openActions = null;                                                  // gerade aufgeklappte Aktionen

  const removeSet = (set) => {
    // Sätze aus früheren Trainings nur nach Rückfrage löschen
    if (set.session_id !== session.id && !confirm("Diesen Satz aus einem früheren Training löschen?")) return;
    perform(() => Api.delete(`/api/sessions/${set.session_id}/sets/${set.id}`));
  };

  const toggle = (actions) => {
    if (openActions && openActions !== actions) openActions.hidden = true;
    actions.hidden = !actions.hidden;
    openActions = actions.hidden ? null : actions;
  };

  const buildActions = (set) => {
    const take = (part) => { form.applySet(set, part); actions.hidden = true; openActions = null; };
    const button = (label, part) => h("button", { type: "button", class: "btn", onclick: () => take(part) }, label);
    const weightText = set.bodyweight
      ? (set.weight > 0 ? `+${numberFormat.format(set.weight)} kg` : "KG")
      : `${numberFormat.format(set.weight)} kg`;
    const actions = h("div", { class: "set-actions", hidden: true },
      h("span", { class: "muted small" }, "Übernehmen:"),
      h("div", { class: "set-actions-row" }, set.seconds
        ? [button(`Zeit ${formatDuration(set.seconds)}`, "seconds")]
        : [button(`${set.reps} Wdh.`, "reps"), button(weightText, "weight"), button("Beides", "both")]),
      h("button", { type: "button", class: "btn quiet", onclick: () => perform(() =>
        Api.post(`/api/sessions/${set.session_id}/sets/${set.id}/warmup`, { warmup: !set.warmup })) },
        set.warmup ? "Nicht mehr als Aufwärmsatz markieren" : "Als Aufwärmsatz markieren"));
    return actions;
  };

  return h("section", { class: "history", "aria-label": "Bisherige Sätze" },
    days.map((key) => {
      const sets = groups[key];
      return h("div", { class: "history-day" },
        h("div", { class: "history-head" },
          key === todayKey ? h("span", { class: "today-tag" }, "Heute") : null,
          h("h3", {}, formatDay(key))),
        h("div", { class: "sheet" }, sets.map((set, index) => {
          const actions = buildActions(set);
          const row = h("div", {
            class: "row set-row tappable", role: "button", tabindex: 0, "aria-label": `Satz ${sets.length - index}: Optionen`,
            onclick: (event) => { if (!event.target.closest(".icon-x")) toggle(actions); },
            onkeydown: (event) => { if ((event.key === "Enter" || event.key === " ") && event.target === row) { event.preventDefault(); toggle(actions); } },
          },
            h("span", { class: "no" }, `Satz ${sets.length - index}`),
            h("span", { class: "result-block" },
              h("span", { class: "result" }, formatSet(set),
                set.warmup ? h("span", { class: "tag-warmup" }, "Aufwärmen") : null,
                set.pr ? h("span", { class: "pr", title: "Neue Bestleistung" }, "★ Bestleistung") : null),
              set.note ? h("span", { class: "note" }, set.note) : null),
            h("span", { class: "time" }, formatTime(set.logged_at)),
            h("button", { type: "button", class: "icon-x", "aria-label": "Satz löschen", onclick: () => removeSet(set) }, "✕"));
          return h("div", { class: "set-item" }, row, actions);
        }),
          setTotals(sets)));
    }));
}

/* ----- Übung spontan tauschen ----- */

/* ----- Muskelgruppen zuordnen ----- */

async function renderMuscles() {
  const [library, groups] = await Promise.all([Api.get("/api/exercises"), Api.get("/api/muscles")]);
  const custom = groups.filter((g) => g.custom);
  const ownExercises = library.filter((ex) => !ex.preset);        // Vorauswahl-Übungen noch nicht zuordnen

  const nameInput = h("input", {
    type: "text", maxlength: 30, required: true, autocomplete: "off",
    placeholder: "Neue Muskelgruppe, z. B. Hüftbeuger", "aria-label": "Name der neuen Muskelgruppe",
  });

  return [
    backLink("#/", "Kalender"),
    h("h1", {}, "Übungen bearbeiten"),

    withInfo(h("h2", {}, "Übungen"),
      "Hier änderst du jede Übung unabhängig vom Workout: Bezeichnung und Bild über „Ändern“, "
      + "die Muskelgruppe direkt in der Zeile. Die Auswertung auf der Startseite nutzt die Muskelgruppe."),
    ownExercises.length
      ? h("div", { class: "sheet" }, ownExercises.map((ex) => h("div", { class: "row edit-row" },
          h("span", { class: "grow" }, ex.name),
          muscleSelector(ex.muscle, (muscle) => perform(() => Api.patch(`/api/exercises/${ex.id}`, { muscle }))),
          h("a", { class: "btn quiet", href: `#/edit/${ex.id}`, "aria-label": `${ex.name} ändern` }, "Ändern"))))
      : h("p", { class: "empty" }, "Es gibt noch keine Übungen."),

    h("h2", {}, "Eigene Muskelgruppen"),
    h("form", {
      class: "inline-form",
      onsubmit: (event) => {
        event.preventDefault();
        perform(() => Api.post("/api/muscles", { name: nameInput.value }));
      },
    }, nameInput, h("button", { type: "submit", class: "btn primary" }, "Hinzufügen")),
    custom.length
      ? h("div", { class: "sheet" }, custom.map((g) => h("div", { class: "row" },
          h("span", { class: "grow" }, g.name),
          h("button", {
            type: "button", class: "btn quiet danger",
            onclick: () => confirm(`Muskelgruppe „${g.name}“ löschen? Zugeordnete Übungen sind danach wieder ohne Zuordnung.`)
              && perform(() => Api.delete(`/api/muscles/${g.id}`)),
          }, "Löschen"))))
      : h("p", { class: "muted small" }, "Noch keine eigenen Gruppen. Die festen Gruppen lassen sich nicht ändern."),
  ];
}

/* ----- Übung bearbeiten: Bezeichnung und Bild ----- */

async function renderEditExercise(exerciseId) {
  const library = await Api.get("/api/exercises");
  const exercise = library.find((ex) => ex.id === Number(exerciseId));
  if (!exercise) { location.hash = "#/muscles"; return null; }

  let newImage = null;                 // neu gewähltes Bild (verkleinert)
  let removeImage = false;             // vorhandenes Bild entfernen?
  let muscle = exercise.muscle ?? null;                // gewählte Muskelgruppe
  const timedBox = h("input", { type: "checkbox", checked: Boolean(exercise.timed) });

  const nameInput = h("input", {
    type: "text", maxlength: 80, required: true, autocomplete: "off",
    value: exercise.name, "aria-label": "Bezeichnung der Übung",
  });
  const preview = h("img", { class: "thumb", alt: "Bild der Übung", hidden: !exercise.image_url, src: exercise.image_url || "" });
  const fileInput = h("input", {
    type: "file", accept: "image/*", hidden: true,
    onchange: async () => {
      if (!fileInput.files[0]) return;
      try {
        newImage = await resizeImage(fileInput.files[0]);
        removeImage = false;
        preview.src = newImage;
        preview.hidden = false;
        removeButton.hidden = false;
        pickButton.textContent = "Bild ändern";
      } catch (error) {
        toast(error.message);
      }
    },
  });
  const pickButton = h("button", { type: "button", class: "btn", onclick: () => fileInput.click() },
    exercise.image_url ? "Bild ändern" : "Bild wählen");
  const removeButton = h("button", {
    type: "button", class: "btn quiet danger", hidden: !exercise.image_url,
    onclick: () => {
      newImage = null; removeImage = true;
      preview.hidden = true; removeButton.hidden = true;
    },
  }, "Bild entfernen");

  return [
    backLink("#/muscles", "Muskelgruppen"),
    h("h1", {}, "Übung ändern"),
    h("form", {
      class: "add-exercise",
      onsubmit: (event) => {
        event.preventDefault();
        const changes = { name: nameInput.value, muscle, timed: timedBox.checked };
        if (newImage) changes.image = newImage;
        else if (removeImage) changes.remove_image = true;
        perform(async () => {
          await Api.patch(`/api/exercises/${exercise.id}`, changes);
          location.hash = "#/muscles";
        });
      },
    },
      h("label", { class: "muscle-field" }, h("span", { class: "muted small" }, "Bezeichnung"), nameInput),
      h("label", { class: "muscle-field" }, h("span", { class: "muted small" }, "Muskelgruppe"),
        muscleSelector(muscle, (value) => { muscle = value; })),
      h("label", { class: "check" }, timedBox, "Zeitübung (Zeit statt Gewicht und Wiederholungen)"),
      h("div", { class: "actions" }, pickButton, removeButton, preview, fileInput),
      h("button", { type: "submit", class: "btn primary" }, "Speichern")),
  ];
}

/* ----- Übung nachträglich zu einem Training hinzufügen ----- */

async function renderAddExercise(sessionId) {
  const session = await loadSession(sessionId);
  const library = await Api.get("/api/exercises");
  const picker = buildExercisePicker({
    library,
    excludeIds: session.exercises.map((e) => e.id),    // schon vorhandene nicht anbieten
    submitLabel: "Übung hinzufügen",
    onSubmit: (choice) => perform(async () => {
      await Api.post(`/api/sessions/${session.id}/exercises`, choice);
      state.session = state.session && state.session.id === session.id
        ? await Api.get("/api/sessions/active") : state.session;
      location.hash = sessionHref(session);
    }),
  });
  return [
    backLink(sessionHref(session), "Übungen"),
    withInfo(h("h1", {}, "Übung hinzufügen"),
      "Die Übung wird nur zu diesem Training hinzugefügt. Das Workout selbst bleibt unverändert."),
    h("div", { class: "sheet" }, picker),
  ];
}

async function renderSwap(sessionId, exerciseId) {
  const session = await loadSession(sessionId);
  const exerciseKey = Number(exerciseId);
  const current = session.exercises.find((e) => e.id === exerciseKey);
  if (!current) { location.hash = sessionHref(session); return null; }

  const header = [
    backLink(sessionHref(session), "Übungen"),
    h("h1", {}, "Übung tauschen"),
    withInfo(h("p", { class: "muted" }, `Statt „${current.name}“.`),
      "Die Übung wird nur in diesem Training getauscht. Die anderen Übungen und das Workout selbst bleiben unverändert."),
  ];

  if (session.sets.some((s) => s.exercise_id === exerciseKey)) {
    return [...header, h("p", { class: "empty" },
      "Für diese Übung sind in diesem Training schon Sätze eingetragen. Lösche sie zuerst auf der Übungsseite, wenn du die Übung tauschen möchtest.")];
  }

  const library = await Api.get("/api/exercises");
  const picker = buildExercisePicker({
    library,
    excludeIds: session.exercises.map((e) => e.id),    // schon im Training vorhandene nicht anbieten
    submitLabel: "Übung ersetzen",
    onSubmit: (choice) => perform(async () => {
      await Api.post(`/api/sessions/${session.id}/exercises/${exerciseKey}/replace`, choice);
      location.hash = sessionHref(session);
    }),
  });
  return [...header, h("div", { class: "sheet" }, picker)];
}

/* ----- Workouts und Übungen verwalten ----- */

async function renderManage() {
  const workouts = await Api.get("/api/workouts");

  const nameInput = h("input", {
    type: "text", maxlength: 60, required: true,
    placeholder: "Name, z. B. Push-Tag", "aria-label": "Name des neuen Workouts",
  });
  const createForm = h("form", {
    class: "inline-form",
    onsubmit: (event) => {
      event.preventDefault();
      perform(() => Api.post("/api/workouts", { name: nameInput.value }));
    },
  }, nameInput, h("button", { type: "submit", class: "btn primary" }, "Workout anlegen"));

  return [
    backLink("#/", "Kalender"),
    h("h1", {}, "Workouts verwalten"),
    createForm,
    workouts.length ? null : h("p", { class: "empty" }, "Noch keine Workouts. Lege oben dein erstes an."),
    // Jedes Workout ist nur eine Zeile; bearbeitet wird erst nach dem Öffnen
    workouts.length ? h("div", { class: "sheet" }, workouts.map((workout) =>
      h("a", { class: "row link-row", href: `#/manage/${workout.id}` },
        h("i", { class: "dot lg", style: `background: ${workout.color}` }),
        h("span", { class: "grow" }, workout.name),
        h("span", { class: "muted small" }, plural(workout.exercises.length, "Übung", "Übungen")),
        h("span", { class: "chev", "aria-hidden": "true" }, "›")))) : null,
    h("p", { class: "add-link" }, h("a", { class: "btn quiet", href: "#/muscles" }, "Übungen bearbeiten")),
  ];
}

/** Ein einzelnes Workout bearbeiten: umbenennen, löschen, Übungen hinzufügen, entfernen, sortieren. */
async function renderManageWorkout(workoutId) {
  const [workouts, library] = await Promise.all([Api.get("/api/workouts"), Api.get("/api/exercises")]);
  const workout = workouts.find((w) => w.id === Number(workoutId));
  if (!workout) { location.hash = "#/manage"; return null; }

  return [
    backLink("#/manage", "Workouts"),
    h("section", { class: "workout" },
      h("div", { class: "workout-head" },
        h("i", { class: "dot lg", style: `background: ${workout.color}` }),
        h("h1", {}, workout.name)),
      h("div", { class: "actions" },
        h("button", {
          type: "button", class: "btn quiet",
          onclick: () => {
            const name = prompt("Neuer Name für das Workout:", workout.name)?.trim();
            if (name && name !== workout.name) perform(() => Api.patch(`/api/workouts/${workout.id}`, { name }));
          },
        }, "Umbenennen"),
        h("a", { class: "btn quiet", href: "#/muscles" }, "Übungen bearbeiten"),
        h("button", {
          type: "button", class: "btn quiet danger",
          onclick: () => confirm(`Workout „${workout.name}“ löschen? Bisherige Trainings bleiben im Kalender erhalten.`)
            && perform(async () => { await Api.delete(`/api/workouts/${workout.id}`); location.hash = "#/manage"; }),
        }, "Löschen")),
      h("div", { class: "sheet" },
        workout.exercises.length
          ? workout.exercises.map((ex, index) =>
              h("div", { class: "row" },
                ex.image_url ? h("img", { class: "thumb", src: ex.image_url, alt: "", loading: "lazy" }) : null,
                h("span", { class: "grow" }, ex.name),
                moveButton(workout, ex, -1, index === 0),
                moveButton(workout, ex, 1, index === workout.exercises.length - 1),
                h("button", {
                  type: "button", class: "icon-x", "aria-label": `${ex.name} aus dem Workout entfernen`,
                  onclick: () => perform(() => Api.delete(`/api/workouts/${workout.id}/exercises/${ex.id}`)),
                }, "✕")))
          : h("p", { class: "empty" }, "Noch keine Übungen."),
        buildExercisePicker({
          library,
          excludeIds: workout.exercises.map((e) => e.id),
          submitLabel: "Übung hinzufügen",
          onSubmit: (choice) => perform(() => Api.post(`/api/workouts/${workout.id}/exercises`, choice)),
        }))),
  ];
}

/** Pfeil-Knopf, der eine Übung im Workout nach oben (-1) oder unten (1) schiebt. */
function moveButton(workout, exercise, direction, disabled) {
  return h("button", {
    type: "button", class: "icon-x", disabled,
    "aria-label": `${exercise.name} nach ${direction < 0 ? "oben" : "unten"} schieben`,
    onclick: () => perform(() => Api.post(`/api/workouts/${workout.id}/exercises/${exercise.id}/move`, { direction })),
  }, direction < 0 ? "↑" : "↓");
}

/** Eingabe einer Übung mit Vorschlägen. Mit jedem getippten Zeichen werden die
 *  bereits bekannten Übungen darunter passend gefiltert ("Ba" -> "Bankdrücken").
 *  Tippt man auf einen Vorschlag, wird genau diese Übung verwendet. Ein neuer
 *  Name (mit optionalem Bild) legt eine neue Übung an.
 *  onSubmit bekommt { exercise_id } oder { name, image }. */
// Namen aller wählbaren Muskelgruppen (wird vor jeder Ansicht aktualisiert)
let muscleNames = [];

/** Auswahlfeld für die Muskelgruppe. current = bisherige Gruppe oder null. */
function muscleSelector(current, onChange) {
  const select = h("select", { "aria-label": "Muskelgruppe", onchange: () => onChange?.(select.value || null) },
    h("option", { value: "" }, "keine Zuordnung"),
    muscleNames.map((name) => h("option", { value: name }, name)));
  select.value = current || "";
  return select;
}

function buildExercisePicker({ library, excludeIds, submitLabel, onSubmit }) {
  let imageData = null;                         // das gewählte, verkleinerte Bild
  const candidates = library.filter((ex) => !excludeIds.includes(ex.id));

  const nameInput = h("input", {
    type: "text", maxlength: 80, autocomplete: "off",
    placeholder: "Übung suchen oder neu eingeben", "aria-label": "Name der Übung",
    oninput: refresh,
  });
  const hint = h("p", { class: "muted small" });
  const list = h("div", { class: "suggestions", role: "list" });

  // Muskelgruppe für neue Übungen. Wird aus dem Namen vorgeschlagen, solange man nicht selbst wählt.
  let muscleTouched = false;
  const timedBox = h("input", { type: "checkbox" });
  const muscleSelect = muscleSelector(null, () => { muscleTouched = true; });

  /** Zeigt zu den eingetippten Buchstaben die passenden bekannten Übungen. */
  function refresh() {
    const query = nameInput.value.trim().toLowerCase();
    const startsWith = (ex) => Number(ex.name.toLowerCase().startsWith(query));
    const matches = candidates
      .filter((ex) => ex.name.toLowerCase().includes(query))
      .sort((a, b) => startsWith(b) - startsWith(a));         // Treffer am Wortanfang zuerst

    if (!muscleTouched) muscleSelect.value = MuscleGuesser.guess(nameInput.value) || "";

    list.replaceChildren(...matches.map((ex) =>
      h("button", {
        type: "button", class: "suggestion", role: "listitem",
        // Vorauswahl-Übungen gibt es noch nicht in der Bibliothek: sie werden mit ihrer Muskelgruppe neu angelegt
        onclick: () => onSubmit(ex.preset ? { name: ex.name, muscle: ex.muscle } : { exercise_id: ex.id }),
      }, ex.image_url ? h("img", { class: "mini", src: ex.image_url, alt: "", loading: "lazy" }) : null, ex.name)));
    list.hidden = !matches.length;

    if (!candidates.length) hint.textContent = "";
    else if (query && !matches.length) hint.textContent = `„${nameInput.value.trim()}“ ist neu und wird angelegt.`;
    else hint.textContent = "Vorschläge und angelegte Übungen: antippen, um sie zu verwenden.";
  }

  const preview = h("img", { class: "thumb", alt: "Vorschau", hidden: true });
  const fileInput = h("input", {
    type: "file", accept: "image/*", hidden: true,
    onchange: async () => {
      if (!fileInput.files[0]) return;
      try {
        imageData = await resizeImage(fileInput.files[0]);
        preview.src = imageData;
        preview.hidden = false;
        pickButton.textContent = "Bild ändern";
      } catch (error) {
        toast(error.message);
      }
    },
  });
  const pickButton = h("button", { type: "button", class: "btn", onclick: () => fileInput.click() }, "Bild wählen");

  const form = h("form", {
    class: "add-exercise",
    onsubmit: (event) => {
      event.preventDefault();
      onSubmit({ name: nameInput.value, image: imageData, muscle: muscleSelect.value || null, timed: timedBox.checked });
    },
  },
    nameInput, hint, list,
    h("label", { class: "muscle-field" }, h("span", { class: "muted small" }, "Muskelgruppe (für neue Übungen)"), muscleSelect),
    h("label", { class: "check" }, timedBox, "Zeitübung (Zeit statt Gewicht und Wiederholungen, z. B. Handstand)"),
    h("div", { class: "actions" },
      pickButton, preview, fileInput,
      h("button", { type: "submit", class: "btn primary" }, submitLabel)));
  refresh();
  return form;
}


/* ----- Bestenliste ----- */

/** Kurzes Datum aus "2026-12-16": "16.12." */
const shortDay = (key) => `${key.slice(8, 10)}.${key.slice(5, 7)}.`;

async function renderLeaderboard() {
  // Kopf mit Rücklink (der Zugang erfolgt über das Pokal-Symbol in der Kopfzeile)
  const tabs = backLink("#/", "Zurück");
  const head = h("h1", {}, "Bestenliste");
  if (!Leaderboard.configured()) {
    return [tabs, head, h("p", { class: "empty" }, "Die Bestenliste ist noch nicht eingerichtet.")];
  }
  const auth = Leaderboard.auth();
  if (!auth) return [tabs, head, buildBoardLogin()];

  // Eigenen Stand zuerst hochladen (schlägt das offline fehl, zeigt die Liste den zuletzt bekannten Stand)
  await Leaderboard.publish();
  let users, offline = false;
  try { users = await Leaderboard.fetchAll(); }
  catch (error) {
    if (error.status === 401) { Leaderboard.signOut(); return [tabs, head, buildBoardLogin(error.message)]; }
    users = Leaderboard.cached() || [];
    offline = true;
  }
  // Der eigene Eintrag kommt immer frisch vom Gerät
  const mine = sessionStore.leaderboardSummary();
  users = users.filter((u) => u.uid !== auth.uid).concat([{ uid: auth.uid, name: auth.name, count: mine.count, days: mine.days }]);

  const since = state.boardScope === "days" ? dayKey(new Date(Date.now() - 29 * 86400000)) : "";
  const ranked = users.map((u) => {
    const days = Object.entries(u.days || {}).filter(([day]) => day >= since).sort((a, b) => b[0].localeCompare(a[0]));
    return { ...u, days, total: days.reduce((sum, [, d]) => sum + (d.n || 0), 0), manual: days.reduce((sum, [, d]) => sum + (d.b || 0), 0) };
  }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "de"));

  const scopeButton = (label, scope) => h("button", { type: "button", class: "seg" + (state.boardScope === scope ? " active" : ""),
    onclick: () => { state.boardScope = scope; route(); } }, label);

  return [h("div", { class: "board-page" }, tabs, head,
    offline ? h("p", { class: "muted small" }, "Keine Verbindung: Es wird der zuletzt bekannte Stand gezeigt.") : null,
    h("div", { class: "stats-head" }, h("div", { class: "segmented" }, scopeButton("Gesamt", "all"), scopeButton("Letzte 30 d", "days"))),
    h("div", { class: "sheet board" }, ranked.map((u, index) => h("details", { class: "board-item" },
      h("summary", { class: "row board-row" + (u.uid === auth.uid ? " me" : "") },
        h("span", { class: "board-rank" }, String(index + 1)),
        h("span", { class: "grow board-name" }, u.name, u.uid === auth.uid ? h("span", { class: "muted small" }, " (du)") : null),
        u.manual ? h("span", { class: "board-manual", title: "davon nachgetragen" }, `✎ ${u.manual}`) : null,
        h("strong", {}, plural(u.total, "Training", "Trainings"))),
      h("div", { class: "board-days" }, u.days.length
        ? u.days.map(([day, d]) => h("span", { class: "setchip" }, shortDay(day), d.n > 1 ? ` ×${d.n}` : "", d.b ? " ✎" : ""))
        : h("span", { class: "muted small" }, "Noch keine Trainingstage."))))),
    // Fußbereich: steht immer ganz unten auf der Seite
    h("footer", { class: "board-foot" },
      h("p", { class: "muted small" }, "✎ = nachgetragenes Training. Geteilt werden nur Anzeigename, Trainingstage und Anzahl, keine Übungen oder Gewichte."),
      h("div", { class: "home-actions" },
        h("button", { type: "button", class: "btn quiet", onclick: () => {
          const name = prompt("Anzeigename (höchstens 20 Zeichen):", auth.name);
          if (name !== null) perform(() => Leaderboard.setName(name));
        } }, "Anzeigename ändern"),
        h("button", { type: "button", class: "btn quiet", onclick: () => {
          if (confirm("Abmelden? Deine Trainingsdaten auf diesem Gerät bleiben erhalten.")) { Leaderboard.signOut(); route(); }
        } }, "Abmelden"))),
  )];
}

/** Anmelden oder Registrieren. */
function buildBoardLogin(message = null) {
  const field = (attrs) => h("input", { autocomplete: "off", autocapitalize: "none", spellcheck: "false", ...attrs });
  const name = field({ type: "text", maxlength: 20, placeholder: "Anzeigename (nur beim Registrieren)", "aria-label": "Anzeigename", autocapitalize: "words" });
  const email = field({ type: "email", placeholder: "E-Mail", autocomplete: "email", "aria-label": "E-Mail" });
  const password = field({ type: "password", placeholder: "Passwort (mind. 6 Zeichen)", autocomplete: "current-password", "aria-label": "Passwort" });
  return h("section", { class: "board-login" },
    message ? h("p", { class: "warn" }, message) : null,
    h("p", { class: "muted small" }, "Melde dich an, um dich mit anderen zu vergleichen. Alle Trainings auf diesem Gerät zählen sofort mit; "
      + "dabei gehen keine Daten verloren. Andere sehen nur Anzeigename, Trainingstage und Anzahl, nie deine E-Mail."),
    name, email, password,
    h("div", { class: "home-actions" },
      h("button", { type: "button", class: "btn primary", onclick: () => perform(() => Leaderboard.signIn(email.value, password.value)) }, "Anmelden"),
      h("button", { type: "button", class: "btn", onclick: () => perform(() => Leaderboard.signUp(email.value, password.value, name.value)) }, "Registrieren")),
    h("p", {}, h("button", { type: "button", class: "btn quiet", onclick: () => perform(async () => {
      if (!email.value.trim()) throw new AppError("Bitte zuerst die E-Mail-Adresse eintragen.", 422);
      await Leaderboard.resetPassword(email.value);
      toast("Mail zum Zurücksetzen des Passworts gesendet.");
    }) }, "Passwort vergessen")));
}

/* ----- Einstellungen ----- */

/** Zeile mit Schalter: Titel, kurze Erklärung, Umschalter. */
function switchRow(title, hint, checked, onChange) {
  const input = h("input", { type: "checkbox", class: "switch", checked, onchange: () => onChange(input.checked) });
  return h("label", { class: "row switch-row" },
    h("span", { class: "grow" }, h("strong", {}, title), h("span", { class: "muted small block" }, hint)),
    input);
}

/** Lautstärke der Timer-Töne mit Testton. */
/** Ausschnitt des eigenen Bildes einstellen: Vorschau im Format des Bildschirms. Mit dem Finger verschieben,
 *  Regler zum Vergrößern. Die Änderung wirkt sofort auch auf den echten Hintergrund. */
function buildCropEditor() {
  const WIDTH = 150;                                                    // Breite der Vorschau in Pixeln
  const height = Math.round(WIDTH * window.innerHeight / window.innerWidth);
  const frame = h("div", { class: "bg-crop", role: "img", "aria-label": "Vorschau: Bild verschieben" });
  frame.style.height = `${height}px`;
  frame.style.backgroundImage = `url("${Background.image()}")`;

  const refresh = () => {                                               // Vorschau wie der echte Hintergrund zeichnen
    const view = Background.layout(WIDTH, height, Background.aspect(), Settings.get("bgZoom"));
    frame.style.backgroundSize = view.size;
    frame.style.backgroundPosition = view.position;
    return view;
  };
  refresh();

  // Verschieben: das Bild folgt dem Finger (Ziehen nach rechts zeigt weiter links im Bild)
  let start = null;
  frame.addEventListener("pointerdown", (event) => {
    frame.setPointerCapture(event.pointerId);
    start = { x: event.clientX, y: event.clientY, posX: Settings.get("bgX"), posY: Settings.get("bgY"), view: refresh() };
  });
  frame.addEventListener("pointermove", (event) => {
    if (!start) return;
    const { view } = start;
    Background.setCrop({
      x: view.overflowX ? start.posX - ((event.clientX - start.x) / view.overflowX) * 100 : 50,
      y: view.overflowY ? start.posY - ((event.clientY - start.y) / view.overflowY) * 100 : 50,
    });
    refresh();
  });
  for (const type of ["pointerup", "pointercancel"]) frame.addEventListener(type, () => { start = null; });

  const zoom = h("input", { type: "range", min: 100, max: 300, step: 5, value: Math.round(Settings.get("bgZoom") * 100), "aria-label": "Zoom",
    oninput: () => { Background.setCrop({ zoom: Number(zoom.value) / 100 }); refresh(); } });
  const reset = h("button", { type: "button", class: "btn quiet", onclick: () => {
    Background.setCrop({ x: 50, y: 50, zoom: 1 }); zoom.value = 100; refresh(); } }, "Zurücksetzen");

  return h("div", { class: "bg-crop-editor", hidden: true },
    frame,
    h("div", { class: "bg-crop-controls" },
      h("p", { class: "muted small" }, "Bild in der Vorschau verschieben, mit dem Regler vergrößern."),
      zoom, reset));
}

/** Einstellungen: Regler für die Transparenz der Glasflächen (wie "Transparenz" bei Apple: von klar bis deckend). */
function buildGlassSection() {
  const slider = h("input", { type: "range", min: 0, max: 100, step: 1, value: Settings.get("glass"), "aria-label": "Transparenz",
    oninput: () => Background.setGlass(Number(slider.value)) });
  const reset = h("button", { type: "button", class: "btn quiet", onclick: () => { Background.setGlass(50); slider.value = 50; } }, "Standard");
  return h("div", { class: "sheet glass-picker" },
    h("div", { class: "glass-row" }, h("span", { class: "muted small" }, "Klar"), slider, h("span", { class: "muted small" }, "Deckend")),
    h("div", { class: "bg-actions" }, reset));
}

/** Einstellungen: Hintergrund wählen (Farbschemas, eigenes Bild). Nach jeder Wahl wird die Seite neu gezeichnet. */
function buildBackgroundSection() {
  const current = Settings.get("background");
  const image = Background.image();
  const swatch = (id, name) => h("button", { type: "button", class: "bg-swatch-wrap", "aria-pressed": String(current === id),
    "aria-label": `Hintergrund ${name}`, onclick: () => { Background.choose(id); route(); } },
    h("span", { class: "bg-swatch", "data-bg": id }), h("span", { class: "small" }, name));

  const picker = h("input", { type: "file", accept: "image/*", hidden: true,
    onchange: () => { const file = picker.files[0]; picker.value = ""; if (file) perform(() => Background.setImage(file)); } });

  // Vorschau des eigenen Bildes (nur wenn vorhanden); Hintergrund per CSSOM, da Inline-Styles gesperrt sind
  const mine = image ? (() => {
    const wrap = swatch("image", "Mein Bild");
    wrap.firstChild.style.backgroundImage = `url("${image}")`;
    return wrap;
  })() : null;

  const crop = image && current === "image" ? buildCropEditor() : h("div", { hidden: true });
  return h("div", { class: "sheet bg-picker" },
    h("div", { class: "bg-swatches" }, Background.THEMES.map((t) => swatch(t.id, t.name)), mine),
    h("div", { class: "bg-actions" },
      h("button", { type: "button", class: "btn quiet", onclick: () => picker.click() }, image ? "Anderes Bild wählen" : "Eigenes Bild wählen"),
      image && current === "image" ? h("button", { type: "button", class: "btn quiet", "aria-expanded": "false", onclick: (event) => {
        const open = crop.hidden; crop.hidden = !open; event.currentTarget.setAttribute("aria-expanded", String(open)); } }, "Ausschnitt anpassen") : null,
      image ? h("button", { type: "button", class: "btn quiet", onclick: () => { Background.removeImage(); route(); } }, "Bild entfernen") : null,
      picker),
    crop,
    h("p", { class: "muted small bg-note" }, "Die Wahl gilt nur auf diesem Gerät und ist nicht Teil der Sicherung."));
}

function buildSoundRow() {
  const percent = h("span", { class: "muted small sound-value" }, `${Math.round(beeper.volume * 100)} %`);
  const slider = h("input", {
    type: "range", min: 0, max: 100, step: 5, value: Math.round(beeper.volume * 100), "aria-label": "Lautstärke",
    oninput: () => { beeper.setVolume(Number(slider.value) / 100); percent.textContent = `${slider.value} %`; },
  });
  return h("div", { class: "sound-row" },
    slider, percent,
    h("button", { type: "button", class: "btn quiet", onclick: () => { beeper.unlock(); setTimeout(() => beeper.play(880, 300), 120); } }, "Testton"));
}

/** Verbindung zum Tagebuch: Adresse und Code des Briefkastens (dieselben wie in der Tagebuch-App unter "Mehr"). */
function buildDiarySection() {
  const cfg = DiaryLink.config();
  const url = h("input", { type: "text", placeholder: "Datenbank-Adresse (https://…firebasedatabase.app)", value: cfg?.url ?? "",
    autocomplete: "off", autocapitalize: "none", spellcheck: "false", "aria-label": "Datenbank-Adresse" });
  const secret = h("input", { type: "text", placeholder: "Geheimer Code", value: cfg?.secret ?? "",
    autocomplete: "off", autocapitalize: "none", spellcheck: "false", "aria-label": "Geheimer Code" });
  const status = h("p", { class: "muted small" }, cfg
    ? "Verbunden: Beim Verbinden werden alle bisherigen Trainings einmal übernommen, danach erscheinen beendete Trainings im Tagebuch als Ereignis, z. B. „Training 18:30 Uhr: Ganzkörpertraining“."
    : "Nicht verbunden. Adresse und Code eintragen (Mehr → Briefkasten).");

  return h("section", { class: "data" },
    h("p", { class: "muted small" }, "Übertragen werden nur Name und Beginn des Trainings, keine Übungen, Sätze oder Gewichte."),
    url, secret, status,
    h("div", { class: "home-actions" },
      h("button", { type: "button", class: "btn primary", onclick: () => perform(async () => {
        DiaryLink.save(url.value, secret.value);
        // Beim Verbinden einmalig auch alle bisherigen Trainings ins Tagebuch übernehmen (bereits gesendete werden übersprungen)
        const result = await DiaryLink.flush(true);
        toast(result.failed
          ? `Verbunden, aber Übertragung gestoppt: ${result.error}. „Bisherige übertragen“ versucht es erneut.`
          : `Verbunden. ${result.sent} ${result.sent === 1 ? "bisheriges Training" : "bisherige Trainings"} ins Tagebuch übertragen.`);
      }) }, "Speichern"),
      h("button", { type: "button", class: "btn quiet", disabled: !cfg, onclick: async () => {
        if (!confirm("Alle Trainings, die noch nicht im Tagebuch sind, jetzt übertragen?")) return;
        const result = await DiaryLink.flush(true);
        toast(result.failed ? `Übertragung gestoppt: ${result.error}` : `${result.sent} ${result.sent === 1 ? "Training" : "Trainings"} übertragen.`);
      } }, "Bisherige übertragen"),
      h("button", { type: "button", class: "btn quiet", disabled: !cfg, onclick: () => perform(async () => {
        DiaryLink.clear();
        toast("Verbindung getrennt.");
      }) }, "Trennen")));
}

async function renderSettings() {
  const restWheel = new Wheel(Wheel.durations(900), Settings.get("restSeconds"),
    (value) => Settings.set("restSeconds", value), { format: formatDuration, label: "Dauer der Satzpause" });
  const restRow = h("div", { class: "row setting-extra", hidden: !Settings.get("autoRest") },
    h("span", { class: "grow muted" }, "Dauer der Satzpause (Minuten:Sekunden)"), restWheel.element);

  return [
    backLink("#/", "Kalender"),
    h("h1", {}, "Einstellungen"),

    h("h2", {}, "Training"),
    h("div", { class: "sheet" },
      switchRow("Standort speichern", "Merkt sich beim Start den ungefähren Ort für die Auswertung der Trainingsorte.",
        Settings.get("locationOn"), (on) => Settings.set("locationOn", on)),
      switchRow("Automatische Satzpause", "Startet nach jedem gespeicherten Satz einen Pausen-Timer mit Signalton.",
        Settings.get("autoRest"), (on) => {
          Settings.set("autoRest", on);
          restRow.hidden = !on;
          if (on) beeper.unlock();                                  // Tipp des Nutzers: Ton freischalten
        }),
      restRow),

    h("h2", {}, "Lautstärke"),
    buildSoundRow(),

    h("h2", {}, "Hintergrund"),
    buildBackgroundSection(),

    h("h2", {}, "Transparenz"),
    buildGlassSection(),

    h("h2", {}, "Sicherung"),
    buildDataSection(),

    // Ganz unten: Auto-Export ins Tagebuch (zugeklappt, im gleichen Rahmen wie die Auswahlfelder der Startseite)
    h("div", { class: "folds settings-fold" }, fold("diary-export", "Auto-Export", buildDiarySection())),
  ];
}


/* ---------------------------------------------------------------------
   5. Router: Adresse (#/...) -> Ansicht
   --------------------------------------------------------------------- */

const routes = [
  [/^#\/?$/, renderHome],
  [/^#\/start$/, renderStart],
  [/^#\/backfill$/, renderBackfill],
  [/^#\/manage$/, renderManage],
  [/^#\/manage\/(\d+)$/, renderManageWorkout],
  [/^#\/session$/, renderLiveSession],
  [/^#\/exercise\/(\d+)$/, renderLiveExercise],
  [/^#\/log\/(\d+)$/, renderLoggedSession],
  [/^#\/log\/(\d+)\/exercise\/(\d+)$/, renderLoggedExercise],
  [/^#\/swap\/(\d+)\/(\d+)$/, renderSwap],
  [/^#\/add\/(\d+)$/, renderAddExercise],
  [/^#\/timer$/, renderTimer],
  [/^#\/settings$/, renderSettings],
  [/^#\/leaderboard$/, renderLeaderboard],
  [/^#\/muscles$/, renderMuscles],
  [/^#\/edit\/(\d+)$/, renderEditExercise],
];

let renderId = 0;   // verhindert, dass eine langsame alte Ansicht eine neuere überschreibt

async function route() {
  const id = ++renderId;
  try {
    clock.view = null;                       // die Timer-Seite meldet sich selbst wieder an
    state.session = await Api.get("/api/sessions/active");
    muscleNames = (await Api.get("/api/muscles")).map((m) => m.name);
    Timers.update();
    clockPill();
    document.getElementById("gear-btn")?.classList.toggle("due", backupDue());   // Punkt am Zahnrad: Sicherung fällig
    if (id === renderId) Geocoder.fillMissing();                                 // fehlende Adressen im Hintergrund nachholen

    const hash = location.hash || "#/";
    for (const [pattern, view] of routes) {
      const match = hash.match(pattern);
      if (!match) continue;
      const nodes = await view(...match.slice(1));
      if (id === renderId && nodes) $view.replaceChildren(...nodes.flat(Infinity).filter(Boolean));
      return;
    }
    location.hash = "#/";                    // unbekannte Adresse: zur Startseite
  } catch (error) {
    if (id !== renderId) return;
    $view.replaceChildren(h("p", { class: "empty" }, error.message));
  }
}

window.addEventListener("hashchange", (event) => {
  // Beim Öffnen des Timers merken, woher man kam (z. B. aus einer Übung im Workout), damit "Zurück" dorthin führt
  const from = new URL(event.oldURL).hash;
  if ((location.hash || "").startsWith("#/timer") && !from.startsWith("#/timer")) state.timerReturn = from || "#/";
  window.scrollTo(0, 0);
  route();
});

// "Schütteln zum Widerrufen" (iOS): die Rückgängig-Aktion im Textfeld wird unterbunden.
// Ob iOS trotzdem kurz einen Dialog zeigt, steuert das System (siehe Einstellungen, Bedienungshilfen).
document.addEventListener("beforeinput", (event) => {
  if (event.inputType === "historyUndo" || event.inputType === "historyRedo") event.preventDefault();
});
setInterval(() => Timers.update(), 1000);
route();

// Noch nicht gemeldete Trainings ans Tagebuch senden (beim Start und sobald wieder Internet da ist)
DiaryLink.flush();
window.addEventListener("online", () => DiaryLink.flush());
Leaderboard.publish();                                    // Stand in der Bestenliste aktuell halten (nur mit Anmeldung)
window.addEventListener("online", () => Leaderboard.publish());

// Service Worker: speichert die App-Dateien, damit sie auch ohne Internet startet
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => { /* ohne Offline-Start weiter nutzbar */ });
}

// Zoomen ausschalten: Die App soll sich beim Training nicht versehentlich vergrößern.
// Doppeltippen verhindert "touch-action" in der style.css, das Auseinanderziehen mit zwei Fingern
// blockieren wir hier (iOS meldet es als "gesture"-Ereignis).
for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
  document.addEventListener(type, (event) => event.preventDefault());
}
