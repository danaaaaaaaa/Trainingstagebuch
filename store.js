"use strict";

/* =====================================================================
   Trainingstagebuch – Datenhaltung direkt auf dem Gerät
   Hier steckt alles, was früher der Python-Server gemacht hat. Die Daten
   liegen in der IndexedDB des Browsers (also nur auf diesem Handy). Es gibt
   keinen Server, nichts wird über das Internet geschickt.

   Aufbau dieser Datei:
     1. Fehler und Hilfsfunktionen
     2. Images          prüft Bilder (Art, Größe, Dateikopf)
     3. Database        speichert alle Tabellen im Browser
     4. ExerciseLibrary, WorkoutStore, SessionStore   die Fachlogik
     5. Backup          Sicherung als Datei speichern und wieder einlesen
     6. LocalServer     verteilt die Anfragen der Oberfläche an die Klassen
   ===================================================================== */


/* ---------------------------------------------------------------------
   1. Fehler und Hilfsfunktionen
   --------------------------------------------------------------------- */

/** Ein Fehler mit lesbarer Meldung. Der Status entspricht den HTTP-Zahlen der
 *  früheren Server-Version (404 = nicht gefunden, 409 = passt gerade nicht,
 *  422 = ungültige Eingabe, 500 = Speicherproblem). */
class AppError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
const notFound = (message) => new AppError(message, 404);
const conflict = (message) => new AppError(message, 409);
const invalid = (message = "Bitte die Eingaben prüfen.") => new AppError(message, 422);

const pad2 = (n) => String(n).padStart(2, "0");

/** Zeitpunkt als Text mit Zeitzone, z. B. "2026-11-07T10:35:00+01:00". */
function localIso(date) {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const hours = pad2(Math.floor(Math.abs(offset) / 60));
  const minutes = pad2(Math.abs(offset) % 60);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}${sign}${hours}:${minutes}`;
}
const nowIso = () => localIso(new Date());

/** Zum Vergleichen von Namen: Groß-/Kleinschreibung egal ("bankdrücken" = "Bankdrücken"). */
const normalizeName = (text) => text.trim().normalize("NFC").toLowerCase().replace(/ß/g, "ss");

const timeOf = (iso) => Date.parse(iso);
const isPlainText = (value, max) => typeof value === "string" && value.trim().length >= 1 && value.trim().length <= max;


/* ---------------------------------------------------------------------
   Muskelgruppen
   Jede Übung kann genau einer Hauptgruppe zugeordnet werden. Die Liste ist
   fest, damit die Auswertung übersichtlich bleibt.
   --------------------------------------------------------------------- */

const DEFAULT_MUSCLES = ["Brust", "Rücken", "Schultern", "Bizeps", "Trizeps", "Bauch",
  "Quadrizeps", "Beinbeuger", "Gesäß", "Waden",
  "Trapez", "Unterer Rücken", "Unterarme", "Nacken", "Adduktoren", "Abduktoren"];

/** Vorauswahl häufiger Übungen mit ihrer Hauptmuskelgruppe. Sie erscheinen in der Übungsauswahl
 *  und werden erst beim ersten Verwenden wirklich angelegt (nichts davon liegt vorab im Speicher). */
const EXERCISE_PRESETS = [
  ["Bankdrücken", "Brust"], ["Schrägbankdrücken", "Brust"], ["Liegestütze", "Brust"],
  ["Klimmzüge", "Rücken"], ["Latziehen", "Rücken"], ["Rudern am Kabel", "Rücken"], ["Kreuzheben", "Rücken"],
  ["Schulterdrücken", "Schultern"], ["Seitheben", "Schultern"], ["Face Pulls", "Schultern"],
  ["Langhantel-Curl", "Bizeps"], ["Hammercurls", "Bizeps"],
  ["Trizepsdrücken am Kabel", "Trizeps"], ["Dips", "Trizeps"],
  ["Kniebeugen", "Quadrizeps"], ["Beinpresse", "Quadrizeps"], ["Beinstrecker", "Quadrizeps"],
  ["Beinbeuger", "Beinbeuger"], ["Rumänisches Kreuzheben", "Beinbeuger"],
  ["Hip Thrust", "Gesäß"], ["Wadenheben", "Waden"], ["Crunches", "Bauch"],
];

/** Schlägt anhand des Namens eine Muskelgruppe vor ("Rudern am Kabelzug" -> Rücken).
 *  Das ist nur eine Vorauswahl, die man ändern kann; keine feste Zuordnung. */
class MuscleGuesser {
  // Reihenfolge ist wichtig: Der erste Treffer gewinnt ("leg raise" soll Bauch sein, nicht Beine).
  // Ein Stichwort gilt nur am Wortanfang ("drücken" enthält "rücken", ist aber kein Rücken).
  // Mit "*" davor gilt es auch mitten im Wort (z. B. "Kurzhantelrudern").
  static KEYWORDS = [
    ["Waden", ["wade", "calf"]],
    ["Gesäß", ["hip thrust", "glute", "gesäß", "gesaess"]],
    ["Adduktoren", ["adduktor"]],
    ["Abduktoren", ["abduktor"]],
    ["Unterarme", ["handgelenk", "wrist", "unterarm", "farmer"]],
    ["Nacken", ["nacken", "neck"]],
    ["Trapez", ["trapez", "shrug", "schulterzuck"]],
    ["Unterer Rücken", ["hyperext", "rückenstrecker", "back extension"]],
    ["Bauch", ["bauch", "crunch", "plank", "sit-up", "situp", "leg raise", "beinheben", "russian twist"]],
    ["Beinbeuger", ["leg curl", "beinbeug", "hamstring", "rumän", "romanian", "good morning"]],
    ["Quadrizeps", ["bein", "*kniebeuge", "*squat", "leg ", "lunge", "ausfallschritt", "oberschenkel"]],
    ["Trizeps", ["*trizeps", "tricep", "dips", "skull", "pushdown", "french press", "kickback"]],
    ["Bizeps", ["*bizeps", "bicep", "*curl", "hammer"]],
    ["Schultern", ["schulter", "shoulder", "military", "seitheben", "lateral raise", "frontheben", "face pull", "arnold", "overhead press"]],
    ["Rücken", ["rücken", "*rudern", "row", "*klimmzü", "pull-up", "pullup", "chin-up", "latzug", "lat pull", "kreuzheben", "deadlift"]],
    ["Brust", ["brust", "*bankdrück", "bank", "*fliegen", "butterfly", "fly", "liegestütz", "push-up", "pushup", "chest"]],
  ];

  static guess(name) {
    const text = ` ${normalizeName(name)} `;
    const matches = (word) => (word.startsWith("*")
      ? text.includes(word.slice(1))
      : new RegExp(`[^a-zäöüß]${word.replace(/[-.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text));
    for (const [muscle, words] of MuscleGuesser.KEYWORDS) {
      if (words.some(matches)) return muscle;
    }
    return null;
  }
}


/* ---------------------------------------------------------------------
   2. Images: Bilder prüfen
   --------------------------------------------------------------------- */

class Images {
  static MAX_BYTES = 5 * 1024 * 1024;

  /** Prüft ein Bild im Format "data:image/jpeg;base64,...": erlaubte Art,
   *  Größe und ob die ersten Bytes wirklich zu dieser Art passen. */
  static check(dataUrl) {
    if (typeof dataUrl !== "string") throw invalid("Das Bildformat wird nicht unterstützt.");
    const comma = dataUrl.indexOf(",");
    const header = dataUrl.slice(0, comma);
    const payload = dataUrl.slice(comma + 1);
    const match = /^data:(image\/(?:jpeg|png|webp));base64$/.exec(header);
    if (comma < 0 || !match) throw invalid("Erlaubt sind nur JPG-, PNG- und WebP-Bilder.");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || payload.length % 4 !== 0) {
      throw invalid("Das Bild konnte nicht gelesen werden.");
    }
    if (Math.floor(payload.length * 3 / 4) > Images.MAX_BYTES) throw invalid("Das Bild ist zu groß (maximal 5 MB).");

    const head = atob(payload.slice(0, 16));          // die ersten 12 Bytes
    const ok = {
      "image/jpeg": head.startsWith("\xff\xd8\xff"),
      "image/png": head.startsWith("\x89PNG\r\n\x1a\n"),
      "image/webp": head.startsWith("RIFF") && head.slice(8, 12) === "WEBP",
    }[match[1]];
    if (!ok) throw invalid("Das Bild konnte nicht gelesen werden.");
    return dataUrl;
  }
}


/* ---------------------------------------------------------------------
   3. Database: alle Tabellen im Browser-Speicher
   Die Daten werden beim Start in den Arbeitsspeicher geladen. Jede Änderung
   wird danach sofort als Ganzes in die IndexedDB geschrieben (in einem
   einzigen Schritt: entweder komplett gespeichert oder gar nicht).
   Bilder liegen getrennt, damit nicht bei jedem Satz alle Fotos neu
   geschrieben werden.
   --------------------------------------------------------------------- */

class Database {
  static NAME = "trainingstagebuch";
  static TABLES = ["workouts", "exercises", "workout_exercises", "sessions", "session_exercises", "set_entries", "body_weights", "custom_muscles", "places", "timers", "goals", "warmups"];

  constructor() {
    this.tables = Database.emptyTables();
    this.images = {};               // Übungs-Id -> Bild als Data-URL
    this.meta = {};                 // z. B. Zeitpunkt der letzten Sicherung
    this.dirtyImages = new Set();   // Bilder, die beim nächsten Speichern geschrieben werden
    this.idb = null;
  }

  static emptyTables() {
    const tables = { counters: {} };
    for (const name of Database.TABLES) tables[name] = [];
    return tables;
  }

  /** Öffnet den Speicher und lädt alle Daten. */
  async open() {
    this.idb = await new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new AppError("Der Speicher auf diesem Gerät ist nicht verfügbar.", 500));
      const request = indexedDB.open(Database.NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("kv");
        request.result.createObjectStore("images");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new AppError("Der Speicher auf diesem Gerät ist nicht verfügbar.", 500));
    });
    await this.load();
    // Bitte den Browser, die Daten nicht von selbst zu löschen (wird nicht überall gewährt)
    try { await navigator.storage?.persist?.(); } catch { /* nicht schlimm */ }
  }

  /** Liest den gespeicherten Stand neu ein (auch zum Zurücksetzen nach einem Fehler). */
  async load() {
    const read = await new Promise((resolve, reject) => {
      const tx = this.idb.transaction(["kv", "images"], "readonly");
      const tables = tx.objectStore("kv").get("tables");
      const meta = tx.objectStore("kv").get("meta");
      const keys = tx.objectStore("images").getAllKeys();
      const values = tx.objectStore("images").getAll();
      tx.oncomplete = () => resolve({ tables: tables.result, meta: meta.result, keys: keys.result, values: values.result });
      tx.onerror = tx.onabort = () => reject(new AppError("Der Speicher konnte nicht gelesen werden.", 500));
    });
    this.tables = Object.assign(Database.emptyTables(), read.tables || {});
    this.meta = read.meta || {};
    Database.migrateMuscles(this.tables);
    Database.migrateColors(this.tables);
    Database.normalizeSessionExercises(this.tables);
    this.images = Object.fromEntries(read.keys.map((key, i) => [key, read.values[i]]));
    this.dirtyImages.clear();
  }

  /** Ältere Namen der Muskelgruppen auf die heutigen umstellen.
   *  "Beine" wurde aufgeteilt und lässt sich nicht automatisch zuordnen (danach: keine Zuordnung). */
  /** Ersetzt frühere Workout-Farben durch die aktuellen. */
  static migrateColors(tables) {
    for (const workout of tables.workouts) {
      workout.color = WorkoutStore.OLD_COLORS[workout.color.toLowerCase()] ?? workout.color;
    }
  }

  static migrateMuscles(tables) {
    const renamed = {
      "Oberschenkel vorne": "Quadrizeps",
      "Oberschenkelvorderseite": "Quadrizeps",
      "Beinstrecker": "Quadrizeps",
      "Oberschenkel hinten": "Beinbeuger",
      "Oberschenkelrückseite": "Beinbeuger",
      "Beine": null,
    };
    for (const row of tables.exercises) {
      if (Object.hasOwn(renamed, row.muscle)) row.muscle = renamed[row.muscle];
    }
    // Eigene Gruppen, die es jetzt als feste Gruppe gibt (z. B. "Unterarme"), entfallen; die Übungen behalten den Namen
    const fixed = new Set(DEFAULT_MUSCLES.map(normalizeName));
    const custom = tables.custom_muscles || [];
    for (let i = custom.length - 1; i >= 0; i--) if (fixed.has(normalizeName(custom[i].name))) custom.splice(i, 1);
  }

  /** Gibt jeder Übung eines Trainings eine Position (0, 1, 2 ...). Ältere Daten hatten
   *  noch keine und waren nach ihrer Nummer geordnet. Ebenso gibt es "superset" (null = keins). */
  static normalizeSessionExercises(tables) {
    const bySession = new Map();
    for (const row of tables.session_exercises) {
      if (!bySession.has(row.session_id)) bySession.set(row.session_id, []);
      bySession.get(row.session_id).push(row);
    }
    for (const rows of bySession.values()) {
      rows.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.id - b.id);
      rows.forEach((row, index) => { row.position = index; row.superset = row.superset ?? null; });
    }
  }

  /** Vergibt die nächste freie Nummer einer Tabelle (Nummern werden nie doppelt vergeben). */
  nextId(table) {
    const id = this.tables.counters[table] || 1;
    this.tables.counters[table] = id + 1;
    return id;
  }

  setImage(exerciseId, dataUrl) {
    this.images[exerciseId] = dataUrl;
    this.dirtyImages.add(exerciseId);
  }

  removeImage(exerciseId) {
    delete this.images[exerciseId];
    this.dirtyImages.add(exerciseId);        // beim Speichern wird das Bild dann gelöscht
  }

  /** Speichert den aktuellen Stand. Schlägt es fehl, wird der zuletzt
   *  gespeicherte Stand wieder geladen, damit nichts halb Gespeichertes übrig bleibt. */
  async persist() {
    try {
      await new Promise((resolve, reject) => {
        const tx = this.idb.transaction(["kv", "images"], "readwrite");
        tx.objectStore("kv").put(this.tables, "tables");
        tx.objectStore("kv").put(this.meta, "meta");
        const images = tx.objectStore("images");
        for (const id of this.dirtyImages) {
          if (this.images[id]) images.put(this.images[id], id);
          else images.delete(id);
        }
        this.dirtyImages.clear();
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () =>
          reject(new AppError("Speichern nicht möglich. Ist der Speicher des Geräts voll?", 500));
      });
    } catch (error) {
      await this.load();
      throw error;
    }
  }

  /** Ersetzt den gesamten Inhalt (beim Einlesen einer Sicherung). */
  async replaceAll(tables, images, meta) {
    for (const id of Object.keys(this.images)) this.dirtyImages.add(Number(id));
    this.tables = tables;
    this.images = images;
    this.meta = meta;
    for (const id of Object.keys(images)) this.dirtyImages.add(Number(id));
    await this.persist();
  }
}


