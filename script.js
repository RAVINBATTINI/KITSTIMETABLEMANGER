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

// ---------- Saving ----------
// The working copy is kept in localStorage (quick) and mirrored into IndexedDB (roomy, survives a full localStorage).
// A damaged or oversized copy can no longer stop the page from starting.
const STORE_KEY = "timetableData", STORE_AT = "timetableDataAt";
function readLocalData() {
  let raw = null;
  try { raw = localStorage.getItem(STORE_KEY); } catch (e) { return null; }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch (e) { /* fall through */ }
  try { localStorage.setItem(STORE_KEY + ".corrupt", raw); localStorage.removeItem(STORE_KEY); } catch (e) { /* ignore */ }
  return null;
}
function readLocalStamp() { try { return Number(localStorage.getItem(STORE_AT)) || 0; } catch (e) { return 0; } }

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

let data = readLocalData() || {};
let saveTimer = null;

function save() {
  if (readOnly()) return;
  const stamp = Date.now();
  let localOk = true;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(data));
    localStorage.setItem(STORE_AT, String(stamp));
  } catch (e) {
    localOk = false;                                   // quota full or storage blocked
    try { localStorage.removeItem(STORE_KEY); } catch (x) { /* ignore */ }
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(function () {
    KStore.set(STORE_KEY, { data: data, at: stamp }).catch(function () {
      if (!localOk) say("This browser could not store the timetable (storage is full or blocked). Download a backup now so nothing is lost.", false);
    });
  }, localOk ? 700 : 0);
}
window.addEventListener("pagehide", function () { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; if (!readOnly()) KStore.set(STORE_KEY, { data: data, at: Date.now() }).catch(function () { /* nothing more to do */ }); } });

// The newest saved working copy from either place (or null)
async function kitsLoadSaved() {
  let best = readLocalData();
  const at = readLocalStamp();
  try {
    const rec = await KStore.get(STORE_KEY);
    if (rec && rec.data && typeof rec.data === "object" && (!best || rec.at > at)) best = rec.data;
  } catch (e) { /* IndexedDB unavailable: the localStorage copy is all there is */ }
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
  if (!data.sectionMeta || typeof data.sectionMeta !== "object") data.sectionMeta = {};                   // section -> { dept, year }
}

// Used by the Submissions screen to put the merged department data into the planner
function kitsLoadData(d) { data = d; fixData(); save(); }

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
}

function colorFor(subject) {
  let h = 0;
  for (let i = 0; i < subject.length; i++) h = (h * 31 + subject.charCodeAt(i)) % 360;
  return "hsl(" + h + ", 70%, 90%)";
}

// ---------- Navigation ----------
// Big screens: the menu slides away and back (remembered). Phones: it opens over the page.
function toggleSidebar() {
  if (window.innerWidth > 860) {
    const collapsed = document.body.classList.toggle("sidebar-collapsed");
    try { localStorage.setItem("kitsSidebar", collapsed ? "collapsed" : "open"); } catch (e) { /* storage may be blocked */ }
    return;
  }
  document.getElementById("sidebar").classList.toggle("open");
  document.getElementById("side-shade").classList.toggle("show");
}
try { if (localStorage.getItem("kitsSidebar") === "collapsed") document.body.classList.add("sidebar-collapsed"); } catch (e) { /* ignore */ }
function closeSidebar() { const s = document.getElementById("sidebar"); if (s) s.classList.remove("open"); const h = document.getElementById("side-shade"); if (h) h.classList.remove("show"); }

function showPage(name) {
  if (readOnly() && (name === "generate" || name === "adminsubs")) name = "view";
  if (isAdmin && name === "submissions") name = "adminsubs";
  document.querySelectorAll(".page").forEach(p => p.classList.add("hidden"));
  document.getElementById("page-" + name).classList.remove("hidden");
  document.querySelectorAll(".side-nav button").forEach(b => b.classList.remove("active"));
  const navBtn = document.getElementById("nav-" + name);
  if (navBtn) navBtn.classList.add("active");
  closeSidebar();
  say("", false);
  refresh();
  if (typeof portalOnShow === "function") portalOnShow(name);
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
  ].concat(extraChecks());
}

