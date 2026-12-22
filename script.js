// ===== Cloud settings: paste your own two values between the quotes =====
const SUPABASE_URL = "https://vvcbtryjkggbbaagftew.supabase.co";          // e.g. https://abcdxyz.supabase.co
const SUPABASE_KEY = "sb_publishable_kXu9daOHiclnKdjNFwv9EQ_1aeVRe_0";      // starts with sb_publishable_  (NEVER the secret key)
// =========================================================================

const cloudConfigured = SUPABASE_URL.indexOf("https://") === 0 && SUPABASE_KEY.indexOf("PASTE") !== 0 &&
                        typeof supabase !== "undefined";
const sb = cloudConfigured ? supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;
let isAdmin = false;
let kitsRole = null;          // 'college_admin', 'department_staff' or null (not signed in)
let kitsMode = null;          // which door was chosen on the cover page: 'coordinator', 'admin', 'student' or null (still on the cover)
const readOnly = () => cloudConfigured && !(isAdmin && kitsMode === "admin");   // only the Administrator door can change the working copy

const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ---------- v8 settings ----------
// Flip to true ONLY for the ~4-5 test cycles that need a clean slate, then back to false before real use.
const ALLOW_FULL_RESET = false;
// Name of a verified, administrator-only, atomic reset function in the database. None exists in the verified catalog
// (signed-in users have no DELETE on the three tables and there is no reset RPC), so the full reset reports BLOCKED.
const FULL_RESET_RPC = null;

var KITS_DIAG = [];                                             // errors that were deliberately tolerated (storage blocked, etc.), newest last, capped
function kitsIgnore(e) { if (KITS_DIAG.length < 50) KITS_DIAG.push(String((e && e.message) || e)); }

// ---------- Semester context: every working copy, save, cloud call, backup and export is per (year, semester) ----------
const SEM_KEY = "kitsSemester";
function readSavedSemester() {
  try { return Number(localStorage.getItem(SEM_KEY)) === 2 ? 2 : 1; } catch (e) { kitsIgnore(e); return 1; }
}
let kitsSem = readSavedSemester();       // the semester every screen works on
let dataSem = kitsSem;                   // the semester that `data` (the working copy) belongs to; saves ALWAYS use this one
let semEpoch = 0, semSwitching = false;  // semEpoch changes on every switch / sign-out so answers that were still on their way can be dropped
window.kitsSemester = function () { return kitsSem; };

// ---------- Saving ----------
// The working copy is kept in localStorage (quick) and mirrored into IndexedDB (roomy, survives a full localStorage).
// v8 keys: "timetableData.s1" / "timetableData.s2" (and "...At.s1" / "...At.s2"). The v7.1 keys without ".sN" are only READ,
// once, to move that old copy into Semester 1. They are never written and never read for Semester 2.
const STORE_KEY = "timetableData", STORE_AT = "timetableDataAt";
const storeKey = s => STORE_KEY + ".s" + s, storeAt = s => STORE_AT + ".s" + s;
function readLocalData(sem) {
  let raw = null;
  try { raw = localStorage.getItem(storeKey(sem)); } catch (e) { return null; }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch (e) { kitsIgnore(e); }
  try { localStorage.setItem(storeKey(sem) + ".corrupt", raw); localStorage.removeItem(storeKey(sem)); } catch (e) { kitsIgnore(e); }
  return null;
}
function readLocalLegacy() {
  let raw = null;
  try { raw = localStorage.getItem(STORE_KEY); } catch (e) { return null; }
  if (!raw) return null;
  try { const v = JSON.parse(raw); return (v && typeof v === "object" && !Array.isArray(v)) ? v : null; } catch (e) { return null; }
}
function readLocalStamp(sem) { try { return Number(localStorage.getItem(storeAt(sem || dataSem))) || 0; } catch (e) { return 0; } }
// A saved copy is only used for the semester it says it belongs to. A copy with no label is the v7.1 copy: Semester 1 only.
function kitsFitSemester(d, sem) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  if (d.semester === undefined || d.semester === null) return sem === 1 ? d : null;
  return Number(d.semester) === sem ? d : null;
}

const KStore = {
  p: null,
  open: function () {
    if (!this.p) this.p = new Promise(function (resolve, reject) {
      if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB is not available")); return; }
      const rq = indexedDB.open("kits-planner", 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore("kv"); };
      rq.onsuccess = function () { resolve(rq.result); };
      rq.onerror = function () { reject(rq.error || new Error("IndexedDB failed")); };
    });
    return this.p;
  },
  get: function (key) {
    return this.open().then(function (db) {
      return new Promise(function (resolve, reject) {
        const rq = db.transaction("kv", "readonly").objectStore("kv").get(key);
        rq.onsuccess = function () { resolve(rq.result); };
        rq.onerror = function () { reject(rq.error); };
      });
    });
  },
  del: function (key) {
    return this.open().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").delete(key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = tx.onabort = function () { reject(tx.error || new Error("IndexedDB delete failed")); };
      });
    });
  },
  set: function (key, value) {
    return this.open().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(value, key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = tx.onabort = function () { reject(tx.error || new Error("IndexedDB write failed")); };
      });
    });
  }
};

let data = kitsFitSemester(readLocalData(kitsSem) || (kitsSem === 1 ? readLocalLegacy() : null), kitsSem) || {};
let saveTimer = null, pendingSave = null;

function save() {
  if (readOnly()) {
    if (cloudConfigured && kitsMode === "admin") say("Your administrator access is no longer active, so this change was NOT saved. Download a backup, then sign in again.", false);
    return;
  }
  const sem = dataSem, stamp = Date.now();
  data.semester = sem;                                 // the copy always says which semester it belongs to
  // The queued IndexedDB write gets its OWN copy, so edits or a replaced working copy during the 700 ms delay can never leak into (or out of) it.
  let json, snap;
  try { json = JSON.stringify(data); snap = JSON.parse(json); }
  catch (e) { say("The working copy could not be saved (" + ((e && e.message) || e) + "). Download a backup now so nothing is lost.", false); return; }
  let localOk = true;
  try {
    localStorage.setItem(storeKey(sem), json);
    localStorage.setItem(storeAt(sem), String(stamp));
  } catch (e) {
    localOk = false;                                   // quota full or storage blocked
    try { localStorage.removeItem(storeKey(sem)); } catch (x) { kitsIgnore(x); }
  }
  clearTimeout(saveTimer);
  pendingSave = { sem: sem, snap: snap, stamp: stamp, localOk: localOk };
  saveTimer = setTimeout(flushSave, localOk ? 700 : 0);
}
// Writes the pending copy to IndexedDB under ITS semester's key (never the current screen's), then resolves.
function flushSave() {
  clearTimeout(saveTimer); saveTimer = null;
  const p = pendingSave; pendingSave = null;
  if (!p) return Promise.resolve();
  return KStore.set(storeKey(p.sem), { data: p.snap, at: p.stamp, semester: p.sem }).catch(function () {
    if (!p.localOk) say("This browser could not store the Semester " + p.sem + " timetable (storage is full or blocked). Download a backup now so nothing is lost.", false);
  });
}
window.addEventListener("pagehide", function () { if (pendingSave && !readOnly()) flushSave(); });

// The newest saved working copy of ONE semester from either place (or null)
async function kitsLoadSaved(sem) {
  sem = sem || kitsSem;
  let best = readLocalData(sem);
  const at = readLocalStamp(sem);
  try {
    const rec = await KStore.get(storeKey(sem));
    if (rec && rec.data && typeof rec.data === "object" && (!best || rec.at > at)) best = rec.data;
  } catch (e) { kitsIgnore(e); }                       // IndexedDB unavailable: the localStorage copy is all there is
  if (!best && sem === 1) best = await kitsLegacyToSem1();
  const fit = kitsFitSemester(best, sem);
  if (best && !fit) say("A saved copy labelled for another semester was found under Semester " + sem + " and was NOT used.", false);
  return fit;
}
// One-time, explicit move of the v7.1 working copy into Semester 1. The old keys are left untouched.
async function kitsLegacyToSem1() {
  let best = readLocalLegacy(), at = 0;
  try { at = Number(localStorage.getItem(STORE_AT)) || 0; } catch (e) { kitsIgnore(e); }
  try {
    const rec = await KStore.get(STORE_KEY);
    if (rec && rec.data && typeof rec.data === "object" && (!best || rec.at > at)) best = rec.data;
  } catch (e) { kitsIgnore(e); }
  if (!best || (best.semester !== undefined && best.semester !== null && Number(best.semester) !== 1)) return null;
  best.semester = 1;
  const stamp = Date.now();
  try { localStorage.setItem(storeKey(1), JSON.stringify(best)); localStorage.setItem(storeAt(1), String(stamp)); } catch (e) { kitsIgnore(e); }
  try { await KStore.set(storeKey(1), { data: best, at: stamp, semester: 1 }); } catch (e) { kitsIgnore(e); }
  return best;
}


function fixData() {
  ["teachers", "subjects", "rooms", "sections", "classes", "requirements"].forEach(function (k) {
    if (!Array.isArray(data[k])) data[k] = [];
  });
  if (!data.settings) data.settings = { periods: 6, lunch: data.lunchAfter === undefined ? 3 : data.lunchAfter };
  delete data.lunchAfter;
  if (!Array.isArray(data.prefs)) data.prefs = [];
  if (!data.facultyMeta || typeof data.facultyMeta !== "object") data.facultyMeta = {};
  if (!data.locks || typeof data.locks !== "object" || Array.isArray(data.locks)) data.locks = {};         // years whose classes are frozen
  if (!data.sectionMeta || typeof data.sectionMeta !== "object") data.sectionMeta = {};                   // section -> { dept, year, semester }
  data.semester = dataSem;                                                                                 // a working copy always says which semester it is
  delete data.refFixed;                                                                                    // the reference overlay is never part of the data
}

// Used by the Submissions screen to put the merged department data (for ONE semester) into the planner
function kitsLoadData(d, sm) {
  if (sm !== 1 && sm !== 2) { say("The semester of the built timetable was not given, so nothing was loaded.", false); return false; }
  if (sm !== kitsSem || semSwitching) { say("The built timetable is for Semester " + sm + " but Semester " + kitsSem + " is selected. Nothing was loaded.", false); return false; }
  const lk = window.kitsCheckLocks({ semester: sm, year: null, action: "build" });
  if (lk) { showLockModal(lk); return false; }                // defence in depth: portal.js checks first
  data = d; dataSem = sm; fixData(); save();
  if (typeof gen !== "undefined") { gen.scope = 0; gen.skipReminder = true; gen.targets = []; }     // portal.js shows its own "only n of m accepted" question before building
  return true;
}

// A class can have several teachers (for example a lab with two faculty)
function teachersOf(r) { return (r.teachers && r.teachers.length) ? r.teachers : (r.teacher ? [r.teacher] : []); }
function matchesItem(c, field, item) { return field === "teacher" ? teachersOf(c).indexOf(item) >= 0 : c[field] === item; }
fixData();

const periods = () => data.settings.periods;
const lunch = () => data.settings.lunch;

const fieldOf = { teachers: "teacher", subjects: "subject", rooms: "room", sections: "section" };
const message = document.getElementById("message");


// Names come from department uploads, so they are always escaped before being written into the page
function escHtml(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

function say(text, ok) {
  message.textContent = text;
  message.style.color = ok ? "#15803d" : "#dc2626";
  if (!text) { const bar = document.getElementById("gen-status"); if (bar) { bar.textContent = ""; bar.style.padding = "0"; } }
}

// The ONLY colours that may reach a style="" attribute: hsl(<0-359>, 70%, 90%) from colorFor(), or the fixed grey for clashing cells.
// colorFor() works on a plain integer hash, so no part of a subject name can ever appear in its output (the text is hashed, never copied).
const CELL_GREY = "#f1f5f9";
function colorFor(subject) {
  const text = String(subject == null ? "" : subject);
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 360;
  return "hsl(" + (h | 0) + ", 70%, 90%)";
}
const SAFE_CELL_COLOR = /^(?:hsl\((?:[0-9]|[1-9][0-9]|[12][0-9][0-9]|3[0-5][0-9]), 70%, 90%\)|#f1f5f9)$/;
function safeCellColor(v) { return SAFE_CELL_COLOR.test(v) ? v : CELL_GREY; }      // last line of defence at the two style="" sinks

// ---------- Navigation ----------
// Big screens: the menu slides away and back (remembered). Phones: it opens over the page.
function toggleSidebar() {
  if (window.innerWidth > 860) {
    const collapsed = document.body.classList.toggle("sidebar-collapsed");
    try { localStorage.setItem("kitsSidebar", collapsed ? "collapsed" : "open"); } catch (e) { kitsIgnore(e); }
    return;
  }
  document.getElementById("sidebar")?.classList.toggle("open");
  document.getElementById("side-shade")?.classList.toggle("show");
}
try { if (localStorage.getItem("kitsSidebar") === "collapsed") document.body.classList.add("sidebar-collapsed"); } catch (e) { kitsIgnore(e); }
function closeSidebar() { const s = document.getElementById("sidebar"); if (s) s.classList.remove("open"); const h = document.getElementById("side-shade"); if (h) h.classList.remove("show"); }

function showPage(name) {
  if (readOnly() && (name === "generate" || name === "adminsubs")) name = "view";
  if (adminActive() && name === "submissions") name = "adminsubs";
  document.querySelectorAll(".page").forEach(p => p.classList.add("hidden"));
  document.getElementById("page-" + name)?.classList.remove("hidden");
  document.querySelectorAll(".side-nav button").forEach(b => b.classList.remove("active"));
  const navBtn = document.getElementById("nav-" + name);
  if (navBtn) navBtn.classList.add("active");
  closeSidebar();
  say("", false);
  refresh();
  if (typeof portalOnShow === "function") portalOnShow(name);
  if (name === "generate") refreshGenTotals(true);
  window.scrollTo(0, 0);
}

// ---------- Drop-downs for the manual "Add a class" form ----------
function fillDropdowns() {
  Object.keys(fieldOf).forEach(function (type) {
    const select = document.getElementById("sel-" + type);
    if (!select) return;
    const old = select.value;
    if (data[type].length === 0) { select.innerHTML = `<option value="">No ${type} yet</option>`; return; }
    select.innerHTML = data[type].map(n => `<option>${escHtml(n)}</option>`).join("");
    if (data[type].includes(old)) select.value = old;
  });
  const pSel = document.getElementById("period");
  const oldP = pSel.value;
  let opts = "";
  for (let i = 0; i < periods(); i++) opts += `<option value="${i}">Period ${i + 1}</option>`;
  pSel.innerHTML = opts;
  if (oldP !== "" && Number(oldP) < periods()) pSel.value = oldP;
}

// ---------- Pre-generation checks ----------
function getChecks() {
  const slots = days.length * periods();
  const P = periods(), L = lunch();
  const load = { Section: {}, Faculty: {}, Room: {} };
  const labBlocks = {};
  const over = [];
  data.requirements.forEach(function (r) {
    load.Section[r.section] = (load.Section[r.section] || 0) + r.count;
    teachersOf(r).forEach(function (t) { load.Faculty[t] = (load.Faculty[t] || 0) + r.count; });
    if (r.room) load.Room[r.room] = (load.Room[r.room] || 0) + r.count;
    if (r.type === "Lab") {
      const len = r.len || 2;
      const fit = L > 0 ? Math.max(L, P - L) : P;
      if (len > fit) over.push(r.subject + " (" + r.section + ") needs " + len + " continuous periods but a session only has " + fit);
      if (r.count % len !== 0) over.push(r.subject + " (" + r.section + ") hours must be a multiple of " + len);
      labBlocks[r.section] = (labBlocks[r.section] || 0) + r.count / len;
    }
  });
  Object.keys(load).forEach(k => Object.keys(load[k]).forEach(n => {
    if (load[k][n] > slots) over.push(k + " " + n + " has " + load[k][n] + " periods");
  }));
  Object.keys(labBlocks).forEach(function (sec) {
    if (labBlocks[sec] > days.length) over.push("Section " + sec + " has " + labBlocks[sec] + " lab blocks (only one lab per day)");
  });

  const accepted = acceptedCheck();
  return [
    { ok: data.sections.length > 0 && data.subjects.length > 0 && data.teachers.length > 0,
      title: "College data",
      detail: data.sections.length ? data.sections.length + " sections · " + data.subjects.length + " subjects · " + data.teachers.length + " faculty"
        : "No data loaded yet. Accept the department submissions, then use Build on the Submitted Data page." },
    { ok: data.requirements.length > 0,
      title: "Teaching assignments",
      detail: data.requirements.length + " section–subject assignments" },
    { ok: data.rooms.length > 0,
      title: "Classrooms & labs",
      detail: data.rooms.length + " rooms" },
    { ok: over.length === 0,
      title: "Capacity",
      detail: over.length ? over.join("; ") + " (a week has " + slots + " slots)" : "Every section, faculty and room fits within " + slots + " slots a week" }
  ].concat(accepted ? [accepted] : [], extraChecks());
}
// "Accepted submissions": administrator only, from gen.totals of the SELECTED semester. soft = it never blocks Generate, because a partial
// acceptance is handled by the "only n of m accepted" reminder in generate(). It shows a tick only when every required submission is accepted.
function acceptedCheck() {
  if (!cloudConfigured || typeof adminActive !== "function" || !adminActive()) return null;
  const t = gen.totals && gen.totalsSem === kitsSem ? gen.totals : null;
  if (!t) return { ok: false, soft: true, title: "Accepted submissions", detail: gen.totalsError ? "Could not be read (" + gen.totalsError + ")" : "Checking Semester " + kitsSem + "…" };
  const acc = Number(t.accepted_count) || 0, req = Number(t.required_count) || 0, pen = Number(t.pending_count) || 0;
  return { ok: req > 0 && acc === req, soft: true, title: "Accepted submissions",
    detail: "Semester " + kitsSem + ": " + acc + " of " + req + " required submissions accepted" + (pen ? ", " + pen + " waiting for review" : "") };
}

function renderChecks() {
  const checks = getChecks();
  const issues = checks.filter(c => !c.ok && !c.soft).length;       // soft checks inform but never count as a blocking issue
  document.getElementById("issue-count").textContent = issues === 0 ? "ALL CLEAR" : issues + " ISSUE" + (issues > 1 ? "S" : "");
  document.getElementById("checks").innerHTML = checks.map(c =>
    `<div class="check ${c.ok ? "ok" : (c.soft ? "soft" : "")}"><div class="mark">${c.ok ? "✓" : (c.soft ? "!" : "")}</div>
     <div><b>${escHtml(c.title)}</b><small>${escHtml(c.detail)}</small></div></div>`).join("");
}

// ---------- Faculty rules (also used by manual edits) ----------
// `list` is the set of classes to test against (defaults to the whole timetable).
function prefBroken(pf, t, day, p, len, list) {
  const P = periods(), L = lunch();
  if (pf.rule === "Unavailable" || pf.rule === "Preferred Free") {
    if (pf.day && pf.day !== day) return false;
    if (!pf.period) return true;
    return pf.period - 1 >= p && pf.period - 1 < p + len;
  }
  const mine = (list || data.classes).filter(c => c.day === day && teachersOf(c).indexOf(t) >= 0).map(c => c.period);
  if (pf.rule === "Max Per Day") return mine.length + len > pf.limit;
  if (pf.rule === "Max In A Row") {
    const taken = {};
    mine.forEach(x => { taken[x] = 1; });
    for (let k = 0; k < len; k++) taken[p + k] = 1;
    let run = 0, best = 0;
    for (let i = 0; i < P; i++) {
      if (L > 0 && i === L) run = 0;
      if (taken[i]) { run++; best = Math.max(best, run); } else run = 0;
    }
    return best > pf.limit;
  }
  return false;
}

function prefCheck(r, day, p, len, list) {
  let hard = false, soft = 0;
  const who = [];
  teachersOf(r).forEach(function (t) {
    (data.prefs || []).forEach(function (pf) {
      if (pf.teacher !== t || !prefBroken(pf, t, day, p, len, list)) return;
      if (pf.rule === "Preferred Free" || pf.priority === "Preferred") soft++; else { hard = true; who.push(t); }
    });
  });
  return { hard: hard, soft: soft, who: who };
}

// ---------- Years and locks ----------
function yearOfSection(sec) { const m = (data.sectionMeta || {})[sec]; return m && m.year ? m.year : 0; }
function reqYear(r) { return r.year || yearOfSection(r.section) || 0; }
function classYear(c) { return c.year || yearOfSection(c.section) || 0; }
function yearsPresent() {
  const seen = {};
  data.requirements.forEach(r => { const y = reqYear(r); if (y > 0) seen[y] = 1; });
  return Object.keys(seen).map(Number).sort((a, b) => a - b);
}
function isLockedYear(y) { return !!(y && lockActiveRec(lockRecordIn(data.locks, y))); }
function isLockedClass(c) { return isLockedYear(classYear(c)); }

// ---------- Cumulative faculty hours and group notes (shown with the pre-generation checks) ----------
function facultyTotals() {
  const tot = {};
  data.requirements.forEach(r => teachersOf(r).forEach(t => { tot[t] = (tot[t] || 0) + r.count; }));
  return tot;
}
function groupNotes() {
  const g = {};
  data.requirements.forEach(r => { if (r.groupKey) (g[r.groupKey] = g[r.groupKey] || []).push(r); });
  const out = [];
  Object.keys(g).forEach(function (k) {
    const list = g[k], counts = list.map(r => r.count), seen = {};
    let shared = false;
    list.forEach(r => teachersOf(r).forEach(t => { if (seen[t]) shared = true; seen[t] = 1; }));
    if (Math.min.apply(null, counts) !== Math.max.apply(null, counts)) out.push('Group "' + list[0].group + '" has members with different periods per week');
    if (shared) out.push('Group "' + list[0].group + '" has two members with the same faculty, so it cannot be held at one time');
  });
  return out;
}
function extraChecks() {
  const meta = data.facultyMeta || {}, tot = facultyTotals();
  const over = [], under = [], conflicts = [], hard = [];
  Object.keys(tot).forEach(function (t) {
    const m = meta[t] || {};
    if (m.max != null && tot[t] > m.max) over.push(t + " teaches " + tot[t] + " periods but the maximum is " + m.max);
    if (m.min != null && tot[t] < m.min) under.push(t + " " + tot[t] + "/" + m.min);
  });
  Object.keys(meta).forEach(function (t) {
    const c = meta[t] && meta[t].conflict;
    if (c) { conflicts.push(t + ": " + c.note); if (c.infeasible) hard.push(t); }
  });
  const out = [{ ok: over.length === 0, title: "Faculty hours (all years together)",
    detail: over.length ? over.join("; ") : "No faculty member is over the maximum" + (under.length ? ". Below the minimum (a warning, not a blocker): " + under.slice(0, 8).join("; ") : "") }];
  if (conflicts.length) out.push({ ok: hard.length === 0, title: "Faculty limits that differ between departments", detail: conflicts.join(" | ") });
  const gn = groupNotes();
  if (gn.length) out.push({ ok: true, title: "Same-time groups", detail: gn.join(" | ") });
  const badDay = (data.prefs || []).filter(p => p.day && days.indexOf(p.day) < 0);
  if (badDay.length) out.push({ ok: true, title: "Faculty rules on non-working days", detail: badDay.length + " rule(s) name a day that is not a working day (" + badDay.slice(0, 3).map(p => p.teacher + ": " + p.day).join(", ") + ") and will be ignored." });
  return out;
}

// Would locking year y leave later years short of free periods or lab blocks for shared faculty?
function lockWarnings(y) {
  const P = periods(), L = lunch(), out = [];
  const later = data.requirements.filter(r => reqYear(r) > y && !isLockedYear(reqYear(r)));
  if (!later.length) return out;
  const need = {}, labNeed = {}, busy = {};
  later.forEach(r => teachersOf(r).forEach(function (t) {
    need[t] = (need[t] || 0) + r.count;
    if (r.type === "Lab") { const len = r.len || 2; labNeed[t] = labNeed[t] || {}; labNeed[t][len] = (labNeed[t][len] || 0) + r.count / len; }
  }));
  data.classes.forEach(function (c) {
    if (classYear(c) > y) return;
    teachersOf(c).forEach(t => { (busy[t] = busy[t] || {})[c.day + "|" + c.period] = 1; });
  });
  (data.prefs || []).forEach(function (pf) {
    if (pf.rule !== "Unavailable" || pf.priority === "Preferred" || !need[pf.teacher]) return;
    days.forEach(function (d) {
      if (pf.day && pf.day !== d) return;
      for (let p = 0; p < P; p++) if (!pf.period || pf.period - 1 === p) (busy[pf.teacher] = busy[pf.teacher] || {})[d + "|" + p] = 1;
    });
  });
  Object.keys(need).forEach(function (t) {
    const b = busy[t] || {};
    let free = 0;
    days.forEach(d => { for (let p = 0; p < P; p++) if (!b[d + "|" + p]) free++; });
    if (need[t] > free) out.push(t + " must teach " + need[t] + " periods in later years but only " + free + " periods are free.");
    Object.keys(labNeed[t] || {}).forEach(function (lenKey) {
      const len = Number(lenKey);
      let blocks = 0;
      days.forEach(function (d) {
        let p = 0;
        while (p + len <= P) {
          let ok = !(L > 0 && p < L && p + len > L);
          for (let k = 0; ok && k < len; k++) if (b[d + "|" + (p + k)]) ok = false;
          if (ok) { blocks++; p += len; } else p++;
        }
      });
      if (labNeed[t][lenKey] > blocks) out.push(t + " needs " + labNeed[t][lenKey] + " free " + len + "-period lab blocks in later years but only " + blocks + " remain.");
    });
  });
  return out;
}

// After a year is generated: who is over the maximum / under the minimum so far?
function hoursIssues(allYearsDone) {
  const meta = data.facultyMeta || {}, tot = {}, out = [], teaching = facultyTotals();
  data.classes.forEach(c => teachersOf(c).forEach(t => { tot[t] = (tot[t] || 0) + 1; }));
  Object.keys(meta).forEach(function (t) {
    const m = meta[t] || {}, n = tot[t] || 0;
    if (m.max != null && n > m.max) out.push(t + " has " + n + " periods, above the maximum " + m.max + ".");
    if (allYearsDone && m.min != null && n < m.min && teaching[t]) out.push(t + " has " + n + " periods, below the minimum " + m.min + ".");
  });
  return out;
}

// ---------- The generator ----------
// The search runs in a Web Worker (solver-worker.js) so a big college does not freeze the page.
// Years can be generated one after the other: a locked year's classes stay put and only occupy slots.
// =====================================================================
// v8: blocking app dialog, effective-date locks, reference overlay, semester switching, full reset
// =====================================================================

// ---------- Blocking dialog (#app-modal). Replaces window.confirm for locks and destructive actions. ----------
// cfg: { title, html (already escaped), input?: { label, placeholder }, validate?(text) -> "" | message, escValue?, buttons: [{ label, value, kind, requireText?, submit? }] }
// Resolves { value, text }. Only its buttons (or Esc when cfg.escValue is set) close it; the backdrop does nothing.
const APPM = { q: Promise.resolve() };
function appModal(cfg) {
  const run = function () {
    return new Promise(function (resolve) {
      const root = document.getElementById("app-modal");
      if (!root) { resolve({ value: cfg.escValue === undefined ? false : cfg.escValue, text: "" }); return; }   // no dialog on the page: fail closed
      const title = document.getElementById("app-modal-title"), body = document.getElementById("app-modal-body");
      const input = document.getElementById("app-modal-input"), actions = document.getElementById("app-modal-actions");
      const opener = document.activeElement;
      title.textContent = cfg.title || "Please confirm";
      body.innerHTML = cfg.html || "";
      let errP = null;
      if (cfg.validate) { errP = document.createElement("p"); errP.id = "app-modal-err"; errP.className = "hint"; errP.setAttribute("role", "alert"); body.appendChild(errP); }
      input.value = ""; input.classList.remove("invalid"); input.classList.toggle("hidden", !cfg.input);
      if (cfg.input) { input.placeholder = cfg.input.placeholder || ""; input.setAttribute("aria-label", cfg.input.label || "Confirmation text"); }
      actions.innerHTML = "";
      const btns = (cfg.buttons || []).map(function (b) {
        const el = document.createElement("button");
        el.type = "button"; el.textContent = b.label;
        el.className = b.kind === "danger" ? "danger" : (b.kind === "gray" ? "btn-gray" : "btn-blue");
        el.addEventListener("click", function () { finish(b); });
        actions.appendChild(el);
        return { el: el, b: b };
      });
      const sync = function () { btns.forEach(function (x) { if (x.b.requireText !== undefined) x.el.disabled = input.value !== x.b.requireText; }); };
      const finish = function (b) {
        if (b.submit && cfg.validate) {
          const msg = cfg.validate(input.value);
          if (msg) { errP.textContent = msg; input.classList.add("invalid"); input.focus(); return; }
        }
        close({ value: b.value, text: input.value });
      };
      const onKey = function (e) {
        if (e.key === "Escape") {
          if (cfg.escValue !== undefined) { e.preventDefault(); e.stopPropagation(); close({ value: cfg.escValue, text: input.value }); }
          else { e.preventDefault(); e.stopPropagation(); }
        } else if (e.key === "Enter" && e.target === input) {
          const go = btns.filter(x => !x.el.disabled && (x.b.submit || x.b.requireText !== undefined))[0];
          if (go) { e.preventDefault(); go.el.click(); }
        } else if (e.key === "Tab") {
          const f = [...root.querySelectorAll("button, input")].filter(x => !x.disabled && !x.classList.contains("hidden"));
          if (!f.length) return;
          const first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
          else if (!root.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
        }
      };
      const close = function (result) {
        document.removeEventListener("keydown", onKey, true);
        input.removeEventListener("input", sync);
        root.classList.add("hidden"); document.body.classList.remove("modal-open");
        actions.innerHTML = ""; body.innerHTML = ""; input.value = ""; input.classList.add("hidden");
        if (opener && opener.focus && opener.isConnected) opener.focus();
        resolve(result);
      };
      document.addEventListener("keydown", onKey, true);
      input.addEventListener("input", sync);
      sync();
      root.classList.remove("hidden"); document.body.classList.add("modal-open");
      (cfg.input ? input : (btns[0] && btns[0].el) || root).focus();
    });
  };
  const p = APPM.q.then(run, run);
  APPM.q = p.then(function () {}, function () {});
  return p;
}
function appConfirmText(text, opts) {
  opts = opts || {};
  const danger = opts.danger !== undefined ? opts.danger : /remov|roll back|replaces|delete|discard/i.test(text);
  const html = escHtml(text).split("\n\n").map(p => "<p>" + p.replace(/\n/g, "<br>") + "</p>").join("");
  return appModal({ title: opts.title || "Please confirm", html: html, escValue: false, buttons: [
    { label: opts.cancelLabel || "Cancel", value: false, kind: "gray" },
    { label: opts.okLabel || "OK", value: true, kind: danger ? "danger" : "primary" }] }).then(r => r.value === true);
}

// ---------- Local calendar dates (never shifted by UTC) ----------
function localToday() { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate()); }
function isoDate(d) { const p = n => (n < 10 ? "0" : "") + n; return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()); }
// Accepts "YYYY-MM-DD" (a real calendar day) or an Excel serial NUMBER (1900 date system). Anything else -> null (never guessed).
function parseLocalDate(v) {
  if (typeof v === "number") {
    if (!isFinite(v)) return null;
    const n = Math.floor(v);
    if (n >= 61 && n <= 2958465) return new Date(1899, 11, 30 + n);      // Excel counts a non-existent 29 Feb 1900, so serials from 61 on use 30 Dec 1899
    if (n >= 1 && n <= 59) return new Date(1899, 11, 31 + n);
    return null;                                                          // 0 and 60 are not real days
  }
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1900) return null;
  const dt = new Date(y, mo - 1, d);
  return (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) ? dt : null;
}