/* ---------------------------------------------------------------------
   4. Fachlogik
   --------------------------------------------------------------------- */

/** Alle wählbaren Muskelgruppen: die festen Gruppen plus eigene, selbst angelegte. */
class MuscleCatalog {
  constructor(db) {
    this.db = db;
  }

  /** Liste für die Oberfläche: feste Gruppen zuerst, dann eigene (nur diese sind löschbar). */
  getAll() {
    return [
      ...DEFAULT_MUSCLES.map((name) => ({ id: null, name, custom: false })),
      ...this.db.tables.custom_muscles.map((row) => ({ id: row.id, name: row.name, custom: true })),
    ];
  }

  names() {
    return this.getAll().map((m) => m.name);
  }

  isValid(name) {
    return this.names().includes(name);
  }

  /** Legt eine eigene Gruppe an. Der Name muss neu sein (Groß-/Kleinschreibung egal). */
  async add(data) {
    if (!isPlainText(data?.name, 30)) throw invalid("Bitte einen Namen eingeben (höchstens 30 Zeichen).");
    const name = data.name.trim();
    if (this.names().some((existing) => normalizeName(existing) === normalizeName(name))) {
      throw conflict("Diese Muskelgruppe gibt es schon.");
    }
    this.db.tables.custom_muscles.push({ id: this.db.nextId("custom_muscles"), name });
    await this.db.persist();
    return null;
  }

  /** Löscht eine eigene Gruppe. Übungen, die ihr zugeordnet waren, sind danach wieder ohne Zuordnung. */
  async remove(id) {
    const rows = this.db.tables.custom_muscles;
    const index = rows.findIndex((row) => row.id === id);
    if (index < 0) throw notFound("Muskelgruppe nicht gefunden.");
    const [removed] = rows.splice(index, 1);
    for (const exercise of this.db.tables.exercises) if (exercise.muscle === removed.name) exercise.muscle = null;
    await this.db.persist();
    return null;
  }
}


/** Die Bibliothek aller Übungen: Jede Übung gibt es nur einmal, egal in wie
 *  vielen Workouts sie vorkommt. Dadurch gehören Sätze und Verlauf zur Übung selbst. */
class ExerciseLibrary {
  constructor(db, muscles) {
    this.db = db;
    this.muscles = muscles;
  }

  toExercise(row) {
    return { id: row.id, name: row.name, muscle: row.muscle || null, timed: Boolean(row.timed), image_url: this.db.images[row.id] || null };
  }

  /** Alle bekannten Übungen, alphabetisch (für die Vorschläge beim Eintippen).
   *  Dazu die Vorauswahl (preset: true, id: null), soweit es die Übung noch nicht gibt. */
  getAll() {
    const known = new Set(this.db.tables.exercises.map((row) => normalizeName(row.name)));
    const presets = EXERCISE_PRESETS
      .filter(([name]) => !known.has(normalizeName(name)))
      .map(([name, muscle]) => ({ id: null, name, muscle, image_url: null, preset: true }));
    return [...this.db.tables.exercises.map((row) => this.toExercise(row)), ...presets]
      .sort((a, b) => a.name.localeCompare(b.name, "de", { sensitivity: "base" }));
  }

  /** Ändert eine vorhandene Übung. Alle Felder sind optional; nur mitgeschickte werden geändert:
   *  name (Bezeichnung), muscle (Muskelgruppe oder null), image (neues Bild), remove_image (Bild entfernen).
   *  Erst wird alles geprüft, dann geändert, damit nie nur ein Teil gespeichert wird. */
  async update(exerciseId, data) {
    const body = data || {};
    const row = this.db.tables.exercises.find((e) => e.id === exerciseId);
    if (!row) throw notFound("Übung nicht gefunden.");

    let name = null;
    if ("name" in body) {
      if (!isPlainText(body.name, 80)) throw invalid("Bitte eine Bezeichnung eingeben.");
      name = body.name.trim();
      const taken = this.db.tables.exercises.some((e) => e.id !== exerciseId && normalizeName(e.name) === normalizeName(name));
      if (taken) throw conflict("Eine Übung mit dieser Bezeichnung gibt es schon.");
    }
    if ("muscle" in body && body.muscle != null && !this.muscles.isValid(body.muscle)) throw invalid("Unbekannte Muskelgruppe.");
    const image = body.image ? Images.check(body.image) : null;

    if (name !== null) row.name = name;
    if ("muscle" in body) row.muscle = body.muscle ?? null;
    if ("timed" in body) row.timed = body.timed ? 1 : 0;          // Zeitübung: Zeit statt Gewicht und Wiederholungen
    if (image) this.db.setImage(exerciseId, image);
    else if (body.remove_image) this.db.removeImage(exerciseId);
    await this.db.persist();
    return null;
  }

  /** Prüft die Eingabe: entweder eine vorhandene Übung (exercise_id) oder ein Name. */
  parse(choice) {
    const c = choice || {};
    const byId = c.exercise_id != null;
    if (byId && !Number.isInteger(c.exercise_id)) throw invalid();
    if (!byId && !isPlainText(c.name, 80)) throw invalid("Bitte eine Übung wählen oder einen Namen eingeben.");
    const image = c.image ? Images.check(c.image) : null;
    if (c.muscle != null && !this.muscles.isValid(c.muscle)) throw invalid("Unbekannte Muskelgruppe.");
    return { exercise_id: byId ? c.exercise_id : null, name: byId ? null : c.name.trim(), image, muscle: c.muscle ?? null, timed: c.timed === true };
  }

  /** Id einer vorhandenen Übung (oder null, wenn der Name neu ist). Ändert nichts. */
  find(parsed) {
    const exercises = this.db.tables.exercises;
    if (parsed.exercise_id != null) {
      if (!exercises.some((e) => e.id === parsed.exercise_id)) throw notFound("Übung nicht gefunden.");
      return parsed.exercise_id;
    }
    const wanted = normalizeName(parsed.name);
    return exercises.find((e) => normalizeName(e.name) === wanted)?.id ?? null;
  }

  /** Gibt die Id der gewählten Übung zurück und legt sie bei Bedarf neu an.
   *  (Gespeichert wird erst vom Aufrufer.) */
  resolve(parsed) {
    const existing = this.find(parsed);
    if (existing != null) {
      if (parsed.image && !this.db.images[existing]) this.db.setImage(existing, parsed.image);
      const row = this.db.tables.exercises.find((e) => e.id === existing);
      if (parsed.muscle && !row.muscle) row.muscle = parsed.muscle;         // nur ergänzen, nie überschreiben
      return existing;
    }
    const id = this.db.nextId("exercises");
    this.db.tables.exercises.push({ id, name: parsed.name, muscle: parsed.muscle, timed: parsed.timed ? 1 : 0 });
    if (parsed.image) this.db.setImage(id, parsed.image);
    return id;
  }
}


/** Die Vorlagen: Workouts anlegen/umbenennen/löschen, Übungen hinzufügen,
 *  entfernen und umsortieren. */
class WorkoutStore {
  // Farben für den Kalender; jedes neue Workout bekommt die nächste Farbe
  // Gedämpfte, aber noch lebendige Farben (genug Kontrast für weiße Schrift auf der Kalenderscheibe)
  static COLORS = ["#c14e44", "#b87a2a", "#428b65", "#338898", "#7866ae", "#b05a85"];
  // Frühere Farben (sehr kräftig, sehr blass, kräftig) -> aktuelle Entsprechung für bereits angelegte Workouts
  static OLD_COLORS = {
    "#c62f26": "#c14e44", "#b4590a": "#b87a2a", "#1b7f4b": "#428b65",
    "#0b7f8c": "#338898", "#6d44c4": "#7866ae", "#b02a7e": "#b05a85",
    "#b0584f": "#c14e44", "#a8742f": "#b87a2a", "#55826a": "#428b65",
    "#4f8791": "#338898", "#7b6aa6": "#7866ae", "#a85d86": "#b05a85",
    "#d2453a": "#c14e44", "#d17a10": "#b87a2a", "#2f9560": "#428b65",
    "#178aa0": "#338898", "#7a5ad0": "#7866ae", "#c8438f": "#b05a85",
  };

  constructor(db, library) {
    this.db = db;
    this.library = library;
  }

  _workout(id) {
    const workout = this.db.tables.workouts.find((w) => w.id === id && !w.archived);
    if (!workout) throw notFound("Workout nicht gefunden.");
    return workout;
  }

  /** Die Übungen eines Workouts in der eingestellten Reihenfolge. */
  _links(workoutId) {
    return this.db.tables.workout_exercises
      .filter((link) => link.workout_id === workoutId)
      .sort((a, b) => a.position - b.position || a.id - b.id);
  }

  /** Alle sichtbaren Workouts samt Übungen, das neueste zuerst. */
  getAll() {
    const t = this.db.tables;
    const withSets = new Set(t.set_entries.map((e) => e.session_id));
    const exerciseById = new Map(t.exercises.map((e) => [e.id, e]));

    return t.workouts
      .filter((w) => !w.archived)
      .sort((a, b) => b.id - a.id)
      .map((w) => {
        // zuletzt verwendet = jüngstes Training dieses Workouts, in dem Sätze eingetragen wurden
        const used = t.sessions.filter((s) => s.workout_id === w.id && withSets.has(s.id))
          .sort((a, b) => timeOf(b.started_at) - timeOf(a.started_at))[0];
        return {
          id: w.id, name: w.name, color: w.color,
          last_used_at: used ? used.started_at : null,
          exercises: this._links(w.id).map((l) => this.library.toExercise(exerciseById.get(l.exercise_id))),
        };
      });
  }

  async create(data) {
    if (!isPlainText(data?.name, 60)) throw invalid("Bitte einen Namen eingeben (höchstens 60 Zeichen).");
    const t = this.db.tables;
    const color = WorkoutStore.COLORS[t.workouts.length % WorkoutStore.COLORS.length];
    const workout = { id: this.db.nextId("workouts"), name: data.name.trim(), color, created_at: nowIso(), archived: 0 };
    t.workouts.push(workout);
    await this.db.persist();
    return { id: workout.id, name: workout.name, color, last_used_at: null, exercises: [] };
  }

  /** Ändert den Namen. Alte Trainings zeigen den neuen Namen ebenfalls. */
  async rename(workoutId, data) {
    if (!isPlainText(data?.name, 60)) throw invalid("Bitte einen Namen eingeben (höchstens 60 Zeichen).");
    this._workout(workoutId).name = data.name.trim();
    await this.db.persist();
    return null;
  }

  /** "Löscht" ein Workout: Es verschwindet aus der Auswahl, bisherige Trainings
   *  bleiben im Kalender erhalten. */
  async archive(workoutId) {
    const workout = this._workout(workoutId);
    if (this.db.tables.sessions.some((s) => s.workout_id === workoutId && s.ended_at == null)) {
      throw conflict("Dieses Workout läuft gerade. Beende es zuerst.");
    }
    workout.archived = 1;
    await this.db.persist();
    return null;
  }

  /** Fügt dem Workout (ans Ende) eine vorhandene oder neue Übung hinzu. */
  async addExercise(workoutId, choice) {
    this._workout(workoutId);
    const parsed = this.library.parse(choice);
    const existing = this.library.find(parsed);
    const links = this._links(workoutId);
    if (existing != null && links.some((l) => l.exercise_id === existing)) {
      throw conflict("Diese Übung gehört schon zum Workout.");
    }
    const exerciseId = this.library.resolve(parsed);
    const position = links.reduce((max, l) => Math.max(max, l.position), 0) + 1;
    this.db.tables.workout_exercises.push({
      id: this.db.nextId("workout_exercises"), workout_id: workoutId, exercise_id: exerciseId, position,
    });
    await this.db.persist();
    return this.library.toExercise(this.db.tables.exercises.find((e) => e.id === exerciseId));
  }

  /** Schiebt eine Übung um eine Stelle (-1 = nach oben, 1 = nach unten). */
  async moveExercise(workoutId, exerciseId, data) {
    const direction = data?.direction;
    if (![-1, 0, 1].includes(direction)) throw invalid();
    const links = this._links(workoutId);
    const index = links.findIndex((l) => l.exercise_id === exerciseId);
    if (index < 0) throw notFound("Übung nicht gefunden.");
    const target = index + direction;
    if (target >= 0 && target < links.length) [links[index], links[target]] = [links[target], links[index]];
    links.forEach((link, position) => { link.position = position; });    // neu durchnummerieren
    await this.db.persist();
    return null;
  }

  /** Entfernt eine Übung aus dem Workout. Die Übung selbst und ihre Sätze bleiben erhalten. */
  async removeExercise(workoutId, exerciseId) {
    const links = this.db.tables.workout_exercises;
    const index = links.findIndex((l) => l.workout_id === workoutId && l.exercise_id === exerciseId);
    if (index < 0) throw notFound("Übung nicht gefunden.");
    links.splice(index, 1);
    await this.db.persist();
    return null;
  }
}


/** Die Trainings: starten, nachtragen, Sätze eintragen, beenden, Verlauf, Statistik, Export. */
/** Orte der Trainings: gruppiert Standorte, die nahe beieinander liegen, und verwaltet die Namen dazu.
 *  Es wird nur der ungefähre Standort (Breite/Länge) gespeichert, nichts wird ins Internet gesendet. */
class PlaceBook {
  static RADIUS_M = 150;                 // Standorte innerhalb dieses Abstands gelten als derselbe Ort

  constructor(db) {
    this.db = db;
  }

  /** Abstand zweier Punkte in Metern (Haversine-Formel). */
  static distance(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  }

  _near(list, point) {
    return list.find((p) => PlaceBook.distance(p, point) <= PlaceBook.RADIUS_M) ?? null;
  }

