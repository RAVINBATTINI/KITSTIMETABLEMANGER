// ===== Cloud settings: paste your own two values between the quotes =====
const SUPABASE_URL = "https://vvcbtryjkggbbaagftew.supabase.co";          // e.g. https://abcdxyz.supabase.co
const SUPABASE_KEY = "sb_publishable_kXu9daOHiclnKdjNFwv9EQ_1aeVRe_0";      // starts with sb_publishable_  (NEVER the secret key)
// =========================================================================

const cloudConfigured = SUPABASE_URL.indexOf("https://") === 0 && SUPABASE_KEY.indexOf("PASTE") !== 0 &&
                        typeof supabase !== "undefined";
const sb = cloudConfigured ? supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;
let isAdmin = false;
let kitsRole = null;          // 'college_admin', 'department_staff' or null (not signed in)
const readOnly = () => cloudConfigured && !isAdmin;

const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

let data = JSON.parse(localStorage.getItem("timetableData")) || {};

function fixData() {
  ["teachers", "subjects", "rooms", "sections", "classes", "requirements"].forEach(function (k) {
    if (!Array.isArray(data[k])) data[k] = [];
  });
  if (!data.settings) data.settings = { periods: 6, lunch: data.lunchAfter === undefined ? 3 : data.lunchAfter };
  delete data.lunchAfter;
  if (!Array.isArray(data.prefs)) data.prefs = [];
  if (!data.facultyMeta || typeof data.facultyMeta !== "object") data.facultyMeta = {};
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

function save() { if (readOnly()) return; localStorage.setItem("timetableData", JSON.stringify(data)); }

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
function toggleSidebar() { document.getElementById("sidebar").classList.toggle("open"); document.getElementById("side-shade").classList.toggle("show"); }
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
    select.innerHTML = data[type].map(n => `<option>${n}</option>`).join("");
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
  ];
}

function renderChecks() {
  const checks = getChecks();
  const issues = checks.filter(c => !c.ok).length;
  document.getElementById("issue-count").textContent = issues === 0 ? "ALL CLEAR" : issues + " ISSUE" + (issues > 1 ? "S" : "");
  document.getElementById("checks").innerHTML = checks.map(c =>
    `<div class="check ${c.ok ? "ok" : ""}"><div class="mark">${c.ok ? "✓" : ""}</div>
     <div><b>${c.title}</b><small>${c.detail}</small></div></div>`).join("");
}