// ---------- Effective-date locks ----------
// data.locks[year] is `true` (v7.1: locked until unlocked) or { effective_from | wef | "w.e.f.", effective_to, reason }.
// FAIL-SAFE: a lock is released only when effective_to is a valid date that is strictly before today. A missing, empty or
// unreadable effective_to keeps it locked. effective_from is informational (a lock is never treated as "not yet started").
function lockRecordIn(locks, y) {
  const raw = locks && locks[y];
  if (!raw) return null;
  const o = isPlainObject(raw) ? raw : {};
  const pick = function () { for (let i = 0; i < arguments.length; i++) { const v = o[arguments[i]]; if (v !== undefined && v !== null && v !== "") return v; } return undefined; };
  const fromRaw = pick("effective_from", "w.e.f.", "wef", "w_e_f"), toRaw = pick("effective_to");
  return { year: Number(y), fromRaw: fromRaw, from: fromRaw === undefined ? null : parseLocalDate(fromRaw),
           toRaw: toRaw, to: toRaw === undefined ? null : parseLocalDate(toRaw), reason: typeof o.reason === "string" ? o.reason : "" };
}
function lockActiveRec(rec) {
  if (!rec) return false;
  return !(rec.toRaw !== undefined && rec.to && rec.to.getTime() < localToday().getTime());
}
function lockEndText(rec) {
  if (!rec || rec.toRaw === undefined) return "until unlocked";
  return rec.to ? isoDate(rec.to) : 'unreadable date "' + String(rec.toRaw) + '" (kept locked)';
}
function lockExpiredText(y) {
  const rec = lockRecordIn(data.locks, y);
  return (rec && !lockActiveRec(rec)) ? " (lock ended " + lockEndText(rec) + ")" : "";
}
function buildLockInfo(sem, years, locks, sectionNames) {
  const recs = years.map(y => lockRecordIn(locks, y)).filter(lockActiveRec);
  if (!recs.length) return null;
  const hit = recs.map(r => r.year);
  const ends = recs.map(r => (recs.length > 1 ? "Year " + r.year + ": " : "") + lockEndText(r));
  const reasons = recs.map(r => r.reason).filter(Boolean);
  return { semester: sem, year: hit.length === 1 ? hit[0] : null, years: hit, effective_to: ends.join("; "),
           sections: sectionNames(hit), reason: reasons.length ? Array.from(new Set(reasons)).join("; ") : "Locked to protect the timetable of " + (hit.length === 1 ? "Year " + hit[0] : "Years " + hit.join(", ")) + "." };
}
function lockInfoFor(years, action) {
  return buildLockInfo(dataSem, years, data.locks, hit => (data.sections || []).filter(s => hit.indexOf(yearOfSection(typeof s === "string" ? s : (s && s.name))) >= 0).map(s => typeof s === "string" ? s : s.name));
}
function loadingLockInfo(sem, year) {
  return { loading: true, semester: sem, year: year || null, years: year ? [year] : [], effective_to: "", sections: [], reason: "The lock status of Semester " + sem + " could not be checked yet (still loading or not reachable). Nothing was changed; try again in a moment." };
}
// Called by portal.js before an upload or a build. Returns null (free) or what the dialog shows.
// Administrator: the working copy's locks. Coordinator: the PUBLISHED copy's locks (fail-safe: unknown = blocked).
window.kitsCheckLocks = function (scope) {
  scope = scope || {};
  const sem = Number(scope.semester) || kitsSem, year = scope.year ? Number(scope.year) : 0;
  if (semSwitching || sem !== kitsSem) return loadingLockInfo(sem, year);
  if (kitsMode === "coordinator") {
    if (!cloudLocks || cloudLocks.sem !== sem || !cloudLocks.ok) { refreshPublishedLocks(); return loadingLockInfo(sem, year); }
    const ys = year ? [year] : Object.keys(cloudLocks.locks).map(Number);
    return buildLockInfo(sem, ys, cloudLocks.locks, hit => hit.reduce((a, y) => a.concat(cloudLocks.sections[y] || []), []));
  }
  if (sem !== dataSem) return loadingLockInfo(sem, year);
  const ys = year ? [year] : Object.keys(data.locks || {}).map(Number);
  return lockInfoFor(ys, scope.action);
};
function showLockModal(info) {
  const years = info.years && info.years.length ? info.years : (info.year ? [info.year] : []);
  const secs = info.sections || [];
  const shown = secs.slice(0, 12).map(escHtml).join(", ") + (secs.length > 12 ? " … +" + (secs.length - 12) + " more" : "");
  const html = "<p>This part of the timetable is locked, so nothing was changed.</p>" +
    '<dl class="lock-facts"><dt>Year</dt><dd>' + (years.length ? escHtml(years.join(", ")) : "all") + "</dd>" +
    "<dt>Semester</dt><dd>" + escHtml(info.semester) + "</dd>" +
    "<dt>Effective to</dt><dd>" + escHtml(info.effective_to || "not known") + "</dd>" +
    "<dt>Affected sections</dt><dd>" + (shown || "none listed") + "</dd>" +
    "<dt>Reason</dt><dd>" + escHtml(info.reason || "") + "</dd></dl>";
  return appModal({ title: "Locked: Semester " + info.semester + (years.length ? ", Year " + years.join(", ") : ""), html: html, escValue: true, buttons: [{ label: "OK", value: true, kind: "primary" }] });
}
window.kitsShowLockModal = showLockModal;

// Published locks (for coordinators, who do not hold a working copy)
let cloudLocks = null;
async function refreshPublishedLocks() {
  if (!cloudConfigured) return;
  const sem = kitsSem;
  try {
    const row = await fetchCloud(sem);
    if (sem !== kitsSem) return;
    const d = row && isPlainObject(row.data) ? row.data : {};
    const meta = isPlainObject(d.sectionMeta) ? d.sectionMeta : {}, sections = {};
    (Array.isArray(d.sections) ? d.sections : []).forEach(function (s) {
      const n = typeof s === "string" ? s : (s && s.name), y = meta[n] && Number(meta[n].year);
      if (n && y) (sections[y] = sections[y] || []).push(n);
    });
    cloudLocks = { sem: sem, ok: true, locks: isPlainObject(d.locks) ? d.locks : {}, sections: sections };
  } catch (e) { if (sem === kitsSem) cloudLocks = { sem: sem, ok: false, error: kitsErr(e) }; }
}
function kitsErr(e) {
  const m = (e && e.message) || String(e);
  return /semester/i.test(m) && /column|does not exist|schema/i.test(m) ? m + " (the database has not been upgraded yet: run v8_migration.sql)" : m;
}

// ---------- Workbook parse bounds (FIX-09). Every .xlsx / .xls the page reads goes through kitsReadWorkbook(). ----------
// A hostile or accidental workbook can declare a huge sheet. `sheetRows` makes SheetJS stop after LIMITS.rows + 1 rows of each sheet while it parses,
// and the size of every sheet's declared range is checked BEFORE any sheet_to_json() call. Limits are well above a real department workbook.
const KITS_XLSX_LIMITS = { sheets: 20, rows: 5000, cols: 100, cells: 250000 };
function kitsCheckWorkbook(wb) {
  const L = KITS_XLSX_LIMITS, names = (wb && wb.SheetNames) || [];
  if (names.length > L.sheets) throw new Error("This workbook has " + names.length + " sheets; at most " + L.sheets + " are allowed. Remove unused sheets and try again. Nothing was loaded.");
  let cells = 0;
  names.forEach(function (n) {
    const ws = wb.Sheets && wb.Sheets[n], ref = ws && ws["!ref"];
    if (!ref) return;
    const r = XLSX.utils.decode_range(ref), rows = r.e.r - r.s.r + 1, cols = r.e.c - r.s.c + 1;
    if (rows > L.rows) throw new Error('Sheet "' + n + '" has more than ' + L.rows + " rows. Remove unused rows and try again. Nothing was loaded.");
    if (cols > L.cols) throw new Error('Sheet "' + n + '" has ' + cols + " columns; at most " + L.cols + " are allowed. Nothing was loaded.");
    cells += rows * cols;
    if (cells > L.cells) throw new Error("This workbook is too large (more than " + L.cells + " cells in total). Remove unused sheets, rows or columns and try again. Nothing was loaded.");
  });
  return wb;
}
function kitsReadWorkbook(buf) {
  return kitsCheckWorkbook(XLSX.read(buf, { type: "array", sheetRows: KITS_XLSX_LIMITS.rows + 1 }));
}

// ---------- Polling back-off (OPT-03): base, 2x, 4x ... capped. `fails` = consecutive failures so far. ----------
function kitsBackoffMs(fails, baseMs, maxMs) {
  const n = Math.max(0, Math.min(Number(fails) || 0, 16));
  return Math.min(maxMs, baseMs * Math.pow(2, n));
}