  /** Trainings nach Ort zusammenfassen: [{ lat, lon, name, sessions, last_at }] (meiste zuerst)
   *  und die Zahl der Trainings ohne gespeicherten Standort. */
  summarize(sessions) {
    const named = this.db.tables.places;
    const groups = [];                                   // Mittelpunkt = erster Standort der Gruppe
    let without = 0;
    for (const s of sessions) {
      if (typeof s.lat !== "number" || typeof s.lon !== "number") { without += 1; continue; }
      const point = { lat: s.lat, lon: s.lon };
      let group = this._near(groups, point);
      if (!group) {
        const known = this._near(named, point);
        group = { ...(known ?? point), name: known?.name ?? null, address: null, sessions: 0, last_at: s.started_at };
        groups.push(group);
      }
      if (!group.address && s.address) group.address = s.address;       // Adresse aus dem ersten Training, das eine hat
      group.sessions += 1;
      if (s.started_at > group.last_at) group.last_at = s.started_at;
    }
    groups.sort((a, b) => b.sessions - a.sessions);
    return { places: groups.map(({ lat, lon, name, address, sessions: count, last_at }) => ({ lat, lon, name, address, sessions: count, last_at })), without };
  }

  /** Gibt dem Ort an diesem Punkt einen Namen; ein leerer Name entfernt ihn wieder. */
  async rename(data) {
    const name = String(data?.name ?? "").trim();
    if (typeof data?.lat !== "number" || typeof data?.lon !== "number" || name.length > 40) throw invalid();
    const rows = this.db.tables.places;
    const known = this._near(rows, data);
    if (!name) {
      if (known) rows.splice(rows.indexOf(known), 1);
    } else if (known) {
      known.name = name;
    } else {
      rows.push({ id: this.db.nextId("places"), name, lat: data.lat, lon: data.lon });
    }
    await this.db.persist();
    return null;
  }
}

/** Gespeicherte Abfolgen des Intervall-Timers: Name, Schritte (Belastung / Pause in Sekunden) und Anzahl der Durchgänge. */
class TimerStore {
  constructor(db) {
    this.db = db;
  }

  getAll() {
    return this.db.tables.timers.map((row) => ({ ...row, steps: row.steps.map((x) => ({ ...x })) }));
  }

  /** Speichert eine Abfolge; gibt es den Namen schon, wird sie überschrieben. */
  async save(data) {
    const name = String(data?.name ?? "").trim();
    const steps = data?.steps, repeats = data?.repeats;
    if (!name || name.length > 40 || !Array.isArray(steps) || steps.length < 1 || steps.length > 30
        || !steps.every((x) => x && ["work", "rest"].includes(x.kind) && Number.isInteger(x.seconds) && x.seconds >= 1 && x.seconds <= 3600
          && (x.name == null || (typeof x.name === "string" && x.name.trim().length <= 30)))
        || !Number.isInteger(repeats) || repeats < 1 || repeats > 99) throw invalid("Bitte Namen und Schritte prüfen.");
    // Der Name der Phase (z. B. "Liegestütze") ist optional
    const clean = steps.map((x) => ({ kind: x.kind, seconds: x.seconds, ...(x.name?.trim() ? { name: x.name.trim() } : {}) }));
    const rows = this.db.tables.timers;
    const existing = rows.find((r) => normalizeName(r.name) === normalizeName(name));
    if (existing) Object.assign(existing, { name, steps: clean, repeats });
    else rows.push({ id: this.db.nextId("timers"), name, steps: clean, repeats });
    await this.db.persist();
    return null;
  }

  async delete(id) {
    const rows = this.db.tables.timers;
    const index = rows.findIndex((r) => r.id === Number(id));
    if (index < 0) throw notFound("Abfolge nicht gefunden.");
    rows.splice(index, 1);
    await this.db.persist();
    return null;
  }
}

/** Ziele: Gewicht, Wiederholungen oder Zeit bei einer Übung sowie freie Ziele (nur zum Abhaken).
 *  Ziele zu Übungen werden automatisch abgehakt, sobald ein neu eingetragener Satz sie erfüllt.
 *  Jedes Ziel lässt sich außerdem von Hand abhaken oder wieder öffnen. */
class GoalStore {
  static KINDS = ["weight", "reps", "seconds", "free"];

  constructor(db, library) {
    this.db = db;
    this.library = library;
  }

  static duration(total) {
    const m = Math.floor(total / 60), sec = total % 60;
    return `${m}:${String(sec).padStart(2, "0")}`;
  }

  _exerciseName(goal) {
    return this.db.tables.exercises.find((e) => e.id === goal.exercise_id)?.name ?? "";
  }

  /** Beschreibung des Ziels als Text, z. B. "Bankdrücken: 100 kg (mind. 5 Wdh.)". */
  label(goal) {
    if (goal.kind === "free") return goal.text;
    const name = this._exerciseName(goal);
    if (goal.kind === "weight") return `${name}: ${goal.target} kg`.replace(".", ",") + (goal.min_reps > 1 ? ` (mind. ${goal.min_reps} Wdh.)` : "");
    if (goal.kind === "reps") return `${name}: ${goal.target} Wdh.`;
    return `${name}: ${GoalStore.duration(goal.target)} min`;
  }

  /** Bester bisheriger Wert zum Ziel (als Text) oder null. */
  _best(goal) {
    if (goal.kind === "free") return null;
    const sets = this.db.tables.set_entries.filter((e) => e.exercise_id === goal.exercise_id && !e.warmup);
    if (goal.kind === "weight") {
      const best = Math.max(0, ...sets.filter((e) => e.reps >= goal.min_reps).map((e) => e.weight));
      return best > 0 ? `${best} kg`.replace(".", ",") : null;
    }
    if (goal.kind === "reps") return sets.length ? `${Math.max(...sets.map((e) => e.reps))} Wdh.` : null;
    const best = Math.max(0, ...sets.map((e) => e.seconds || 0));
    return best > 0 ? `${GoalStore.duration(best)} min` : null;
  }

  // ----- Wochenziel (z. B. 3 Trainings pro Woche): eine Zeile mit kind "week", nicht in der Zielliste -----

  /** Montag 00:00 (Ortszeit) der Woche, in der das Datum liegt. */
  static weekStart(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }

  /** Anzahl Trainings (mit mindestens einem Satz) pro Woche: Map Wochenanfang -> Anzahl. */
  _weekCounts() {
    const withSets = new Set(this.db.tables.set_entries.map((e) => e.session_id));
    const counts = new Map();
    for (const s of this.db.tables.sessions) {
      if (!withSets.has(s.id)) continue;
      const key = GoalStore.weekStart(s.started_at);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }

  /** Trainings in der laufenden Woche. */
  weekCount() { return this._weekCounts().get(GoalStore.weekStart(Date.now())) || 0; }

  /** Wochenziel, Trainings diese Woche und Serie (Wochen in Folge mit erreichtem Ziel; die laufende Woche
   *  zählt dazu, sobald sie erreicht ist, unterbricht die Serie aber nicht, solange sie noch läuft). */
  week() {
    const row = this.db.tables.goals.find((g) => g.kind === "week");
    const counts = this._weekCounts();
    const now = GoalStore.weekStart(Date.now());
    const done = counts.get(now) || 0;
    let streak = 0;
    if (row) {
      const cursor = new Date(now);
      if (done < row.target) cursor.setDate(cursor.getDate() - 7);          // laufende Woche noch offen
      for (let i = 0; i < 520; i++) {
        if ((counts.get(GoalStore.weekStart(cursor)) || 0) < row.target) break;
        streak += 1;
        cursor.setDate(cursor.getDate() - 7);
      }
    }
    return { goal: row?.target ?? null, done, streak };
  }

  /** Setzt das Wochenziel (1 bis 14); ohne Wert (oder 0) wird es entfernt. */
  async setWeek(data) {
    const target = data?.target ?? null;
    if (target !== null && (!Number.isInteger(target) || target < 0 || target > 14)) throw invalid("Bitte eine Zahl von 1 bis 14 eingeben.");
    const rows = this.db.tables.goals;
    const existing = rows.find((g) => g.kind === "week");
    if (!target) { if (existing) rows.splice(rows.indexOf(existing), 1); }
    else if (existing) existing.target = target;
    else rows.push({ id: this.db.nextId("goals"), kind: "week", exercise_id: null, target, min_reps: 1, text: null, created_at: nowIso(), achieved_at: null, auto: 0 });
    await this.db.persist();
    return null;
  }

  /** Alle Ziele: offene zuerst (neueste oben), dann erreichte (zuletzt erreichte oben). */
  getAll() {
    return this.db.tables.goals
      .filter((g) => g.kind !== "week")
      .map((g) => ({
        id: g.id, kind: g.kind, label: this.label(g), best: g.achieved_at ? null : this._best(g),
        created_at: g.created_at, achieved_at: g.achieved_at ?? null, auto: Boolean(g.auto),
      }))
      .sort((a, b) => Number(Boolean(a.achieved_at)) - Number(Boolean(b.achieved_at))
        || timeOf(b.achieved_at ?? b.created_at) - timeOf(a.achieved_at ?? a.created_at) || b.id - a.id);
  }

  /** Legt ein Ziel an. Für Übungen: exercise_id oder name (Vorauswahl-Übung, wird dann angelegt). */
  async create(data) {
    const d = data || {};
    if (!GoalStore.KINDS.includes(d.kind)) throw invalid();
    const goal = { id: 0, kind: d.kind, exercise_id: null, target: 0, min_reps: 1, text: null, created_at: nowIso(), achieved_at: null, auto: 0 };
    if (d.kind === "free") {
      if (!isPlainText(d.text, 120)) throw invalid("Bitte das Ziel beschreiben (höchstens 120 Zeichen).");
      goal.text = d.text.trim();
    } else {
      const max = d.kind === "seconds" ? 86400 : d.kind === "reps" ? 1000 : 1000;
      if (typeof d.target !== "number" || !(d.target > 0 && d.target <= max)) throw invalid("Bitte einen Zielwert eingeben.");
      if (d.kind !== "weight" && !Number.isInteger(d.target)) throw invalid("Bitte eine ganze Zahl eingeben.");
      goal.target = d.target;
      if (d.kind === "weight" && d.min_reps != null) {
        if (!Number.isInteger(d.min_reps) || d.min_reps < 1 || d.min_reps > 1000) throw invalid();
        goal.min_reps = d.min_reps;
      }
      goal.exercise_id = this.library.resolve(this.library.parse(d.exercise_id != null ? { exercise_id: d.exercise_id } : { name: d.name, muscle: d.muscle }));
    }
    goal.id = this.db.nextId("goals");
    this.db.tables.goals.push(goal);
    await this.db.persist();
    return null;
  }

  /** Von Hand abhaken bzw. wieder öffnen. */
  async toggle(id) {
    const goal = this.db.tables.goals.find((g) => g.id === Number(id));
    if (!goal) throw notFound("Ziel nicht gefunden.");
    goal.achieved_at = goal.achieved_at ? null : nowIso();
    goal.auto = 0;
    await this.db.persist();
    return null;
  }

  async delete(id) {
    const rows = this.db.tables.goals;
    const index = rows.findIndex((g) => g.id === Number(id));
    if (index < 0) throw notFound("Ziel nicht gefunden.");
    rows.splice(index, 1);
    await this.db.persist();
    return null;
  }

  /** Prüft einen neuen Satz gegen die offenen Ziele der Übung, hakt erfüllte ab und gibt deren Texte zurück.
   *  Gespeichert wird vom Aufrufer. */
  check(entry) {
    const reached = [];
    if (entry.warmup) return reached;                      // Aufwärmsätze erfüllen keine Ziele
    for (const goal of this.db.tables.goals) {
      if (goal.achieved_at || goal.exercise_id !== entry.exercise_id) continue;
      const met = goal.kind === "weight" ? entry.weight >= goal.target && entry.reps >= goal.min_reps
        : goal.kind === "reps" ? entry.reps >= goal.target
        : goal.kind === "seconds" ? (entry.seconds || 0) >= goal.target : false;
      if (!met) continue;
      goal.achieved_at = nowIso();
      goal.auto = 1;
      reached.push(this.label(goal));
    }
    return reached;
  }
}

class SessionStore {
  constructor(db, library, places, goals) {
    this.db = db;
    this.library = library;
    this.places = places;
    this.goals = goals;
  }

  // ---------- Hilfen zum Zusammenbauen der Antworten ----------

  /** Sätze nach Training gruppiert (Aufwärmsätze zählen mit). */
  _setsBySession() {
    const map = new Map();
    for (const e of this.db.tables.set_entries) {
      if (!map.has(e.session_id)) map.set(e.session_id, []);
      map.get(e.session_id).push(e);
    }
    return map;
  }

  /** Letztes bekanntes Körpergewicht am oder vor einem Tag ("JJJJ-MM-TT"), sonst null. */
  _bodyKgOn(day) {
    let best = null;
    for (const row of this.db.tables.body_weights) {
      if (row.day <= day && (!best || row.day > best.day)) best = row;
    }
    return best ? best.kg : null;
  }

  /** Geschätztes 1-Wiederholungs-Maximum nach Epley: Gewicht × (1 + Wdh. / 30).
   *  Eine Wiederholung zählt direkt. Ab 13 Wiederholungen wird die Schätzung zu ungenau: dann null. */
  static oneRepMax(load, reps) {
    if (!(load > 0) || !(reps >= 1) || reps > 12) return null;
    return reps === 1 ? load : load * (1 + reps / 30);
  }

  /** Gewicht, das ein Satz bewegt hat: bei Körpergewichts-Sätzen das Körpergewicht (falls schon
   *  eingetragen) plus Zusatzgewicht, sonst das eingetragene Gewicht. Grundlage aller Auswertungen. */
  _load(entry, weight = entry.weight) {
    if (!entry.bodyweight) return weight;
    return weight + (this._bodyKgOn(entry.logged_at.slice(0, 10)) ?? 0);
  }

  /** Bewegtes Gesamtgewicht eines Satzes (Wiederholungen × Gewicht), inklusive des optionalen
   *  Teils mit reduziertem Gewicht ("Dropset"). */
  _volume(entry) {
    const drops = this._drops(entry).reduce((sum, d) => sum + d.reps * this._load(entry, d.weight), 0);
    return entry.reps * this._load(entry) + drops;
  }