// ---------- The generator ----------
// One period = one hour. Labs are placed as continuous blocks of their own length (2 or 3),
// never across lunch, and at most one lab per section per day.
function prefBroken(pf, t, day, p, len) {
  const P = periods(), L = lunch();
  if (pf.rule === "Unavailable" || pf.rule === "Preferred Free") {
    if (pf.day && pf.day !== day) return false;
    if (!pf.period) return true;
    return pf.period - 1 >= p && pf.period - 1 < p + len;
  }
  const mine = data.classes.filter(c => c.day === day && teachersOf(c).indexOf(t) >= 0).map(c => c.period);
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

function prefCheck(r, day, p, len) {
  let hard = false, soft = 0;
  teachersOf(r).forEach(function (t) {
    (data.prefs || []).forEach(function (pf) {
      if (pf.teacher !== t || !prefBroken(pf, t, day, p, len)) return;
      if (pf.rule === "Preferred Free" || pf.priority === "Preferred") soft++; else hard = true;
    });
  });
  return { hard: hard, soft: soft };
}

function generate() {
  if (getChecks().some(c => !c.ok)) {
    renderChecks();
    say("Fix the checks marked above, then generate.", false);
    return;
  }

  const P = periods(), L = lunch();
  const crossesLunch = (p, len) => L > 0 && p < L && p + len > L;

  // Longest labs first (hardest), then theory periods round by round, activities last
  const sessions = [];
  data.requirements.filter(r => r.type === "Lab").forEach(function (r) {
    const len = r.len || 2;
    for (let i = 0; i < r.count / len; i++) sessions.push({ r: r, len: len });
  });
  sessions.sort((a, b) => b.len - a.len);
  [data.requirements.filter(r => !r.type || r.type === "Theory"), data.requirements.filter(r => r.type === "Activity")].forEach(function (group) {
    const maxCount = group.length ? Math.max(...group.map(r => r.count)) : 0;
    for (let round = 1; round <= maxCount; round++) {
      group.forEach(function (r) { if (r.count >= round) sessions.push({ r: r, len: 1 }); });
    }
  });

  const oldClasses = data.classes;
  const LIMIT = 4000;
  let tries = 0;
  let success = false;

  function isFree(r, day, p) {
    const ts = teachersOf(r);
    return !data.classes.some(function (c) {
      if (c.day !== day || c.period !== p) return false;
      if (c.section === r.section) return true;
      if (r.room && c.room === r.room) return true;
      const cs = teachersOf(c);
      return ts.some(t => cs.indexOf(t) >= 0);
    });
  }

  // Free periods between a person's first and last class of a day ("gaps"); lunch is not a period.
  function gapsOf(list) {
    if (list.length < 2) return 0;
    let lo = Infinity, hi = -Infinity;
    list.forEach(x => { if (x < lo) lo = x; if (x > hi) hi = x; });
    return (hi - lo + 1) - list.length;
  }
  function gapDelta(existing, p, len) {
    const merged = existing.slice();
    for (let k = 0; k < len; k++) merged.push(p + k);
    return gapsOf(merged) - gapsOf(existing);
  }

  // Lower is better. Hard rules (clashes, lunch, labs, mandatory faculty rules) are checked before this;
  // this only ranks the allowed slots: spread a section's classes evenly over the days, fill the
  // morning first, keep each day continuous (no free period between classes), never repeat a subject on one day.
  function score(r, day, p, len) {
    const ts = teachersOf(r);
    const same = data.classes.filter(c => c.section === r.section && c.day === day && c.subject === r.subject).length;
    let cost = same * 100;
    if (r.type === "Activity") {
      if (r.prefDays && r.prefDays.length && r.prefDays.indexOf(day) < 0) cost += 60;
      if (r.prefPeriods && r.prefPeriods.length && r.prefPeriods.indexOf(p + 1) < 0) cost += 60;
      return cost + Math.random();
    }
    const mine = data.classes.filter(c => c.section === r.section && c.day === day && !c.activity).map(c => c.period);
    cost += mine.length * 20;                             // even spread over the days
    cost += gapDelta(mine, p, len) * 30;                  // no free period inside a day
    if (mine.length === 0) cost += p * 8;                 // a day starts at the first periods
    cost += p * 3;                                        // fill the morning periods first
    ts.forEach(function (t) {                             // faculty: fewer free periods between their classes
      const theirs = data.classes.filter(c => c.day === day && teachersOf(c).indexOf(t) >= 0).map(c => c.period);
      cost += theirs.length * 2;
      if (theirs.length) cost += gapDelta(theirs, p, len) * 4;
    });
    return cost + Math.random();
  }

  function place(i) {
    if (i === sessions.length) return true;
    if (++tries > LIMIT) return false;

    const r = sessions[i].r, len = sessions[i].len;
    const options = [];
    days.forEach(function (day) {
      if (r.type === "Lab" && data.classes.some(c => c.section === r.section && c.day === day && c.lab)) return;   // one lab per day
      for (let p = 0; p + len <= P; p++) {
        if (crossesLunch(p, len)) continue;                    // a lab block cannot cross lunch
        let free = true;
        for (let k = 0; k < len; k++) if (!isFree(r, day, p + k)) free = false;
        if (!free) continue;
        const pc = prefCheck(r, day, p, len);
        if (pc.hard) continue;                                 // mandatory faculty rule
        options.push({ day: day, p: p, s: score(r, day, p, len) + pc.soft * 40 });
      }
    });
    options.sort((a, b) => a.s - b.s);

    for (const o of options) {
      for (let k = 0; k < len; k++) {
        data.classes.push({ section: r.section, subject: r.subject, teacher: r.teacher, teachers: teachersOf(r), room: r.room,
                            day: o.day, period: o.p + k, lab: r.type === "Lab", activity: r.type === "Activity" });
      }
      if (place(i + 1)) return true;
      data.classes.splice(data.classes.length - len, len);
      if (tries > LIMIT) return false;
    }
    return false;
  }

  for (let attempt = 1; attempt <= 12 && !success; attempt++) {
    data.classes = [];
    tries = 0;
    success = place(0);
  }

  if (success) {
    save();
    document.getElementById("view-mode").value = "sections";
    showPage("view");
    say("Timetable generated! " + data.classes.length + " periods placed for " + data.sections.length + " sections.", true);
  } else {
    data.classes = oldClasses;
    say("Could not build a clash-free timetable. Try fewer periods for a faculty member, relax a mandatory faculty rule, or add more faculty/rooms.", false);
  }
}

// ---------- View ----------
function fillViewItems() {
  const mode = document.getElementById("view-mode").value;
  const select = document.getElementById("view-item");
  const old = select.value;
  const list = data[mode];
  if (list.length === 0) { select.innerHTML = `<option value="">No ${mode} yet</option>`; return; }
  select.innerHTML = list.map(n => `<option>${n}</option>`).join("");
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
      const found = data.classes.find(c => matchesItem(c, field, item) && c.day === day && c.period === p);
      if (found) {
        const d = describe(found, mode);
        const canDrag = mode === "sections" && !readOnly() && !found.lab;
        html += `<td class="cell${canDrag ? " draggable" : ""}" data-day="${day}" data-p="${p}"${canDrag ? ' draggable="true"' : ""}${found.lab ? ' title="Lab blocks are moved by generating again"' : ""} style="background:${colorFor(found.subject)}"><b>${d[0]}</b><small>${d[1]}</small><small>${d[2]}</small>`;
        if (mode === "sections") html += `<button class="del" onclick="removeClass('${day}', ${p})">Delete</button>`;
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

// ---------- Drag and drop: move or swap a class with live clash checks ----------
function moveClass(section, fd, fp, td, tp) {
  if (fd === td && fp === tp) return;
  const a = data.classes.find(c => c.section === section && c.day === fd && c.period === fp);
  if (!a) return;
  if (a.lab) { say("Lab blocks cannot be dragged. Generate again to move them.", false); return; }
  const b = data.classes.find(c => c.section === section && c.day === td && c.period === tp);
  if (b && b.lab) { say("That slot belongs to a lab block.", false); return; }
  const others = data.classes.filter(c => c !== a && c !== b);
  function problem(cls, day, p) {
    for (const c of others) {
      if (c.day !== day || c.period !== p) continue;
      if (c.section === cls.section) return cls.section + " already has a class then";
      if (cls.room && c.room === cls.room) return cls.room + " is used by " + c.section + " then";
      const cs = teachersOf(c), t = teachersOf(cls).find(x => cs.indexOf(x) >= 0);
      if (t) return t + " is teaching " + c.section + " then";
    }
    const saved = data.classes;
    data.classes = others;
    const pc = prefCheck({ teachers: teachersOf(cls), teacher: cls.teacher }, day, p, 1);
    data.classes = saved;
    if (pc.hard) return "a mandatory rule for " + teachersOf(cls).join(", ") + " would be broken";
    return null;
  }
  let err = problem(a, td, tp);
  if (!err && b) err = problem(b, fd, fp);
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
})();

document.getElementById("view-mode").addEventListener("change", function () { fillViewItems(); renderTable(); });
document.getElementById("view-item").addEventListener("change", renderTable);

// ---------- Manual editing ----------
function addClass() {
  const section = document.getElementById("sel-sections").value;
  const subject = document.getElementById("sel-subjects").value;
  const teacher = document.getElementById("sel-teachers").value;
  const room = document.getElementById("sel-rooms").value;
  const day = document.getElementById("day").value;
  const period = Number(document.getElementById("period").value);

  if (!section || !subject || !teacher || !room) { say("Add a section, subject, faculty and room first.", false); return; }
  if (data.classes.some(c => c.section === section && c.day === day && c.period === period)) { say("Clash! " + section + " already has a class then.", false); return; }
  const t = data.classes.find(c => c.teacher === teacher && c.day === day && c.period === period);
  if (t) { say("Clash! " + teacher + " is teaching " + t.section + " then.", false); return; }
  const r = data.classes.find(c => c.room === room && c.day === day && c.period === period);
  if (r) { say("Clash! " + room + " is used by " + r.section + " then.", false); return; }

  say("", false);
  data.classes.push({ section, subject, teacher, room, day, period });
  save();
  refresh();
}

function removeClass(day, period) {
  const section = document.getElementById("view-item").value;
  data.classes = data.classes.filter(c => !(c.section === section && c.day === day && c.period === period));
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
      const f = data.classes.find(c => matchesItem(c, field, item) && c.day === day && c.period === p);
      row.push(f ? describe(f, mode).join(" / ") : "");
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
    data.classes.forEach(c => lines.push([c.section, c.day, c.period + 1, c.subject, c.teacher, c.room].map(csvCell).join(",")));
    download("timetable-all-classes.csv", lines.join("\n"));
    say("Excel library not loaded, so a CSV file was downloaded instead.", true);
    return;
  }
  const wb = XLSX.utils.book_new();
  data.sections.forEach(function (s) {
    const rows = [["Day"].concat(Array.from({ length: periods() }, (_, i) => "Period " + (i + 1)))];
    days.forEach(function (day) {
      const row = [day];
      for (let p = 0; p < periods(); p++) {
        const f = data.classes.find(c => c.section === s && c.day === day && c.period === p);
        row.push(f ? f.subject + " / " + f.teacher + " / " + f.room : "");
      }
      rows.push(row);
    });
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws["!cols"] = [{ wch: 8 }].concat(Array.from({ length: periods() }, () => ({ wch: 26 })));
    XLSX.utils.book_append_sheet(wb, ws, s.replace(/[\\\/\?\*\[\]:]/g, "_").slice(0, 31));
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
    html += `<tr><td>${t}</td><td>${n}</td><td>${meta.min == null ? "" : meta.min}</td><td>${meta.max == null ? "" : meta.max}</td><td>${note}</td></tr>`;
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

document.querySelectorAll(".banner img, .emblem, .print-head img").forEach(function (img) {
  function run() {
    if (img.dataset.trimmed || !img.naturalWidth) return;
    img.dataset.trimmed = "1";
    trimImage(img);
  }
  if (img.complete) run(); else img.addEventListener("load", run);
});

// ---------- Admin login and cloud (Supabase) ----------
function applyRole() {
  const ro = readOnly();
  const staff = kitsRole === "department_staff";
  document.body.classList.toggle("readonly", ro);
  document.getElementById("nav-generate").style.display = isAdmin ? "" : "none";
  document.getElementById("nav-adminsubs").style.display = isAdmin ? "" : "none";
  document.getElementById("nav-submissions").style.display = (cloudConfigured && !isAdmin) ? "" : "none";
  document.getElementById("nav-admin").style.display = (cloudConfigured && !staff) ? "" : "none";
  document.getElementById("login-box").classList.toggle("hidden", isAdmin);
  document.getElementById("admin-tools").classList.toggle("hidden", !isAdmin);
  document.getElementById("admin-status").textContent = isAdmin
    ? "You are logged in as admin. Review department data on the Submitted Data page, then publish the timetable."
    : "Only the admin can publish. Everyone else sees the published timetable.";
  document.getElementById("save-note").textContent = !cloudConfigured ? "● Cloud not set up"
    : (isAdmin ? "● Admin mode · publish to update the cloud" : "● Live from cloud · read-only");
}

async function fetchCloud() {
  const res = await sb.from("timetable_state").select("data, updated_at").eq("id", 1).maybeSingle();
  if (res.error) throw res.error;
  return res.data;
}

async function showPublished() {
  try {
    const row = await fetchCloud();
    if (row && row.data) { data = row.data; fixData(); refresh(); }
    else say("The timetable has not been published yet.", false);
  } catch (e) {
    say("Could not load the timetable: " + (e.message || e), false);
  }
}

// The admin role is decided by the database (user_profiles), never by "someone is logged in".
async function kitsRefreshRole() {
  isAdmin = false; kitsRole = null;
  if (cloudConfigured) {
    try {
      const sess = await sb.auth.getSession();
      if (sess.data && sess.data.session) {
        const r = await sb.rpc("kits_role");
        if (!r.error && typeof r.data === "string") kitsRole = r.data;
        isAdmin = kitsRole === "college_admin";
      }
    } catch (e) { isAdmin = false; kitsRole = null; }
  }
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
  showPage("adminsubs");
  say("Logged in as administrator.", true);
}

async function adminLogout() {
  await sb.auth.signOut();
  isAdmin = false; kitsRole = null;
  applyRole();
  showPage("view");
  await showPublished();
}

async function publishCloud() {
  const res = await sb.from("timetable_state").upsert({ id: 1, data: data, updated_at: new Date().toISOString() });
  if (res.error) say("Could not publish: " + res.error.message, false);
  else say("Published! Everyone who opens the website now sees this timetable.", true);
}

async function loadCloud() {
  try {
    const row = await fetchCloud();
    if (!row || !row.data) { say("Nothing has been published yet.", false); return; }
    data = row.data; fixData(); save(); refresh();
    say("Loaded the published timetable from the cloud.", true);
  } catch (e) {
    say("Could not load: " + (e.message || e), false);
  }
}

async function startCloud() {
  await kitsRefreshRole();
  if (isAdmin) showPage("adminsubs");
  else { showPage("view"); await showPublished(); }
}

if (cloudConfigured) { applyRole(); showPage("view"); startCloud(); }
else { applyRole(); showPage("submissions"); }