// ---------- Reference overlay: gen.refFixed (one-time clash-check data; never saved, never published, never in a backup) ----------
function clearRefFixed(announce) {
  gen.refFixed = null;
  const st = document.getElementById("reffixed-status"), cl = document.getElementById("reffixed-clear");
  if (st) { st.textContent = announce ? "Reference file removed." : ""; st.className = "hint"; }
  if (cl) cl.disabled = true;
}
function refSemester(v) {
  const m = /^(?:sem(?:ester)?[\s._-]*)?(1|2|i|ii)(?:\.0+)?$/.exec(String(v == null ? "" : v).trim().toLowerCase());
  return m ? ((m[1] === "1" || m[1] === "i") ? 1 : 2) : null;
}
function refBool(v) {
  if (v === true || v === 1) return true;
  if (v === false || v === 0 || v === "" || v === undefined || v === null) return false;
  const s = String(v).trim().toLowerCase();
  if (s === "true" || s === "yes" || s === "y" || s === "1") return true;
  if (s === "false" || s === "no" || s === "n" || s === "0") return false;
  return null;
}
// Returns { error } or { semester, count, rows } (rows are per-period, ready for collapseFixed). All or nothing.
function parseRefFixed(sem, list, P) {
  if (refSemester(sem) === null) return { error: "The file must say which semester it is for (1 or 2). It is never guessed." };
  if (!Array.isArray(list) || !list.length) return { error: "The file has no classes." };
  if (list.length > 20000) return { error: "The file has too many classes (more than 20000)." };
  const rows = [], bad = [], taken = {};
  list.forEach(function (c, i) {
    const at = "Class " + (i + 1) + ": ";
    if (!isPlainObject(c)) { bad.push(at + "not an object."); return; }
    const sec = typeof c.section === "string" ? c.section.trim() : "";
    if (!sec) { bad.push(at + "section is missing."); return; }
    if (days.indexOf(c.day) < 0) { bad.push(at + 'day must be exactly one of ' + days.join(", ") + " (found " + JSON.stringify(c.day) + ")."); return; }
    const period = c.period, len = c.len === undefined || c.len === "" ? 1 : c.len;
    if (!Number.isInteger(period) || period < 0 || period >= P) { bad.push(at + "period must be a whole number from 0 to " + (P - 1) + " (0 = first period)."); return; }
    if (!Number.isInteger(len) || len < 1 || period + len > P) { bad.push(at + "len must be a whole number of periods that fits the day (period " + period + " + len " + len + " must not pass " + P + ")."); return; }
    if (c.semester !== undefined && c.semester !== null && c.semester !== "" && refSemester(c.semester) !== refSemester(sem)) { bad.push(at + "semester " + JSON.stringify(c.semester) + " does not match the file's semester " + JSON.stringify(sem) + " (cross-semester entries are not allowed)."); return; }
    const teachers = Array.isArray(c.teachers) ? c.teachers : [];
    if (!teachers.length) { bad.push(at + "teachers must list at least one faculty name."); return; }
    if (teachers.some(t => typeof t !== "string" || !t.trim())) { bad.push(at + "teachers must be a list of non-blank names (empty or spaces-only names are not allowed)."); return; }
    const lab = refBool(c.lab);
    if (lab === null) { bad.push(at + "lab must be true or false."); return; }
    const room = c.room === undefined || c.room === null ? "" : (typeof c.room === "string" ? c.room.trim() : null);
    if (room === null) { bad.push(at + "room must be text."); return; }
    for (let k = 0; k < len; k++) {
      const slot = c.day + "|" + (period + k), keys = [["section", sec.toLowerCase()]];
      if (room) keys.push(["room", room.toLowerCase()]);
      teachers.forEach(t => keys.push(["teacher", normFaculty(t)]));
      const hit = keys.filter(kv => taken[slot + "|" + kv[0] + "|" + kv[1]] !== undefined)[0];
      if (hit) { bad.push(at + "clashes with class " + taken[slot + "|" + hit[0] + "|" + hit[1]] + " in the same file (same " + hit[0] + " " + JSON.stringify(hit[1]) + " on " + c.day + ", period " + (period + k) + ")."); return; }
      keys.forEach(kv => { taken[slot + "|" + kv[0] + "|" + kv[1]] = i + 1; });
      rows.push({ section: sec, room: room, teachers: teachers.map(t => t.trim()).filter(Boolean), day: c.day, period: period + k,
                  subject: typeof c.subject === "string" ? c.subject.trim() : "", lab: lab, activity: false, group: "" });
    }
  });
  if (bad.length) return { error: bad.slice(0, 5).join(" ") + (bad.length > 5 ? " (+" + (bad.length - 5) + " more problems)" : "") };
  return { semester: refSemester(sem), count: list.length, rows: rows };
}
async function loadRefFixed(file) {
  const st = document.getElementById("reffixed-status"), cl = document.getElementById("reffixed-clear");
  const say2 = function (t, ok) { if (st) { st.textContent = t; st.className = "hint " + (ok ? "ok" : "warn"); } };
  if (readOnly()) { say2("Only the administrator can load a reference file.", false); return; }
  if (gen.running) { say2("Wait until the generator has finished.", false); return; }
  if (file.size > 10 * 1024 * 1024) { say2("That file is too large (over 10 MB). Nothing was loaded.", false); return; }
  const sem = kitsSem, ep = semEpoch;
  try {
    let semester, list;
    if (/\.json$/i.test(file.name)) {
      const j = JSON.parse(await file.text());
      if (!isPlainObject(j)) { say2("The JSON file must be one object with \"semester\" and \"classes\". Nothing was loaded.", false); return; }
      semester = j.semester; list = j.classes;
    } else if (/\.xlsx?$/i.test(file.name)) {
      if (typeof XLSX === "undefined") { say2("The Excel library did not load. Use a JSON file or refresh the page.", false); return; }
      const wb = kitsReadWorkbook(await file.arrayBuffer());
      const nm = n => wb.SheetNames.filter(x => x.trim().toLowerCase() === n)[0];
      const info = nm("info"), cls = nm("classes") || wb.SheetNames[0];
      if (info) { const r = XLSX.utils.sheet_to_json(wb.Sheets[info], { header: 1, defval: "" }).filter(x => String(x[0]).trim().toLowerCase() === "semester")[0]; semester = r ? r[1] : undefined; }
      list = XLSX.utils.sheet_to_json(wb.Sheets[cls], { defval: "", raw: true }).map(function (r) {
        const o = {};
        Object.keys(r).forEach(function (k) { o[String(k).trim().toLowerCase()] = r[k]; });
        const tv = o.teachers;
        return { section: typeof o.section === "string" ? o.section : String(o.section == null ? "" : o.section), room: o.room, day: o.day,
                 period: typeof o.period === "number" ? o.period : (String(o.period).trim() !== "" && isFinite(Number(o.period)) ? Number(o.period) : o.period),
                 len: typeof o.len === "number" || o.len === "" ? o.len : (isFinite(Number(o.len)) ? Number(o.len) : o.len),
                 subject: o.subject, lab: o.lab,
                 teachers: Array.isArray(tv) ? tv : String(tv == null ? "" : tv).split(/[;|]/).map(s => s.trim()).filter(Boolean) };
      });
      if (semester === undefined) { say2('The Excel file needs a sheet named "Info" with "semester" in column A and 1 or 2 in column B. Nothing was loaded.', false); return; }
    } else { say2("Use a .json or .xlsx file. Nothing was loaded.", false); return; }
    if (sem !== kitsSem || ep !== semEpoch) { say2("The semester changed while the file was loading. Nothing was loaded.", false); return; }
    const r = parseRefFixed(semester, list, periods());
    if (r.error) { say2(r.error + " Nothing was loaded.", false); return; }
    if (r.semester !== sem) { say2("This reference file is for Semester " + r.semester + " but you are working on Semester " + sem + ". Switch the semester or load the matching file. Nothing was loaded.", false); return; }
    gen.refFixed = { semester: sem, name: file.name, classes: r.count, rows: r.rows };
    if (cl) cl.disabled = false;
    say2("Loaded " + file.name + ": " + r.count + " classes (" + r.rows.length + " periods) for Semester " + sem + ". Used only to check clashes; it is not saved, published or included in backups.", true);
  } catch (e) { say2("Could not read that file: " + kitsErr(e) + " Nothing was loaded.", false); }
}
// Snapshot of the overlay for one run. The source object is never changed.
// ---------- Faculty weekly-hours guardrail (submitted hours + reference hours) ----------
const MAX_FACULTY_HOURS = 28;                       // hard cap per faculty per week; one period is counted as one hour
// "Dr. A.  Kumar" and "a kumar" are the same person for the cap. Display keeps the first spelling seen.
function normFaculty(n) {
  return String(n || "").toLowerCase().replace(/\b(dr|mr|mrs|ms|prof|er)\b\.?/g, " ").replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
}
// Faculty identity. Seeded from data.facultyMeta and data.teachers; a facultyMeta entry may carry an "id" (staff number) and "alias" / "aliases"
// (other spellings). Entries with the same id, or an alias that matches, count as ONE person. With no id or alias the normalized name is the key.
function buildFacultyAliases(meta, teachers) {
  const map = {};
  const names = Object.keys(meta || {}).concat(teachers || []), keyFor = function (t) {
    const m = (meta || {})[t] || {};
    return m.id !== undefined && m.id !== null && String(m.id).trim() ? "id:" + String(m.id).trim().toLowerCase() : normFaculty(t);
  };
  names.forEach(function (t) { const k = keyFor(t), n = normFaculty(t); if (k && n && !map[n]) map[n] = k; });       // pass 1: every name maps to its own key
  Object.keys(meta || {}).forEach(function (t) {                                                                  // pass 2: explicit aliases win over a bare name
    const k = keyFor(t), m = meta[t] || {};
    if (!k) return;
    [].concat(m.aliases || [], m.alias || []).forEach(function (al) { const n = normFaculty(al); if (n) map[n] = k; });
  });
  return map;
}
// Same surname, given names that could be one person ("a kumar" / "anil kumar"). Returns true only for such compatible-but-different keys.
function maybeSamePerson(a, b) {
  const ta = a.split(" "), tb = b.split(" ");
  if (ta.length < 2 || tb.length < 2 || ta[ta.length - 1] !== tb[tb.length - 1]) return false;
  const ga = ta.slice(0, -1), gb = tb.slice(0, -1);
  return ga[0][0] === gb[0][0] && (ga[0].length === 1 || gb[0].length === 1);
}
// Three sources per faculty: submitted (requirements being solved), placed (already-placed classes of other years, local + published) and
// reference (reference file). One class-teacher-slot (section, day, period, faculty) is counted once, whichever source repeats it: the same class can
// be in this browser and in the published copy, exactly as the solver input keeps identical fixed rows once (collapseFixed).
// Returns { rows, over, ambiguous, dupRef }. Nothing is ever dropped from a faculty member's load; only exact repeats are counted once.
function workloadCheck(scoped, placedRows, refRows, aliasMap) {
  const acc = {}, seen = {}, map = aliasMap || {};
  let dupRef = 0;
  const keyOf = function (name) { const n = normFaculty(name); return n ? (map[n] || n) : ""; };
  const add = function (name, field, n) {
    const k = keyOf(name);
    if (!k) return;
    const a = acc[k] || (acc[k] = { name: String(name).trim(), key: k, submitted: 0, placed: 0, ref: 0 });
    a[field] += n;
  };
  (scoped || []).forEach(function (r) { teachersOf(r).forEach(function (t) { add(t, "submitted", Number(r.count) || 0); }); });
  const slotKey = function (r, t) { return r.section + "|" + r.day + "|" + r.period + "|" + keyOf(t); };
  (placedRows || []).forEach(function (r) {
    (r.teachers || []).forEach(function (t) {
      const sk = slotKey(r, t);
      if (seen[sk]) return;
      seen[sk] = 1; add(t, "placed", 1);
    });
  });
  (refRows || []).forEach(function (r) {
    let repeated = false;
    (r.teachers || []).forEach(function (t) {
      const sk = slotKey(r, t);
      if (seen[sk]) { repeated = true; return; }
      seen[sk] = 1; add(t, "ref", 1);
    });
    if (repeated) dupRef++;
  });
  const rows = Object.keys(acc).map(function (k) { const a = acc[k]; return { name: a.name, key: a.key, submitted: a.submitted, placed: a.placed, ref: a.ref, total: a.submitted + a.placed + a.ref }; });
  rows.sort(function (a, b) { return b.total - a.total || a.name.localeCompare(b.name); });
  const ambiguous = [];
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
    const x = rows[i], y = rows[j];
    if (x.key.indexOf("id:") === 0 || y.key.indexOf("id:") === 0) continue;       // an explicit id is never second-guessed
    if (maybeSamePerson(x.key, y.key) && x.total + y.total > MAX_FACULTY_HOURS && x.total <= MAX_FACULTY_HOURS && y.total <= MAX_FACULTY_HOURS) {
      ambiguous.push({ a: x, b: y, total: x.total + y.total });
    }
  }
  return { rows: rows, over: rows.filter(function (r) { return r.total > MAX_FACULTY_HOURS; }), ambiguous: ambiguous, dupRef: dupRef };
}
function workloadLines(w) {
  const lines = [];
  if (w.over.length) {
    lines.push("Warning: " + w.over.length + " faculty are over " + MAX_FACULTY_HOURS + " hours a week (submitted + placed + reference). Nothing was removed; review these:");
    w.over.slice(0, 20).forEach(function (r) { lines.push(r.name + ": " + r.total + " h (" + r.submitted + " submitted + " + r.placed + " placed + " + r.ref + " reference)"); });
    if (w.over.length > 20) lines.push("(+" + (w.over.length - 20) + " more faculty over the cap)");
  }
  w.ambiguous.slice(0, 10).forEach(function (p) {
    lines.push("Check: \"" + p.a.name + "\" (" + p.a.total + " h) and \"" + p.b.name + "\" (" + p.b.total + " h) may be the same person (" + p.total + " h together, over " + MAX_FACULTY_HOURS + "). They were NOT merged; add an id or alias in the faculty data if they are one person.");
  });
  if (w.ambiguous.length > 10) lines.push("(+" + (w.ambiguous.length - 10) + " more possible duplicate names)");
  if (w.dupRef && lines.length) lines.push(w.dupRef + " reference period(s) repeat classes that are already placed and were counted once.");
  return lines;
}

function refFixedRows(targetYears, scopedSections) {
  const rf = gen.refFixed;
  if (!rf) return { rows: [], lines: [], warn: false };
  if (rf.semester !== dataSem) return { rows: [], warn: true, lines: ["Warning: the reference file is for Semester " + rf.semester + ", not Semester " + dataSem + ", so it was NOT used."] };
  const P = periods(), rows = [];
  let tgt = 0, grid = 0;
  rf.rows.forEach(function (r) {
    if (r.period >= P) { grid++; return; }
    const y = yearOfSection(r.section);
    if (y > 0 && targetYears.indexOf(y) >= 0 && (!scopedSections || scopedSections.has(r.section))) { tgt++; return; }
    rows.push(Object.assign({}, r, { teachers: r.teachers.slice() }));
  });
  const lines = ["Reference file " + rf.name + " (not saved): held " + rows.length + " periods fixed for the clash check." +
    (tgt ? " Ignored " + tgt + " periods of the year(s) being generated." : "")];
  if (grid) lines.push("Warning: " + grid + " reference periods did not fit the current week grid and were skipped.");
  return { rows: rows, lines: lines, warn: grid > 0 };
}

// ---------- Semester switching ----------
function syncSemesterUi() {
  const sel = document.getElementById("ctx-semester"), hint = document.getElementById("ctx-hint");
  if (sel) { if (sel.value !== String(kitsSem)) sel.value = String(kitsSem); sel.disabled = semSwitching || (typeof gen !== "undefined" && gen.running); }
  const xs = document.getElementById("exp-semester");
  if (xs) { if (xs.value !== String(kitsSem)) xs.value = String(kitsSem); xs.disabled = semSwitching || (typeof gen !== "undefined" && gen.running); }
  if (hint) hint.textContent = semSwitching ? "Loading Semester " + kitsSem + "…" :
    (readOnly() ? "Showing the published Semester " + kitsSem + " timetable." : "Working on Semester " + kitsSem + ". Years, locks, backups, submissions and exports are separate for each semester.");
}
function semResetGen() {
  gen.targets = []; gen.scope = 0; gen.totals = null; gen.totalsAt = 0; gen.totalsError = ""; gen.last = null; gen.skipReminder = false;
  clearRefFixed(false);
}
async function kitsSetSemester(next) {
  next = Number(next);
  if (next !== 1 && next !== 2) return false;
  if (next === kitsSem) return true;
  if (gen.running) { say("Wait until the generator has finished before switching semester.", false); return false; }
  if (Object.keys(BUSY_RUNS).some(k => BUSY_RUNS[k])) { say("Wait for the current action to finish before switching semester.", false); return false; }
  if (semSwitching) return false;
  if (typeof window.portalCanChangeSemester === "function" && !window.portalCanChangeSemester()) return false;
  const ep = ++semEpoch;
  semSwitching = true; pubSeq++;
  syncSemesterUi();
  try {
    await flushSave();                                        // the old semester's pending write goes to ITS key first
    const prev = kitsSem;
    kitsSem = next;
    try { localStorage.setItem(SEM_KEY, String(next)); } catch (e) { kitsIgnore(e); }
    cloudStamp = null; cloudLocks = null; semResetGen();
    if (adminActive() || !cloudConfigured) {
      const saved = await kitsLoadSaved(next);
      if (ep !== semEpoch) return false;
      data = saved || {}; dataSem = next; fixData();
    } else {
      data = {}; dataSem = next; fixData();                   // never show the other semester's timetable while this one is loading
      if (kitsMode === "coordinator") refreshPublishedLocks();
      else await showPublished();
    }
    if (ep !== semEpoch) return false;
    semSwitching = false;
    refresh();
    if (typeof window.portalOnSemesterChange === "function") await window.portalOnSemesterChange();
    say("Switched to Semester " + next + (prev === next ? "" : "."), true);
    return true;
  } catch (e) {
    say("Could not switch semester: " + kitsErr(e), false);
    return false;
  } finally {
    if (ep === semEpoch) { semSwitching = false; }
    syncSemesterUi();
  }
}

// ---------- Full reset (test cycles only; hidden unless ALLOW_FULL_RESET === true) ----------
async function kitsFullReset() {
  if (!ALLOW_FULL_RESET) return;
  if (!adminActive()) { say("Only the administrator can do this.", false); return; }
  await busyRun("admin:reset", document.getElementById("reset-zone"), async function () {
    const r = await appModal({
      title: "Delete ALL test data?",
      html: "<p>This is meant for test cycles only. It would remove the timetable, every submission and its review history, the reference file and the data kept in this browser. Users, departments and permissions are never touched.</p><p>Type <b>DELETE ALL</b> exactly to continue.</p>",
      input: { label: "Type DELETE ALL", placeholder: "DELETE ALL" }, escValue: false,
      buttons: [{ label: "Cancel", value: false, kind: "gray" }, { label: "Delete everything", value: true, kind: "danger", requireText: "DELETE ALL" }]
    });
    if (!r.value || r.text !== "DELETE ALL") { say("Reset cancelled. Nothing was changed.", false); return; }
    if (!FULL_RESET_RPC) {
      say("FULL RESET BLOCKED — NO VERIFIED AUTHORIZED ATOMIC RESET MECHANISM. Nothing was changed. Signed-in users cannot delete from the timetable and submission tables, and the database has no reset function, so a reset done from this page could be left half finished.", false);
      return;
    }
    const res = await sb.rpc(FULL_RESET_RPC);
    if (res.error) { say("The reset was refused by the server, so nothing was changed here either: " + kitsErr(res.error), false); return; }
    clearAppStorage();
    clearRefFixed(false); semEpoch++;
    data = {}; dataSem = kitsSem; fixData(); cloudStamp = null; cloudLocks = null;
    refresh();
    say("Everything was reset. Reload the page before continuing.", true);
  });
}
// Only reached after the database confirmed an atomic reset.
function clearAppStorage() {
  [1, 2].forEach(function (s) {
    [storeKey(s), storeAt(s), storeKey(s) + ".corrupt"].forEach(function (k) { try { localStorage.removeItem(k); } catch (e) { kitsIgnore(e); } });
    KStore.del(storeKey(s)).catch(kitsIgnore);
  });
  [STORE_KEY, STORE_AT, STORE_KEY + ".corrupt", SEM_KEY].forEach(function (k) { try { localStorage.removeItem(k); } catch (e) { kitsIgnore(e); } });
  KStore.del(STORE_KEY).catch(kitsIgnore);
}

// A file name always says which semester it belongs to: timetable-backup.json -> timetable-backup-sem2.json
function semFile(name) { return /-sem[12](\.[^.]+)?$/i.test(name) ? name : String(name).replace(/(\.[^.]+)?$/, "-sem" + dataSem + "$1"); }

const EXPECTED_SOLVER = "7.1.0";   // must equal SOLVER_VERSION in solver-worker.js (deploy both files together)
const gen = { running: false, cancelled: false, worker: null, finish: null,
              scope: 0,                  // 0 = every unlocked year, N = unlocked years up to Year N (the "Years" selector)
              totals: null, totalsAt: 0, totalsError: "",   // accepted / required submission counts (administrator only)
              skipReminder: false, last: null,
              targets: [],               // v8: the years ticked for "Generate selected years"
              refFixed: null,            // v8: one-time reference overlay { semester, name, classes, rows }. Memory only, never saved or published.
              totalsSem: 0 };

// Messages about generating and locking appear in the normal message line AND in a bar that stays visible on the Generate page
function genSay(text, ok) {
  say(text, ok);
  const bar = document.getElementById("gen-status");
  if (!bar) return;
  bar.textContent = text || "";
  bar.style.color = ok ? "#15803d" : "#dc2626";
  bar.style.padding = text ? "8px 10px" : "0";
}

// Locked classes must fit the current week, otherwise they could not protect anything
function gridProblems() {
  const P = periods(), out = [];
  data.classes.filter(isLockedClass).forEach(function (c) {
    if (days.indexOf(c.day) < 0 || !(c.period >= 0 && c.period < P)) {
      out.push('Locked class "' + c.subject + '" (' + c.section + ") on " + c.day + " period " + (c.period + 1) + " does not fit the " + days.length + "-day, " + P + "-period week.");
    }
  });
  return out;
}


// ---------- Locked classes -> solver "fixed" blocks ----------
function fixedKey(r) {
  return [r.section, r.day, r.period, r.subject || "", r.room || "", teachersOf(r).slice().sort().join("|"), r.lab ? 1 : 0, r.activity ? 1 : 0].join("\u0001");
}
// Removes exact duplicates, then joins the per-period rows of a lab back into one block with len = number of consecutive periods,
// so a 2- or 3-period lab reserves every one of its periods in the solver. Non-lab rows keep len 1.
function collapseFixed(rows) {
  const seen = Object.create(null), unique = [];
  rows.forEach(function (r) { const k = fixedKey(r); if (!seen[k]) { seen[k] = 1; unique.push(r); } });
  const out = [], labs = Object.create(null);
  unique.forEach(function (r) {
    const base = { section: r.section, room: r.room, teachers: teachersOf(r), day: r.day, period: r.period, len: 1,
                   subject: r.subject, lab: !!r.lab, activity: !!r.activity, group: r.group || "" };
    if (!r.lab) { out.push(base); return; }
    const k = [r.section, r.day, r.subject || "", r.room || "", base.teachers.slice().sort().join("|"), base.group].join("\u0001");
    (labs[k] = labs[k] || []).push(base);
  });
  Object.keys(labs).forEach(function (k) {
    const list = labs[k].sort((a, b) => a.period - b.period);
    let cur = null;
    list.forEach(function (r) {
      if (cur && r.period === cur.period + cur.len) cur.len++;
      else { cur = r; out.push(cur); }
    });
  });
  return out;
}

function buildSolverInput(scoped, opts) {
  opts = opts || {};
  // locked years of this browser first, then the other years read from the cloud copy (opts.extraFixed); identical rows are kept once
  const local = data.classes.filter(isLockedClass).map(c => ({
    section: c.section, room: c.room, teachers: teachersOf(c), day: c.day, period: c.period, subject: c.subject, lab: !!c.lab, activity: !!c.activity, group: c.group || "" }));
  let allFixed = local.concat(opts.extraFixed || []);
  if (opts.sortFixed) allFixed = allFixed.slice().sort(function (a, b) { const x = fixedKey(a), y = fixedKey(b); return x < y ? -1 : (x > y ? 1 : 0); });   // same inputs -> same fixed list
  const fixed = collapseFixed(allFixed);
  return {
    dayNames: days, periods: periods(), lunch: lunch(), timeLimitMs: opts.timeLimitMs || 45000,
    seed: opts.seed || (Math.floor(Math.random() * 900000) + 1),            // always explicit, and shown in every report, so a result can be repeated
    requirements: scoped.map(r => ({
      section: r.section, subject: r.subject, teachers: teachersOf(r), room: r.room || "", count: r.count,
      type: r.type || "Theory", len: r.len || (r.type === "Lab" ? 2 : 1), groupKey: r.groupKey || "", group: r.group || "",
      prefDays: r.prefDays || [], prefPeriods: r.prefPeriods || [] })),
    fixed: fixed,
    prefs: data.prefs || []
  };
}

// Reads the published timetable (public.timetable_state, id = 1) as the cross-device source of truth for the years that are NOT being generated.
// It only returns solver rows: data.classes and data.locks are never touched, and any failure falls back to the local locked years with a warning.
function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([promise, new Promise(function (_, reject) { timer = setTimeout(function () { reject(new Error(label + " timed out after " + Math.round(ms / 1000) + " seconds")); }, ms); })])
    .then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
}
// scopedSections (a Set of section names, passed by generate()): only cloud rows of sections that are IN this run are treated as "being regenerated".
// A section of a targeted year that has no requirement in the run is not regenerated, so its published rows keep protecting against clashes.
// Without the argument the old whole-year behaviour is kept.
async function fetchCloudFixed(targetYears, P, sem, scopedSections) {
  const localNote = "Clash check used only the years locked in this browser. ";
  if (!cloudConfigured) return { rows: [], lines: ["Clash check source: " + localNote + "(The cloud is not configured, so no cloud copy was checked.)"], warn: false };
  let row;
  try { row = await withTimeout(fetchCloud(sem), 8000, "Reading the cloud copy for Semester " + sem); }
  catch (e) {
    return { rows: [], warn: true, lines: ["Warning: the published cloud copy could not be read (" + ((e && e.message) || e) + "). " + localNote + "Faculty, rooms or sections used by other years on other devices were NOT checked, so review the result before publishing."] };
  }
  if (!row || !row.data) return { rows: [], warn: false, lines: ["Clash check source: the cloud has no published timetable yet, so only the years locked in this browser were used."] };
  if (kitsFitSemester(row.data, sem) === null) return { rows: [], warn: true, lines: ["Warning: the published cloud copy is not labelled for Semester " + sem + ", so it was NOT used. " + localNote + "Other years on other devices were NOT checked."] };
  const cd = row.data;
  if (!isPlainObject(cd) || !Array.isArray(cd.classes)) {
    return { rows: [], warn: true, lines: ["Warning: the published cloud copy is not in the expected format. " + localNote + "Other years on other devices were NOT checked."] };
  }
  const yearOf = function (c) {
    const y = Number(c.year) || 0;
    if (y > 0) return y;
    const m = isPlainObject(cd.sectionMeta) ? cd.sectionMeta[c.section] : null;
    return (m && Number(m.year) > 0) ? Number(m.year) : yearOfSection(c.section);
  };
  const rows = [], kept = {}, pubT = {}, lockedCloud = {}, skip = { target: 0, locked: 0, unknown: 0, grid: 0, bad: 0, untouched: 0 };
  cd.classes.forEach(function (c) {
    if (!isPlainObject(c) || typeof c.section !== "string" || !c.section) { skip.bad++; return; }
    const y = yearOf(c);
    if (y <= 0) { skip.unknown++; return; }
    if (targetYears.indexOf(y) >= 0) {
      pubT[y] = 1;                                                                  // the year still counts as "already published" for the override prompt
      if (!scopedSections || scopedSections.has(c.section)) { skip.target++; return; }   // being regenerated: its old published copy must not clash with the new one
      skip.untouched++;                                                             // not in this run: keep it fixed (falls through to the grid check below)
    }
    if (isLockedYear(y)) { skip.locked++; (lockedCloud[y] = lockedCloud[y] || []).push(c); return; }   // this browser's locked copy of that year is already in the fixed list (the cloud rows are only compared below)
    if (days.indexOf(c.day) < 0 || !Number.isInteger(c.period) || c.period < 0 || c.period >= P) { skip.grid++; return; }
    kept[y] = (kept[y] || 0) + 1;
    rows.push({ section: c.section, room: c.room || "", teachers: teachersOf(c).filter(t => typeof t === "string" && t), day: c.day, period: c.period,
                subject: typeof c.subject === "string" ? c.subject : "", lab: !!c.lab, activity: !!c.activity, group: typeof c.group === "string" ? c.group : "" });
  });
  const years = Object.keys(kept).sort();
  const dropped = skip.unknown + skip.grid + skip.bad;
  const lines = ["Clash check source: cloud copy published " + (row.updated_at ? new Date(row.updated_at).toLocaleString() : "(time unknown)") + " plus this browser's locked years. " +
    (years.length ? "Held fixed from the cloud: " + years.map(y => "Year " + y + " (" + kept[y] + " periods)").join(", ") + "." : "No other years were found in the cloud copy.") +
    (skip.target ? " Ignored " + skip.target + " cloud periods of the year(s) being generated." : "") +
    (skip.untouched ? " Kept " + skip.untouched + " published periods of sections in those years that are not part of this run." : "") +
    (skip.locked ? " Used this browser's locked version for " + skip.locked + " cloud periods of locked years." : "")];
  if (dropped) lines.push("Warning: " + dropped + " cloud periods were skipped because their year was unknown or they did not fit the current week grid, so they could not protect against clashes.");
  // A year locked in this browser is used as it is. If the published copy of that year is different AND newer than what this browser last loaded or
  // published, say so: other years are then being fitted around a version that is no longer the published one. Nothing is changed here, only reported.
  const cloudMs = Date.parse(row.updated_at), baseMs = cloudStamp ? Date.parse(cloudStamp) : readLocalStamp();
  const cloudNewer = isFinite(cloudMs) && cloudMs > (isFinite(baseMs) ? baseMs : 0) + PUBLISH_SKEW_MS;
  let lockDiffers = false;
  Object.keys(lockedCloud).sort().forEach(function (ys) {
    const y = Number(ys), cloudKeys = Object.create(null), localKeys = Object.create(null);
    lockedCloud[ys].forEach(function (c) { cloudKeys[fixedKey(c)] = 1; });
    data.classes.forEach(function (c) { if (isLockedClass(c) && classYear(c) === y) localKeys[fixedKey(c)] = 1; });
    const onlyCloud = Object.keys(cloudKeys).filter(k => !localKeys[k]).length, onlyLocal = Object.keys(localKeys).filter(k => !cloudKeys[k]).length;
    if (!onlyCloud && !onlyLocal) return;
    if (cloudNewer) {
      lockDiffers = true;
      lines.push("Warning: Year " + y + " is locked in this browser, but the published copy of Year " + y + " (changed " + new Date(cloudMs).toLocaleString() + ") is newer and different (" +
        onlyLocal + " periods only here, " + onlyCloud + " only in the cloud). The generator used THIS browser's locked Year " + y + ", so the new years may clash with what is published. " +
        "Use Load from cloud (or republish Year " + y + ") before relying on this result.");
    } else {
      lines.push("Note: Year " + y + " locked in this browser differs from the published copy (" + onlyLocal + " periods only here, " + onlyCloud + " only in the cloud), but the published copy is not newer than your last sync here, so this usually means it has not been published yet.");
    }
  });
  return { rows: rows, lines: lines, warn: dropped > 0 || lockDiffers, published: Object.keys(pubT).map(Number).sort() };
}