  /** Die Reduzierungen eines Satzes als Liste [{ reps, weight }], in der Reihenfolge der Eingabe.
   *  Ältere Daten mit nur einer Reduzierung (drop_reps / drop_weight) werden mit übernommen. */
  _drops(entry) {
    if (Array.isArray(entry.drops)) return entry.drops;
    return entry.drop_reps ? [{ reps: entry.drop_reps, weight: entry.drop_weight ?? 0 }] : [];
  }

  /** Trainings mit mindestens einem Satz, passend zum Zeitraum: nur ein Monat ("2026-11"), nur die
   *  letzten `days` Tage, nur das letzte Training (last = true) oder alle. */
  _scopedSessions(bySession, month, last, days = null) {
    const since = days == null ? null : Date.now() - days * 86400000;
    const list = this.db.tables.sessions
      .filter((s) => bySession.has(s.id) && (month == null || s.started_at.startsWith(month))
        && (since == null || timeOf(s.started_at) >= since));
    if (!last) return list;
    return list.sort((a, b) => timeOf(b.started_at) - timeOf(a.started_at) || b.id - a.id).slice(0, 1);
  }

  /** Kurzfassung eines Trainings (für den Kalender). */
  _summary(session, setsBySession = this._setsBySession()) {
    const workout = this.db.tables.workouts.find((w) => w.id === session.workout_id);
    const sets = setsBySession.get(session.id) || [];
    return {
      id: session.id, workout_id: session.workout_id,
      workout_name: workout.name, color: workout.color,
      started_at: session.started_at, ended_at: session.ended_at ?? null,
      backfilled: Boolean(session.backfilled),
      address: session.address || null,                      // Adresse des Standorts (falls ermittelt)
      set_count: sets.length,
      total_volume: sets.reduce((sum, e) => sum + this._volume(e), 0),
    };
  }

  /** Ist dieser Satz eine neue Bestleistung der Übung? Besser als jeder frühere Satz derselben Übung:
   *  Zeitübung = längere Zeit; sonst höheres Gewicht, bei gleichem Gewicht mehr Wiederholungen.
   *  Der allererste Satz einer Übung zählt nicht. Wird bei Bedarf berechnet, bleibt also auch nach dem Löschen von Sätzen korrekt. */
  _isPr(entry) {
    if (entry.warmup) return false;                        // Aufwärmsätze zählen nicht als Bestleistung
    const when = timeOf(entry.logged_at);
    const before = this.db.tables.set_entries.filter((x) => x.exercise_id === entry.exercise_id && x.id !== entry.id && !x.warmup
      && (timeOf(x.logged_at) < when || (timeOf(x.logged_at) === when && x.id < entry.id)));
    if (!before.length) return false;
    const better = (a, b) => (a.seconds || b.seconds)
      ? (a.seconds || 0) > (b.seconds || 0)
      : a.weight > b.weight || (a.weight === b.weight && a.reps > b.reps);
    return before.every((x) => better(entry, x));
  }

  /** Zeiten zwischen aufeinanderfolgenden Sätzen als [{ seconds, exercise_id }] (die Übung ist die des späteren Satzes).
   *  Zu kurze (unter 5 s, meist Eingabefehler) und zu lange Abstände (über 15 Minuten: Unterbrechung) zählen nicht.
   *  Von jedem Abstand werden SET_SECONDS (30 s) für die Dauer des Satzes selbst abgezogen (nicht unter 0);
   *  geprüft wird dabei der Rohabstand. Die Sätze müssen nach Zeit sortiert sein. */
  static SET_SECONDS = 30;

  static _gaps(sets) {
    const gaps = [];
    for (let i = 1; i < sets.length; i++) {
      const seconds = (timeOf(sets[i].logged_at) - timeOf(sets[i - 1].logged_at)) / 1000;
      if (seconds >= 5 && seconds <= 15 * 60) {
        gaps.push({ seconds: Math.max(0, seconds - SessionStore.SET_SECONDS), exercise_id: sets[i].exercise_id });
      }
    }
    return gaps;
  }

  static _mean(list) { return list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null; }