function renderChecks() {
  const checks = getChecks();
  const issues = checks.filter(c => !c.ok).length;
  document.getElementById("issue-count").textContent = issues === 0 ? "ALL CLEAR" : issues + " ISSUE" + (issues > 1 ? "S" : "");
  document.getElementById("checks").innerHTML = checks.map(c =>
    `<div class="check ${c.ok ? "ok" : ""}"><div class="mark">${c.ok ? "✓" : ""}</div>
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
function isLockedYear(y) { return !!(y && data.locks && data.locks[y]); }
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
const gen = { running: false, cancelled: false, worker: null, finish: null };

function buildSolverInput(scoped) {
  const fixed = data.classes.filter(isLockedClass).map(c => ({
    section: c.section, room: c.room, teachers: teachersOf(c), day: c.day, period: c.period, subject: c.subject, lab: !!c.lab, activity: !!c.activity }));
  return {
    dayNames: days, periods: periods(), lunch: lunch(), timeLimitMs: 45000, seed: (Date.now() % 100000) + 1,
    requirements: scoped.map(r => ({
      section: r.section, subject: r.subject, teachers: teachersOf(r), room: r.room || "", count: r.count,
      type: r.type || "Theory", len: r.len || (r.type === "Lab" ? 2 : 1), groupKey: r.groupKey || "", group: r.group || "",
      prefDays: r.prefDays || [], prefPeriods: r.prefPeriods || [] })),
    fixed: fixed,
    prefs: data.prefs || []
  };
}

function loadSolverScript() {
  return new Promise(function (resolve, reject) {
    if (window.KITS_SOLVER) { resolve(); return; }
    const s = document.createElement("script");
    s.src = "solver-worker.js";
    s.onload = function () { window.KITS_SOLVER ? resolve() : reject(new Error("solver-worker.js did not load correctly")); };
    s.onerror = function () { reject(new Error("Could not load solver-worker.js. Keep it in the same folder as index.html.")); };
    document.head.appendChild(s);
  });
}

function runSolver(input, onProgress) {
  return new Promise(function (resolve, reject) {
    let settled = false;
    function done(v) { if (settled) return; settled = true; gen.finish = null; resolve(v); }
    function fail(e) { if (settled) return; settled = true; gen.finish = null; reject(e); }
    gen.finish = done;
    function fallback() {            // no Worker available (for example the page was opened from a file): run on the page in small slices
      loadSolverScript().then(function () {
        window.KITS_SOLVER.solveAsync(input, onProgress, () => gen.cancelled).then(done);
      }).catch(fail);
    }
    let w = null;
    try { w = new Worker("solver-worker.js"); } catch (e) { w = null; }
    if (!w) { fallback(); return; }
    gen.worker = w;
    w.onmessage = function (e) {
      const m = e.data || {};
      if (m.type === "progress") onProgress(m.info);
      else if (m.type === "done") { w.terminate(); gen.worker = null; done(m.result); }
      else if (m.type === "error") { w.terminate(); gen.worker = null; fail(new Error(m.message)); }
    };
    w.onerror = function () { w.terminate(); gen.worker = null; if (!settled) fallback(); };
    w.postMessage({ cmd: "solve", input: input });
  });
}

function cancelGenerate() {
  if (!gen.running) return;
  gen.cancelled = true;
  if (gen.worker) { gen.worker.terminate(); gen.worker = null; }
  if (gen.finish) gen.finish({ ok: false, cancelled: true });
}

function genProgress(show, text) {
  ensureGenPanel();
  const box = document.getElementById("gen-progress");
  if (!box) return;
  box.classList.toggle("hidden", !show);
  box.innerHTML = show ? '<span id="gen-progress-text">' + escHtml(text || "") + '</span> <button class="btn-gray sm" onclick="cancelGenerate()">Cancel</button>' : "";
}
function genReport(lines, ok, heading) {
  ensureGenPanel();
  const box = document.getElementById("gen-report");
  if (!box) return;
  if (!lines || !lines.length) { box.innerHTML = ""; return; }
  box.innerHTML = '<div class="' + (ok ? "success-note" : "error-note") + '">' + escHtml(heading || "") + "<ul>" +
    lines.slice(0, 25).map(l => "<li>" + escHtml(l) + "</li>").join("") + (lines.length > 25 ? "<li>… and " + (lines.length - 25) + " more</li>" : "") + "</ul></div>";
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

// opts.year = generate that year only (with a look-ahead over the later years); no year = every unlocked year together
async function generate(opts) {
  opts = opts || {};
  if (readOnly()) { say("Only the administrator can generate the timetable.", false); return; }
  if (gen.running) { say("A timetable is already being generated.", false); return; }
  if (getChecks().some(c => !c.ok)) { renderChecks(); say("Fix the checks marked above, then generate.", false); return; }

  const year = opts.year || 0;
  const present = yearsPresent();
  if (year) {
    if (isLockedYear(year)) { say("Year " + year + " is locked. Unlock it first.", false); return; }
    const need = present.filter(k => k < year && !isLockedYear(k))[0];
    if (need) { say("Lock Year " + need + " first, then generate Year " + year + ".", false); return; }
  }
  const scoped = data.requirements.filter(function (r) {
    const y = reqYear(r);
    if (isLockedYear(y)) return false;
    return !year || y >= year || y === 0;
  });
  if (!scoped.length) { say("Nothing to generate: every year is locked.", false); return; }
  const commitYears = year ? [year] : null;               // null = commit everything that was solved

  gen.running = true; gen.cancelled = false;
  genReport([], true);
  genProgress(true, "Starting…");
  renderGenPanel();
  let res;
  try {
    res = await runSolver(buildSolverInput(scoped), function (info) {
      const el = document.getElementById("gen-progress-text");
      if (el && info) el.textContent = "Searching… attempt " + info.attempt + ", " + info.placed + " of " + info.total + " class slots placed" + (info.best != null ? " (best so far " + info.best + ")" : "");
    });
  } catch (e) { res = { ok: false, error: e.message || String(e) }; }
  gen.running = false;
  genProgress(false);

  if (res.cancelled) { say("Generation cancelled. Nothing was changed.", false); renderGenPanel(); return; }
  if (res.error) { say("Could not run the solver: " + res.error, false); renderGenPanel(); return; }
  if (!res.ok) {
    say("Could not build a clash-free timetable" + (year ? " for Year " + year + " (with the later years still placeable)" : "") + ". Nothing was changed.", false);
    genReport((res.failures || []).concat(res.notes || []), false,
      "The search stopped after " + res.attempts + " attempts with " + (res.unplacedCount || "some") + " class slots unplaced. Most blocked classes:");
    renderGenPanel();
    return;
  }
  if (res.violations && res.violations.length) {
    say("The solver's own safety check found clashes, so nothing was changed.", false);
    genReport(res.violations, false, "Please report this. Details:");
    renderGenPanel();
    return;
  }

  const rows = rowsFromPlacements(scoped, res.placements, commitYears);
  data.classes = data.classes.filter(isLockedClass).concat(rows);
  save();

  const allDone = !present.length || present.every(k => data.classes.some(c => classYear(c) === k));
  const notes = (res.notes || []).concat(hoursIssues(allDone));
  if (!year) {
    document.getElementById("view-mode").value = "sections";
    showPage("view");
    say("Timetable generated! " + rows.length + " periods placed for " + data.sections.length + " sections." + (notes.length ? " See the notes on the Generate page." : ""), true);
    genReport(notes, true, "Notes:");
  } else {
    refresh();
    say("Year " + year + " generated: " + rows.length + " periods placed. The later years were checked and can still be placed. Review it, then lock it.", true);
    genReport(notes, true, "Notes:");
  }
}
function generateYear(y) { return generate({ year: y }); }

function lockYear(y) {
  if (readOnly()) return;
  const present = yearsPresent();
  const prev = present.filter(k => k < y && !isLockedYear(k))[0];
  if (prev) { say("Lock Year " + prev + " first.", false); return; }
  const need = data.requirements.filter(r => reqYear(r) === y).reduce((a, r) => a + r.count, 0);
  const have = data.classes.filter(c => classYear(c) === y).length;
  if (!have || have < need) { say("Generate Year " + y + " first (" + have + " of " + need + " periods placed).", false); return; }
  const issues = lockWarnings(y);
  if (issues.length && !confirm("Locking Year " + y + " may leave later years short of free periods:\n\n" + issues.slice(0, 8).join("\n") + (issues.length > 8 ? "\n…" : "") + "\n\nLock it anyway?")) return;
  data.locks[y] = true;
  save(); refresh();
  say("Year " + y + " is locked. Its classes cannot be changed until you unlock it.", true);
}
function unlockYear(y) {
  if (readOnly()) return;
  const above = yearsPresent().filter(k => k > y);
  const doomed = above.filter(k => data.classes.some(c => classYear(c) === k) || isLockedYear(k));
  const text = doomed.length
    ? "Unlock Year " + y + " and roll back Year" + (doomed.length > 1 ? "s " : " ") + doomed.join(", ") + "? The generated classes of those later years will be removed."
    : "Unlock Year " + y + "?";
  if (!confirm(text)) return;
  delete data.locks[y];
  above.forEach(k => { delete data.locks[k]; });
  data.classes = data.classes.filter(c => classYear(c) <= y);
  save(); refresh();
  say("Year " + y + " is unlocked" + (doomed.length ? " and the later years were rolled back." : "."), true);
}
function clearYear(y) {
  if (readOnly() || isLockedYear(y)) return;
  if (!confirm("Remove the generated classes of Year " + y + (yearsPresent().some(k => k > y) ? " and later years" : "") + "?")) return;
  data.classes = data.classes.filter(c => classYear(c) < y);
  Object.keys(data.locks).forEach(k => { if (Number(k) > y) delete data.locks[k]; });
  save(); refresh();
  say("Cleared.", true);
}

function ensureGenPanel() {
  let p = document.getElementById("gen-panel");
  if (p) return p;
  const checks = document.getElementById("checks");
  if (!checks || !checks.parentNode) return null;
  p = document.createElement("div");
  p.id = "gen-panel";
  p.innerHTML = '<div class="checks-head"><h2>Year-by-year generation</h2><span id="gen-years-note"></span></div>' +
    '<p class="hint">Generate Year 1, check it, lock it, then Year 2 and so on. A locked year never moves; each new year is built around it, and the later years are checked so shared faculty do not run out of free periods.</p>' +
    '<div id="gen-years"></div><div id="gen-progress" class="hint hidden"></div><div id="gen-report"></div>';
  checks.parentNode.insertBefore(p, checks.nextSibling);
  return p;
}
function renderGenPanel() {
  const p = ensureGenPanel();
  if (!p) return;
  const present = yearsPresent();
  p.style.display = (present.length < 2 || readOnly()) ? "none" : "";
  if (p.style.display === "none") return;
  const note = document.getElementById("gen-years-note");
  if (note) note.textContent = present.filter(isLockedYear).length + " of " + present.length + " LOCKED";
  let html = '<div class="table-wrap"><table class="mini"><tr><th>Year</th><th>Sections</th><th>Periods placed</th><th>Status</th><th></th></tr>';
  present.forEach(function (y) {
    const secs = data.sections.filter(s => yearOfSection(s) === y).length;
    const need = data.requirements.filter(r => reqYear(r) === y).reduce((a, r) => a + r.count, 0);
    const have = data.classes.filter(c => classYear(c) === y).length;
    const locked = isLockedYear(y), prevOk = present.every(k => k >= y || isLockedYear(k)), done = need > 0 && have >= need;
    const dis = gen.running ? " disabled" : "";
    const status = locked ? "Locked" : (done ? "Generated, not locked" : (have ? "Incomplete (" + have + "/" + need + ")" : "Not generated"));
    html += "<tr><td>Year " + y + "</td><td>" + secs + "</td><td>" + have + " / " + need + "</td><td>" + status + "</td><td>";
    if (!locked) html += '<button class="btn-blue sm" onclick="generateYear(' + y + ')"' + (prevOk ? dis : " disabled") + ">Generate Year " + y + "</button> ";
    if (!locked) html += '<button class="btn-green sm" onclick="lockYear(' + y + ')"' + (prevOk && done ? dis : " disabled") + ">Lock</button> ";
    if (locked) html += '<button class="btn-gray sm" onclick="unlockYear(' + y + ')"' + dis + ">Unlock / roll back</button> ";
    if (!locked && have) html += '<button class="btn-gray sm" onclick="clearYear(' + y + ')"' + dis + ">Clear</button>";
    html += "</td></tr>";
  });
  document.getElementById("gen-years").innerHTML = html + "</table></div>";
}

// ---------- View ----------
function fillViewItems() {
  const mode = document.getElementById("view-mode").value;
  const select = document.getElementById("view-item");
  const old = select.value;
  const list = data[mode];
  if (list.length === 0) { select.innerHTML = `<option value="">No ${mode} yet</option>`; return; }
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

function renderTable() {
  const mode = document.getElementById("view-mode").value;
  const item = document.getElementById("view-item").value;
  const field = fieldOf[mode];
  const L = lunch(), P = periods();

  const label = { sections: "Section", teachers: "Faculty", rooms: "Room" }[mode];
  const title = item ? "Timetable - " + label + ": " + item : "";
  document.getElementById("print-title").textContent = title;
  document.getElementById("screen-title").textContent = title;

  let html = "<tr><th>Day</th>";
  for (let p = 1; p <= P; p++) {
    html += `<th>P${p}</th>`;
    if (p === L) html += `<th class="lunch">Lunch</th>`;
  }
  html += "</tr>";

  days.forEach(function (day) {
    html += `<tr><th>${day}</th>`;
    for (let p = 0; p < P; p++) {
      const found = data.classes.filter(c => matchesItem(c, field, item) && c.day === day && c.period === p);
      if (found.length) {
        const first = found[0];
        const locked = found.some(isLockedClass);
        const canDrag = mode === "sections" && !readOnly() && found.length === 1 && !first.lab && !first.group && !locked;
        let tip = "";
        if (first.lab) tip = "Lab blocks are moved by generating again";
        else if (first.group) tip = "Same-time group classes are moved by generating again";
        if (locked) tip = "This year is locked";
        const bg = found.length > 1 ? "#f1f5f9" : colorFor(first.subject);
        html += `<td class="cell${canDrag ? " draggable" : ""}" data-day="${day}" data-p="${p}"${canDrag ? ' draggable="true"' : ""}${tip ? ' title="' + escHtml(tip) + '"' : ""} style="background:${bg}">`;
        found.forEach(function (c, idx) {
          const d = describe(c, mode);
          html += `<div${idx ? ' style="border-top:1px solid #cbd5e1;margin-top:4px;padding-top:4px"' : ""}><b>${escHtml(d[0])}</b><small>${escHtml(d[1])}</small><small>${escHtml(d[2])}</small>`;
          if (mode === "sections" && !readOnly()) {
            html += isLockedClass(c) ? `<small>🔒 locked</small>` : `<button class="del" data-del="1" data-day="${day}" data-p="${p}" data-subject="${escHtml(c.subject)}">Delete</button>`;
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
function computeScorecard() {
  const classes = data.classes;
  if (!classes.length || !data.sections.length) return null;
  const P = periods(), slots = days.length * P;
  let secGaps = 0, lateStart = 0, activeDays = 0, stdSum = 0;
  data.sections.forEach(function (sec) {
    const counts = [];
    days.forEach(function (d) {
      const ps = classes.filter(c => c.section === sec && c.day === d && !c.activity).map(c => c.period);
      counts.push(ps.length);
      if (ps.length) { activeDays++; if (Math.min.apply(null, ps) > 0) lateStart++; secGaps += gapsOf(ps); }
    });
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    stdSum += Math.sqrt(counts.reduce((a, c) => a + (c - mean) * (c - mean), 0) / counts.length);
  });
  let facGaps = 0, busy = 0;
  const load = [];
  data.teachers.forEach(function (t) {
    const mine = classes.filter(c => teachersOf(c).indexOf(t) >= 0);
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
  box.innerHTML = `<div class="score-main ${cls}"><b>${r.score}</b><span>/ 100<br>Timetable quality</span></div>
    <div class="score-grid">
      <div><b>${r.secGaps}</b><span>free periods inside student days</span></div>
      <div><b>${r.facGaps}</b><span>free periods inside faculty days</span></div>
      <div><b>${r.std.toFixed(2)}</b><span>day-to-day spread (lower is more even)</span></div>
      <div><b>${r.lateStart}/${r.activeDays}</b><span>days not starting at P1</span></div>
      <div><b>${r.roomUse}%</b><span>room utilisation</span></div>
      <div><b>${r.loadMin}–${r.loadMax}</b><span>faculty periods per week (min–max)</span></div>
    </div>`;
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
    try { e.dataTransfer.setData("text/plain", "class"); } catch (x) { /* some browsers need this */ }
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

function removeClass(day, period, subject) {
  if (readOnly()) return;
  const section = document.getElementById("view-item").value;
  const target = data.classes.find(c => c.section === section && c.day === day && c.period === period && (subject == null || c.subject === subject));
  if (!target) return;
  if (isLockedClass(target)) { say("Year " + classYear(target) + " is locked. Unlock it to delete its classes.", false); return; }
  if (target.lab) {                                        // a lab is one block: remove every period of it
    data.classes = data.classes.filter(c => !(c.section === section && c.day === day && c.subject === target.subject && c.lab));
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
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function csvCell(t) { return '"' + String(t).replace(/"/g, '""') + '"'; }

function printTimetable() {
  showPage("view");
  window.print();
}

function exportView() {
  const mode = document.getElementById("view-mode").value;
  const item = document.getElementById("view-item").value;
  if (!item) { say("Nothing to export yet.", false); return; }
  const field = fieldOf[mode];
  const header = ["Day"].concat(Array.from({ length: periods() }, (_, i) => "Period " + (i + 1)));
  const lines = [header.map(csvCell).join(",")];
  days.forEach(function (day) {
    const row = [day];
    for (let p = 0; p < periods(); p++) {
      const f = data.classes.filter(c => matchesItem(c, field, item) && c.day === day && c.period === p);
      row.push(f.map(c => describe(c, mode).join(" / ")).join("  |  "));
    }
    lines.push(row.map(csvCell).join(","));
  });
  download("timetable-" + item + ".csv", lines.join("\n"));
  say("Exported " + item + ".", true);
}

function exportExcel() {
  if (data.classes.length === 0) { say("Generate a timetable first.", false); return; }
  if (typeof XLSX === "undefined") {
    const lines = ["Section,Day,Period,Subject,Teacher,Room"];
    data.classes.forEach(c => lines.push([c.section, c.day, c.period + 1, c.subject, teachersOf(c).join("; "), c.room].map(csvCell).join(",")));
    download("timetable-all-classes.csv", lines.join("\n"));
    say("Excel library not loaded, so a CSV file was downloaded instead.", true);
    return;
  }
  const wb = XLSX.utils.book_new();
  const used = {};
  data.sections.forEach(function (s) {
    const rows = [["Day"].concat(Array.from({ length: periods() }, (_, i) => "Period " + (i + 1)))];
    days.forEach(function (day) {
      const row = [day];
      for (let p = 0; p < periods(); p++) {
        const f = data.classes.filter(c => c.section === s && c.day === day && c.period === p);
        row.push(f.map(c => c.subject + " / " + teachersOf(c).join(", ") + " / " + (c.room || "")).join("  |  "));
      }
      rows.push(row);
    });
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws["!cols"] = [{ wch: 8 }].concat(Array.from({ length: periods() }, () => ({ wch: 26 })));
    let name = s.replace(/[\\\/\?\*\[\]:]/g, "_").slice(0, 31) || "Sheet", n = 1;
    while (used[name.toLowerCase()]) { n++; name = name.slice(0, 28) + "~" + n; }     // sheet names must be unique
    used[name.toLowerCase()] = 1;
    XLSX.utils.book_append_sheet(wb, ws, name);
  });
  XLSX.writeFile(wb, "timetable-all-sections.xlsx");
  say("Excel file downloaded.", true);
}

function renderWorkload() {
  if (data.teachers.length === 0) { document.getElementById("workload").innerHTML = "<p class='hint'>No faculty yet.</p>"; return; }
  let html = "<table class='mini'><tr><th>Faculty</th><th>Periods / week</th><th>Min</th><th>Max</th><th>Check</th></tr>";
  data.teachers.forEach(function (t) {
    const n = data.classes.filter(c => teachersOf(c).indexOf(t) >= 0).length;
    const meta = (data.facultyMeta || {})[t] || {};
    let note = "";
    if (data.classes.length > 0) {
      if (meta.min != null && n < meta.min) note = "Below minimum";
      else if (meta.max != null && n > meta.max) note = "Above maximum";
      else if (meta.min != null || meta.max != null) note = "OK";
    }
    html += `<tr><td>${escHtml(t)}</td><td>${n}</td><td>${meta.min == null ? "" : escHtml(meta.min)}</td><td>${meta.max == null ? "" : escHtml(meta.max)}</td><td>${note}</td></tr>`;
  });
  document.getElementById("workload").innerHTML = html + "</table>";
}

function downloadBackup() {
  download("timetable-backup.json", JSON.stringify(data, null, 2), "application/json");
  say("Backup downloaded.", true);
}

function restoreBackup(event) {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function () {
    try { data = JSON.parse(reader.result); fixData(); save(); refresh(); say("Backup restored.", true); }
    catch (e) { say("That file is not a valid backup.", false); }
  };
  reader.readAsText(file);
}

// ---------- Refresh ----------
function refresh() {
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
  } catch (e) { /* if the browser blocks it, keep the original image */ }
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
  document.getElementById("login-box").classList.toggle("hidden", admin);
  document.getElementById("admin-tools").classList.toggle("hidden", !admin);
  document.getElementById("admin-status").textContent = admin
    ? "You are logged in as admin. Review department data on the Submitted Data page, then publish the timetable."
    : "Only the admin can publish. Everyone else sees the published timetable.";
  document.getElementById("save-note").textContent = !cloudConfigured ? "● Cloud not set up"
    : (admin ? "● Admin mode · publish to update the cloud" : "● Live from cloud · read-only");
  updateCoverCards();
}

async function fetchCloud() {
  const res = await sb.from("timetable_state").select("data, updated_at").eq("id", 1).maybeSingle();
  if (res.error) throw res.error;
  return res.data;
}

// Showing the published timetable never touches the administrator's working copy:
// a late answer is dropped when a newer request exists or the administrator mode has started.
let pubSeq = 0;
async function showPublished() {
  const seq = ++pubSeq;
  try {
    const row = await fetchCloud();
    if (seq !== pubSeq || adminActive()) return;
    if (row && row.data) { data = row.data; fixData(); refresh(); }
    else say("The timetable has not been published yet.", false);
  } catch (e) {
    if (seq === pubSeq) say("Could not load the timetable: " + (e.message || e), false);
  }
}

// The admin role is decided by the database (user_profiles), never by "someone is logged in".
// Role checks run one after another so two of them can never overwrite each other's answer.
let roleChain = Promise.resolve();
let lastRoleError = "";
function kitsRefreshRole() {
  roleChain = roleChain.then(doRefreshRole, doRefreshRole);
  return roleChain;
}
async function doRefreshRole() {
  let role = null;
  lastRoleError = "";
  if (cloudConfigured) {
    try {
      const sess = await sb.auth.getSession();
      if (sess.data && sess.data.session) {
        const r = await sb.rpc("kits_role");
        if (r.error) lastRoleError = r.error.message || String(r.error);
        else if (typeof r.data === "string") role = r.data;
      }
    } catch (e) { lastRoleError = e.message || String(e); role = null; }
  }
  kitsRole = role;
  isAdmin = role === "college_admin";
  applyRole();
}

async function adminLogin() {
  const email = document.getElementById("admin-email").value.trim();
  const password = document.getElementById("admin-pass").value;
  if (!email || !password) { say("Enter your admin email and password.", false); return; }
  const res = await sb.auth.signInWithPassword({ email: email, password: password });
  if (res.error) { say("Login failed: " + res.error.message, false); return; }
  document.getElementById("admin-pass").value = "";
  await kitsRefreshRole();
  if (!isAdmin) {
    await sb.auth.signOut();
    say("This login is not a college administrator. Department staff sign in on the Submissions tab.", false);
    return;
  }
  await enterApp("admin");
}

async function adminLogout() {
  await sb.auth.signOut();
  isAdmin = false; kitsRole = null;
  goCover();
}

async function publishCloud() {
  if (!adminActive()) { say("Only the administrator can publish.", false); return; }
  const res = await sb.from("timetable_state").upsert({ id: 1, data: data, updated_at: new Date().toISOString() });
  if (res.error) say("Could not publish: " + res.error.message, false);
  else say("Published! Everyone who opens the website now sees this timetable.", true);
}

async function loadCloud() {
  if (!adminActive()) { say("Only the administrator can load into the working copy.", false); return; }
  try {
    const row = await fetchCloud();
    if (!row || !row.data) { say("Nothing has been published yet.", false); return; }
    data = row.data; fixData(); save(); refresh();
    say("Loaded the published timetable from the cloud.", true);
  } catch (e) {
    say("Could not load: " + (e.message || e), false);
  }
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

function goCover() {
  kitsMode = null; coverWho = null;
  document.body.classList.add("on-cover");
  document.getElementById("cover-login").classList.add("hidden");
  document.getElementById("cover-choose").classList.remove("hidden");
  document.getElementById("cover-form").reset();
  coverError("");
  closeSidebar();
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
    const saved = await kitsLoadSaved();
    if (kitsMode !== "admin") return;         // the person went back to the cover while the copy was loading
    data = saved || {};
    fixData();
    showPage("adminsubs");
    say("Logged in as administrator.", true);
  } else if (mode === "coordinator") {
    showPage("submissions");
  } else {
    showPage("view");
    showPublished();
  }
}

async function coverSignOutQuiet() {
  try { if (sb) await sb.auth.signOut(); } catch (e) { /* ignore */ }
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
    const portalReady = !document.getElementById("portal-user").classList.contains("hidden");   // portal.js already loaded this coordinator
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
  document.getElementById("cover-choose").classList.add("hidden");
  document.getElementById("cover-login").classList.remove("hidden");
  coverError("");
  const pw = document.getElementById("cover-password");
  pw.type = "password"; document.getElementById("cover-pw-toggle").textContent = "Show";
  document.getElementById("cover-email").focus();
}

function coverBack() {
  coverWho = null;
  document.getElementById("cover-login").classList.add("hidden");
  document.getElementById("cover-choose").classList.remove("hidden");
  document.getElementById("cover-form").reset();
  coverError("");
}

function coverTogglePw() {
  const pw = document.getElementById("cover-password");
  const show = pw.type === "password";
  pw.type = show ? "text" : "password";
  document.getElementById("cover-pw-toggle").textContent = show ? "Hide" : "Show";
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
    if (res.error) { coverError(res.error.message); return; }
    await kitsRefreshRole();
    const want = who === "admin" ? "college_admin" : "department_staff";
    if (kitsRole !== want) {
      const msg = !kitsRole ? (lastRoleError ? "Could not check this account's role: " + lastRoleError : "This account has no approved role yet. Ask the college administrator.")
        : (who === "admin" ? "This account is not a college administrator. Use Coordinator login instead."
                           : "This is an administrator account. Use Administrator login instead.");
      await coverSignOutQuiet();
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
    if (!confirm("Sign out and go back to the home page?")) return;
    await coverSignOutQuiet();
  }
  goCover();
}

document.addEventListener("DOMContentLoaded", function () {
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && coverWho && document.body.classList.contains("on-cover")) coverBack();
  });
});

// The site always opens on the cover page (body starts with class "on-cover"); the app loads quietly behind it
if (cloudConfigured) { applyRole(); showPage("view"); kitsBoot(); }
else {
  applyRole(); showPage("submissions");
  kitsLoadSaved().then(function (d) { if (d) { data = d; fixData(); refresh(); } });
}