function loadSolverScript() {
  return new Promise(function (resolve, reject) {
    if (window.KITS_SOLVER) { resolve(); return; }
    const s = document.createElement("script");
    s.src = "solver-worker.js?v=" + EXPECTED_SOLVER;
    s.onload = function () { window.KITS_SOLVER ? resolve() : reject(new Error("solver-worker.js did not load correctly")); };
    s.onerror = function () { reject(new Error("Could not load solver-worker.js. Keep it in the same folder as index.html.")); };
    document.head.appendChild(s);
  });
}


// Every run gets a request id. The worker echoes it, and any answer for another id is ignored; a run that was cancelled or replaced never touches the screen.
let solveSeq = 0;
function runSolver(input, onProgress, opts) {
  opts = opts || {};
  return new Promise(function (resolve, reject) {
    const reqId = ++solveSeq;
    gen.reqId = reqId;
    let settled = false, watchdog = null;
    function cleanup() { clearTimeout(watchdog); gen.finish = null; }
    function done(v) { if (settled) return; settled = true; cleanup(); resolve(v); }
    function fail(e) { if (settled) return; settled = true; cleanup(); reject(e); }
    function progress(info) { if (!settled && gen.reqId === reqId && onProgress) onProgress(info); }
    gen.finish = done;
    // safety net: the solver has its own time limit, so a much longer silence means the worker died or is an old file
    watchdog = setTimeout(function () {
      if (settled) return;
      if (gen.worker) { try { gen.worker.terminate(); } catch (e) { kitsIgnore(e); } gen.worker = null; }
      fail(new Error("The solver did not answer in time. Nothing was changed. Press Ctrl+F5 to reload the page, then try again."));
    }, (input.timeLimitMs || 45000) + 20000);
    function fallback() {            // no Worker available (for example the page was opened from a file): run on the page in small slices
      if (settled) return;
      if (opts.onFallback) opts.onFallback();
      loadSolverScript().then(function () {
        if (settled) return;
        window.KITS_SOLVER.solveAsync(input, progress, () => gen.cancelled || settled || gen.reqId !== reqId).then(done);
      }).catch(fail);
    }
    let w = null;
    try { w = new Worker("solver-worker.js?v=" + EXPECTED_SOLVER); } catch (e) { w = null; }
    if (!w) { fallback(); return; }
    gen.worker = w;
    w.onmessage = function (e) {
      const m = e.data || {};
      if (m.type === "progress") { if (m.reqId === undefined || m.reqId === reqId) progress(m.info); return; }
      if (m.type !== "done" && m.type !== "error") return;
      // an answer without an id is only accepted from an old solver file, so the "out of date" message can be shown
      const legacy = m.reqId === undefined && (m.type === "error" || (m.result && m.result.solverVersion !== EXPECTED_SOLVER));
      if (m.reqId !== reqId && !legacy) return;
      w.terminate(); if (gen.worker === w) gen.worker = null;
      if (m.type === "done") done(m.result); else fail(new Error(m.message));
    };
    w.onerror = function () { w.terminate(); if (gen.worker === w) gen.worker = null; if (!settled) fallback(); };
    w.postMessage({ cmd: "solve", reqId: reqId, input: input });
  });
}

function cancelGenerate() {
  if (!gen.running) return;
  gen.cancelled = true;
  if (gen.worker) { gen.worker.terminate(); gen.worker = null; }
  if (gen.finish) gen.finish({ ok: false, status: "cancelled", cancelled: true });
}

function genProgress(show, text) {
  ensureGenPanel();
  const box = document.getElementById("gen-progress");
  if (!box) return;
  box.classList.toggle("hidden", !show);
  box.innerHTML = show ? '<span id="gen-progress-text">' + escHtml(text || "") + '</span> <button class="btn-gray sm" onclick="cancelGenerate()">Cancel</button>' : "";
}
function genReport(lines, ok, heading, retry) {
  ensureGenPanel();
  const box = document.getElementById("gen-report");
  if (!box) return;
  if ((!lines || !lines.length) && !retry) { box.innerHTML = ""; return; }
  box.innerHTML = '<div class="' + (ok ? "success-note" : "error-note") + '">' + escHtml(heading || "") + "<ul>" +
    (lines || []).slice(0, 25).map(l => "<li>" + escHtml(l) + "</li>").join("") + ((lines || []).length > 25 ? "<li>… and " + (lines.length - 25) + " more</li>" : "") + "</ul>" +
    (retry ? '<button class="btn-blue sm" onclick="retryGenerate()">Try again with a longer limit (2 minutes)</button>' : "") + "</div>";
}

function rowsFromPlacements(reqs, placements, onlyYears) {
  const rows = [];
  placements.forEach(function (pl) {
    const r = reqs[pl.r], y = reqYear(r);
    if (onlyYears && onlyYears.indexOf(y) < 0) return;
    const len = r.type === "Lab" ? (r.len || 2) : 1;
    for (let k = 0; k < len; k++) {
      const row = { section: r.section, subject: r.subject, teacher: r.teacher, teachers: teachersOf(r), room: r.room,
                    day: days[pl.d], period: pl.p + k, lab: r.type === "Lab", activity: r.type === "Activity" };
      if (y) row.year = y;
      if (r.group) row.group = r.group;
      rows.push(row);
    }
  });
  return rows;
}

// Accepted / required submissions (administrator only; the database function answers with no rows for everyone else)
async function refreshGenTotals(force) {
  if (!cloudConfigured || !adminActive()) return;
  if (!force && gen.totalsAt && gen.totalsSem === kitsSem && gen.totalsEp === semEpoch && Date.now() - gen.totalsAt < 30000) return;
  const sm = kitsSem, ep = semEpoch;
  try {
    const r = await sb.rpc("kits_submission_totals", { p_semester: sm });
    if (r.error) throw r.error;
    if (ep !== semEpoch || sm !== kitsSem) return;            // the semester changed while this was loading
    gen.totals = (r.data || [])[0] || null; gen.totalsError = "";
  } catch (e) { if (ep !== semEpoch || sm !== kitsSem) return; gen.totals = null; gen.totalsError = kitsErr(e); }
  gen.totalsAt = Date.now(); gen.totalsSem = sm; gen.totalsEp = ep;
  renderGenReminders();
  renderChecks();                                            // the "Accepted submissions" check reads gen.totals
}
async function genLoadFromCloud() {
  if (!adminActive()) return;
  if (data.classes && data.classes.length && !await appConfirmText("Load from cloud replaces the working copy of Semester " + dataSem + " in this browser with its published timetable. Continue?")) return;
  loadCloud().then(function () { gen.scope = 0; refresh(); });
}
function renderGenReminders() {
  const box = document.getElementById("gen-reminders");
  if (!box) return;
  const parts = [], t = gen.totals;
  if (cloudConfigured && adminActive()) {
    if (t && t.required_count > 0 && t.accepted_count < t.required_count) {
      parts.push('<div class="error-note"><b>Semester ' + kitsSem + ': not every submission is accepted yet.</b> Only ' + t.accepted_count + " of " + t.required_count + " required submissions are accepted (" +
        t.pending_count + " waiting for review, " + t.missing_count + " not submitted). Generating now uses accepted data only, so shared faculty cannot be checked against the departments or years that are missing.</div>");
    } else if (t && t.required_count > 0) {
      parts.push('<div class="success-note">All ' + t.required_count + " required submissions are accepted.</div>");
    } else if (gen.totalsError) {
      parts.push('<div class="hint">The number of accepted submissions could not be read (' + escHtml(gen.totalsError) + ").</div>");
    }
  }
  if (cloudConfigured) {
    parts.push('<div class="hint"><b>Before you generate:</b> the generator reads the published timetable by itself and holds the other years fixed (see the note it leaves on this page). <b>Load from cloud</b> is only needed if you want the published copy in this browser. ' +
      '<button class="btn-gray sm" onclick="genLoadFromCloud()">Load from cloud</button></div>');
  }
  box.innerHTML = parts.join("");
}

// opts: { year }  one year, with a look-ahead over the later years
//       { upTo }  every unlocked year up to Year N
//       neither   uses the "Years" selector on the Generate page (default: every unlocked year)
//       { timeLimitMs, seed } optional (used by "Try again")
async function generate(opts) {
  opts = opts || {};
  const genSem = dataSem, genEpoch = semEpoch;
  const stale = () => genEpoch !== semEpoch || genSem !== dataSem;      // re-checked right after EVERY await below
  const dropStale = (running) => {
    if (running) { gen.running = false; genProgress(false); }
    genSay("The semester or the session changed while generating. Nothing was changed.", false); renderGenPanel();
  };
  if (semSwitching) { genSay("Wait until the semester has finished loading.", false); return; }
  if (readOnly()) { genSay("Only the administrator can generate the timetable.", false); return; }
  if (gen.running) { genSay("A timetable is already being generated.", false); return; }
  if (getChecks().some(c => !c.ok && !c.soft)) { renderChecks(); genSay("Fix the checks marked above, then generate.", false); return; }
  const grid = gridProblems();
  if (grid.length) { genSay("A locked class does not fit the current week, so nothing was generated.", false); genReport(grid, false, "Fix or unlock these first:"); return; }

  const year = opts.year || 0;
  const years = Array.isArray(opts.years) ? Array.from(new Set(opts.years.map(Number).filter(y => y >= 1 && y <= Math.max(4, ...yearsPresent())))).sort() : [];
  const upTo = (year || years.length) ? 0 : (opts.upTo != null ? opts.upTo : gen.scope) || 0;
  const present = yearsPresent();
  if (years.length) {
    const lockedT = years.filter(isLockedYear);
    if (lockedT.length) { await showLockModal(lockInfoFor(lockedT, "generate")); if (stale()) dropStale(false); return; }       // blocking: locked years are never regenerated
  }
  if (year) {
    if (isLockedYear(year)) { await showLockModal(lockInfoFor([year], "generate")); if (stale()) dropStale(false); return; }
    const need = present.filter(k => k < year && !isLockedYear(k))[0];
    if (need) { genSay("Lock Year " + need + " first, then generate Year " + year + ".", false); return; }
  }
  if (upTo && !present.some(k => k <= upTo && !isLockedYear(k))) { genSay("Years up to " + upTo + " are already locked.", false); return; }
  const scoped = data.requirements.filter(function (r) {
    const y = reqYear(r);
    if (isLockedYear(y)) return false;
    if (years.length) return years.indexOf(y) >= 0;
    if (year) return y >= year || y === 0;
    if (upTo) return y <= upTo;
    return true;
  });
  if (!scoped.length) { genSay("Nothing to generate: every year is locked.", false); return; }
  const commitYears = year ? [year] : (years.length ? years : null);               // null = commit everything that was solved

  gen.running = true; gen.cancelled = false;                // set first, so a second click while the counts load cannot start a second run
  // reminder when only some submissions are accepted
  await refreshGenTotals(false);
  if (stale()) { dropStale(true); return; }
  const t = gen.totals, skip = gen.skipReminder || opts.skipReminder;
  gen.skipReminder = false;
  let goOn = true;
  if (!skip && t && t.required_count > 0 && t.accepted_count < t.required_count) {
    goOn = await appConfirmText("Only " + t.accepted_count + " of " + t.required_count + " required submissions are accepted.\n\nGenerating now uses accepted data only, so shared faculty cannot be checked against the missing departments or years.\n\nGenerate anyway?");
    if (stale()) { dropStale(true); return; }
  }
  if (!goOn) { gen.running = false; renderGenPanel(); return; }

  gen.last = { year: year, upTo: upTo, years: years };
  genReport([], true);
  genProgress(true, "Starting…");
  renderGenPanel();

  const targetYears = Array.from(new Set(scoped.map(reqYear).filter(y => y > 0)));
  const scopedSections = new Set(scoped.map(r => r.section));                    // FIX-07: only these sections are regenerated
  genProgress(true, "Reading the published timetable to check the other years…");
  let cloud;
  try { cloud = await fetchCloudFixed(targetYears, periods(), genSem, scopedSections); }
  catch (e) { cloud = { rows: [], warn: true, lines: ["Warning: the published cloud copy could not be checked (" + ((e && e.message) || e) + "). Only the years locked in this browser were used."] }; }
  if (stale()) { dropStale(true); return; }
  if (gen.cancelled) { gen.running = false; genProgress(false); genSay("Generation cancelled. Nothing was changed.", false); renderGenPanel(); return; }
  if (years.length && cloud.published && cloud.published.length) {            // published years are protected unless the administrator overrides
    const ov = await appModal({ title: "Published timetable found", escValue: false,
      html: "<p>Year" + (cloud.published.length > 1 ? "s " : " ") + escHtml(cloud.published.join(", ")) + " of Semester " + genSem + " already " + (cloud.published.length > 1 ? "have" : "has") + " a published timetable.</p><p>Generating replaces your working copy of " + (cloud.published.length > 1 ? "them" : "it") + ". The published copy only changes when you publish.</p>",
      buttons: [{ label: "Cancel", value: false, kind: "gray" }, { label: "Override and generate", value: true, kind: "danger" }] });
    if (stale()) { dropStale(true); return; }
    if (!ov.value) { gen.running = false; genProgress(false); genSay("Generation cancelled. Nothing was changed.", false); renderGenPanel(); return; }
  }
  const ref = refFixedRows(targetYears, scopedSections);                                           // snapshot; the overlay itself is never changed
  const asFixed = c => ({ section: c.section, room: c.room, teachers: teachersOf(c).slice(), day: c.day, period: c.period, subject: c.subject, lab: !!c.lab, activity: !!c.activity, group: c.group || "" });
  const localOthers = years.length ? data.classes.filter(c => years.indexOf(classYear(c)) < 0 && !isLockedClass(c)).map(asFixed) : [];
  const lockedLocal = data.classes.filter(c => isLockedClass(c) && targetYears.indexOf(classYear(c)) < 0).map(asFixed);   // buildSolverInput fixes these too
  const wl = workloadCheck(scoped, lockedLocal.concat(localOthers, cloud.rows), ref.rows, buildFacultyAliases(data.facultyMeta, data.teachers));
  const wlLines = workloadLines(wl);
  if (wlLines.length) { ref.lines = ref.lines.concat(wlLines); ref.warn = true; }
  let fallbackNote = "";
  const withSrc = l => (l || []).concat(cloud.lines, ref.lines, fallbackNote ? [fallbackNote] : []);      // ref is declared above: no closure reads it early
  const bigRun = scoped.reduce((n, r) => n + (Number(r.count) || 0), 0) > 400;     // rough size guess for "large": more than 400 class periods in this run
  const input = buildSolverInput(scoped, Object.assign({}, opts, { extraFixed: cloud.rows.concat(localOthers, ref.rows), sortFixed: years.length > 0 || ref.rows.length > 0 }));
  genProgress(true, "Starting…");
  let res;
  try {
    res = await runSolver(input, function (info) {
      const el = document.getElementById("gen-progress-text");
      if (el && info) el.textContent = "Searching… attempt " + info.attempt + ", " + info.placed + " of " + info.total + " class slots placed" + (info.best != null ? " (best so far " + info.best + ")" : "");
    }, { onFallback: function () {
      fallbackNote = bigRun
        ? "Warning: this browser could not start a background Worker (for example the page was opened as a file), and this is a large timetable, so the search ran on the page itself and the page may have been slow or unresponsive. Open the site through Live Server or GitHub Pages instead."
        : "Note: this browser could not start a background Worker (for example the page was opened as a file), so the search ran on the page itself.";
      genProgress(true, "No background Worker available: searching on the page itself…" + (bigRun ? " (large timetable, the page may feel slow)" : ""));
    } });
  } catch (e) { res = { ok: false, status: "error", error: e.message || String(e) }; }
  gen.running = false;
  genProgress(false);
  if (stale()) { dropStale(false); return; }

  if (res.cancelled || res.status === "cancelled") { genSay("Generation cancelled. Nothing was changed.", false); renderGenPanel(); return; }
  if (res.error) { genSay("Could not run the solver: " + res.error, false); renderGenPanel(); return; }
  if (res.solverVersion !== EXPECTED_SOLVER) {
    genSay("The solver file is out of date (found " + (res.solverVersion || "an old version") + ", expected " + EXPECTED_SOLVER + "). Press Ctrl+F5 to reload the page, then try again. Nothing was changed.", false);
    renderGenPanel(); return;
  }
  if (res.seed !== input.seed) {
    genSay("The solver answered a different request (the seed did not match). Nothing was changed. Press Ctrl+F5 and try again.", false);
    renderGenPanel(); return;
  }
  const seedText = "Seed " + res.seed + ".";
  const where = year ? " for Year " + year + " (with the later years still placeable)" : (upTo ? " for the years up to Year " + upTo : (years.length ? " for Year" + (years.length > 1 ? "s " : " ") + years.join(", ") : ""));
  if (res.status === "invalid_input") {
    genSay("The data cannot be scheduled as it is. Nothing was changed.", false);
    genReport(withSrc(res.failures), false, "Please fix these first:");
    renderGenPanel(); return;
  }
  if (res.status === "blocked") {
    genSay("Some classes have no possible slot at all" + where + ". Nothing was changed.", false);
    genReport(withSrc((res.failures || []).concat(res.notes || [])), false, "These can never be placed (change the data, rules or locked years):");
    renderGenPanel(); return;
  }
  if (res.status === "timeout" || res.status === "stalled") {
    genSay((res.status === "timeout" ? "No timetable found in the time allowed" : "No timetable found after many attempts") + where + ". This does NOT prove it is impossible. Nothing was changed.", false);
    genReport(withSrc((res.failures || []).concat(res.notes || [])), false,
      "The search stopped after " + res.attempts + " attempts with " + (res.unplacedCount || "some") + " class slots unplaced. " + seedText + " Most blocked classes:", true);
    renderGenPanel(); return;
  }
  if (!res.ok || !res.placements) { genSay("The solver returned an unexpected answer. Nothing was changed.", false); renderGenPanel(); return; }
  if (res.violations && res.violations.length) {
    genSay("The solver's own safety check found clashes, so nothing was changed.", false);
    genReport(withSrc(res.violations), false, "Please report this. " + seedText + " Details:");
    renderGenPanel(); return;
  }

  if (genSem !== dataSem || genEpoch !== semEpoch) { genSay("The semester or the session changed while generating. Nothing was changed.", false); renderGenPanel(); return; }
  const rows = rowsFromPlacements(scoped, res.placements, commitYears);
  data.classes = data.classes.filter(c => isLockedClass(c) || (years.length > 0 && years.indexOf(classYear(c)) < 0)).concat(rows);
  save();

  const allDone = !present.length || present.every(k => data.classes.some(c => classYear(c) === k));
  const notes = (res.notes || []).concat(hoursIssues(allDone));
  const split = res.groupsSplit || [];
  const reportLines = (split.length ? ["Same-time group(s) could not be held at one time and were scheduled separately: " + split.join(", ") + "."] : []).concat(notes);
  const attention = split.length > 0 || cloud.warn || ref.warn || (fallbackNote.indexOf("Warning") === 0);
  const showReport = function () { genReport(withSrc(reportLines.concat([seedText])), !attention, attention ? "Attention:" : "Notes:"); };
  const later = (upTo && present.some(k => k > upTo)) ? " Years after Year " + upTo + " were not generated; any older classes of those years were cleared." : "";
  if (!year && !upTo && !years.length) {
    document.getElementById("view-mode").value = "sections";
    showPage("view");
    genSay("Timetable generated! " + rows.length + " periods placed for " + data.sections.length + " sections." + (reportLines.length ? " See the notes on the Generate page." : ""), true);
    showReport();
  } else {
    refresh();
    genSay(year ? "Year " + year + " generated: " + rows.length + " periods placed. The later years were checked and can still be placed. Review it, then lock it."
                : years.length ? "Year" + (years.length > 1 ? "s " : " ") + years.join(", ") + " generated: " + rows.length + " periods placed. All other years were held fixed. Review the result, then lock each year you are happy with."
                : "Years up to " + upTo + " generated: " + rows.length + " periods placed." + later, true);
    showReport();
  }
}
function generateYear(y) { return generate({ year: y }); }
function retryGenerate() {
  const l = gen.last;
  if (!l) return;
  generate({ year: l.year, upTo: l.upTo, years: l.years, timeLimitMs: 120000, skipReminder: true });
}