  static _median(list) {
    const sorted = [...list].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  /** Pausen, die massiv vom Üblichen der Übung abweichen, verfälschen die Auswertung (z. B. ein Training, das später
   *  nachgetragen wurde: Pausen von wenigen Sekunden). Als Maßstab dient der Median der Pausen der Übung; liegt
   *  eine Pause unter 40 % oder über dem Dreifachen davon, zählt sie nicht. Mit weniger als 4 Pausen gibt es keinen
   *  verlässlichen Maßstab, dann bleibt alles unverändert. */
  static _typical(gaps) {
    const byExercise = new Map();
    for (const g of gaps) byExercise.set(g.exercise_id, [...(byExercise.get(g.exercise_id) || []), g.seconds]);
    const overall = gaps.length >= 4 ? SessionStore._median(gaps.map((g) => g.seconds)) : null;
    const reference = new Map();
    for (const [id, list] of byExercise) reference.set(id, list.length >= 4 ? SessionStore._median(list) : overall);
    return (g) => {
      const ref = reference.get(g.exercise_id);
      return ref == null || (g.seconds >= ref * 0.4 && g.seconds <= ref * 3);
    };
  }

  /** Pausenzeiten von Trainings: Durchschnitt über alles, pro Training und pro Übung.
   *  Nachgetragene Trainings haben keine echten Zeiten und zählen nicht; extreme Ausreißer werden ignoriert. */
  _restStats(sessions) {
    const t = this.db.tables;
    const perSession = [], perExercise = new Map();
    const all = [];                                           // alle Pausen { seconds, exercise_id, session }
    const ownGaps = [];                                       // Pausen innerhalb derselben Übung
    for (const s of sessions) {
      if (s.backfilled) continue;
      const sets = t.set_entries.filter((e) => e.session_id === s.id)
        .sort((a, b) => timeOf(a.logged_at) - timeOf(b.logged_at) || a.id - b.id);
      all.push(...SessionStore._gaps(sets).map((g) => ({ ...g, session: s })));
      for (const exerciseId of new Set(sets.map((e) => e.exercise_id))) {
        ownGaps.push(...SessionStore._gaps(sets.filter((e) => e.exercise_id === exerciseId)));
      }
    }
    // Maßstab je Übung aus allen Pausen derselben Übung (Pausen zwischen Übungen eingeschlossen)
    const fits = SessionStore._typical([...all, ...ownGaps]);
    const keptAll = all.filter(fits);
    for (const s of sessions) {
      const mine = keptAll.filter((g) => g.session === s).map((g) => g.seconds);
      if (mine.length) perSession.push({ id: s.id, started_at: s.started_at, workout_name: t.workouts.find((w) => w.id === s.workout_id).name, avg: SessionStore._mean(mine) });
    }
    for (const g of ownGaps.filter(fits)) perExercise.set(g.exercise_id, [...(perExercise.get(g.exercise_id) || []), g.seconds]);
    return {
      average: SessionStore._mean(keptAll.map((g) => g.seconds)),
      sessions: perSession.sort((a, b) => b.started_at.localeCompare(a.started_at)),
      exercises: [...perExercise.entries()].map(([id, gaps]) => ({
        exercise_id: id, exercise_name: t.exercises.find((e) => e.id === id).name, avg: SessionStore._mean(gaps) }))
        .sort((a, b) => a.exercise_name.localeCompare(b.exercise_name, "de")),
    };
  }

  _setView(entry) {
    const exercise = this.db.tables.exercises.find((e) => e.id === entry.exercise_id);
    return {
      id: entry.id, session_id: entry.session_id, exercise_id: entry.exercise_id,
      exercise_name: exercise.name, reps: entry.reps, weight: entry.weight,
      bodyweight: Boolean(entry.bodyweight), note: entry.note ?? null, logged_at: entry.logged_at,
      seconds: entry.seconds ?? null,                      // nur bei Zeitübungen
      warmup: Boolean(entry.warmup),                       // Aufwärmsatz (zählt nicht für Bestleistung und Ziele)
      pr: this._isPr(entry),                               // neue Bestleistung der Übung
      drops: this._drops(entry).map((d) => ({ reps: d.reps, weight: d.weight })),
      body_kg: entry.bodyweight ? this._bodyKgOn(entry.logged_at.slice(0, 10)) : null,   // letztes bekanntes Körpergewicht
    };
  }

  /** Ein Training mit Übungen und Sätzen. */
  _full(session) {
    const t = this.db.tables;
    const exercises = this._rows(session.id)
      .map((se) => ({ ...this.library.toExercise(t.exercises.find((e) => e.id === se.exercise_id)), superset: se.superset }));
    const sets = t.set_entries
      .filter((e) => e.session_id === session.id)
      .sort((a, b) => timeOf(a.logged_at) - timeOf(b.logged_at) || a.id - b.id)
      .map((e) => this._setView(e));
    const warmups = t.warmups.filter((w) => w.session_id === session.id)
      .sort((a, b) => timeOf(a.logged_at) - timeOf(b.logged_at) || a.id - b.id)
      .map(({ id, name, seconds, reps, weight }) => ({ id, name, seconds: seconds ?? null, reps: reps ?? null, weight: weight ?? null }));
    return { ...this._summary(session), exercises, sets, warmups, rest: this._restStats([session]) };
  }

  /** Fügt eine Aufwärm-Übung hinzu (z. B. Rudern). Nur der Name ist Pflicht; Dauer (Sekunden),
   *  Wiederholungen und Gewicht sind optional. Aufwärm-Übungen fließen nicht in die Statistik ein. */
  async addWarmup(sessionId, data) {
    this._find(sessionId);
    let name = String(data?.name ?? "").replace(/\s+/g, " ").trim();
    // Gleicher Name (Groß-/Kleinschreibung egal) = dieselbe Aufwärm-Übung: die bisherige Schreibweise übernehmen,
    // damit Leistungen aus verschiedenen Workouts für die Statistik verknüpft bleiben.
    const known = this.db.tables.warmups.find((w) => w.name.toLowerCase() === name.toLowerCase());
    if (known) name = known.name;
    const optional = (value, ok) => value == null || ok(value);
    if (!name || name.length > 40
        || !optional(data.seconds, (v) => Number.isInteger(v) && v >= 1 && v <= 86400)
        || !optional(data.reps, (v) => Number.isInteger(v) && v >= 1 && v <= 1000)
        || !optional(data.weight, (v) => typeof v === "number" && v > 0 && v <= 1000)) throw invalid();
    const row = { id: this.db.nextId("warmups"), session_id: sessionId, name, logged_at: nowIso() };
    for (const key of ["seconds", "reps", "weight"]) if (data[key] != null) row[key] = data[key];
    this.db.tables.warmups.push(row);
    await this.db.persist();
    return null;
  }

  async deleteWarmup(sessionId, warmupId) {
    const rows = this.db.tables.warmups;
    const index = rows.findIndex((w) => w.id === warmupId && w.session_id === sessionId);
    if (index < 0) throw notFound("Aufwärm-Übung nicht gefunden.");
    rows.splice(index, 1);
    await this.db.persist();
    return null;
  }

  /** Auswertung der Aufwärm-Übungen im gewählten Zeitraum, nach Namen verknüpft (über alle Workouts hinweg):
   *  Anzahl, Gesamtdauer, Gesamt-Wiederholungen, höchstes Gewicht und längste Dauer. Häufigste zuerst. */
  warmupStats(month, last = false, days = null) {
    if (month != null) SessionStore.checkMonth(month);
    const ids = new Set(this._scopedSessions(this._setsBySession(), month, last, days).map((s) => s.id));
    const rows = new Map();
    for (const w of [...this.db.tables.warmups].sort((a, b) => timeOf(a.logged_at) - timeOf(b.logged_at))) {
      if (!ids.has(w.session_id)) continue;
      const key = w.name.toLowerCase();
      const row = rows.get(key) || { name: w.name, count: 0, sessions: new Set(), seconds: 0, reps: 0, best_weight: null, longest: null, last_at: w.logged_at };
      row.name = w.name; row.last_at = w.logged_at; row.count += 1; row.sessions.add(w.session_id);
      row.seconds += w.seconds || 0;
      row.reps += w.reps || 0;
      if (w.weight != null) row.best_weight = Math.max(row.best_weight ?? 0, w.weight);
      if (w.seconds != null) row.longest = Math.max(row.longest ?? 0, w.seconds);
      rows.set(key, row);
    }
    return [...rows.values()].map((r) => ({ ...r, sessions: r.sessions.size }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "de"));
  }

  /** Bisher verwendete Namen von Aufwärm-Übungen, die zuletzt benutzten zuerst (für die Schnellauswahl). */
  warmupNames() {
    const names = [];
    for (const w of [...this.db.tables.warmups].sort((a, b) => timeOf(b.logged_at) - timeOf(a.logged_at))) {
      if (!names.includes(w.name)) names.push(w.name);
    }
    return names.slice(0, 12);
  }

  /** Der Abfrage-Parameter "days" (z. B. 30) als Zahl, sonst null. */
  static daysOf(query) {
    const days = Number(query.get("days"));
    return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : null;
  }

  _find(sessionId) {
    const session = this.db.tables.sessions.find((s) => s.id === sessionId);
    if (!session) throw notFound("Training nicht gefunden.");
    return session;
  }

  /** Das Training, wenn man es ändern darf: Es läuft gerade oder wurde nachgetragen.
   *  Normale beendete Trainings sind abgeschlossen. */
  _editable(sessionId) {
    const session = this._find(sessionId);
    if (session.ended_at != null && !session.backfilled) throw conflict("Dieses Workout ist bereits beendet.");
    return session;
  }

  static checkMonth(month) {
    if (!/^\d{4}-\d{2}$/.test(month || "")) throw invalid();
    return month;
  }

  // ---------- Abrufen ----------

  /** Das gerade laufende Training oder null. */
  getActive() {
    const running = this.db.tables.sessions.filter((s) => s.ended_at == null).sort((a, b) => b.id - a.id)[0];
    return running ? this._full(running) : null;
  }

  get(sessionId) {
    return this._full(this._find(sessionId));
  }

  /** Alle Trainings eines Monats ('2026-11'), neueste zuerst. Trainings ohne
   *  einen einzigen Satz zählen nicht als durchgeführt. */
  getMonth(month) {
    SessionStore.checkMonth(month);
    const bySession = this._setsBySession();
    return this.db.tables.sessions
      .filter((s) => s.started_at.startsWith(month) && bySession.has(s.id))
      .sort((a, b) => timeOf(b.started_at) - timeOf(a.started_at) || b.id - a.id)
      .map((s) => this._summary(s, bySession));
  }

  /** Alle bisherigen Sätze einer Übung, egal in welchem Workout, neueste zuerst. */
  exerciseHistory(exerciseId) {
    if (!this.db.tables.exercises.some((e) => e.id === exerciseId)) throw notFound("Übung nicht gefunden.");
    return this.db.tables.set_entries
      .filter((e) => e.exercise_id === exerciseId)
      .sort((a, b) => timeOf(b.logged_at) - timeOf(a.logged_at) || b.id - a.id)
      .slice(0, 500)
      .map((e) => this._setView(e));
  }

  /** Pro Workout: Anzahl Trainings und bewegtes Gewicht (Wiederholungen x Gewicht).
   *  Mit Monat nur dieser Monat, mit last nur das letzte Training, sonst alle Trainings. */
  stats(month, last = false, days = null) {
    if (month != null) SessionStore.checkMonth(month);
    const bySession = this._setsBySession();
    const rows = new Map();
    for (const s of this._scopedSessions(bySession, month, last, days)) {
      const workout = this.db.tables.workouts.find((w) => w.id === s.workout_id);
      const row = rows.get(workout.id) || {
        workout_id: workout.id, workout_name: workout.name, color: workout.color, sessions: 0, volume: 0, last_at: s.started_at,
      };
      row.sessions += 1;
      if (s.started_at > row.last_at) row.last_at = s.started_at;
      row.volume += bySession.get(s.id).reduce((sum, e) => sum + this._volume(e), 0);
      rows.set(workout.id, row);
    }
    return [...rows.values()].sort((a, b) => b.volume - a.volume);
  }

  /** Trainingshäufigkeit: Anzahl, Durchschnitt pro Woche und Verteilung auf die Orte.
   *  Mit Monat nur dieser Monat, sonst alle Trainings. */
  frequency(month, days = null) {
    if (month != null) SessionStore.checkMonth(month);
    const list = this._scopedSessions(this._setsBySession(), month, false, days);
    let from = list.reduce((min, s) => Math.min(min, timeOf(s.started_at)), Date.now());
    let to = Date.now();
    if (days != null) {
      from = to - days * 86400000;                          // feste Spanne, auch wenn das erste Training später lag
    } else if (month != null) {
      const [year, mon] = month.split("-").map(Number);
      from = new Date(year, mon - 1, 1).getTime();
      to = Math.min(to, new Date(year, mon, 1).getTime());
    }
    const weeks = Math.max(1, (to - from) / (7 * 24 * 3600 * 1000));    // mindestens eine Woche, sonst wirkt ein Training "zu oft"
    return { sessions: list.length, per_week: list.length / weeks, ...this.places.summarize(list) };
  }

  /** Ausführliche Auswertung. Mit Monat ('2026-11') nur dieser Monat, mit last nur das letzte Training, sonst alles.
   *  - exercises: pro Übung Sätze, Wiederholungen und bewegtes Gewicht
   *  - timeline:  bewegtes Gewicht und Trainings pro Tag (Monat) bzw. pro Monat (Gesamt); beim letzten Training leer
   *  - latest:    beim letzten Training: Workout und Zeitpunkt, sonst null */
  analysis(month, last = false, days = null) {
    if (month != null) SessionStore.checkMonth(month);
    const t = this.db.tables;
    const bySession = this._setsBySession();
    const sessions = this._scopedSessions(bySession, month, last, days);
    const perDay = month != null || days != null;           // Zeitverlauf pro Tag statt pro Monat
    const ids = new Set(sessions.map((s) => s.id));

    // Pro Übung
    const perExercise = new Map();
    for (const e of t.set_entries) {
      if (!ids.has(e.session_id)) continue;
      const row = perExercise.get(e.exercise_id) || {
        exercise_id: e.exercise_id, exercise_name: t.exercises.find((x) => x.id === e.exercise_id).name,
        sets: 0, reps: 0, volume: 0, seconds: 0,
        timed: Boolean(t.exercises.find((x) => x.id === e.exercise_id).timed),
      };
      row.sets += 1;
      row.seconds += e.seconds || 0;
      row.reps += e.reps + this._drops(e).reduce((sum, d) => sum + d.reps, 0);
      row.volume += this._volume(e);
      perExercise.set(e.exercise_id, row);
    }
    // Pro Muskelgruppe (Hauptgruppe der Übung); ohne Zuordnung unter "Nicht zugeordnet"
    const perMuscle = new Map();
    for (const row of perExercise.values()) {
      const name = t.exercises.find((x) => x.id === row.exercise_id).muscle || null;
      const group = perMuscle.get(name) || { muscle: name, sets: 0, reps: 0, volume: 0 };
      group.sets += row.sets;
      group.reps += row.reps;
      group.volume += row.volume;
      perMuscle.set(name, group);
    }
    const muscles = [...perMuscle.values()].sort((a, b) => b.reps - a.reps);   // meiste Wiederholungen zuerst
    const exercises = [...perExercise.values()].sort((a, b) => b.reps - a.reps || a.exercise_name.localeCompare(b.exercise_name, "de"));

    // Zeitverlauf: Behälter ("Tage" oder "Monate") vorbereiten, damit auch leere Zeiträume auftauchen
    const buckets = new Map();
    if (last) {
      // beim letzten Training gibt es keinen Zeitverlauf
    } else if (days != null) {
      for (let back = days - 1; back >= 0; back--) {        // die letzten `days` Tage bis heute
        const d = new Date(Date.now() - back * 86400000);
        const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
        buckets.set(key, { key, volume: 0, sessions: 0 });
      }
    } else if (month != null) {
      const [year, mon] = month.split("-").map(Number);
      const dayCount = new Date(year, mon, 0).getDate();
      for (let d = 1; d <= dayCount; d++) buckets.set(`${month}-${pad2(d)}`, { key: `${month}-${pad2(d)}`, volume: 0, sessions: 0 });
    } else if (sessions.length) {
      const first = sessions.map((s) => s.started_at.slice(0, 7)).sort()[0];
      let [year, mon] = first.split("-").map(Number);
      const now = new Date();
      while (year < now.getFullYear() || (year === now.getFullYear() && mon <= now.getMonth() + 1)) {
        const key = `${year}-${pad2(mon)}`;
        buckets.set(key, { key, volume: 0, sessions: 0 });
        if (++mon > 12) { mon = 1; year++; }
      }
    }
    for (const s of sessions) {
      const bucket = buckets.get(perDay ? s.started_at.slice(0, 10) : s.started_at.slice(0, 7));
      if (!bucket) continue;
      bucket.sessions += 1;
      bucket.volume += bySession.get(s.id).reduce((sum, e) => sum + this._volume(e), 0);
    }
    const timeline = [...buckets.values()];
    const latest = last && sessions[0]
      ? { workout_name: t.workouts.find((w) => w.id === sessions[0].workout_id).name, started_at: sessions[0].started_at }
      : null;
    return { exercises, muscles, latest, rest: this._restStats(sessions), timeline: perDay ? timeline : timeline.slice(-24) };   // Gesamt: letzte 24 Monate
  }

  /** Entwicklung der verwendeten Gewichte: pro Übung und Trainingstag das höchste Gewicht
   *  (mit den Wiederholungen dazu). Nur Sätze mit Gewicht (bei Körpergewicht samt Körpergewicht); älteste Tage zuerst. */
  weightProgress() {
    const t = this.db.tables;
    const perExercise = new Map();
    for (const entry of t.set_entries) {
      const load = this._load(entry);
      if (!(load > 0) || entry.warmup) continue;
      const days = perExercise.get(entry.exercise_id) || new Map();
      const day = entry.logged_at.slice(0, 10);
      let best = days.get(day);
      if (!best || load > best.weight || (load === best.weight && entry.reps > best.reps)) {
        best = { ...(best || {}), day, weight: load, reps: entry.reps };
        days.set(day, best);
      }
      // Bestes geschätztes 1RM des Tages (kann aus einem anderen Satz stammen als das schwerste Gewicht)
      const estimate = SessionStore.oneRepMax(load, entry.reps);
      if (estimate != null && !(estimate <= (best.e1rm ?? 0))) Object.assign(best, { e1rm: estimate, e1w: load, e1r: entry.reps });
      perExercise.set(entry.exercise_id, days);
    }
    return [...perExercise.entries()]
      .map(([exerciseId, days]) => ({
        exercise_id: exerciseId,
        exercise_name: t.exercises.find((e) => e.id === exerciseId).name,
        points: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
      }))
      .sort((a, b) => b.points.length - a.points.length || a.exercise_name.localeCompare(b.exercise_name, "de"));
  }

  /** Alle Sätze als CSV-Text (für Excel: Semikolon-getrennt). Neueste zuerst. */
  exportCsv() {
    const t = this.db.tables;
    // Zellen, die mit = + - @ beginnen, würde Excel als Formel ausführen: Apostroph davor
    const safe = (text) => (text && "=+-@".includes(text[0]) ? "'" + text : text || "");
    const cell = (text) => (/[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

    const rows = [...t.set_entries]
      .sort((a, b) => timeOf(b.logged_at) - timeOf(a.logged_at) || b.id - a.id)
      .map((e) => {
        const session = t.sessions.find((s) => s.id === e.session_id);
        const workout = t.workouts.find((w) => w.id === session.workout_id);
        const exercise = t.exercises.find((x) => x.id === e.exercise_id);
        const [day, clock] = e.logged_at.split("T");
        return [day, clock.slice(0, 5), safe(workout.name), safe(exercise.name), String(e.reps),
          String(e.weight).replace(".", ","), e.bodyweight ? "ja" : "nein", safe(e.note),
          this._drops(e).map((d) => `${d.reps} × ${String(d.weight).replace(".", ",")} kg`).join(" | "), e.seconds ? String(e.seconds) : ""];
      });
    const header = ["Datum", "Uhrzeit", "Workout", "Übung", "Wiederholungen", "Gewicht_kg", "Körpergewicht", "Notiz", "Reduzierungen", "Dauer_s"];
    return [header, ...rows].map((row) => row.map(cell).join(";")).join("\r\n") + "\r\n";
  }

  // ---------- Starten, Nachtragen, Beenden, Löschen ----------

  /** Startet ein Training. Es kann immer nur eines gleichzeitig laufen. */
  async start(data) {
    if (!Number.isInteger(data?.workout_id)) throw invalid();
    if (this.db.tables.sessions.some((s) => s.ended_at == null)) throw conflict("Es läuft bereits ein Workout.");
    const session = this._create(data.workout_id, nowIso(), false);
    await this.db.persist();
    return this._full(session);
  }

  /** Speichert den ungefähren Standort eines Trainings (wird nach dem Start automatisch gesendet). */
  async setLocation(id, data) {
    const session = this.db.tables.sessions.find((s) => s.id === Number(id));
    if (!session) throw notFound("Training nicht gefunden.");
    const { lat, lon } = data ?? {};
    if (typeof lat !== "number" || typeof lon !== "number" || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw invalid();
    session.lat = Math.round(lat * 1e4) / 1e4;              // ca. 10 m genau reicht
    session.lon = Math.round(lon * 1e4) / 1e4;
    await this.db.persist();
    return null;
  }

  /** Speichert die Adresse zum Standort eines Trainings (wird von der Oberfläche per Adresssuche ermittelt).
   *  Ein leerer Text bedeutet: Es wurde gesucht, aber nichts gefunden. */
  async setAddress(id, data) {
    const session = this.db.tables.sessions.find((s) => s.id === Number(id));
    if (!session || typeof session.lat !== "number") throw notFound("Training mit Standort nicht gefunden.");
    if (typeof data?.address !== "string" || data.address.length > 200) throw invalid();
    session.address = data.address.trim();
    await this.db.persist();
    return null;
  }

  /** Trainings mit Standort, aber ohne Adresse (höchstens 5 pro Abruf, neueste zuerst). */
  needingAddress() {
    return this.db.tables.sessions
      .filter((s) => typeof s.lat === "number" && typeof s.lon === "number" && s.address == null)
      .sort((a, b) => timeOf(b.started_at) - timeOf(a.started_at))
      .slice(0, 5)
      .map((s) => ({ id: s.id, lat: s.lat, lon: s.lon }));
  }

  /** Legt ein Training in der Vergangenheit an. Es gilt sofort als beendet,
   *  die Sätze trägt man danach ein. */
  async backfill(data) {
    if (!Number.isInteger(data?.workout_id) || !/^\d{4}-\d{2}-\d{2}$/.test(data?.date || "")
        || !/^\d{2}:\d{2}$/.test(data?.time || "")) throw invalid();
    const moment = new Date(`${data.date}T${data.time}`);
    // Zweiter Teil des Vergleichs fängt Daten wie den 30. Februar ab
    if (Number.isNaN(moment.getTime()) || localIso(moment).slice(0, 16) !== `${data.date}T${data.time}`) {
      throw invalid("Ungültiges Datum oder ungültige Uhrzeit.");
    }
    if (moment > new Date()) throw invalid("Ein nachgetragenes Training kann nicht in der Zukunft liegen.");
    const session = this._create(data.workout_id, localIso(moment), true);
    await this.db.persist();
    return this._full(session);
  }

  /** Beendet ein Training. Wurde kein Satz eingetragen, wird es verworfen (null). */
  async finish(sessionId) {
    const session = this._find(sessionId);
    if (!this.db.tables.set_entries.some((e) => e.session_id === sessionId)) {
      this._remove(sessionId);
      await this.db.persist();
      return null;
    }
    if (session.ended_at == null) session.ended_at = nowIso();
    await this.db.persist();
    return this._full(session);
  }

  /** Weist ein beendetes Training nachträglich einem anderen Workout zu (z. B. "Ganzkörper" gestartet, nach dem
   *  Oberkörper-Teil aufgehört -> "Oberkörper"). Name und Farbe richten sich danach. Die Sätze bleiben unverändert;
   *  Übungen des alten Workouts, bei denen nichts eingetragen wurde, entfallen aus dem Training. */
  async reassign(sessionId, data) {
    const session = this._find(sessionId);
    if (session.ended_at == null) throw invalid();                  // laufende Trainings bleiben, wie sie sind
    const workout = this.db.tables.workouts.find((w) => w.id === data?.workout_id);
    if (!workout) throw notFound("Workout nicht gefunden.");
    const t = this.db.tables;
    const done = new Set(t.set_entries.filter((e) => e.session_id === sessionId).map((e) => e.exercise_id));
    t.session_exercises = t.session_exercises.filter((se) => se.session_id !== sessionId || done.has(se.exercise_id));
    session.workout_id = workout.id;
    await this.db.persist();
    return this._full(session);
  }

  /** Beendete Trainings mit mindestens einem Arbeitssatz, die noch nicht ins Tagebuch übertragen wurden
   *  (ältere zuerst). since: nur Trainings, die ab diesem Zeitpunkt begonnen wurden (ISO-Text), sonst alle. */
  diaryPending(since = null) {
    const worked = new Set(this.db.tables.set_entries.filter((e) => !e.warmup).map((e) => e.session_id));
    return this.db.tables.sessions
      .filter((s) => s.ended_at != null && !s.diary_sent && worked.has(s.id) && (!since || timeOf(s.started_at) >= timeOf(since)))
      .sort((a, b) => timeOf(a.started_at) - timeOf(b.started_at))
      .map((s) => ({ id: s.id, name: this.db.tables.workouts.find((w) => w.id === s.workout_id).name, started_at: s.started_at }));
  }

  /** Zusammenfassung für die Bestenliste: Anzahl beendeter Trainings (mit mindestens einem Arbeitssatz) und pro Tag
   *  { n: Trainings, b: davon nachgetragen }. Geteilt werden nur Datum und Anzahl, nichts zu Übungen oder Gewichten. */
  leaderboardSummary() {
    const worked = new Set(this.db.tables.set_entries.filter((e) => !e.warmup).map((e) => e.session_id));
    const days = {};
    let count = 0;
    for (const s of this.db.tables.sessions) {
      if (s.ended_at == null || !worked.has(s.id)) continue;
      const day = days[s.started_at.slice(0, 10)] ||= { n: 0, b: 0 };
      day.n += 1;
      if (s.backfilled) day.b += 1;
      count += 1;
    }
    return { count, days };
  }

  /** Merkt, dass ein Training im Tagebuch angekommen ist. */
  async markDiarySent(id) {
    const session = this._find(id);
    session.diary_sent = true;
    await this.db.persist();
  }

  /** Löscht ein Training samt aller Sätze. */
  async delete(sessionId) {
    this._find(sessionId);
    this._remove(sessionId);
    await this.db.persist();
    return null;
  }

  // ---------- Übungen tauschen ----------

  /** Tauscht eine Übung nur in DIESEM Training aus. Das Workout selbst und die
   *  übrigen Übungen bleiben unverändert. */
  async replaceExercise(sessionId, exerciseId, choice) {
    const t = this.db.tables;
    this._editable(sessionId);
    const link = t.session_exercises.find((se) => se.session_id === sessionId && se.exercise_id === exerciseId);
    if (!link) throw notFound("Diese Übung gehört nicht zu diesem Training.");
    if (t.set_entries.some((e) => e.session_id === sessionId && e.exercise_id === exerciseId)) {
      throw conflict("Für diese Übung sind schon Sätze eingetragen. Lösche sie zuerst.");
    }
    const parsed = this.library.parse(choice);
    const existing = this.library.find(parsed);
    if (existing != null && existing !== exerciseId
        && t.session_exercises.some((se) => se.session_id === sessionId && se.exercise_id === existing)) {
      throw conflict("Diese Übung ist schon Teil des Trainings.");
    }
    link.exercise_id = this.library.resolve(parsed);
    await this.db.persist();
    return this.get(sessionId);
  }

  // ---------- Übungen hinzufügen ----------

  /** Fügt einem laufenden (oder nachgetragenen) Training nachträglich eine Übung hinzu.
   *  Nur dieses Training ändert sich, das Workout selbst bleibt unverändert. */
  async addExercise(sessionId, choice) {
    const t = this.db.tables;
    this._editable(sessionId);
    const parsed = this.library.parse(choice);
    const existing = this.library.find(parsed);
    if (existing != null && t.session_exercises.some((se) => se.session_id === sessionId && se.exercise_id === existing)) {
      throw conflict("Diese Übung ist schon Teil des Trainings.");
    }
    const position = this._rows(sessionId).length;
    t.session_exercises.push({
      id: this.db.nextId("session_exercises"), session_id: sessionId, exercise_id: this.library.resolve(parsed),
      position, superset: null,
    });
    await this.db.persist();
    return this.get(sessionId);
  }

  /** Entfernt eine Übung aus dem laufenden (oder nachgetragenen) Training, samt der dort eingetragenen Sätze.
   *  Das Workout selbst bleibt unverändert. Bleibt von einem Superset nur eine Übung übrig, löst es sich auf. */
  async removeExercise(sessionId, exerciseId) {
    const t = this.db.tables;
    this._editable(sessionId);
    const link = t.session_exercises.find((se) => se.session_id === sessionId && se.exercise_id === exerciseId);
    if (!link) throw notFound("Diese Übung gehört nicht zu diesem Training.");
    t.session_exercises = t.session_exercises.filter((se) => se !== link);
    t.set_entries = t.set_entries.filter((e) => !(e.session_id === sessionId && e.exercise_id === exerciseId));
    const rows = this._rows(sessionId);
    if (link.superset != null && rows.filter((r) => r.superset === link.superset).length < 2) {
      rows.forEach((r) => { if (r.superset === link.superset) r.superset = null; });
    }
    rows.forEach((row, position) => { row.position = position; });     // neu durchnummerieren
    await this.db.persist();
    return this.get(sessionId);
  }

  // ---------- Reihenfolge und Supersätze ----------

  /** Die Übungs-Zeilen eines Trainings in der aktuellen Reihenfolge. */
  _rows(sessionId) {
    return this.db.tables.session_exercises
      .filter((se) => se.session_id === sessionId)
      .sort((a, b) => a.position - b.position || a.id - b.id);
  }

  /** Teilt die Reihenfolge in Blöcke: ein Superset ist ein Block, jede andere Übung auch. */
  static _blocks(rows) {
    const blocks = [];
    for (const row of rows) {
      const last = blocks[blocks.length - 1];
      if (row.superset != null && last && last[0].superset === row.superset) last.push(row);
      else blocks.push([row]);
    }
    return blocks;
  }

  /** Schiebt eine Übung (bei einem Superset: den ganzen Superset) um eine Stelle
   *  nach oben (-1) oder unten (1). */
  async moveExercise(sessionId, exerciseId, data) {
    const direction = data?.direction;
    if (![-1, 1].includes(direction)) throw invalid();
    this._editable(sessionId);
    const blocks = SessionStore._blocks(this._rows(sessionId));
    const index = blocks.findIndex((block) => block.some((row) => row.exercise_id === exerciseId));
    if (index < 0) throw notFound("Diese Übung gehört nicht zu diesem Training.");
    const target = index + direction;
    if (target >= 0 && target < blocks.length) [blocks[index], blocks[target]] = [blocks[target], blocks[index]];
    blocks.flat().forEach((row, position) => { row.position = position; });
    await this.db.persist();
    return this.get(sessionId);
  }

  /** Verbindet eine Übung mit der nächsten zu einem Superset (linked = true) oder
   *  löst die Verbindung zur nächsten wieder (linked = false). */
  async linkExercise(sessionId, exerciseId, data) {
    if (typeof data?.linked !== "boolean") throw invalid();
    this._editable(sessionId);
    const rows = this._rows(sessionId);
    const index = rows.findIndex((row) => row.exercise_id === exerciseId);
    if (index < 0) throw notFound("Diese Übung gehört nicht zu diesem Training.");
    const row = rows[index];
    const next = rows[index + 1];
    if (!next) throw conflict("Es gibt keine nächste Übung.");

    if (data.linked) {
      // Beide in dieselbe Gruppe; bestehende Gruppen der beiden wachsen zusammen
      const used = this.db.tables.session_exercises.filter((se) => se.session_id === sessionId).map((se) => se.superset ?? 0);
      const group = row.superset ?? next.superset ?? Math.max(0, ...used) + 1;
      const merge = new Set([row.superset, next.superset].filter((g) => g != null));
      for (const other of rows) if (merge.has(other.superset)) other.superset = group;
      row.superset = group;
      next.superset = group;
    } else if (row.superset != null && row.superset === next.superset) {
      // Alles ab der nächsten Übung wird eine eigene Gruppe
      const used = rows.map((r) => r.superset ?? 0);
      const fresh = Math.max(0, ...used) + 1;
      for (const other of rows.slice(index + 1)) if (other.superset === row.superset) other.superset = fresh;
    }
    // Eine Gruppe mit nur einer Übung ist kein Superset
    for (const group of new Set(rows.map((r) => r.superset).filter((g) => g != null))) {
      const members = rows.filter((r) => r.superset === group);
      if (members.length < 2) members[0].superset = null;
    }
    await this.db.persist();
    return this.get(sessionId);
  }

  // ---------- Sätze ----------

  /** Trägt einen Satz ein. Bei einem nachgetragenen Training bekommt der Satz
   *  die Startzeit des Trainings, sonst die aktuelle Zeit. */
  async addSet(sessionId, data) {
    const d = data || {};
    // Zeitübungen speichern die geschaffte Zeit (Sekunden); Wiederholungen und Gewicht bleiben bei 1 und 0
    const timed = Boolean(this.db.tables.exercises.find((x) => x.id === d.exercise_id)?.timed);
    if (timed) {
      if (!Number.isInteger(d.seconds) || d.seconds < 1 || d.seconds > 86400) throw invalid("Bitte eine Zeit eingeben.");
      d.reps = 1; d.weight = 0; d.bodyweight = false; d.drops = [];
    }
    const weight = d.weight ?? 0;
    const note = typeof d.note === "string" ? d.note.trim() : null;
    if (!Number.isInteger(d.exercise_id) || !Number.isInteger(d.reps) || d.reps < 1 || d.reps > 1000
        || typeof weight !== "number" || !(weight >= 0 && weight <= 1000)
        || (d.bodyweight != null && typeof d.bodyweight !== "boolean")
        || (d.warmup != null && typeof d.warmup !== "boolean")
        || (note != null && note.length > 200)) throw invalid();
    // Optional: weitere Wiederholungen mit reduziertem Gewicht im selben Satz
    // (mehrere möglich, z. B. für Dropsätze: 6 × 60 kg → 4 × 50 kg → 3 × 40 kg)
    const drops = d.drops ?? [];
    if (!Array.isArray(drops) || drops.length > 10 || !drops.every((x) => x && Number.isInteger(x.reps)
        && x.reps >= 1 && x.reps <= 1000 && typeof x.weight === "number" && x.weight >= 0 && x.weight <= 1000)) throw invalid();

    const session = this._editable(sessionId);
    const t = this.db.tables;
    if (!t.session_exercises.some((se) => se.session_id === sessionId && se.exercise_id === d.exercise_id)) {
      throw notFound("Diese Übung gehört nicht zu diesem Training.");
    }
    const entry = {
      id: this.db.nextId("set_entries"), session_id: sessionId, exercise_id: d.exercise_id,
      reps: d.reps, weight, bodyweight: d.bodyweight ? 1 : 0, note: note || null,
      logged_at: session.backfilled ? session.started_at : nowIso(),
    };
    if (timed) entry.seconds = d.seconds;
    if (d.warmup) entry.warmup = 1;
    if (drops.length) entry.drops = drops.map((x) => ({ reps: x.reps, weight: x.weight }));
    const weekBefore = this.goals.weekCount();
    t.set_entries.push(entry);
    const weekAfter = this.goals.weekCount();
    const weekGoal = this.goals.week().goal;
    const weekReached = Boolean(weekGoal) && weekBefore < weekGoal && weekAfter >= weekGoal;   // dieses Training erfüllt das Wochenziel
    const reached = this.goals.check(entry);                // erfüllte Ziele automatisch abhaken
    await this.db.persist();
    return { ...this._setView(entry), reached, week_reached: weekReached ? `${weekAfter} von ${weekGoal} Trainings` : null };
  }

  /** Markiert einen vorhandenen Satz als Aufwärmsatz bzw. hebt die Markierung auf. */
  async setWarmup(sessionId, setId, data) {
    const entry = this.db.tables.set_entries.find((e) => e.id === setId && e.session_id === sessionId);
    if (!entry) throw notFound("Satz nicht gefunden.");
    if (typeof data?.warmup !== "boolean") throw invalid();
    if (data.warmup) entry.warmup = 1; else delete entry.warmup;
    await this.db.persist();
    return this._setView(entry);
  }

  /** Löscht einen Satz (auch aus früheren Trainings). */
  async deleteSet(sessionId, setId) {
    const entries = this.db.tables.set_entries;
    const index = entries.findIndex((e) => e.id === setId && e.session_id === sessionId);
    if (index < 0) throw notFound("Satz nicht gefunden.");
    entries.splice(index, 1);
    await this.db.persist();
    return null;
  }

  // ---------- Intern ----------

  /** Legt ein Training an und kopiert die Übungen des Workouts hinein. */
  _create(workoutId, startedAt, backfilled) {
    const t = this.db.tables;
    const workout = t.workouts.find((w) => w.id === workoutId && !w.archived);
    if (!workout) throw notFound("Workout nicht gefunden.");
    const session = {
      id: this.db.nextId("sessions"), workout_id: workoutId,
      started_at: startedAt, ended_at: backfilled ? startedAt : null, backfilled: backfilled ? 1 : 0,
    };
    t.sessions.push(session);
    t.workout_exercises
      .filter((l) => l.workout_id === workoutId)
      .sort((a, b) => a.position - b.position || a.id - b.id)
      .forEach((l, index) => t.session_exercises.push({
        id: this.db.nextId("session_exercises"), session_id: session.id, exercise_id: l.exercise_id,
        position: index, superset: null,
      }));
    return session;
  }

  /** Entfernt ein Training mit seinen Übungen und Sätzen. */
  _remove(sessionId) {
    const t = this.db.tables;
    t.sessions = t.sessions.filter((s) => s.id !== sessionId);
    t.session_exercises = t.session_exercises.filter((se) => se.session_id !== sessionId);
    t.set_entries = t.set_entries.filter((e) => e.session_id !== sessionId);
    t.warmups = t.warmups.filter((w) => w.session_id !== sessionId);
  }
}


/** Das Körpergewicht: optional, höchstens ein Eintrag pro Tag (ein neuer Eintrag
 *  am selben Tag ersetzt den alten). */
class BodyWeightStore {
  constructor(db) {
    this.db = db;
  }

  /** Alle Einträge, der neueste zuerst. */
  getAll() {
    return [...this.db.tables.body_weights].sort((a, b) => b.day.localeCompare(a.day))
      .map((row) => ({ id: row.id, day: row.day, kg: row.kg }));
  }

  /** Trägt das Gewicht ein. Ohne Datum gilt heute. */
  async save(data) {
    const today = nowIso().slice(0, 10);
    const day = data?.date ?? today;
    const kg = data?.kg;
    if (typeof kg !== "number" || !(kg >= 20 && kg <= 500)) throw invalid("Bitte ein Gewicht zwischen 20 und 500 kg eingeben.");
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)
        || localIso(new Date(`${day}T12:00`)).slice(0, 10) !== day) throw invalid("Ungültiges Datum.");
    if (day > today) throw invalid("Das Datum kann nicht in der Zukunft liegen.");

    const rounded = Math.round(kg * 10) / 10;                        // eine Nachkommastelle
    const rows = this.db.tables.body_weights;
    const existing = rows.find((row) => row.day === day);
    if (existing) existing.kg = rounded;
    else rows.push({ id: this.db.nextId("body_weights"), day, kg: rounded });
    await this.db.persist();
    return null;
  }

  async delete(id) {
    const rows = this.db.tables.body_weights;
    const index = rows.findIndex((row) => row.id === id);
    if (index < 0) throw notFound("Eintrag nicht gefunden.");
    rows.splice(index, 1);
    await this.db.persist();
    return null;
  }
}


/* ---------------------------------------------------------------------
   5. Backup: Sicherung als Datei
   Weil die Daten nur auf dem Handy liegen, ist die Sicherung wichtig:
   Geht das Handy verloren oder wird die App gelöscht, sind sonst alle
   Trainings weg. Die Sicherung ist eine einfache Textdatei (JSON).
   --------------------------------------------------------------------- */

class Backup {
  static FORMAT = "trainingstagebuch-sicherung";
  static VERSION = 1;

  constructor(db) {
    this.db = db;
  }

  lastBackupAt() {
    return this.db.meta.lastBackupAt || null;
  }

  /** Alle Daten als Text für die Sicherungsdatei. Merkt sich den Zeitpunkt. */
  async createFile() {
    const content = JSON.stringify({
      format: Backup.FORMAT, version: Backup.VERSION, exported_at: nowIso(),
      tables: this.db.tables, images: this.db.images,
    });
    this.db.meta.lastBackupAt = nowIso();
    await this.db.persist();
    return content;
  }

  /** Liest eine Sicherungsdatei ein und ersetzt ALLE jetzigen Daten.
   *  Die Datei wird vorher streng geprüft (Typen, Verweise, Farben, Bilder). */
  async restore(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw invalid("Die Datei ist keine gültige Sicherung des Trainingstagebuchs."); }
    const { tables, images } = Backup.validate(data);
    await this.db.replaceAll(tables, images, { lastBackupAt: this.db.meta.lastBackupAt || null });
  }

  /** Prüft den Inhalt einer Sicherung und gibt bereinigte Tabellen zurück. */
  static validate(data) {
    const fail = () => { throw invalid("Die Datei ist keine gültige Sicherung des Trainingstagebuchs."); };
    const isInt = Number.isInteger;
    const isText = (v, max = 200) => typeof v === "string" && v.length <= max;
    const isTime = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v));