async function lockYear(y) {
  if (readOnly()) return;
  const present = yearsPresent();
  const prev = present.filter(k => k < y && !isLockedYear(k))[0];
  if (prev) { genSay("Lock Year " + prev + " first.", false); return; }
  const need = data.requirements.filter(r => reqYear(r) === y).reduce((a, r) => a + r.count, 0);
  const have = data.classes.filter(c => classYear(c) === y).length;
  if (!have || have < need) { genSay("Generate Year " + y + " first (" + have + " of " + need + " periods placed).", false); return; }
  const issues = lockWarnings(y), sem = dataSem;
  const r = await appModal({
    title: "Lock Year " + y + " (Semester " + sem + ")", escValue: false,
    html: (issues.length ? "<p><b>Locking Year " + y + " may leave later years short of free periods:</b></p><p>" + issues.slice(0, 8).map(escHtml).join("<br>") + (issues.length > 8 ? "<br>…" : "") + "</p>" : "") +
          "<p>A locked year never moves and is held fixed when other years are generated. Enter the last day it stays locked, or leave the box empty to keep it locked until you unlock it.</p>",
    input: { label: "Locked until (YYYY-MM-DD)", placeholder: "YYYY-MM-DD, or leave empty" },
    validate: function (t) {
      t = t.trim();
      if (!t) return "";
      const d = parseLocalDate(t);
      if (!d) return "Enter a real date as YYYY-MM-DD (for example 2027-04-30), or leave the box empty.";
      return d.getTime() < localToday().getTime() ? "That date has already passed, so the lock would end immediately." : "";
    },
    buttons: [{ label: "Cancel", value: false, kind: "gray" }, { label: "Lock Year " + y, value: true, kind: "primary", submit: true }]
  });
  if (!r.value) return;
  if (sem !== dataSem || readOnly() || semSwitching) { genSay("The semester or your access changed. Nothing was locked.", false); return; }
  const rec = { effective_from: isoDate(localToday()), reason: "Locked by the administrator" }, t = r.text.trim();
  if (t) rec.effective_to = isoDate(parseLocalDate(t));
  data.locks[y] = rec;
  save(); refresh();
  genSay("Year " + y + " is locked" + (t ? " until " + rec.effective_to : "") + ". Its classes cannot be changed until you unlock it" + (t ? " or that date passes" : "") + ".", true);
}
async function unlockYear(y) {
  if (readOnly()) return;
  const above = yearsPresent().filter(k => k > y);
  const doomed = above.filter(k => data.classes.some(c => classYear(c) === k) || isLockedYear(k));
  const text = doomed.length
    ? "Unlock Year " + y + " and roll back Year" + (doomed.length > 1 ? "s " : " ") + doomed.join(", ") + "? The generated classes of those later years will be removed."
    : "Unlock Year " + y + "?";
  if (!await appConfirmText(text)) return;
  delete data.locks[y];
  above.forEach(k => { delete data.locks[k]; });
  data.classes = data.classes.filter(c => classYear(c) <= y);
  save(); refresh();
  genSay("Year " + y + " is unlocked" + (doomed.length ? " and the later years were rolled back." : "."), true);
}
async function clearYear(y) {
  if (readOnly() || isLockedYear(y)) return;
  if (!await appConfirmText("Remove the generated classes of Year " + y + (yearsPresent().some(k => k > y) ? " and later years" : "") + "?")) return;
  data.classes = data.classes.filter(c => classYear(c) < y);
  Object.keys(data.locks).forEach(k => { if (Number(k) > y) delete data.locks[k]; });
  save(); refresh();
  genSay("Cleared.", true);
}

function ensureGenPanel() {
  let p = document.getElementById("gen-panel");
  if (p) return p;
  const checks = document.getElementById("checks");
  if (!checks || !checks.parentNode) return null;
  p = document.createElement("div");
  p.id = "gen-panel";
  p.innerHTML = '<div id="gen-status" class="gen-status" role="status" aria-live="polite" style="position:sticky;top:0;z-index:12;background:#fff;font-weight:700"></div>' +
    '<div id="gen-reminders"></div>' +
    '<div id="gen-targets-wrap" class="hidden">' +
      '<div class="checks-head"><h2>Generate selected years</h2></div>' +
      '<p class="hint">Tick any years of this semester. Years you do not tick are held fixed (the published timetable, your locked years and the reference file below), so the selected years are built around them.</p>' +
      '<div id="gen-targets" class="form no-print"></div>' +
      '<div class="form no-print"><button type="button" class="btn-blue sm" id="gen-targets-go" disabled>Generate selected years</button></div>' +
    '</div>' +
    '<div id="gen-years-wrap" class="hidden">' +
      '<div class="checks-head"><h2>Year-by-year generation</h2><span id="gen-years-note"></span></div>' +
      '<p class="hint">Generate Year 1, check it, lock it, then Year 2 and so on. A locked year never moves; each new year is built around it, and the later years are checked so shared faculty do not run out of free periods.</p>' +
      '<div id="gen-years"></div>' +
      '<div class="form no-print"><label for="gen-scope"><b>Years for the "Generate timetable" button</b></label> <select id="gen-scope"></select></div>' +
      '<p class="hint" id="gen-scope-hint"></p>' +
    '</div>' +
    '<div id="gen-progress" class="hint hidden"></div><div id="gen-report"></div>';
  checks.parentNode.insertBefore(p, checks.nextSibling);
  p.querySelector("#gen-scope").addEventListener("change", function (e) { gen.scope = Number(e.target.value) || 0; renderGenPanel(); });
  p.addEventListener("change", async function (e) {
    const t = e.target;
    if (!t || !t.matches || !t.matches("#gen-targets input")) return;
    const y = Number(t.value);
    if (t.checked && isLockedYear(y)) { t.checked = false; await showLockModal(lockInfoFor([y], "select")); return; }   // selecting a locked year is blocked
    gen.targets = gen.targets.filter(k => k !== y).concat(t.checked ? [y] : []).sort();
    renderGenTargets();
  });
  p.addEventListener("click", function (e) {
    if (e.target && e.target.id === "gen-targets-go" && gen.targets.length) generate({ years: gen.targets.slice() });
  });
  return p;
}
function renderGenTargets() {
  const wrap = document.getElementById("gen-targets-wrap"), box = document.getElementById("gen-targets");
  if (!wrap || !box) return;
  const present = yearsPresent();
  wrap.classList.toggle("hidden", !present.length);
  gen.targets = gen.targets.filter(y => present.indexOf(y) >= 0 && !isLockedYear(y));
  box.innerHTML = present.map(y => '<label><input type="checkbox" value="' + y + '"' + (gen.targets.indexOf(y) >= 0 ? " checked" : "") + (gen.running ? " disabled" : "") + "> Year " + y +
    (isLockedYear(y) ? ' <span class="lock-chip">locked</span>' : "") + "</label>").join(" ");
  const go = document.getElementById("gen-targets-go");
  if (go) go.disabled = gen.running || !gen.targets.length;
}
function renderGenPanel() {
  const p = ensureGenPanel();
  if (!p) return;
  p.style.display = readOnly() ? "none" : "";
  if (readOnly()) return;
  renderGenReminders();
  renderGenTargets();
  const present = yearsPresent();
  const wrap = document.getElementById("gen-years-wrap");
  wrap.classList.toggle("hidden", present.length < 2);
  if (present.length < 2) return;
  const note = document.getElementById("gen-years-note");
  if (note) note.textContent = present.filter(isLockedYear).length + " of " + present.length + " LOCKED";
  let html = '<div class="table-wrap"><table class="mini"><tr><th>Year</th><th>Sections</th><th>Periods placed</th><th>Status</th><th></th></tr>';
  present.forEach(function (y) {
    const secs = data.sections.filter(s => yearOfSection(s) === y).length;
    const need = data.requirements.filter(r => reqYear(r) === y).reduce((a, r) => a + r.count, 0);
    const have = data.classes.filter(c => classYear(c) === y).length;
    const locked = isLockedYear(y), prevOk = present.every(k => k >= y || isLockedYear(k)), done = need > 0 && have >= need;
    const dis = gen.running ? " disabled" : "";
    const status = locked ? "Locked" + (lockRecordIn(data.locks, y) && lockRecordIn(data.locks, y).toRaw !== undefined ? " " + lockEndText(lockRecordIn(data.locks, y)) : "") : (done ? "Generated, not locked" : (have ? "Incomplete (" + have + "/" + need + ")" : "Not generated")) + lockExpiredText(y);
    html += "<tr><td>Year " + y + "</td><td>" + secs + "</td><td>" + have + " / " + need + "</td><td>" + escHtml(status) + "</td><td>";   // SEC-002: status can carry a raw lock date text from imported / cloud data
    if (!locked) html += '<button class="btn-blue sm" onclick="generateYear(' + y + ')"' + (prevOk ? dis : " disabled") + ">Generate Year " + y + "</button> ";
    if (!locked) html += '<button class="btn-green sm" onclick="lockYear(' + y + ')"' + (prevOk && done ? dis : " disabled") + ">Lock</button> ";
    if (locked) html += '<button class="btn-gray sm" onclick="unlockYear(' + y + ')"' + dis + ">Unlock / roll back</button> ";
    if (!locked && have) html += '<button class="btn-gray sm" onclick="clearYear(' + y + ')"' + dis + ">Clear</button>";
    html += "</td></tr>";
  });
  document.getElementById("gen-years").innerHTML = html + "</table></div>";
  // year-scope selector for the main button
  const sel = document.getElementById("gen-scope");
  const opts = [{ v: 0, t: "All unlocked years" }].concat(present.filter(y => present.some(k => k <= y && !isLockedYear(k))).map(y => ({ v: y, t: "Up to Year " + y })));
  if (!opts.some(o => o.v === gen.scope)) gen.scope = 0;
  sel.innerHTML = opts.map(o => '<option value="' + o.v + '"' + (o.v === gen.scope ? " selected" : "") + ">" + o.t + "</option>").join("");
  sel.disabled = gen.running;
  const hint = document.getElementById("gen-scope-hint");
  if (hint) hint.textContent = gen.scope ? "Years after Year " + gen.scope + " are not generated or checked in this run (any older classes of those years are cleared). Lock order still applies: locked years never move." : "";
}

// ---------- View ----------
function fillViewItems() {
  const mode = document.getElementById("view-mode").value;
  const select = document.getElementById("view-item");
  const old = select.value;
  const list = data[mode];
  if (list.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = `No ${mode} yet`;
    select.replaceChildren(option);
    return;
  }
  select.innerHTML = list.map(n => `<option>${escHtml(n)}</option>`).join("");
  if (list.includes(old)) select.value = old;
}

function describe(c, mode) {
  const name = c.subject + (c.lab ? " (Lab)" : "");
  const who = teachersOf(c).join(", ");
  if (mode === "sections") return [name, who, c.room];
  if (mode === "teachers") return [name, c.section, c.room];
  return [name, c.section, who];
}

// FIX-11: the classes of ONE timetable (section / faculty / room), bucketed by day then period in a single pass.
// Same members and same order as data.classes.filter(c => matchesItem(c, field, item) && c.day === day && c.period === p), without a full scan per cell.
// Map keys compare like ===, so a class whose day is not a string or whose period is not the number p is never found, exactly as before.
function bucketClasses(field, item) {
  const byDay = new Map();
  data.classes.forEach(function (c) {
    if (!matchesItem(c, field, item)) return;
    let byPeriod = byDay.get(c.day);
    if (!byPeriod) { byPeriod = new Map(); byDay.set(c.day, byPeriod); }
    const list = byPeriod.get(c.period);
    if (list) list.push(c); else byPeriod.set(c.period, [c]);
  });
  return function (day, p) { const m = byDay.get(day), l = m && m.get(p); return l || []; };
}

function renderTable() {
  const mode = document.getElementById("view-mode").value;
  const item = document.getElementById("view-item").value;
  const field = fieldOf[mode];
  const L = lunch(), P = periods();

  const label = { sections: "Section", teachers: "Faculty", rooms: "Room" }[mode];
  const title = item ? "Timetable - " + label + ": " + item + " (Semester " + dataSem + ")" : "";
  document.getElementById("print-title").textContent = title;
  document.getElementById("screen-title").textContent = title;

  let html = '<tr><th scope="col">Day</th>';
  for (let p = 1; p <= P; p++) {
    html += `<th scope="col">P${p}</th>`;
    if (p === L) html += `<th scope="col" class="lunch">Lunch</th>`;
  }
  html += "</tr>";

  const at = bucketClasses(field, item);
  days.forEach(function (day) {
    html += `<tr><th scope="row">${day}</th>`;
    for (let p = 0; p < P; p++) {
      const found = at(day, p);
      if (found.length) {
        const first = found[0];
        const locked = found.some(isLockedClass);
        const canDrag = mode === "sections" && !readOnly() && found.length === 1 && !first.lab && !first.group && !locked;
        let tip = "";
        if (first.lab) tip = "Lab blocks are moved by generating again";
        else if (first.group) tip = "Same-time group classes are moved by generating again";
        if (locked) tip = "This year is locked";
        const bg = safeCellColor(found.length > 1 ? CELL_GREY : colorFor(first.subject));
        html += `<td class="cell${canDrag ? " draggable" : ""}" data-day="${day}" data-p="${p}"${canDrag ? ' draggable="true"' : ""}${tip ? ' title="' + escHtml(tip) + '"' : ""} style="background:${bg}">`;
        found.forEach(function (c, idx) {
          const d = describe(c, mode);
          html += `<div${idx ? ' style="border-top:1px solid #cbd5e1;margin-top:4px;padding-top:4px"' : ""}><b>${escHtml(d[0])}</b><small>${escHtml(d[1])}</small><small>${escHtml(d[2])}</small>`;
          if (mode === "sections" && !readOnly()) {
            html += isLockedClass(c) ? `<small class="no-print">🔒 locked</small>` : `<button class="del" data-del="1" data-day="${day}" data-p="${p}" data-subject="${escHtml(c.subject)}">Delete</button>`;
          }
          html += "</div>";
        });
        html += "</td>";
      } else {
        html += `<td class="slot" data-day="${day}" data-p="${p}"></td>`;
      }
      if (p + 1 === L) html += `<td class="lunch">L</td>`;
    }
    html += "</tr>";
  });
  document.getElementById("timetable").innerHTML = html;
  renderScorecard();
}

// ---------- Optimisation scorecard (0-100) ----------
function gapsOf(list) {
  if (list.length < 2) return 0;
  let lo = Infinity, hi = -Infinity;
  list.forEach(x => { if (x < lo) lo = x; if (x > hi) hi = x; });
  return (hi - lo + 1) - list.length;
}
// FIX-11: one pass over the classes -> Map(section -> classes) and Map(teacher -> classes), each in original order.
// A class that lists the same teacher twice is stored once for that teacher, like teachersOf(c).indexOf(t) >= 0 counted it once.
function indexClasses(classes) {
  const bySection = new Map(), byTeacher = new Map();
  classes.forEach(function (c) {
    let l = bySection.get(c.section); if (!l) { l = []; bySection.set(c.section, l); } l.push(c);
    const seen = new Set();
    teachersOf(c).forEach(function (t) {
      if (seen.has(t)) return; seen.add(t);
      let m = byTeacher.get(t); if (!m) { m = []; byTeacher.set(t, m); } m.push(c);
    });
  });
  return { bySection: bySection, byTeacher: byTeacher };
}
function computeScorecard() {
  const classes = data.classes;
  if (!classes.length || !data.sections.length) return null;
  const idx = indexClasses(classes), none = [];
  const P = periods(), slots = days.length * P;
  let secGaps = 0, lateStart = 0, activeDays = 0, stdSum = 0;
  data.sections.forEach(function (sec) {
    const counts = [], mineS = idx.bySection.get(sec) || none;
    days.forEach(function (d) {
      const ps = mineS.filter(c => c.day === d && !c.activity).map(c => c.period);
      counts.push(ps.length);
      if (ps.length) { activeDays++; if (Math.min.apply(null, ps) > 0) lateStart++; secGaps += gapsOf(ps); }
    });
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    stdSum += Math.sqrt(counts.reduce((a, c) => a + (c - mean) * (c - mean), 0) / counts.length);
  });
  let facGaps = 0, busy = 0;
  const load = [];
  data.teachers.forEach(function (t) {
    const mine = idx.byTeacher.get(t) || none;
    if (!mine.length) return;
    busy++; load.push(mine.length);
    days.forEach(d => { facGaps += gapsOf(mine.filter(c => c.day === d).map(c => c.period)); });
  });
  const roomSlots = {};
  classes.forEach(c => { if (c.room) roomSlots[c.room + "|" + c.day + "|" + c.period] = 1; });
  const roomsUsed = {};
  classes.forEach(c => { if (c.room) roomsUsed[c.room] = 1; });
  const nRooms = Object.keys(roomsUsed).length;
  const n = data.sections.length;
  const pen = {
    gaps: Math.min(40, secGaps / n * 4),
    faculty: Math.min(20, facGaps / Math.max(1, busy) * 2),
    balance: Math.min(25, stdSum / n * 12),
    start: Math.min(15, lateStart / n * 3)
  };
  return {
    score: Math.round(100 - pen.gaps - pen.faculty - pen.balance - pen.start),
    secGaps: secGaps, facGaps: facGaps, lateStart: lateStart, activeDays: activeDays, std: stdSum / n,
    roomUse: nRooms ? Math.round(Object.keys(roomSlots).length / (nRooms * slots) * 100) : 0,
    loadMin: load.length ? Math.min.apply(null, load) : 0, loadMax: load.length ? Math.max.apply(null, load) : 0, pen: pen
  };
}
function renderScorecard() {
  const box = document.getElementById("scorecard");
  if (!box) return;
  const r = computeScorecard();
  if (!r) { box.innerHTML = ""; return; }
  const cls = r.score >= 80 ? "good" : (r.score >= 60 ? "fair" : "poor");
  const card = (key, big, text) => `<div data-metric="${key}" role="button" tabindex="0" title="Click for the full breakdown"><b>${big}</b><span>${text}</span></div>`;
  box.innerHTML = `<div class="score-main ${cls}" data-metric="score" role="button" tabindex="0" title="Click to see how the score is calculated"><b>${r.score}</b><span>/ 100<br>Timetable quality</span></div>
    <div class="score-grid">
      ${card("secGaps", r.secGaps, "free periods inside student days")}
      ${card("facGaps", r.facGaps, "free periods inside faculty days")}
      ${card("spread", r.std.toFixed(2), "day-to-day spread (lower is more even)")}
      ${card("lateStart", r.lateStart + "/" + r.activeDays, "days not starting at P1")}
      ${card("roomUse", r.roomUse + "%", "room utilisation")}
      ${card("load", r.loadMin + "–" + r.loadMax, "faculty periods per week (min–max)")}
    </div>`;
}

// ---------- Full breakdown of a metric card (floating window) ----------
function scoreDetails() {
  const classes = data.classes, P = periods(), slots = days.length * P;
  const idx = indexClasses(classes), none = [];
  const sections = data.sections.map(function (s) {
    let gaps = 0, late = 0, active = 0;
    const counts = [], mineS = idx.bySection.get(s) || none;
    days.forEach(function (d) {
      const ps = mineS.filter(c => c.day === d && !c.activity).map(c => c.period);
      counts.push(ps.length);
      if (ps.length) { active++; if (Math.min.apply(null, ps) > 0) late++; gaps += gapsOf(ps); }
    });
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    const std = Math.sqrt(counts.reduce((a, c) => a + (c - mean) * (c - mean), 0) / counts.length);
    return { name: s, gaps: gaps, late: late, active: active, std: std, counts: counts };
  });
  const faculty = [];
  data.teachers.forEach(function (t) {
    const mine = idx.byTeacher.get(t) || none;
    if (!mine.length) return;
    let gaps = 0;
    days.forEach(d => { gaps += gapsOf(mine.filter(c => c.day === d).map(c => c.period)); });
    const meta = (data.facultyMeta || {})[t] || {};
    faculty.push({ name: t, periods: mine.length, gaps: gaps, min: meta.min, max: meta.max });
  });
  const roomSlots = {};
  classes.forEach(function (c) { if (c.room) (roomSlots[c.room] = roomSlots[c.room] || {})[c.day + "|" + c.period] = 1; });
  const rooms = Object.keys(roomSlots).map(n => ({ name: n, used: Object.keys(roomSlots[n]).length, pct: Math.round(Object.keys(roomSlots[n]).length / slots * 100) }));
  return { sections: sections, faculty: faculty, rooms: rooms, slots: slots };
}

function metricBreakdown(key) {
  const r = computeScorecard();
  if (!r) return null;
  const d = scoreDetails();
  const table = (head, rows) => "<div class='table-wrap'><table class='mini'><tr>" + head.map(h => "<th>" + escHtml(h) + "</th>").join("") + "</tr>" +
    rows.map(row => "<tr>" + row.map(x => "<td>" + escHtml(x) + "</td>").join("") + "</tr>").join("") + "</table></div>";
  const byDesc = (arr, f) => arr.slice().sort((a, b) => f(b) - f(a) || String(a.name).localeCompare(String(b.name)));
  const n = data.sections.length;
  if (key === "score") {
    const p = r.pen;
    return { title: "Timetable quality: " + r.score + " / 100",
      html: "<p class='hint'>The score starts at 100 and loses points for four things. A higher score means fewer gaps and a more even week.</p>" +
        table(["Penalty", "Points lost", "Most it can lose", "How it is measured"], [
          ["Free periods inside student days", p.gaps.toFixed(1), "40", r.secGaps + " gaps over " + n + " sections (4 points per average gap)"],
          ["Free periods inside faculty days", p.faculty.toFixed(1), "20", r.facGaps + " gaps (2 points per average gap per working faculty)"],
          ["Uneven days", p.balance.toFixed(1), "25", "average spread " + r.std.toFixed(2) + " (12 points per unit)"],
          ["Days not starting at P1", p.start.toFixed(1), "15", r.lateStart + " late starts over " + n + " sections (3 points per average)"]]) +
        "<p><b>100 − " + (p.gaps + p.faculty + p.balance + p.start).toFixed(1) + " = " + r.score + "</b>. 80 or more is good, 60 to 79 is fair, below 60 is poor.</p>" };
  }
  if (key === "secGaps") return { title: "Free periods inside student days: " + r.secGaps, html: "<p class='hint'>A free period is an empty period between two classes of the same section on the same day. Sections with the most gaps first.</p>" +
    table(["Section", "Free periods", "Days with classes"], byDesc(d.sections, x => x.gaps).map(x => [x.name, x.gaps, x.active])) };
  if (key === "facGaps") return { title: "Free periods inside faculty days: " + r.facGaps, html: "<p class='hint'>Empty periods between two classes of the same faculty member on one day. Faculty with the most gaps first.</p>" +
    table(["Faculty", "Free periods", "Periods per week"], byDesc(d.faculty, x => x.gaps).map(x => [x.name, x.gaps, x.periods])) };
  if (key === "spread") return { title: "Day-to-day spread: " + r.std.toFixed(2), html: "<p class='hint'>How unevenly each section's classes are spread over the week (lower is more even). The last columns show classes per day.</p>" +
    table(["Section", "Spread"].concat(days), byDesc(d.sections, x => x.std).map(x => [x.name, x.std.toFixed(2)].concat(x.counts))) };
  if (key === "lateStart") return { title: "Days not starting at P1: " + r.lateStart + " of " + r.activeDays, html: "<p class='hint'>Days when a section's first class is later than period 1. Sections with the most late starts first.</p>" +
    table(["Section", "Late-start days", "Days with classes"], byDesc(d.sections, x => x.late).map(x => [x.name, x.late, x.active])) };
  if (key === "roomUse") return { title: "Room utilisation: " + r.roomUse + "%", html: "<p class='hint'>Share of the " + d.slots + " weekly slots in which each room is in use. Busiest rooms first.</p>" +
    table(["Room", "Slots used", "Utilisation"], byDesc(d.rooms, x => x.used).map(x => [x.name, x.used + " / " + d.slots, x.pct + "%"])) };
  if (key === "load") return { title: "Faculty periods per week: " + r.loadMin + "–" + r.loadMax, html: "<p class='hint'>Periods each working faculty member teaches, against their Min and Max hours where those were given. Busiest first.</p>" +
    table(["Faculty", "Periods", "Min", "Max", "Check"], byDesc(d.faculty, x => x.periods).map(function (x) {
      const check = x.min != null && x.periods < x.min ? "Below minimum" : (x.max != null && x.periods > x.max ? "Above maximum" : (x.min != null || x.max != null ? "OK" : ""));
      return [x.name, x.periods, x.min == null ? "" : x.min, x.max == null ? "" : x.max, check];
    })) };
  return null;
}