    if (!data || data.format !== Backup.FORMAT || data.version !== Backup.VERSION
        || typeof data.tables !== "object" || data.tables === null) fail();

    // Pro Tabelle: welche Felder müssen welchen Typ haben?
    const rules = {
      workouts: (r) => isText(r.name, 60) && /^#[0-9a-fA-F]{6}$/.test(r.color) && isText(r.created_at),
      exercises: (r) => isText(r.name, 80),            // die Muskelgruppe wird weiter unten geprüft
      goals: (r) => ["weight", "reps", "seconds", "free", "week"].includes(r.kind) && (r.exercise_id == null || isInt(r.exercise_id))
        && typeof r.target === "number" && r.target >= 0 && (r.achieved_at == null || isTime(r.achieved_at))
        && (r.text == null || isText(r.text, 120)),
      timers: (r) => isText(r.name, 40) && Array.isArray(r.steps) && r.steps.length >= 1 && r.steps.length <= 30
        && r.steps.every((x) => x && ["work", "rest"].includes(x.kind) && isInt(x.seconds) && x.seconds >= 1 && x.seconds <= 3600
          && (x.name == null || (typeof x.name === "string" && x.name.length <= 30)))
        && isInt(r.repeats) && r.repeats >= 1 && r.repeats <= 99,
      warmups: (r) => isInt(r.session_id) && isText(r.name, 40) && r.name.trim().length > 0 && isTime(r.logged_at)
        && (r.seconds == null || (isInt(r.seconds) && r.seconds >= 1 && r.seconds <= 86400))
        && (r.reps == null || (isInt(r.reps) && r.reps >= 1 && r.reps <= 1000))
        && (r.weight == null || (typeof r.weight === "number" && r.weight > 0 && r.weight <= 1000)),
      places: (r) => isText(r.name, 40) && typeof r.lat === "number" && typeof r.lon === "number",
      custom_muscles: (r) => isText(r.name, 30) && r.name.trim().length > 0,
      workout_exercises: (r) => isInt(r.workout_id) && isInt(r.exercise_id) && isInt(r.position),
      sessions: (r) => isInt(r.workout_id) && isTime(r.started_at) && (r.ended_at == null || isTime(r.ended_at))
        && (r.lat == null || typeof r.lat === "number") && (r.lon == null || typeof r.lon === "number"),
      session_exercises: (r) => isInt(r.session_id) && isInt(r.exercise_id)
        && (r.position == null || isInt(r.position)) && (r.superset == null || isInt(r.superset)),
      body_weights: (r) => typeof r.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.day)
        && typeof r.kg === "number" && r.kg >= 20 && r.kg <= 500,
      set_entries: (r) => isInt(r.session_id) && isInt(r.exercise_id) && isInt(r.reps) && r.reps >= 1 && r.reps <= 1000
        && typeof r.weight === "number" && r.weight >= 0 && r.weight <= 1000
        && (r.note == null || isText(r.note)) && isTime(r.logged_at)
        && (r.seconds == null || (isInt(r.seconds) && r.seconds >= 1 && r.seconds <= 86400)),
    };