let metricReturnFocus = null;
function ensureMetricModal() {
  let m = document.getElementById("metric-modal");
  if (m) return m;
  m = document.createElement("div");
  m.id = "metric-modal"; m.className = "modal hidden"; m.setAttribute("role", "dialog"); m.setAttribute("aria-modal", "true"); m.setAttribute("aria-labelledby", "metric-modal-title");
  m.innerHTML = '<div class="modal-back" data-metric-close="1"></div><div class="modal-box"><div class="modal-head"><h2 id="metric-modal-title"></h2>' +
    '<button type="button" class="btn-gray sm" data-metric-close="1">✕ Close</button></div><div id="metric-modal-body"></div></div>';
  document.body.appendChild(m);
  return m;
}
function openMetric(key) {
  const b = metricBreakdown(key);
  if (!b) return;
  const m = ensureMetricModal();
  metricReturnFocus = document.activeElement;
  document.getElementById("metric-modal-title").textContent = b.title;
  document.getElementById("metric-modal-body").innerHTML = b.html;
  m.classList.remove("hidden");
  const close = m.querySelector("button[data-metric-close]");
  if (close) close.focus();
}
function closeMetric() {
  const m = document.getElementById("metric-modal");
  if (!m || m.classList.contains("hidden")) return false;
  m.classList.add("hidden");
  if (metricReturnFocus && metricReturnFocus.focus && metricReturnFocus.isConnected) metricReturnFocus.focus();
  metricReturnFocus = null;
  return true;
}

// ---------- Clash rules shared by drag-and-drop and "Add a class" ----------
function sameGroupSlot(a, b) { return !!a.group && a.group === b.group && a.section === b.section; }

// Why `cls` cannot sit at (day, p) next to the classes in `others`; null when it can.
function slotProblem(cls, day, p, others) {
  const mine = teachersOf(cls);
  for (const c of others) {
    if (c.day !== day || c.period !== p) continue;
    const together = sameGroupSlot(c, cls);                  // electives of one group share the section and its room
    if (c.section === cls.section && !together) return cls.section + " already has a class then";
    if (cls.room && c.room === cls.room && !together) return cls.room + " is used by " + c.section + " then";
    const cs = teachersOf(c), t = mine.find(x => cs.indexOf(x) >= 0);
    if (t) return t + " is teaching " + c.section + " then";
  }
  const pc = prefCheck({ teachers: mine }, day, p, 1, others);
  if (pc.hard) return "a mandatory rule for " + pc.who.join(", ") + " would be broken";
  return null;
}

// ---------- Drag and drop: move or swap a class with live clash checks ----------
function moveClass(section, fd, fp, td, tp) {
  if (readOnly()) return;
  if (fd === td && fp === tp) return;
  const here = data.classes.filter(c => c.section === section && c.day === fd && c.period === fp);
  if (here.length !== 1) { say("Only a single class can be dragged.", false); return; }
  const a = here[0];
  if (isLockedClass(a)) { say("Year " + classYear(a) + " is locked. Unlock it to move its classes.", false); return; }
  if (a.lab) { say("Lab blocks cannot be dragged. Generate again to move them.", false); return; }
  if (a.group) { say("Same-time group classes cannot be dragged. Generate again to move them.", false); return; }
  const there = data.classes.filter(c => c.section === section && c.day === td && c.period === tp);
  if (there.length > 1) { say("That slot holds a same-time group.", false); return; }
  const b = there[0] || null;
  if (b && (b.lab || b.group)) { say("That slot belongs to a " + (b.lab ? "lab block" : "same-time group") + ".", false); return; }
  if (b && isLockedClass(b)) { say("That slot belongs to a locked year.", false); return; }

  const others = data.classes.filter(c => c !== a && c !== b);
  const aMoved = Object.assign({}, a, { day: td, period: tp });
  const bMoved = b ? Object.assign({}, b, { day: fd, period: fp }) : null;
  let err = slotProblem(a, td, tp, bMoved ? others.concat([bMoved]) : others);
  if (!err && b) err = slotProblem(b, fd, fp, others.concat([aMoved]));
  if (err) { say("Not moved: " + err + ".", false); return; }
  a.day = td; a.period = tp;
  if (b) { b.day = fd; b.period = fp; }
  save();
  refresh();
  say(b ? "Swapped the two classes." : "Class moved.", true);
}
(function () {
  const table = document.getElementById("timetable");
  let drag = null;
  table.addEventListener("dragstart", function (e) {
    const td = e.target.closest("td[data-day]");
    if (!td || !td.draggable) return;
    drag = { day: td.getAttribute("data-day"), p: Number(td.getAttribute("data-p")), section: document.getElementById("view-item").value };
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", "class"); } catch (x) { kitsIgnore(x); }
  });
  table.addEventListener("dragover", function (e) {
    if (!drag) return;
    const td = e.target.closest("td[data-day]");
    if (td) { e.preventDefault(); table.querySelectorAll(".drop-here").forEach(x => x.classList.remove("drop-here")); td.classList.add("drop-here"); }
  });
  table.addEventListener("drop", function (e) {
    const td = e.target.closest("td[data-day]");
    if (!drag || !td) return;
    e.preventDefault();
    const d = drag; drag = null;
    moveClass(d.section, d.day, d.p, td.getAttribute("data-day"), Number(td.getAttribute("data-p")));
  });
  table.addEventListener("dragend", function () { drag = null; table.querySelectorAll(".drop-here").forEach(x => x.classList.remove("drop-here")); });
  table.addEventListener("click", function (e) {
    const b = e.target.closest("button[data-del]");
    if (b) removeClass(b.getAttribute("data-day"), Number(b.getAttribute("data-p")), b.getAttribute("data-subject"));
  });
})();

document.getElementById("view-mode").addEventListener("change", function () { fillViewItems(); renderTable(); });
document.getElementById("view-item").addEventListener("change", renderTable);

// ---------- Manual editing ----------
function addClass() {
  if (readOnly()) { say("Only the administrator can edit the timetable.", false); return; }
  const section = document.getElementById("sel-sections").value;
  const subject = document.getElementById("sel-subjects").value;
  const teacher = document.getElementById("sel-teachers").value;
  const room = document.getElementById("sel-rooms").value;
  const day = document.getElementById("day").value;
  const period = Number(document.getElementById("period").value);

  if (!section || !subject || !teacher || !room) { say("Add a section, subject, faculty and room first.", false); return; }
  const year = yearOfSection(section);
  if (isLockedYear(year)) { say("Year " + year + " is locked. Unlock it to add classes.", false); return; }

  const cls = { section, subject, teacher, teachers: [teacher], room, day, period, lab: false, activity: false };
  if (year) cls.year = year;
  const err = slotProblem(cls, day, period, data.classes);
  if (err) { say((/mandatory rule/.test(err) ? "Not added: " : "Clash! ") + err + ".", false); return; }
  const soft = prefCheck(cls, day, period, 1, data.classes).soft;

  data.classes.push(cls);
  save();
  refresh();
  say(soft ? "Class added, but it goes against a preferred (non-mandatory) faculty rule." : "Class added.", true);
}

// The rows of the one lab block that contains `row`. Rows must match on section, day, subject, room and faculty,
// be next to each other, and (when the requirement says how long a block is) fall in the same block-length slice.
// Other labs of the same section on that day (another batch, or the same subject name elsewhere) are never touched.
function labBlockOf(row) {
  const key = c => [c.section, c.day, c.subject, c.room || "", teachersOf(c).slice().sort().join("|")].join("\u0001");
  const k = key(row);
  const same = data.classes.filter(c => c.lab && key(c) === k).sort((a, b) => a.period - b.period);
  let run = [], cur = [];
  same.forEach(function (c) {
    if (cur.length && c.period !== cur[cur.length - 1].period + 1) cur = [];
    cur.push(c);
    if (cur.indexOf(row) >= 0) run = cur;
  });
  if (!run.length) return [row];
  const req = data.requirements.filter(r => r.type === "Lab" && r.section === row.section && r.subject === row.subject)[0];
  const len = req ? (req.len || 2) : 0;
  if (!len || run.length <= len) return run;
  const start = Math.floor((row.period - run[0].period) / len) * len;     // blocks of this lab sit back to back: take only this one
  return run.slice(start, start + len);
}

function removeClass(day, period, subject) {
  if (readOnly()) return;
  const section = document.getElementById("view-item").value;
  const target = data.classes.find(c => c.section === section && c.day === day && c.period === period && (subject == null || c.subject === subject));
  if (!target) return;
  if (isLockedClass(target)) { say("Year " + classYear(target) + " is locked. Unlock it to delete its classes.", false); return; }
  if (target.lab) {                                        // a lab is one block: remove only the periods of that block
    const block = labBlockOf(target);
    data.classes = data.classes.filter(c => block.indexOf(c) < 0);
  } else {
    data.classes = data.classes.filter(c => c !== target);
  }
  save();
  refresh();
}