    const tables = { counters: {} };
    for (const name of Database.TABLES) {
      // Sicherungen aus der Zeit vor dem Körpergewicht haben diese Tabelle noch nicht
      const rows = data.tables[name] ?? (["body_weights", "custom_muscles", "places", "timers", "goals", "warmups"].includes(name) ? [] : undefined);
      if (!Array.isArray(rows)) fail();
      const ids = new Set();
      tables[name] = rows.map((row) => {
        if (!row || typeof row !== "object" || !isInt(row.id) || row.id < 1 || ids.has(row.id) || !rules[name](row)) fail();
        ids.add(row.id);
        return { ...row };
      });
      tables.counters[name] = Math.max(0, ...ids) + 1;
    }

    Database.migrateMuscles(tables);
    Database.migrateColors(tables);
    Database.normalizeSessionExercises(tables);         // fehlende Positionen ergänzen (ältere Sicherungen)

    // Muskelgruppen der Übungen: muss eine feste oder eigene Gruppe sein ("Beine" aus alten Sicherungen wird entfernt)
    const groups = new Set([...DEFAULT_MUSCLES, ...tables.custom_muscles.map((row) => row.name)]);
    for (const exercise of tables.exercises) {
      if (exercise.muscle != null && !groups.has(exercise.muscle)) fail();
    }

    // Alle Verweise müssen auf vorhandene Einträge zeigen
    const has = (table, id) => tables[table].some((r) => r.id === id);
    const refs = [
      ["workout_exercises", "workout_id", "workouts"], ["workout_exercises", "exercise_id", "exercises"],
      ["sessions", "workout_id", "workouts"],
      ["session_exercises", "session_id", "sessions"], ["session_exercises", "exercise_id", "exercises"],
      ["set_entries", "session_id", "sessions"], ["set_entries", "exercise_id", "exercises"],
      ["warmups", "session_id", "sessions"],
    ];
    for (const [table, field, target] of refs) {
      if (!tables[table].every((row) => has(target, row[field]))) fail();
    }

    // Bilder: Schlüssel = Nummer einer vorhandenen Übung, Wert = geprüftes Bild
    const images = {};
    for (const [key, value] of Object.entries(data.images || {})) {
      if (!has("exercises", Number(key))) fail();
      images[Number(key)] = Images.check(value);
    }
    return { tables, images };
  }
}


/* ---------------------------------------------------------------------
   6. LocalServer: nimmt die "Anfragen" der Oberfläche entgegen
   Die Oberfläche arbeitet weiter mit Adressen wie "/api/workouts". Statt
   an einen Server gehen sie hier an die Klassen oben. Das hält die
   Oberfläche unverändert und übersichtlich.
   --------------------------------------------------------------------- */

/* ---------------------------------------------------------------------
   Verbindung zum Tagebuch (optional)
   Meldet jedes beendete Training als Ereignis an den "Briefkasten" des Tagebuchs
   (Firebase). Übertragen wird nur: Trainingsname und Beginn (Datum, Uhrzeit) –
   keine Übungen, Sätze oder Gewichte. Das Tagebuch holt den Eintrag ab und löscht
   ihn danach aus dem Briefkasten.
   --------------------------------------------------------------------- */

/** Bestenliste: Anmeldung per E-Mail und Passwort (Firebase Authentication, REST) und eine kleine Zusammenfassung pro Nutzer
 *  in der Realtime Database. Die eigenen Trainingsdaten bleiben unverändert auf dem Gerät; hochgeladen werden nur
 *  Anzeigename, Anzahl der Trainings und pro Tag die Anzahl (davon nachgetragen). Ohne Konto funktioniert die App wie bisher. */
class Leaderboard {
  /** Vom Betreiber einzutragen (öffentlich gedacht, kein Geheimnis): Datenbank-Adresse und Web-API-Schlüssel. */
  static CONFIG = { url: "https://trainingstagebuch-6752d-default-rtdb.europe-west1.firebasedatabase.app", apiKey: "AIzaSyDwN9usTtvGEOzTWCIv6DFhIvQbb31wC7U" };
  static KEY = "leaderboardAuth";
  static HASH_KEY = "leaderboardHash";
  static CACHE_KEY = "leaderboardCache";

  static configured() {
    const { url, apiKey } = Leaderboard.CONFIG;
    return /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.(firebaseio\.com|firebasedatabase\.app)$/.test(url) && apiKey.length > 10;
  }

  /** Gespeicherte Anmeldung { uid, email, name, refreshToken, idToken, expiresAt } oder null. */
  static auth() {
    try { return JSON.parse(localStorage.getItem(Leaderboard.KEY) || "null"); } catch { return null; }
  }
  static _save(auth) { localStorage.setItem(Leaderboard.KEY, JSON.stringify(auth)); }

  /** Firebase-Fehlermeldungen auf verständliches Deutsch. */
  static _message(code) {
    const known = {
      EMAIL_EXISTS: "Diese E-Mail-Adresse ist schon registriert.",
      INVALID_EMAIL: "Bitte eine gültige E-Mail-Adresse eingeben.",
      INVALID_LOGIN_CREDENTIALS: "E-Mail oder Passwort stimmt nicht.",
      INVALID_PASSWORD: "E-Mail oder Passwort stimmt nicht.",
      EMAIL_NOT_FOUND: "Zu dieser E-Mail-Adresse gibt es kein Konto.",
      USER_DISABLED: "Dieses Konto ist gesperrt.",
      TOO_MANY_ATTEMPTS_TRY_LATER: "Zu viele Versuche. Bitte später erneut probieren.",
      OPERATION_NOT_ALLOWED: "Anmeldung per E-Mail ist im Firebase-Projekt noch nicht aktiviert.",
    };
    const key = String(code || "").split(" ")[0];
    return known[key] || (key.startsWith("WEAK_PASSWORD") ? "Das Passwort ist zu schwach (mindestens 6 Zeichen)." : "Anmeldung fehlgeschlagen.");
  }

  static async _identity(endpoint, body) {
    let response;
    try {
      response = await fetch(`https://identitytoolkit.googleapis.com/v1/${endpoint}?key=${Leaderboard.CONFIG.apiKey}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
    } catch { throw new AppError("Keine Verbindung. Zum Anmelden wird Internet gebraucht.", 503); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new AppError(Leaderboard._message(data?.error?.message), 400);
    return data;
  }

  static _cleanName(name) {
    const clean = String(name ?? "").replace(/\s+/g, " ").trim();
    if (!clean || clean.length > 20) throw new AppError("Bitte einen Anzeigenamen mit 1 bis 20 Zeichen eingeben.", 422);
    return clean;
  }

  static _store(data, email, name) {
    Leaderboard._save({
      uid: data.localId, email, name, refreshToken: data.refreshToken, idToken: data.idToken,
      expiresAt: Date.now() + Number(data.expiresIn || 3600) * 1000,
    });
  }

  /** Neues Konto anlegen und sofort anmelden. */
  static async signUp(email, password, name) {
    const clean = Leaderboard._cleanName(name);
    const data = await Leaderboard._identity("accounts:signUp", { email: email.trim(), password, returnSecureToken: true });
    Leaderboard._store(data, email.trim(), clean);
    return Leaderboard.publish(true);
  }

  /** Anmelden. Der Anzeigename wird aus dem Gerät übernommen, sonst aus der Bestenliste geholt, sonst aus der E-Mail gebildet. */
  static async signIn(email, password) {
    const data = await Leaderboard._identity("accounts:signInWithPassword", { email: email.trim(), password, returnSecureToken: true });
    const previous = Leaderboard.auth();
    let name = previous?.uid === data.localId ? previous.name : null;
    Leaderboard._store(data, email.trim(), name || email.split("@")[0].slice(0, 20));
    if (!name) {
      try { name = (await Leaderboard._db(`leaderboard/${data.localId}/name`, "GET")) || null; } catch { /* Name bleibt Vorschlag */ }
      if (name) Leaderboard._save({ ...Leaderboard.auth(), name });
    }
    return Leaderboard.publish(true);
  }

  static async resetPassword(email) {
    await Leaderboard._identity("accounts:sendOobCode", { requestType: "PASSWORD_RESET", email: email.trim() });
  }

  static signOut() {
    localStorage.removeItem(Leaderboard.KEY);
    localStorage.removeItem(Leaderboard.HASH_KEY);
  }

  static async setName(name) {
    Leaderboard._save({ ...Leaderboard.auth(), name: Leaderboard._cleanName(name) });
    return Leaderboard.publish(true);
  }

  /** Gültiges Zugriffstoken; wird bei Bedarf erneuert. */
  static async _token() {
    const auth = Leaderboard.auth();
    if (!auth) throw new AppError("Nicht angemeldet.", 401);
    if (auth.expiresAt - 60000 > Date.now()) return auth.idToken;
    let response;
    try {
      response = await fetch(`https://securetoken.googleapis.com/v1/token?key=${Leaderboard.CONFIG.apiKey}`, {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: auth.refreshToken }),
      });
    } catch { throw new AppError("Keine Verbindung.", 503); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new AppError("Die Anmeldung ist abgelaufen. Bitte neu anmelden.", 401);
    Leaderboard._save({ ...auth, idToken: data.id_token, refreshToken: data.refresh_token,
      expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000 });
    return data.id_token;
  }