// ---------- Downloads ----------
function download(name, text, type) {
  const blob = new Blob([text], { type: type || "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = semFile(name);
  a.click();
  URL.revokeObjectURL(a.href);
}


// Spreadsheet programs run a cell that starts with = + - @ (or a tab / carriage return) as a formula. Both the raw and the trimmed text are checked,
// because a leading space or line break would otherwise hide the trigger character. Such cells get a leading ' so they stay plain text.
const CSV_FORMULA_START = /^[=+\-@\t\r]/;
function csvCell(t) {
  let s = String(t == null ? "" : t);
  if (CSV_FORMULA_START.test(s) || CSV_FORMULA_START.test(s.trim())) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function exportView() {
  const mode = document.getElementById("view-mode").value;
  const item = document.getElementById("view-item").value;
  if (!item) { say("Nothing to export yet.", false); return; }
  const field = fieldOf[mode];
  const header = ["Day"].concat(Array.from({ length: periods() }, (_, i) => "Period " + (i + 1)));
  const lines = [header.map(csvCell).join(",")];
  const at = bucketClasses(field, item);
  days.forEach(function (day) {
    const row = [day];
    for (let p = 0; p < periods(); p++) {
      const f = at(day, p);
      row.push(f.map(c => describe(c, mode).join(" / ")).join("  |  "));
    }
    lines.push(row.map(csvCell).join(","));
  });
  download("timetable-" + item + ".csv", lines.join("\n"));
  say("Exported " + item + ".", true);
}

// ---------- Export: one menu, one window ----------
function modeLabel(mode) { return { sections: "Section", teachers: "Faculty", rooms: "Room" }[mode] || mode; }

// A timetable drawn for paper: no buttons, no drag handles
function staticTableInner(mode, item) {
  const field = fieldOf[mode], L = lunch(), P = periods();
  let html = '<tr><th scope="col">Day</th>';
  for (let p = 1; p <= P; p++) { html += '<th scope="col">P' + p + "</th>"; if (p === L) html += '<th scope="col" class="lunch">Lunch</th>'; }
  html += "</tr>";
  const at = bucketClasses(field, item);
  days.forEach(function (day) {
    html += '<tr><th scope="row">' + day + "</th>";
    for (let p = 0; p < P; p++) {
      const found = at(day, p);
      if (found.length) {
        html += '<td class="cell" style="background:' + safeCellColor(found.length > 1 ? CELL_GREY : colorFor(found[0].subject)) + '">';
        found.forEach(function (c, idx) {
          const d = describe(c, mode);
          html += "<div" + (idx ? ' style="border-top:1px solid #cbd5e1;margin-top:4px;padding-top:4px"' : "") + "><b>" + escHtml(d[0]) + "</b><small>" + escHtml(d[1]) + "</small><small>" + escHtml(d[2]) + "</small></div>";
        });
        html += "</td>";
      } else html += '<td class="slot"></td>';
      if (p + 1 === L) html += '<td class="lunch">L</td>';
    }
    html += "</tr>";
  });
  return html;
}

// All timetables in one print / Save-as-PDF job, one per page
function ensurePrintRoot() {
  let r = document.getElementById("print-root");
  if (!r) { r = document.createElement("div"); r.id = "print-root"; r.setAttribute("aria-hidden", "true"); document.body.appendChild(r); }
  return r;
}
function printBatch(mode, items) {
  if (!items.length) { say("Choose at least one timetable.", false); return; }
  const root = ensurePrintRoot();
  root.innerHTML = items.map(it =>
    '<section class="print-page"><div class="print-head"><img src="banner.png" alt="" onerror="this.style.display=\'none\'"><p>' + escHtml("Timetable - " + modeLabel(mode) + ": " + it + " (Semester " + dataSem + ")") + "</p></div>" +
    '<div class="table-wrap"><table class="print-table">' + staticTableInner(mode, it) + "</table></div></section>").join("");
  document.body.classList.add("printing-batch");
  let finished = false;
  const cleanup = function () {
    if (finished) return; finished = true;
    document.body.classList.remove("printing-batch"); root.innerHTML = "";
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  setTimeout(cleanup, 300000);                              // browsers that never report "afterprint"
  setTimeout(function () { window.print(); }, 60);
}

function xlsxSafe(v) {
  return typeof v === "string" && (CSV_FORMULA_START.test(v) || CSV_FORMULA_START.test(v.trim())) ? "'" + v : v;
}
function exportExcelFor(mode, items, filename) {
  if (!items.length) { say("Choose at least one timetable.", false); return; }
  if (typeof XLSX === "undefined") { say("The Excel library did not load. Connect to the internet and refresh the page, or use Print / PDF.", false); return; }
  const field = fieldOf[mode], wb = XLSX.utils.book_new(), used = {};
  items.forEach(function (it) {
    const rows = [["Day"].concat(Array.from({ length: periods() }, (_, i) => "Period " + (i + 1)))];
    days.forEach(function (day) {
      const row = [day];
      for (let p = 0; p < periods(); p++) {
        const f = data.classes.filter(c => matchesItem(c, field, it) && c.day === day && c.period === p);
        row.push(f.map(c => describe(c, mode).filter(Boolean).join(" / ")).join("  |  "));
      }
      rows.push(row);
    });
    const ws = XLSX.utils.aoa_to_sheet(rows.map(r => r.map(xlsxSafe)));
    ws["!cols"] = [{ wch: 8 }].concat(Array.from({ length: periods() }, () => ({ wch: 26 })));
    let name = String(it).replace(/[\\\/\?\*\[\]:]/g, "_").slice(0, 31) || "Sheet", n = 1;
    while (used[name.toLowerCase()]) { n++; name = name.slice(0, 28) + "~" + n; }     // sheet names must be unique
    used[name.toLowerCase()] = 1;
    XLSX.utils.book_append_sheet(wb, ws, name);
  });
  XLSX.writeFile(wb, semFile(filename));
  say("Excel file downloaded.", true);
}

// (kept for any old button) all sections as one Excel file
function exportExcel() {
  if (data.classes.length === 0) { say("Generate a timetable first.", false); return; }
  if (typeof XLSX === "undefined") {
    const lines = ["Section,Day,Period,Subject,Teacher,Room"];
    data.classes.forEach(c => lines.push([c.section, c.day, c.period + 1, c.subject, teachersOf(c).join("; "), c.room].map(csvCell).join(",")));
    download("timetable-all-classes.csv", lines.join("\n"));
    say("Excel library not loaded, so a CSV file was downloaded instead.", true);
    return;
  }
  exportExcelFor("sections", data.sections, "timetable-all-sections.xlsx");
}

function showTimetableFor(mode, item) {
  showPage("view");
  document.getElementById("view-mode").value = mode;
  fillViewItems();
  document.getElementById("view-item").value = item;
  renderTable();
}

// ----- the Export menu (dropdown) -----
function closeExportMenu() {
  const list = document.getElementById("export-list"), tg = document.getElementById("export-toggle");
  if (list) list.classList.add("hidden");
  if (tg) tg.setAttribute("aria-expanded", "false");
}
function toggleExportMenu() {
  const list = document.getElementById("export-list"), tg = document.getElementById("export-toggle");
  if (!list || !tg) return;
  const open = list.classList.contains("hidden");
  list.classList.toggle("hidden", !open);
  tg.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) { const first = list.querySelector("button"); if (first) first.focus(); }
}

// ----- the Export window -----
const EX = { kind: null, returnFocus: null };
function ensureExportModal() {
  let m = document.getElementById("export-modal");
  if (m) return m;
  m = document.createElement("div");
  m.id = "export-modal"; m.className = "modal hidden"; m.setAttribute("role", "dialog"); m.setAttribute("aria-modal", "true"); m.setAttribute("aria-labelledby", "export-modal-title");
  m.innerHTML = '<div class="modal-back" data-ex="close"></div><div class="modal-box export-box"><div class="modal-head"><h2 id="export-modal-title"></h2>' +
    '<button type="button" class="btn-gray sm" data-ex="close">✕ Close</button></div><div id="export-modal-body"></div></div>';
  document.body.appendChild(m);
  return m;
}
function exportButtons(list) {
  const label = { print: "Print / Save as PDF", excel: "Download Excel", csv: "Download CSV", show: "Show on screen" }, cls = { print: "btn-green", excel: "btn-blue", csv: "btn-gray", show: "btn-gray" };
  return '<div class="form export-actions">' + list.map(k => '<button type="button" class="' + cls[k] + '" data-ex="' + k + '">' + label[k] + "</button>").join("") + "</div>";
}
function renderExportBody() {
  const body = document.getElementById("export-modal-body"), title = document.getElementById("export-modal-title");
  const kind = EX.kind;
  if (kind === "current") {
    const mode = document.getElementById("view-mode").value, item = document.getElementById("view-item").value;
    title.textContent = "Export current timetable";
    body.innerHTML = item ? '<p>' + escHtml(modeLabel(mode) + ": " + item) + '</p><p class="hint">This is the timetable shown on the Timetable page.</p>' + exportButtons(["print", "excel", "csv"])
                          : '<p class="hint">Nothing is selected on the Timetable page yet.</p>';
  } else if (kind === "all") {
    title.textContent = "Export all sections timetable";
    body.innerHTML = "<p>" + data.sections.length + ' sections, one timetable per page.</p><p class="hint">Print / Save as PDF gives a print-ready file with every section. Excel gives one sheet per section.</p>' + exportButtons(["print", "excel"]);
  } else if (kind === "selected") {
    const mode = (document.getElementById("export-pick-mode") || {}).value || "sections";
    title.textContent = "Export selected timetables";
    body.innerHTML = '<div class="form"><b>Timetables for</b> <select id="export-pick-mode"><option value="sections">Sections</option><option value="teachers">Faculty</option><option value="rooms">Rooms</option></select>' +
      ' <button type="button" class="btn-gray sm" data-ex="all-on">Select all</button> <button type="button" class="btn-gray sm" data-ex="all-off">Clear</button></div>' +
      '<div id="export-pick-list" class="export-pick"></div><p class="hint" id="export-pick-count"></p>' + exportButtons(["print", "excel"]);
    document.getElementById("export-pick-mode").value = mode;
    fillExportPicker();
  } else {
    title.textContent = "Student / Faculty view";
    const opts = '<optgroup label="Students (sections)">' + data.sections.map(s => '<option value="sections|' + escHtml(s) + '">' + escHtml(s) + "</option>").join("") + "</optgroup>" +
                 '<optgroup label="Faculty">' + data.teachers.map(t => '<option value="teachers|' + escHtml(t) + '">' + escHtml(t) + "</option>").join("") + "</optgroup>";
    body.innerHTML = '<p class="hint">Students choose their section; faculty choose their name. The same list serves both.</p><div class="form"><select id="export-audience">' + opts + "</select></div>" +
      exportButtons(["show", "print", "excel"]);
  }
}
function fillExportPicker() {
  const mode = document.getElementById("export-pick-mode").value, list = document.getElementById("export-pick-list");
  list.innerHTML = data[mode].map((n, i) => '<label class="tick"><input type="checkbox" data-pick="' + i + '" checked> ' + escHtml(n) + "</label>").join("") || '<p class="hint">None yet.</p>';
  updatePickCount();
}
function pickedItems() {
  const mode = document.getElementById("export-pick-mode").value;
  return { mode: mode, items: [...document.querySelectorAll("#export-pick-list input[data-pick]")].filter(c => c.checked).map(c => data[mode][Number(c.getAttribute("data-pick"))]) };
}
function updatePickCount() {
  const el = document.getElementById("export-pick-count");
  if (el) el.textContent = pickedItems().items.length + " selected";
}
function openExportModal(kind) {
  if (!data.classes.length) { say("There is no timetable to export yet.", false); return; }
  const m = ensureExportModal();
  EX.kind = kind; EX.returnFocus = document.activeElement;
  renderExportBody();
  m.classList.remove("hidden");
  const f = m.querySelector("#export-modal-body button, #export-modal-body select");
  if (f) f.focus();
}
function closeExportModal() {
  const m = document.getElementById("export-modal");
  if (!m || m.classList.contains("hidden")) return false;
  m.classList.add("hidden");
  if (EX.returnFocus && EX.returnFocus.focus && EX.returnFocus.isConnected) EX.returnFocus.focus();
  EX.returnFocus = null;
  return true;
}
function exportAction(act) {
  const kind = EX.kind;
  if (act === "close") { closeExportModal(); return; }
  if (act === "all-on" || act === "all-off") { document.querySelectorAll("#export-pick-list input[data-pick]").forEach(c => { c.checked = act === "all-on"; }); updatePickCount(); return; }
  let mode, items, file;
  if (kind === "current") {
    mode = document.getElementById("view-mode").value; const it = document.getElementById("view-item").value; items = it ? [it] : []; file = "timetable-" + it + ".xlsx";
    if (act === "csv") { closeExportModal(); exportView(); return; }
  } else if (kind === "all") { mode = "sections"; items = data.sections.slice(); file = "timetable-all-sections.xlsx"; }
  else if (kind === "selected") { const p = pickedItems(); mode = p.mode; items = p.items; file = "timetable-selected-" + mode + ".xlsx"; }
  else {
    const v = (document.getElementById("export-audience").value || "").split("|"); mode = v[0]; items = v.length > 1 ? [v.slice(1).join("|")] : []; file = "timetable-" + (items[0] || "view") + ".xlsx";
    if (act === "show") { if (!items.length) return; closeExportModal(); showTimetableFor(mode, items[0]); return; }
  }
  if (!items.length) { say("Choose at least one timetable.", false); return; }
  if (act === "print") { closeExportModal(); printBatch(mode, items); }
  else if (act === "excel") { exportExcelFor(mode, items, file); closeExportModal(); }
}

// ---------- Faculty workload (a toggle under the timetable) ----------
function toggleWorkload() {
  const box = document.getElementById("workload"), tg = document.getElementById("workload-toggle");
  if (!box || !tg) return;
  const show = box.classList.contains("hidden");
  box.classList.toggle("hidden", !show);
  tg.setAttribute("aria-expanded", show ? "true" : "false");
  tg.textContent = show ? "Faculty workload ▴" : "Faculty workload ▾";
}

// ---------- Wire the new controls (every control is optional, so older pages keep working) ----------
function kitsWireUi() {
  const on = (id, ev, fn) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, fn); };
  on("ctx-semester", "change", async function (e) { const sel = e.target; const ok = await kitsSetSemester(Number(sel.value)); if (!ok) sel.value = String(kitsSem); });
  on("exp-semester", "change", async function (e) { const sel = e.target; const ok = await kitsSetSemester(Number(sel.value)); if (!ok) sel.value = String(kitsSem); syncSemesterUi(); });
  on("reffixed-file", "change", function (e) { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) loadRefFixed(f); });
  on("reffixed-clear", "click", function () { clearRefFixed(true); });
  on("reset-all-btn", "click", kitsFullReset);
  window.addEventListener("storage", function (e) {                    // another tab of this browser wrote this semester's working copy
    if (e.key === storeKey(dataSem) && e.newValue && !readOnly()) say("The Semester " + dataSem + " working copy was changed in another tab of this browser. Reload this page before editing so you do not overwrite that change.", false);
  });
  on("export-toggle", "click", function (e) { e.stopPropagation(); toggleExportMenu(); });
  on("export-list", "click", function (e) {
    const b = e.target.closest("button[data-export]");
    if (!b) return;
    closeExportMenu(); openExportModal(b.getAttribute("data-export"));
  });
  on("workload-toggle", "click", toggleWorkload);
  on("scorecard", "click", function (e) { const c = e.target.closest("[data-metric]"); if (c) openMetric(c.getAttribute("data-metric")); });
  on("scorecard", "keydown", function (e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    const c = e.target.closest("[data-metric]");
    if (c) { e.preventDefault(); openMetric(c.getAttribute("data-metric")); }
  });
  document.addEventListener("click", function (e) {
    if (!e.target.closest("#export-menu")) closeExportMenu();
    const mc = e.target.closest("[data-metric-close]");
    if (mc) { closeMetric(); return; }
    const ex = e.target.closest("#export-modal [data-ex]");
    if (ex) exportAction(ex.getAttribute("data-ex"));
  });
  document.addEventListener("change", function (e) {
    if (e.target && e.target.id === "export-pick-mode") fillExportPicker();
    else if (e.target && e.target.matches && e.target.matches("#export-pick-list input")) updatePickCount();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
      if (closeMetric() || closeExportModal()) { e.preventDefault(); return; }
      closeExportMenu();
    } else if (e.key === "Tab") {                              // keep the keyboard inside an open window
      const m = [...document.querySelectorAll("#metric-modal, #export-modal")].filter(x => !x.classList.contains("hidden"))[0];
      if (!m) return;
      const f = [...m.querySelectorAll("button, select, input, [tabindex]:not([tabindex='-1'])")].filter(x => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
}

function renderWorkload() {
  const box = document.getElementById("workload");
  if (!box) return;
  if (data.teachers.length === 0) { box.innerHTML = "<p class='hint'>No faculty yet.</p>"; return; }
  let html = "<table class='mini'><tr><th>Faculty</th><th>Periods / week</th><th>Min</th><th>Max</th><th>Check</th></tr>";
  const byTeacher = indexClasses(data.classes).byTeacher;
  data.teachers.forEach(function (t) {
    const n = (byTeacher.get(t) || []).length;
    const meta = (data.facultyMeta || {})[t] || {};
    let note = "";
    if (data.classes.length > 0) {
      if (meta.min != null && n < meta.min) note = "Below minimum";
      else if (meta.max != null && n > meta.max) note = "Above maximum";
      else if (meta.min != null || meta.max != null) note = "OK";
    }
    html += `<tr><td>${escHtml(t)}</td><td>${n}</td><td>${meta.min == null ? "" : escHtml(meta.min)}</td><td>${meta.max == null ? "" : escHtml(meta.max)}</td><td>${note}</td></tr>`;
  });
  box.innerHTML = "<div class='table-wrap'>" + html + "</table></div>";
}

function downloadBackup() {
  download("timetable-backup.json", JSON.stringify(data, null, 2), "application/json");
  say("Backup downloaded.", true);
}


function isPlainObject(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
// Returns a short problem text, or "" when the object can safely replace the working copy
function validateBackup(b) {
  if (!isPlainObject(b)) return "the file must hold one timetable object (not a list, a number, null or empty).";
  const lists = ["classes", "sections", "teachers", "rooms", "requirements"];
  let present = 0, i;
  for (i = 0; i < lists.length; i++) {
    if (b[lists[i]] === undefined) continue;
    if (!Array.isArray(b[lists[i]])) return '"' + lists[i] + '" must be a list.';
    present++;
  }
  if (!present) return "it has none of classes, sections, teachers, rooms or requirements.";
  const named = ["sections", "teachers", "rooms"];
  for (i = 0; i < named.length; i++) {
    const bad = (b[named[i]] || []).findIndex(x => !(typeof x === "string" || isPlainObject(x)));
    if (bad >= 0) return '"' + named[i] + '" entry ' + (bad + 1) + " is not valid.";
  }
  const badClass = (b.classes || []).findIndex(c => !(isPlainObject(c) && typeof c.section === "string" && c.section && days.indexOf(c.day) >= 0 && Number.isInteger(c.period) && c.period >= 0 && c.period < 100));
  if (badClass >= 0) return '"classes" entry ' + (badClass + 1) + " needs a section, a working day and a period number.";
  const badReq = (b.requirements || []).findIndex(r => !(isPlainObject(r) && typeof r.section === "string" && r.section && typeof r.subject === "string" && r.subject && Number.isInteger(r.count) && r.count >= 0));
  if (badReq >= 0) return '"requirements" entry ' + (badReq + 1) + " needs a section, a subject and a whole number of periods.";
  if (b.settings !== undefined) {
    const s = b.settings;
    if (!isPlainObject(s) || !Number.isInteger(s.periods) || s.periods < 1 || s.periods > 20) return '"settings" must give periods per day as a whole number from 1 to 20.';
    if (s.lunch !== undefined && !(Number.isInteger(s.lunch) && s.lunch >= 0 && s.lunch < s.periods)) return '"settings" lunch must be 0 or a period number below periods per day.';
  }
  if (b.locks !== undefined) {
    if (!isPlainObject(b.locks)) return '"locks" must be an object.';
    if (Object.keys(b.locks).some(k => !/^[1-9]\d*$/.test(k))) return '"locks" may only name years by number.';
  }
  if (b.semester !== undefined && b.semester !== null && !(b.semester === 1 || b.semester === 2)) return '"semester" must be 1 or 2.';
  if (b.prefs !== undefined && !Array.isArray(b.prefs)) return '"prefs" must be a list.';
  if (b.facultyMeta !== undefined && !isPlainObject(b.facultyMeta)) return '"facultyMeta" must be an object.';
  if (b.sectionMeta !== undefined && !isPlainObject(b.sectionMeta)) return '"sectionMeta" must be an object.';
  return "";
}

function restoreBackup(event) {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  if (readOnly()) { say("Only the administrator can restore a backup.", false); return; }
  if (file.size > 25 * 1024 * 1024) { say("That file is too large to be a timetable backup. Nothing was changed.", false); return; }
  const reader = new FileReader();
  reader.onerror = function () { say("That file could not be read. Nothing was changed.", false); };
  reader.onload = async function () {
    let parsed;
    try { parsed = JSON.parse(reader.result); } catch (e) { say("That file is not a valid backup (it is not readable JSON). Nothing was changed.", false); return; }
    const problem = validateBackup(parsed);
    if (problem) { say("That file is not a valid backup: " + problem + " Nothing was changed.", false); return; }
    const bs = parsed.semester;
    if (bs !== undefined && bs !== null) {
      if (Number(bs) !== kitsSem) { say("This backup is for Semester " + bs + " but you are working on Semester " + kitsSem + ". Switch the semester first. Nothing was changed.", false); return; }
    } else if (kitsSem !== 1) {
      say("This backup does not say which semester it belongs to (it was made by an older version), so it can only be restored into Semester 1. Switch to Semester 1 first. Nothing was changed.", false); return;
    }
    const rSem = kitsSem, rEpoch = semEpoch;
    if (!await appConfirmText("Restoring this backup replaces the working copy of Semester " + rSem + " in this browser (" + ((data.classes && data.classes.length) || 0) + " generated classes, " + ((data.sections && data.sections.length) || 0) + " sections) with the contents of \"" + file.name + "\".\n\nThe published timetable is not changed. Download a backup of the current copy first if you may need it.\n\nReplace the working copy?", { title: "Replace Semester " + rSem + " data?", okLabel: "Replace", danger: true })) { say("Restore cancelled. Nothing was changed.", false); return; }
    if (rEpoch !== semEpoch || rSem !== kitsSem || semSwitching || gen.running || readOnly()) { say("The semester, the session or the generator changed while you were deciding. Nothing was changed.", false); return; }
    const previous = data;
    try { data = parsed; dataSem = kitsSem; fixData(); save(); refresh(); say("Backup restored into Semester " + kitsSem + ".", true); }
    catch (e) {
      data = previous;
      try { fixData(); save(); refresh(); } catch (e2) { kitsIgnore(e2); }
      say("The backup could not be applied. Nothing was changed.", false);
    }
  };
  reader.readAsText(file);
}

// ---------- Refresh ----------
function refresh() {
  syncSemesterUi();
  fillDropdowns();
  renderChecks();
  fillViewItems();
  renderTable();
  renderWorkload();
  renderGenPanel();
}

// ---------- Auto-trim white margins around the banner and logo ----------
function trimImage(img) {
  try {
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;

    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (d[i + 3] > 20 && (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235)) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < x0 || y1 < y0) return;

    const pad = 4;
    x0 = Math.max(0, x0 - pad);
    y0 = Math.max(0, y0 - pad);
    x1 = Math.min(c.width - 1, x1 + pad);
    y1 = Math.min(c.height - 1, y1 + pad);

    const out = document.createElement("canvas");
    out.width = x1 - x0 + 1;
    out.height = y1 - y0 + 1;
    out.getContext("2d").drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    img.src = out.toDataURL("image/png");
  } catch (e) { kitsIgnore(e); }
}

document.querySelectorAll(".banner img, .emblem, .print-head img, .cover-logo").forEach(function (img) {
  function run() {
    if (img.dataset.trimmed || !img.naturalWidth) return;
    img.dataset.trimmed = "1";
    trimImage(img);
  }
  if (img.complete) run(); else img.addEventListener("load", run);
});

// ---------- Admin login and cloud (Supabase) ----------
// The administrator tools work only while this browser is in administrator mode (the Administrator door on the cover page).
// Coordinators and students/faculty never write the working copy.
function adminActive() { return isAdmin && kitsMode === "admin"; }

function applyRole() {
  const ro = readOnly();
  const admin = adminActive();
  document.body.classList.toggle("readonly", ro);
  document.getElementById("nav-generate").style.display = admin ? "" : "none";
  document.getElementById("nav-adminsubs").style.display = admin ? "" : "none";
  // Coordinators see Submissions; administrators see the admin pages; students/faculty see only the timetable
  document.getElementById("nav-submissions").style.display = (cloudConfigured && !admin && kitsMode === "coordinator") ? "" : "none";
  document.getElementById("nav-admin").style.display = (cloudConfigured && admin) ? "" : "none";
  const leave = document.getElementById("side-leave");
  if (leave) leave.textContent = kitsMode === "student" ? "← Back to home" : "Sign out";
  document.getElementById("login-box")?.classList.toggle("hidden", admin);
  document.getElementById("admin-tools")?.classList.toggle("hidden", !admin);
  document.getElementById("admin-status").textContent = admin
    ? "You are logged in as admin. Review department data on the Submitted Data page, then publish the timetable."
    : "Only the admin can publish. Everyone else sees the published timetable.";
  document.getElementById("save-note").textContent = !cloudConfigured ? "● Cloud not set up"
    : (admin ? (roleFails >= 3 ? "● Admin mode · your session may have expired, sign in again" : (roleStale ? "● Admin mode · connection problem, retrying" : "● Admin mode · publish to update the cloud")) : "● Live from cloud · read-only");
  const rz = document.getElementById("reset-zone");
  if (rz) rz.classList.toggle("hidden", !(ALLOW_FULL_RESET && admin));
  syncSemesterUi();
  updateCoverCards();
}

async function fetchCloud(sem) {
  sem = Number(sem || kitsSem);
  if (sem !== 1 && sem !== 2) throw new Error("Invalid semester");
  const res = await sb.from("timetable_state").select("data, updated_at, semester").eq("id", 1).eq("semester", sem).maybeSingle();
  if (res.error) throw res.error;
  if (res.data && Number(res.data.semester) !== sem) throw new Error("The server answered for Semester " + res.data.semester + " instead of Semester " + sem + ".");
  return res.data;
}

// Showing the published timetable never touches the administrator's working copy:
// a late answer is dropped when a newer request exists or the administrator mode has started.
let pubSeq = 0;
async function showPublished() {
  const seq = ++pubSeq, sem = kitsSem;
  try {
    const row = await fetchCloud(sem);
    if (seq !== pubSeq || adminActive() || sem !== kitsSem) return;
    if (row && row.data) {
      const d = kitsFitSemester(row.data, sem);
      if (!d) { data = {}; dataSem = sem; fixData(); refresh(); say("The published copy is not labelled for Semester " + sem + ", so it is not shown.", false); return; }
      data = d; dataSem = sem; fixData(); refresh();
    } else { data = {}; dataSem = sem; fixData(); refresh(); say("The Semester " + sem + " timetable has not been published yet.", false); }
  } catch (e) {
    if (seq === pubSeq && sem === kitsSem) say("Could not load the Semester " + sem + " timetable: " + kitsErr(e), false);
  }
}

// The admin role is decided by the database (user_profiles), never by "someone is logged in".
// Role checks run one after another so two of them can never overwrite each other's answer.
let roleChain = Promise.resolve();
let lastRoleError = "";
let roleStale = false, roleFails = 0, roleRetryTimer = null;
function kitsRefreshRole() {
  roleChain = roleChain.then(doRefreshRole, doRefreshRole);
  return roleChain;
}
// A definite answer (no session, or the database says what the role is) updates the role.
// A failed check (network down, server error) is NOT an answer: the last known role is kept, the page says so, and the check is repeated.
// Nothing is ever downgraded because of a blip, so an administrator never silently loses the ability to save.
async function doRefreshRole() {
  let role = kitsRole, unknown = false;
  lastRoleError = "";
  if (!cloudConfigured) role = null;
  else {
    try {
      const sess = await sb.auth.getSession();
      if (sess.error) throw sess.error;
      if (!sess.data || !sess.data.session) role = null;
      else {
        const r = await sb.rpc("kits_role");
        if (r.error) throw r.error;
        role = typeof r.data === "string" ? r.data : null;
      }
      roleStale = false; roleFails = 0;
    } catch (e) {
      unknown = true; roleStale = true; roleFails++;
      lastRoleError = (e && e.message) || String(e);
    }
  }
  if (!unknown) { kitsRole = role; isAdmin = role === "college_admin"; }
  applyRole();
  if (unknown) scheduleRoleRetry();
}
function scheduleRoleRetry() {
  if (roleRetryTimer) return;
  roleRetryTimer = setTimeout(function () { roleRetryTimer = null; if (roleStale) kitsRefreshRole(); }, 15000);
}
window.addEventListener("online", function () { if (roleStale) kitsRefreshRole(); });
document.addEventListener("visibilitychange", function () { if (!document.hidden && roleStale) kitsRefreshRole(); });

// Runs one action at a time. Buttons that are enabled inside `scope` are switched off meanwhile and restored afterwards.
const BUSY_RUNS = {};
async function busyRun(key, scope, fn) {
  if (BUSY_RUNS[key]) return;
  BUSY_RUNS[key] = true;
  const held = [];
  if (scope) {
    scope.setAttribute("aria-busy", "true");
    scope.querySelectorAll("button").forEach(function (b) { if (!b.disabled) { b.disabled = true; held.push(b); } });
  }
  try { return await fn(); }
  finally {
    held.forEach(function (b) { if (b.isConnected) b.disabled = false; });
    if (scope) scope.removeAttribute("aria-busy");
    BUSY_RUNS[key] = false;
  }
}

async function adminLogin() {
  const email = document.getElementById("admin-email").value.trim();
  const password = document.getElementById("admin-pass").value;
  if (!cloudConfigured) { say("The cloud is not set up yet. Check the Supabase values at the top of script.js.", false); return; }
  if (!email || !password) { say("Enter the admin email and password.", false); return; }
  await busyRun("admin:login", document.getElementById("login-box"), async function () {
    try {
      const res = await sb.auth.signInWithPassword({ email: email, password: password });
      if (res.error) { say("Login failed: " + res.error.message, false); return; }
      document.getElementById("admin-pass").value = "";
      kitsRole = null; isAdmin = false;                       // never carry the previous person's role over to a new sign-in
      await kitsRefreshRole();
      if (!isAdmin) {
        await sb.auth.signOut();
        say(lastRoleError ? "Could not check this account's role: " + lastRoleError : "This login is not a college administrator. Department staff sign in on the Submissions tab.", false);
        return;
      }
      await enterApp("admin");
    } catch (e) { say("Could not sign in: " + ((e && e.message) || e), false); }
  });
}

async function adminLogout() {
  await sb.auth.signOut();
  isAdmin = false; kitsRole = null; cloudStamp = null;
  goCover();
}

// updated_at of the cloud copy this browser last loaded or published (null = not known in this session).
// The check in publishCloud() is a client-side courtesy: another administrator can still publish between the check and the write.
let cloudStamp = null;
const PUBLISH_SKEW_MS = 120000;     // tolerance for clock differences between devices

async function publishCloud() {
  if (!adminActive()) { say("Only the administrator can publish.", false); return; }
  await busyRun("admin:publish", document.getElementById("admin-tools"), async function () {
    try {
      const sem = dataSem;
      if (sem !== kitsSem || semSwitching) { say("The semester is still changing. Nothing was published.", false); return; }
      let cloudRow = null, checkFailed = false;
      try { cloudRow = await fetchCloud(sem); } catch (e) { checkFailed = true; kitsIgnore(e); }
      if (checkFailed) {
        if (!await appConfirmText("Could not check whether the published timetable is newer than your copy.\n\nPublish anyway? This replaces the published timetable.")) { say("Publish cancelled. Nothing was changed.", false); return; }
      } else if (cloudRow && cloudRow.updated_at) {
        const cloudMs = Date.parse(cloudRow.updated_at);
        const baseMs = cloudStamp ? Date.parse(cloudStamp) : readLocalStamp();
        if (isFinite(cloudMs) && cloudMs > (isFinite(baseMs) ? baseMs : 0) + PUBLISH_SKEW_MS &&
            !await appConfirmText("The published timetable was changed at " + new Date(cloudMs).toLocaleString() + ", after the copy you are working from.\n\nPublishing now replaces it with this browser's working copy. (This check is not a lock: if someone publishes at the same moment, the last one wins.)\n\nPublish anyway?")) {
          say("Publish cancelled. Nothing was changed. Use Load from cloud to see the newer version.", false); return;
        }
      }
      const stamp = new Date().toISOString();
      if (sem !== dataSem || data.semester !== sem) { say("The working copy no longer matches Semester " + sem + ". Nothing was published.", false); return; }
      const res = await sb.from("timetable_state").upsert({ id: 1, semester: sem, data: data, updated_at: stamp }, { onConflict: "id,semester" });
      if (res.error) say("Could not publish: " + kitsErr(res.error), false);
      else { cloudStamp = stamp; say("Published! Everyone who opens the website now sees this Semester " + sem + " timetable.", true); }
    } catch (e) { say("Could not publish: " + kitsErr(e), false); }
  });
}

async function loadCloud() {
  if (!adminActive()) { say("Only the administrator can load into the working copy.", false); return; }
  await busyRun("admin:load", document.getElementById("admin-tools"), async function () {
    try {
      const sem = dataSem, ep = semEpoch;
      const row = await fetchCloud(sem);
      if (sem !== dataSem || ep !== semEpoch) { say("The semester changed while loading. Nothing was loaded.", false); return; }
      if (!row || !row.data) { say("Nothing has been published for Semester " + sem + " yet.", false); return; }
      const d = kitsFitSemester(row.data, sem);
      if (!d) { say("The published copy is not labelled for Semester " + sem + ", so it was NOT loaded.", false); return; }
      data = d; fixData(); save(); refresh();
      cloudStamp = row.updated_at || null;
      say("Loaded the published Semester " + sem + " timetable from the cloud.", true);
    } catch (e) {
      say("Could not load: " + kitsErr(e), false);
    }
  });
}

// One place decides what happens when the sign-in state changes (start-up, sign-in, sign-out here or in another tab).
let bootDone = false;
async function kitsBoot() {
  if (bootDone) return;
  bootDone = true;
  sb.auth.onAuthStateChange(function (event) {
    if (event === "TOKEN_REFRESHED" || event === "INITIAL_SESSION") return;
    setTimeout(async function () {            // never wait for Supabase calls inside this callback
      await kitsRefreshRole();
      if (event === "SIGNED_OUT" && (kitsMode === "admin" || kitsMode === "coordinator")) {
        if (typeof window.portalReset === "function") window.portalReset();
        goCover();
        coverError("You were signed out. Please sign in again.");
      }
    }, 0);
  });
  await kitsRefreshRole();
  if (kitsMode === null || kitsMode === "student") await showPublished();     // load the public timetable quietly behind the cover page
}

// Called by portal.js after a coordinator signs out
function kitsAfterCoordinatorLogout() { goCover(); }

// ---------- Cover page: choose Coordinator, Administrator or Student / Faculty ----------
let coverWho = null;   // which login form is open on the cover

function updateCoverCards() {
  const set = (id, text) => { const el = document.querySelector("#" + id + " .role-cta"); if (el) el.textContent = text; };
  set("role-coordinator", kitsRole === "department_staff" ? "Continue →" : "Sign in →");
  set("role-admin", kitsRole === "college_admin" ? "Continue →" : "Sign in →");
}

function coverError(text) { const e = document.getElementById("cover-error"); if (e) e.textContent = text || ""; }

function clearOtpCooldown() {
  if (otpCooldownTimer) { clearInterval(otpCooldownTimer); otpCooldownTimer = null; }
  const btn = document.getElementById("otp-resend");
  if (btn) { btn.disabled = false; btn.textContent = "Resend code"; }
}
function clearPendingSignup() {
  suPending = null;
  try { sessionStorage.removeItem("kitsPendingSignup"); } catch (e) { kitsIgnore(e); }
}

function goCover() {
  kitsMode = null; coverWho = null;
  semEpoch++; semSwitching = false; cloudLocks = null; clearRefFixed(false);        // sign-out / back to home ends the session: late answers and the overlay are dropped
  clearOtpCooldown();
  document.body.classList.add("on-cover");
  document.getElementById("cover-login")?.classList.add("hidden");
  document.getElementById("cover-choose")?.classList.remove("hidden");
  coverShowLogin();
  document.getElementById("cover-form").reset();
  const sf = document.getElementById("cover-signup-form"); if (sf) sf.reset();
  const of = document.getElementById("cover-otp-form"); if (of) of.reset();
  coverError(""); suError(""); otpError("");
  closeSidebar();
  if (typeof window.portalAdminReset === "function") window.portalAdminReset();     // PORT-01: drop the administrator's lists, names and polling state
  applyRole();
  window.scrollTo(0, 0);
  const c = document.getElementById("cover"); if (c) c.scrollTop = 0;
}

async function enterApp(mode) {
  kitsMode = mode;
  pubSeq++;                                   // any public-timetable request still on its way is now stale
  // slide the cover up and the site in
  document.body.classList.add("cover-leaving");
  setTimeout(function () { document.body.classList.remove("cover-leaving"); }, 550);
  document.body.classList.remove("on-cover");
  applyRole();
  if (mode === "admin") {
    // The administrator works on the copy saved in this browser, not on the public timetable that was shown to visitors
    const ep = semEpoch, sem = kitsSem;
    const saved = await kitsLoadSaved(sem);
    if (kitsMode !== "admin" || ep !== semEpoch || sem !== kitsSem) return;         // the person went back to the cover (or changed semester) while the copy was loading
    data = saved || {}; dataSem = sem;
    fixData();
    showPage("adminsubs");
    say("Logged in as administrator.", true);
  } else if (mode === "coordinator") {
    refreshPublishedLocks();
    showPage("submissions");
  } else {
    showPage("view");
    showPublished();
  }
}

async function coverSignOutQuiet() {
  try { if (sb) await sb.auth.signOut(); } catch (e) { kitsIgnore(e); }
  isAdmin = false; kitsRole = null;
  applyRole();
}

async function coverChoose(who) {
  if (who === "student") {
    if (cloudConfigured) await kitsRefreshRole();
    if (kitsRole) await coverSignOutQuiet();          // students and faculty always see the read-only view
    enterApp("student");
    return;
  }
  if (!cloudConfigured) { openCoverLogin(who); coverError("The cloud is not set up yet. Check the Supabase values in script.js and your internet connection."); return; }
  await kitsRefreshRole();
  const want = who === "admin" ? "college_admin" : "department_staff";
  if (kitsRole === want) {                             // already signed in with the right kind of account
    const portalReady = !document.getElementById("portal-user")?.classList.contains("hidden");   // portal.js already loaded this coordinator
    if (who === "coordinator" && !portalReady && typeof portalLoadProfile === "function") {
      try { await portalLoadProfile(); } catch (e) { await coverSignOutQuiet(); openCoverLogin(who); coverError(e.message || String(e)); return; }
    }
    enterApp(who);
    return;
  }
  if (kitsRole) await coverSignOutQuiet();             // signed in with the other kind of account: start clean
  openCoverLogin(who);
}

function openCoverLogin(who) {
  coverWho = who;
  const admin = who === "admin";
  document.getElementById("cover-login-eyebrow").textContent = admin ? "ADMINISTRATOR LOGIN" : "COORDINATOR LOGIN";
  document.getElementById("cover-login-title").textContent = admin ? "Administrator sign in" : "Coordinator sign in";
  document.getElementById("cover-login-note").textContent = admin
    ? "For college administrators. Logins are created by the college administrator."
    : "For department coordinators. Logins are created by the college administrator.";
  coverShowLogin();
  document.getElementById("cover-choose")?.classList.add("hidden");
  document.getElementById("cover-login")?.classList.remove("hidden");
  coverError("");
  const pw = document.getElementById("cover-password");
  pw.type = "password"; document.getElementById("cover-pw-toggle").textContent = "Show";
  document.getElementById("cover-email").focus();
}

function coverBack() {
  const pendEl = document.getElementById("cover-pending");
  const leavingPending = pendEl && !pendEl.classList.contains("hidden");
  coverWho = null;
  clearOtpCooldown();
  clearPendingSignup();
  document.getElementById("cover-login")?.classList.add("hidden");
  document.getElementById("cover-choose")?.classList.remove("hidden");
  coverShowLogin();
  document.getElementById("cover-form").reset();
  const sf = document.getElementById("cover-signup-form"); if (sf) sf.reset();
  const of = document.getElementById("cover-otp-form"); if (of) of.reset();
  if (leavingPending) { coverSignOutQuiet(); }
}

// ===== v8.3 Sign-Up, 6-digit Email OTP & Pending Gate =====
const PENDING_TTL_MS = 30 * 60 * 1000;
let suPending = null;
function kitsClearPendingSignup() {
  clearPendingSignup();
}
let otpCooldownTimer = null;

function coverHideAllForms() {
  ["cover-form", "cover-signup-form", "cover-otp-form", "cover-pending"].forEach(function (id) {
    const el = document.getElementById(id);
    if (el) el.classList.add("hidden");
  });
}
function suError(text) { const e = document.getElementById("su-error"); if (e) e.textContent = text || ""; }
function otpError(text) { const e = document.getElementById("otp-error"); if (e) e.textContent = text || ""; }

function coverShowLogin() {
  suLeaveCompleteMode(true);
  coverHideAllForms();
  document.getElementById("cover-form")?.classList.remove("hidden");
  suError(""); otpError(""); coverError("");
  document.getElementById("cover-login-title").textContent = coverWho === "admin" ? "Administrator sign in" : "Coordinator sign in";
}

// FIND-07: a signed-in, e-mail-verified person whose request was never saved (tab closed or the save failed after the code was accepted)
// has NO user_profiles row and NO access_requests row (kits_my_access().state === "none"). They finish the request here, with the session they
// already have: signUp and verifyOtp are NOT run again. The server still checks the session and email_confirmed_at.
let suCompleteMode = false;
function suSetCompleteMode(on) {
  suCompleteMode = !!on;
  ["su-email", "su-password"].forEach(function (id) {
    const inp = document.getElementById(id); if (!inp) return;
    inp.required = !on;
    inp.classList.toggle("hidden", on);
    const lab = document.querySelector('label[for="' + id + '"]'); if (lab) lab.classList.toggle("hidden", on);
  });
  const btn = document.getElementById("su-submit");
  if (btn) btn.textContent = on ? "Submit access request" : "Send 6-digit verification code";
}
function suLeaveCompleteMode(signOut) {
  if (!suCompleteMode) return;
  suSetCompleteMode(false);
  if (signOut) coverSignOutQuiet();     // leaving the form without finishing: do not keep a half-registered session open
}
async function coverBeginCompleteRequest(email) {
  const saved = loadSuPending();
  const same = saved && saved.otpVerified && saved.fullName && String(saved.email || "").toLowerCase() === String(email || "").toLowerCase() &&
               (saved.role === "admin" || (saved.role === "coordinator" && saved.branchId));
  if (same) {                                            // the details typed earlier are still stored: finish the request with them
    const rr = await sb.rpc("kits_register_request", { p_full_name: saved.fullName, p_requested_role: saved.role, p_branch: saved.role === "coordinator" ? saved.branchId : null });
    if (!rr.error) {
      const my = await sb.rpc("kits_my_access");
      if (!my.error && my.data) { clearPendingSignup(); document.getElementById("cover-form").reset(); showCoverPending(my.data); return; }
    }
  }
  coverHideAllForms();
  document.getElementById("cover-signup-form")?.classList.remove("hidden");
  document.getElementById("cover-login-title").textContent = "Complete your access request";
  suSetCompleteMode(true);
  suError(""); otpError("");
  document.getElementById("su-role").value = coverWho === "admin" ? "admin" : "coordinator";
  document.getElementById("su-name").value = saved && saved.fullName ? saved.fullName : "";
  coverSyncSignupBranch();
  await coverLoadBranches();
  document.getElementById("su-name").focus();
}
async function coverCompleteRequestSubmit() {
  const fullName = document.getElementById("su-name").value.trim();
  const role = document.getElementById("su-role").value;
  const branchId = role === "coordinator" ? (document.getElementById("su-branch").value || null) : null;
  if (fullName.length < 2 || /[<>]/.test(fullName)) { suError("Enter your full name (2–80 characters, no < or >)."); return; }
  if (role === "coordinator" && !branchId) { suError("Select your branch / department."); return; }
  const btn = document.getElementById("su-submit");
  btn.disabled = true; btn.textContent = "Saving…"; suError("");
  try {
    const rr = await sb.rpc("kits_register_request", { p_full_name: fullName, p_requested_role: role, p_branch: role === "coordinator" ? branchId : null });
    if (rr.error) { suError(rr.error.message); return; }
    const my = await sb.rpc("kits_my_access");
    if (my.error) { suError(my.error.message); return; }
    clearPendingSignup();
    suLeaveCompleteMode(false);
    document.getElementById("cover-form").reset();
    showCoverPending(my.data);
  } catch (e) {
    suError(e.message || String(e));
  } finally {
    btn.disabled = false; btn.textContent = suCompleteMode ? "Submit access request" : "Send 6-digit verification code";
  }
}

function coverSyncSignupBranch() {
  const role = document.getElementById("su-role").value;
  const wrap = document.getElementById("su-branch-wrap");
  if (wrap) wrap.classList.toggle("hidden", role !== "coordinator");
}

async function coverLoadBranches() {
  const sel = document.getElementById("su-branch");
  if (!sel || !cloudConfigured) return;
  try {
    const r = await sb.rpc("kits_list_branches");
    if (r.error) throw r.error;
    const rows = r.data || [];
    sel.innerHTML = rows.length
      ? '<option value="">Select branch…</option>' + rows.map(b => '<option value="' + escHtml(b.id) + '">' + escHtml(b.name) + ' (' + escHtml(b.code) + ')</option>').join("")
      : '<option value="">No active branches found</option>';
  } catch (e) {
    sel.innerHTML = '<option value="">Could not load branches</option>';
    suError("Could not load branches: " + kitsErr(e));
  }
}

async function coverOpenSignup() {
  coverHideAllForms();
  document.getElementById("cover-signup-form")?.classList.remove("hidden");
  document.getElementById("cover-login-title").textContent = "Request access";
  suError(""); otpError("");
  document.getElementById("su-role").value = coverWho === "admin" ? "admin" : "coordinator";
  coverSyncSignupBranch();
  await coverLoadBranches();
  document.getElementById("su-name").focus();
}

function startOtpCooldown(seconds) {
  const btn = document.getElementById("otp-resend");
  if (!btn) return;
  clearInterval(otpCooldownTimer);
  let left = seconds;
  btn.disabled = true; btn.textContent = "Resend in " + left + "s";
  otpCooldownTimer = setInterval(function () {
    left--;
    if (left <= 0) { clearInterval(otpCooldownTimer); otpCooldownTimer = null; btn.disabled = false; btn.textContent = "Resend code"; }
    else btn.textContent = "Resend in " + left + "s";
  }, 1000);
}

function pendingMessageFor(info) {
  const branch = info && (info.branch_name || info.branch_code) ? (info.branch_name || info.branch_code) : "this branch";
  if (info && info.state === "revoked") return "Your access has been revoked by a college administrator. Contact the administrator if you need access again.";
  if (info && info.state === "rejected") return "Your previous access request was rejected. You may submit a new request from Sign up.";
  if (info && info.requested_role === "admin") return "Email verified. Waiting for existing Admin approval.";
  if (info && info.has_branch_coordinator) return "Email verified. Waiting for approval from " + branch + " coordinator or Admin.";
  return "Email verified. No active " + branch + " coordinator found. Waiting for Admin approval.";
}

function showCoverPending(info) {
  coverHideAllForms();
  document.getElementById("cover-login-title").textContent = (info && info.state === "revoked") ? "Access revoked" : "Waiting for approval";
  document.getElementById("cover-pending-msg").textContent = pendingMessageFor(info);
  document.getElementById("cover-pending")?.classList.remove("hidden");
  document.getElementById("cover-choose")?.classList.add("hidden");
  document.getElementById("cover-login")?.classList.remove("hidden");
}

async function coverPendingSignOut() {
  suPending = null;
  clearPendingSignup();                 // FIND-05: also wipes kitsPendingSignup from sessionStorage at once
  await coverSignOutQuiet();
  goCover();
}

async function coverSignupSubmit(ev) {
  if (ev) ev.preventDefault();
  if (!cloudConfigured) { suError("The cloud is not set up yet."); return; }
  if (suCompleteMode) { await coverCompleteRequestSubmit(); return; }
  const fullName = document.getElementById("su-name").value.trim();
  const email = document.getElementById("su-email").value.trim();
  const password = document.getElementById("su-password").value;
  const role = document.getElementById("su-role").value;
  const branchId = role === "coordinator" ? (document.getElementById("su-branch").value || null) : null;
  if (fullName.length < 2 || /[<>]/.test(fullName)) { suError("Enter your full name (2–80 characters, no < or >)."); return; }
  if (role === "coordinator" && !branchId) { suError("Select your branch / department."); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { suError("Enter a valid email address."); return; }
  if (password.length < 6) { suError("Password must be at least 6 characters."); return; }
  const btn = document.getElementById("su-submit");
  btn.disabled = true; btn.textContent = "Sending code…"; suError("");
  try {
    const r = await sb.auth.signUp({ email: email, password: password, options: { data: { full_name: fullName } } });
    if (r.error) { suError(r.error.message); return; }
    // Supabase answers a sign-up for an already confirmed address with a user that has no identities, and sends no code
    const ids = r.data && r.data.user && r.data.user.identities;
    if (ids && !ids.length) { suError("This email already has an account. Go back and sign in with its password."); return; }
    suPending = { email: email, fullName: fullName, role: role, branchId: branchId, otpVerified: false, savedAt: Date.now() };
    try { sessionStorage.setItem("kitsPendingSignup", JSON.stringify(suPending)); } catch (e) { kitsIgnore(e); }
    coverHideAllForms();
    document.getElementById("cover-otp-form")?.classList.remove("hidden");
    document.getElementById("cover-login-title").textContent = "Verify your email";
    document.getElementById("otp-note").textContent = "Enter the 6-digit code sent to " + email + ".";
    document.getElementById("otp-code").value = "";
    startOtpCooldown(60);
    document.getElementById("otp-code").focus();
  } catch (e) {
    suError(e.message || String(e));
  } finally {
    btn.disabled = false; btn.textContent = "Send 6-digit verification code";
  }
}

function loadSuPending() {
  if (!suPending) {
    try { suPending = JSON.parse(sessionStorage.getItem("kitsPendingSignup") || "null"); } catch (e) { suPending = null; }
  }
  if (!suPending || typeof suPending !== "object") return null;
  if (suPending.savedAt && (Date.now() - Number(suPending.savedAt)) > PENDING_TTL_MS) {
    clearPendingSignup();
    return null;
  }
  return suPending;
}

async function coverVerifyOtpSubmit(ev) {
  if (ev) ev.preventDefault();
  const pending = loadSuPending();
  if (!pending || !pending.email) { otpError("Session expired. Go back and submit the sign-up form again."); return; }
  const btn = document.getElementById("otp-submit");
  btn.disabled = true; btn.textContent = pending.otpVerified ? "Finishing…" : "Verifying…"; otpError("");
  try {
    if (!pending.otpVerified) {
      const token = document.getElementById("otp-code").value.trim();
      if (!/^\d{6}$/.test(token)) { otpError("Enter the exact 6-digit code from your email."); return; }
      const vr = await sb.auth.verifyOtp({ email: pending.email, token: token, type: "email" });
      if (vr.error) { otpError(vr.error.message); return; }
      pending.otpVerified = true;
      try { sessionStorage.setItem("kitsPendingSignup", JSON.stringify(pending)); } catch (e) { kitsIgnore(e); }
    }
    if (!pending.fullName) {                 // verification resumed from the sign-in form: no sign-up details are stored
      const st = await sb.rpc("kits_my_access");
      if (st.error) { otpError(st.error.message); return; }
      clearOtpCooldown(); clearPendingSignup();
      if (st.data.state === "none") await coverBeginCompleteRequest(pending.email);
      else if (st.data.state === "approved") { await coverSignOutQuiet(); coverShowLogin(); coverError("Email verified. Sign in again."); }
      else showCoverPending(st.data);
      return;
    }
    const rr = await sb.rpc("kits_register_request", {
      p_full_name: pending.fullName,
      p_requested_role: pending.role,
      p_branch: pending.role === "coordinator" ? pending.branchId : null
    });
    if (rr.error) { otpError("Email verified, but saving your request failed: " + rr.error.message + " Press Verify email to retry."); return; }
    clearOtpCooldown();
    clearPendingSignup();
    const my = await sb.rpc("kits_my_access");
    if (my.error) { otpError(my.error.message); return; }
    showCoverPending(my.data);
  } catch (e) {
    otpError(e.message || String(e));
  } finally {
    btn.disabled = false; btn.textContent = "Verify email";
  }
}

async function coverResendOtp() {
  const pending = loadSuPending();
  if (!pending || !pending.email) { otpError("Go back and submit the sign-up form again."); return; }
  const btn = document.getElementById("otp-resend");
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
  try {
    const r = await sb.auth.resend({ type: "signup", email: pending.email });
    if (r.error) { otpError(r.error.message); if (btn) { btn.disabled = false; btn.textContent = "Resend code"; } return; }
    otpError(""); startOtpCooldown(60);
  } catch (e) {
    otpError(e.message || String(e));
    if (btn) { btn.disabled = false; btn.textContent = "Resend code"; }
  }
}

function coverTogglePw() {
  const pw = document.getElementById("cover-password");
  const show = pw.type === "password";
  pw.type = show ? "text" : "password";
  document.getElementById("cover-pw-toggle").textContent = show ? "Hide" : "Show";
}

// The account exists but its email was never verified: send a fresh code and open the code screen.
async function coverResumeVerification(email) {
  const saved = loadSuPending();
  const same = saved && String(saved.email || "").toLowerCase() === email.toLowerCase();
  suPending = same ? saved : { email: email, otpVerified: false, savedAt: Date.now() };
  try { sessionStorage.setItem("kitsPendingSignup", JSON.stringify(suPending)); } catch (e) { kitsIgnore(e); }
  coverHideAllForms();
  document.getElementById("cover-otp-form")?.classList.remove("hidden");
  document.getElementById("cover-login-title").textContent = "Verify your email";
  document.getElementById("otp-note").textContent = "Your email is not verified yet. Enter the 6-digit code sent to " + email + ".";
  document.getElementById("otp-code").value = "";
  otpError("");
  clearOtpCooldown();
  await coverResendOtp();
}

async function coverLoginSubmit(ev) {
  if (ev) ev.preventDefault();
  if (!coverWho) return;
  const who = coverWho;
  const email = document.getElementById("cover-email").value.trim();
  const password = document.getElementById("cover-password").value;
  const btn = document.getElementById("cover-submit");
  if (!email || !password) { coverError("Enter your email and password."); return; }
  if (!cloudConfigured) { coverError("The cloud is not set up yet. Check the Supabase values in script.js and your internet connection."); return; }
  btn.disabled = true; btn.textContent = "Signing in…"; coverError("");
  try {
    const res = await sb.auth.signInWithPassword({ email: email, password: password });
    if (res.error) {
      if (res.error.code === "email_not_confirmed" || /email not confirmed/i.test(res.error.message)) { await coverResumeVerification(email); return; }
      coverError(res.error.message); return;
    }
    kitsRole = null; isAdmin = false;                 // never carry the previous person's role over to a new sign-in
    await kitsRefreshRole();
    const want = who === "admin" ? "college_admin" : "department_staff";
    if (kitsRole !== want) {
      if (!kitsRole && !lastRoleError) {
        const my = await sb.rpc("kits_my_access");
        if (!my.error && my.data && ["pending", "revoked", "rejected"].indexOf(my.data.state) >= 0) {
          document.getElementById("cover-form").reset();
          showCoverPending(my.data);
          return;
        }
        if (!my.error && my.data && my.data.state === "none") {     // FIND-07: verified, signed in, but no request on file: finish it now
          document.getElementById("cover-form").reset();
          await coverBeginCompleteRequest(email);
          return;
        }
      }
      const msg = !kitsRole ? (lastRoleError ? "Could not check this account's role: " + lastRoleError : "This account has no approved role yet. Ask the college administrator.")
        : (who === "admin" ? "This account is not a college administrator. Use Coordinator login instead."
                           : "This is an administrator account. Use Administrator login instead.");
      await coverSignOutQuiet();
      document.getElementById("cover-form").reset();
      coverError(msg);
      return;
    }
    if (who === "coordinator" && typeof portalLoadProfile === "function") {
      try { await portalLoadProfile(); }
      catch (e) { await coverSignOutQuiet(); coverError(e.message || String(e)); return; }
    }
    document.getElementById("cover-form").reset();
    enterApp(who);
  } catch (e) {
    coverError(e.message || String(e));
  } finally {
    btn.disabled = false; btn.textContent = "Sign in";
  }
}

// Sign out / back to home (sidebar button)
async function kitsLeave() {
  if (kitsMode === "coordinator" && typeof window.portalLogout === "function") { await window.portalLogout(); return; }   // returns to the cover itself when signed out
  if (kitsMode === "admin") {
    if (!await appConfirmText("Sign out and go back to the home page?")) return;
    await coverSignOutQuiet();
  }
  goCover();
}

document.addEventListener("DOMContentLoaded", function () {
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && coverWho && document.body.classList.contains("on-cover")) coverBack();
  });
});

kitsWireUi();
syncSemesterUi();

// The site always opens on the cover page (body starts with class "on-cover"); the app loads quietly behind it
if (cloudConfigured) { applyRole(); showPage("view"); kitsBoot(); }
else {
  applyRole(); showPage("submissions");
  kitsLoadSaved(kitsSem).then(function (d) { if (d) { data = d; dataSem = kitsSem; fixData(); refresh(); } });
}