  static async _db(path, method, body) {
    const token = await Leaderboard._token();
    let response;
    try {
      response = await fetch(`${Leaderboard.CONFIG.url}/${path}.json?auth=${encodeURIComponent(token)}`,
        { method, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch { throw new AppError("Keine Verbindung.", 503); }
    if (!response.ok) throw new AppError(response.status === 401 || response.status === 403
      ? "Zugriff verweigert (Regeln im Firebase-Projekt prüfen)." : `Fehler ${response.status}`, response.status);
    return response.json();
  }

  /** Eigene Zusammenfassung hochladen (ganzer Stand, deshalb nie doppelt gezählt). Ändert sich nichts, passiert nichts.
   *  Schlägt es fehl (z. B. offline), wird es später erneut versucht. */
  static async publish(force = false) {
    const auth = Leaderboard.auth();
    if (!Leaderboard.configured() || !auth || Leaderboard.busy) return false;
    Leaderboard.busy = true;
    try {
      await ready;
      const { count, days } = sessionStore.leaderboardSummary();
      const stamp = JSON.stringify({ name: auth.name, count, days });
      if (!force && localStorage.getItem(Leaderboard.HASH_KEY) === stamp) return false;
      const entry = { name: auth.name, count, updated: Date.now() };
      if (count) entry.days = days;
      await Leaderboard._db(`leaderboard/${auth.uid}`, "PUT", entry);
      localStorage.setItem(Leaderboard.HASH_KEY, stamp);
      return true;
    } catch (error) {
      if (force) throw error;
      return false;
    } finally { Leaderboard.busy = false; }
  }

  /** Alle Nutzer: [{ uid, name, count, days }]. Das Ergebnis wird für die Anzeige ohne Internet zwischengespeichert. */
  static async fetchAll() {
    const data = (await Leaderboard._db("leaderboard", "GET")) || {};
    const list = Object.entries(data).filter(([, v]) => v && typeof v.name === "string")
      .map(([uid, v]) => ({ uid, name: v.name, count: Number(v.count) || 0, days: v.days || {} }));
    try { localStorage.setItem(Leaderboard.CACHE_KEY, JSON.stringify(list)); } catch { /* ohne Zwischenspeicher weiter */ }
    return list;
  }

  static cached() {
    try { return JSON.parse(localStorage.getItem(Leaderboard.CACHE_KEY) || "null"); } catch { return null; }
  }
}

class DiaryLink {
  static KEY = "diaryLink";

  /** Gespeicherte Verbindung { url, secret, since } oder null */
  static config() {
    try {
      const c = JSON.parse(localStorage.getItem(DiaryLink.KEY) || "null");
      return c && DiaryLink.isValid(c) ? c : null;
    } catch { return null; }
  }

  /** Adresse (https, firebaseio.com oder firebasedatabase.app) und Code (mind. 24 Zeichen) prüfen. */
  static isValid(c) {
    return /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.(firebaseio\.com|firebasedatabase\.app)$/.test(c.url || "")
      && /^[A-Za-z0-9_-]{24,}$/.test(c.secret || "");
  }

  /** Verbindung speichern. Die Oberfläche überträgt danach einmalig alle bisherigen Trainings (flush(true)); später automatisch nur neue. */
  static save(url, secret) {
    const cfg = { url: String(url || "").trim().replace(/\/+$/, ""), secret: String(secret || "").trim(), since: nowIso() };
    if (!DiaryLink.isValid(cfg)) throw new AppError("Adresse oder Code sind ungültig (Code: mindestens 24 Zeichen).", 422);
    localStorage.setItem(DiaryLink.KEY, JSON.stringify(cfg));
    return cfg;
  }

  static clear() { localStorage.removeItem(DiaryLink.KEY); }

  /** Text des Tagebuch-Ereignisses, z. B. "Training 18:30 Uhr: Ganzkörpertraining". */
  static text(item) {
    return `Training ${item.started_at.slice(11, 16)} Uhr: ${item.name}`.slice(0, 500);
  }

  /** Ein Training ins Tagebuch legen. Die feste Kennung ("tt" + Nummer) macht Wiederholungen unschädlich. */
  static async send(cfg, item) {
    const response = await fetch(`${cfg.url}/inbox/${cfg.secret}/tt${item.id}.json`, {
      method: "PUT",
      body: JSON.stringify({ a: "ereignis", t: DiaryLink.text(item), ts: timeOf(item.started_at) }),
    });
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "Zugriff verweigert (Code oder Regeln prüfen)" : `Fehler ${response.status}`);
    await sessionStore.markDiarySent(item.id);
  }

  /** Alle noch nicht gemeldeten Trainings senden (all = true: auch ältere vor der Einrichtung).
   *  Gibt { sent, failed, error } zurück; scheitert eines (z. B. kein Internet), bleibt es für später vorgemerkt. */
  static async flush(all = false) {
    const cfg = DiaryLink.config();
    if (!cfg || DiaryLink.busy) return { sent: 0, failed: 0, error: null };
    DiaryLink.busy = true;
    const result = { sent: 0, failed: 0, error: null };
    try {
      await ready;
      for (const item of sessionStore.diaryPending(all ? null : cfg.since)) {
        try { await DiaryLink.send(cfg, item); result.sent += 1; }
        catch (error) { result.failed += 1; result.error = error.message; break; }
      }
    } finally { DiaryLink.busy = false; }
    return result;
  }
}

const db = new Database();
const muscleCatalog = new MuscleCatalog(db);
const library = new ExerciseLibrary(db, muscleCatalog);
const workoutStore = new WorkoutStore(db, library);
const placeBook = new PlaceBook(db);
const timerStore = new TimerStore(db);
const goalStore = new GoalStore(db, library);
const sessionStore = new SessionStore(db, library, placeBook, goalStore);
const bodyWeights = new BodyWeightStore(db);
const backup = new Backup(db);
const ready = db.open();            // die Oberfläche wartet darauf, bevor sie Daten abfragt

class LocalServer {
  // [Methode, Adresse, Funktion(Nummern aus der Adresse..., Abfrage, Inhalt)]
  // Feste Adressen ("/active", "/stats") stehen vor denen mit Nummer.
  static ROUTES = [
    ["GET",    /^\/api\/workouts$/,                              () => workoutStore.getAll()],
    ["POST",   /^\/api\/workouts$/,                              (q, body) => workoutStore.create(body)],
    ["PATCH",  /^\/api\/workouts\/(\d+)$/,                       (q, body, id) => workoutStore.rename(id, body)],
    ["DELETE", /^\/api\/workouts\/(\d+)$/,                       (q, body, id) => workoutStore.archive(id)],
    ["POST",   /^\/api\/workouts\/(\d+)\/exercises$/,            (q, body, id) => workoutStore.addExercise(id, body)],
    ["POST",   /^\/api\/workouts\/(\d+)\/exercises\/(\d+)\/move$/, (q, body, id, ex) => workoutStore.moveExercise(id, ex, body)],
    ["DELETE", /^\/api\/workouts\/(\d+)\/exercises\/(\d+)$/,     (q, body, id, ex) => workoutStore.removeExercise(id, ex)],
    ["GET",    /^\/api\/muscles$/,                              () => muscleCatalog.getAll()],
    ["POST",   /^\/api\/muscles$/,                              (q, body) => muscleCatalog.add(body)],
    ["DELETE", /^\/api\/muscles\/(\d+)$/,                       (q, body, id) => muscleCatalog.remove(id)],
    ["GET",    /^\/api\/bodyweight$/,                           () => bodyWeights.getAll()],
    ["POST",   /^\/api\/bodyweight$/,                           (q, body) => bodyWeights.save(body)],
    ["DELETE", /^\/api\/bodyweight\/(\d+)$/,                    (q, body, id) => bodyWeights.delete(id)],
    ["GET",    /^\/api\/exercises$/,                             () => library.getAll()],
    ["PATCH",  /^\/api\/exercises\/(\d+)$/,                    (q, body, id) => library.update(id, body)],
    ["GET",    /^\/api\/exercises\/(\d+)\/history$/,             (q, body, id) => sessionStore.exerciseHistory(id)],
    ["GET",    /^\/api\/sessions\/active$/,                      () => sessionStore.getActive()],
    ["GET",    /^\/api\/sessions\/stats$/,                       (q) => sessionStore.stats(q.get("month"), q.get("last") === "1", SessionStore.daysOf(q))],
    ["GET",    /^\/api\/sessions\/weights$/,                    () => sessionStore.weightProgress()],
    ["GET",    /^\/api\/sessions\/frequency$/,                (q) => sessionStore.frequency(q.get("month"), SessionStore.daysOf(q))],
    ["GET",    /^\/api\/goals\/week$/,                           () => goalStore.week()],
    ["POST",   /^\/api\/goals\/week$/,                           (q, body) => goalStore.setWeek(body)],
    ["GET",    /^\/api\/goals$/,                                () => goalStore.getAll()],
    ["POST",   /^\/api\/goals$/,                                (q, body) => goalStore.create(body)],
    ["POST",   /^\/api\/goals\/(\d+)\/toggle$/,                  (q, body, id) => goalStore.toggle(id)],
    ["DELETE", /^\/api\/goals\/(\d+)$/,                          (q, body, id) => goalStore.delete(id)],
    ["GET",    /^\/api\/timers$/,                               () => timerStore.getAll()],
    ["POST",   /^\/api\/timers$/,                               (q, body) => timerStore.save(body)],
    ["DELETE", /^\/api\/timers\/(\d+)$/,                        (q, body, id) => timerStore.delete(id)],
    ["POST",   /^\/api\/places$/,                               (q, body) => placeBook.rename(body)],
    ["GET",    /^\/api\/sessions\/analysis$/,                   (q) => sessionStore.analysis(q.get("month"), q.get("last") === "1", SessionStore.daysOf(q))],
    ["GET",    /^\/api\/sessions$/,                              (q) => sessionStore.getMonth(q.get("month"))],
    ["POST",   /^\/api\/sessions$/,                              (q, body) => sessionStore.start(body)],
    ["POST",   /^\/api\/sessions\/backfill$/,                    (q, body) => sessionStore.backfill(body)],
    ["GET",    /^\/api\/sessions\/(\d+)$/,                       (q, body, id) => sessionStore.get(id)],
    ["DELETE", /^\/api\/sessions\/(\d+)$/,                       (q, body, id) => sessionStore.delete(id)],
    ["POST",   /^\/api\/sessions\/(\d+)\/location$/,           (q, body, id) => sessionStore.setLocation(id, body)],
    ["POST",   /^\/api\/sessions\/(\d+)\/workout$/,             (q, body, id) => sessionStore.reassign(id, body)],
    ["POST",   /^\/api\/sessions\/(\d+)\/warmups$/,            (q, body, id) => sessionStore.addWarmup(id, body)],
    ["DELETE", /^\/api\/sessions\/(\d+)\/warmups\/(\d+)$/,     (q, body, id, wid) => sessionStore.deleteWarmup(id, wid)],
    ["GET",    /^\/api\/sessions\/warmup-stats$/,            (q) => sessionStore.warmupStats(q.get("month"), q.get("last") === "1", SessionStore.daysOf(q))],
    ["GET",    /^\/api\/warmups\/names$/,                       () => sessionStore.warmupNames()],
    ["POST",   /^\/api\/sessions\/(\d+)\/address$/,            (q, body, id) => sessionStore.setAddress(id, body)],
    ["GET",    /^\/api\/sessions\/needing-address$/,           () => sessionStore.needingAddress()],
    ["POST",   /^\/api\/sessions\/(\d+)\/finish$/,               (q, body, id) => sessionStore.finish(id)],
    ["DELETE", /^\/api\/sessions\/(\d+)\/exercises\/(\d+)$/,        (q, body, id, ex) => sessionStore.removeExercise(id, ex)],
    ["POST",   /^\/api\/sessions\/(\d+)\/exercises\/(\d+)\/replace$/, (q, body, id, ex) => sessionStore.replaceExercise(id, ex, body)],
    ["POST",   /^\/api\/sessions\/(\d+)\/exercises\/(\d+)\/move$/, (q, body, id, ex) => sessionStore.moveExercise(id, ex, body)],
    ["POST",   /^\/api\/sessions\/(\d+)\/exercises\/(\d+)\/link$/, (q, body, id, ex) => sessionStore.linkExercise(id, ex, body)],
    ["POST",   /^\/api\/sessions\/(\d+)\/exercises$/,           (q, body, id) => sessionStore.addExercise(id, body)],
    ["POST",   /^\/api\/sessions\/(\d+)\/sets$/,                 (q, body, id) => sessionStore.addSet(id, body)],
    ["POST",   /^\/api\/sessions\/(\d+)\/sets\/(\d+)\/warmup$/,   (q, body, id, setId) => sessionStore.setWarmup(id, setId, body)],
    ["DELETE", /^\/api\/sessions\/(\d+)\/sets\/(\d+)$/,          (q, body, id, setId) => sessionStore.deleteSet(id, setId)],
  ];

  static async handle(method, path, body) {
    await ready;
    const [pathname, query = ""] = path.split("?");
    for (const [routeMethod, pattern, handler] of LocalServer.ROUTES) {
      const match = routeMethod === method && pattern.exec(pathname);
      if (match) return handler(new URLSearchParams(query), body, ...match.slice(1).map(Number));
    }
    throw notFound("Unbekannte Adresse.");
  }
}
