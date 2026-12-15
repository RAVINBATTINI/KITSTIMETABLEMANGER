// ===== Cloud settings: paste your own two values between the quotes =====
const SUPABASE_URL = "https://vvcbtryjkggbbaagftew.supabase.co";          // e.g. https://abcdxyz.supabase.co
const SUPABASE_KEY = "sb_publishable_kXu9daOHiclnKdjNFwv9EQ_1aeVRe_0";      // starts with sb_publishable_  (NEVER the secret key)
// =========================================================================

const cloudConfigured = SUPABASE_URL.indexOf("https://") === 0 && SUPABASE_KEY.indexOf("PASTE") !== 0 &&
                        typeof supabase !== "undefined";
const sb = cloudConfigured ? supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;
let isAdmin = false;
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
function showPage(name) {
  if (readOnly() && (name === "data" || name === "generate")) name = "view";
  document.querySelectorAll(".page").forEach(p => p.classList.add("hidden"));
  document.getElementById("page-" + name).classList.remove("hidden");
  document.querySelectorAll(".tabs button").forEach(b => b.classList.remove("active"));
  document.getElementById("nav-" + name).classList.add("active");
  say("", false);
  if (name === "data") {
    document.getElementById("set-periods").value = periods();
    document.getElementById("set-lunch").value = lunch();
  }
  refresh();
  window.scrollTo(0, 0);
}

// ---------- Settings ----------
function saveSettings() {
  const p = Number(document.getElementById("set-periods").value);
  const l = Number(document.getElementById("set-lunch").value);
  if (!(p >= 1 && p <= 10)) { say("Periods per day must be between 1 and 10.", false); return; }
  if (!(l >= 0 && l < p)) { say("Lunch must be 0 (none) or after a period before the last one.", false); return; }

  const changed = p !== periods() || l !== lunch();
  data.settings = { periods: p, lunch: l };
  if (changed) data.classes = [];
  save();
  refresh();
  say(changed ? "Settings saved. Please generate the timetable again." : "Settings saved.", true);
}

// ---------- Lists ----------
function addItem(type) {
  const input = document.getElementById("in-" + type);
  const value = input.value.trim();
  if (value === "") { say("Please type a name first.", false); return; }
  if (data[type].some(x => x.toLowerCase() === value.toLowerCase())) { say(value + " already exists.", false); return; }
  say("", false);
  data[type].push(value);
  input.value = "";
  save();
  refresh();
}

function removeItem(type, index) {
  const name = data[type][index];
  const field = fieldOf[type];
  if (data.classes.some(c => c[field] === name) || data.requirements.some(r => r[field] === name)) {
    say(name + " is used in the timetable or assignments. Remove those first.", false);
    return;
  }
  say("", false);
  data[type].splice(index, 1);
  save();
  refresh();
}

function renderData() {
  Object.keys(fieldOf).forEach(function (type) {
    document.getElementById("cnt-" + type).textContent = data[type].length;
    document.getElementById("list-" + type).innerHTML = data[type]
      .map((n, i) => `<li>${n}<button class="del" onclick="removeItem('${type}', ${i})">x</button></li>`).join("");
  });
  const slots = days.length * periods();
  document.getElementById("chip").textContent = days.length + " days · " + periods() + " periods";
  document.getElementById("slot-info").innerHTML =
    "<b>" + slots + " teaching slots per section / week</b><br>" + days.length + " days × " + periods() +
    " periods · " + (lunch() > 0 ? "Lunch after P" + lunch() : "No lunch break");
}

function fillDropdowns() {
  Object.keys(fieldOf).forEach(function (type) {
    ["sel-", "req-"].forEach(function (prefix) {
      const select = document.getElementById(prefix + type);
      const old = select.value;
      if (data[type].length === 0) { select.innerHTML = `<option value="">No ${type} yet</option>`; return; }
      select.innerHTML = data[type].map(n => `<option>${n}</option>`).join("");
      if (data[type].includes(old)) select.value = old;
    });
  });
  const pSel = document.getElementById("period");
  const oldP = pSel.value;
  let opts = "";
  for (let i = 0; i < periods(); i++) opts += `<option value="${i}">Period ${i + 1}</option>`;
  pSel.innerHTML = opts;
  if (oldP !== "" && Number(oldP) < periods()) pSel.value = oldP;
}

// ---------- Assignments (requirements) ----------
function addRequirement() {
  const section = document.getElementById("req-sections").value;
  const subject = document.getElementById("req-subjects").value;
  const teacher = document.getElementById("req-teachers").value;
  const room = document.getElementById("req-rooms").value;
  const count = Number(document.getElementById("req-count").value);
  const type = document.getElementById("req-type").value;

  if (!section || !subject || !teacher || !room) { say("Add a section, subject, faculty and room first.", false); return; }
  if (!count || count < 1 || count > 10) { say("Enter periods per week between 1 and 10.", false); return; }
  if (type === "Lab" && count % 2 !== 0) { say("Lab periods must be even (2-period blocks).", false); return; }
  if (data.requirements.some(r => r.section === section && r.subject === subject && r.type === type)) {
    say(subject + " (" + type + ") is already added for " + section + ".", false);
    return;
  }
  say("", false);
  data.requirements.push({ section, subject, teacher, room, count, type });
  document.getElementById("req-count").value = "";
  save();
  refresh();
}

function removeRequirement(index) {
  data.requirements.splice(index, 1);
  save();
  refresh();
}

function renderRequirements() {
  let html = "<tr><th>Section</th><th>Subject</th><th>Faculty</th><th>Room</th><th>Periods</th><th>Type</th><th></th></tr>";
  data.requirements.forEach(function (r, i) {
    html += `<tr><td>${r.section}</td><td>${r.subject}</td><td>${teachersOf(r).join(", ")}</td><td>${r.room}</td>
             <td>${r.count}</td><td>${r.type || "Theory"}</td>
             <td><button class="del" onclick="removeRequirement(${i})">Delete</button></td></tr>`;
  });
  document.getElementById("req-table").innerHTML = html;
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
      detail: data.sections.length + " sections · " + data.subjects.length + " subjects · " + data.teachers.length + " faculty" },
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

  function score(r, day, p) {
    const ts = teachersOf(r);
    const same = data.classes.filter(c => c.section === r.section && c.day === day && c.subject === r.subject).length;
    const today = data.classes.filter(c => c.section === r.section && c.day === day).length;
    const usage = data.classes.filter(c => c.section === r.section && c.period === p).length;
    const teacherToday = ts.length ? data.classes.filter(c => c.day === day && teachersOf(c).some(t => ts.indexOf(t) >= 0)).length : 0;
    let extra = 0;
    if (r.type === "Activity") {
      if (r.prefDays && r.prefDays.length && r.prefDays.indexOf(day) < 0) extra += 60;
      if (r.prefPeriods && r.prefPeriods.length && r.prefPeriods.indexOf(p + 1) < 0) extra += 60;
    }
    return same * 100 + today * 10 + usage * 3 + teacherToday * 4 + extra + Math.random();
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
        options.push({ day: day, p: p, s: score(r, day, p) + pc.soft * 40 });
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
        html += `<td class="cell" style="background:${colorFor(found.subject)}"><b>${d[0]}</b><small>${d[1]}</small><small>${d[2]}</small>`;
        if (mode === "sections") html += `<button class="del" onclick="removeClass('${day}', ${p})">Delete</button>`;
        html += "</td>";
      } else {
        html += "<td></td>";
      }
      if (p + 1 === L) html += `<td class="lunch">L</td>`;
    }
    html += "</tr>";
  });
  document.getElementById("timetable").innerHTML = html;
}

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

// ---------- Excel template and upload ----------
function downloadTemplate() {
  const head = ["Section", "Subject", "Teacher", "Room", "Periods per Week", "Type"];
  if (typeof XLSX === "undefined") {
    download("timetable-template.csv", head.join(",") + "\n");
    say("Excel library not loaded, so a CSV template was downloaded instead.", true);
    return;
  }
  const sheet = XLSX.utils.aoa_to_sheet([head]);
  sheet["!cols"] = [{ wch: 14 }, { wch: 24 }, { wch: 24 }, { wch: 14 }, { wch: 18 }, { wch: 10 }];
  const help = XLSX.utils.aoa_to_sheet([
    ["How to fill this template"],
    ["1. Use the sheet called Requirements. One row for each subject of each section."],
    ["2. Section, Subject, Teacher and Room are names, for example CSE-A, Maths, Ravikumar, Room 101."],
    ["3. Periods per Week is a number from 1 to 10."],
    ["4. Type is Theory or Lab. Labs are placed as continuous 2-period blocks, so Lab periods must be even."],
    ["5. Do not change the column order. Save the file and upload it in the website."]
  ]);
  help["!cols"] = [{ wch: 95 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, "Requirements");
  XLSX.utils.book_append_sheet(wb, help, "Instructions");
  XLSX.writeFile(wb, "timetable-template.xlsx");
  say("Blank template downloaded. Fill it and upload it.", true);
}

function addToList(type, value) {
  if (!data[type].some(x => x.toLowerCase() === value.toLowerCase())) data[type].push(value);
}

function addRow(section, subject, teacher, room, count, type) {
  addToList("sections", section);
  addToList("subjects", subject);
  addToList("teachers", teacher);
  addToList("rooms", room);
  if (data.requirements.some(r => r.section === section && r.subject === subject && r.type === type)) return false;
  data.requirements.push({ section, subject, teacher, room, count, type });
  return true;
}

function cell(row, i) { return row[i] === undefined || row[i] === null ? "" : String(row[i]).trim(); }

function processRows(rows) {
  const good = [];
  let skipped = 0;

  rows.forEach(function (r) {
    const section = cell(r, 0), subject = cell(r, 1), teacher = cell(r, 2), room = cell(r, 3);
    const count = Math.floor(Number(cell(r, 4)));
    const type = /^lab/i.test(cell(r, 5)) ? "Lab" : "Theory";

    if (!section && !subject && !teacher && !room) return;
    if (section.toLowerCase() === "section") return;
    if (!section || !subject || !teacher || !room || !(count >= 1 && count <= 10) || (type === "Lab" && count % 2 !== 0)) {
      skipped++;
      return;
    }
    good.push([section, subject, teacher, room, count, type]);
  });

  if (good.length === 0) { say("No valid rows found. Please fill the Excel template and try again.", false); return; }

  if (data.requirements.length > 0 &&
      confirm("Replace the existing data with this file?\n\nOK = replace everything\nCancel = add to existing data")) {
    data.requirements = []; data.classes = [];
    data.teachers = []; data.subjects = []; data.rooms = []; data.sections = [];
  }

  good.forEach(r => addRow(r[0], r[1], r[2], r[3], r[4], r[5]));
  save();

  showPage("generate");
  generate();
  if (skipped > 0) message.textContent += "  (" + skipped + " incomplete rows were skipped.)";
}

function importFile(event) {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;

  const reader = new FileReader();
  if (file.name.toLowerCase().endsWith(".csv")) {
    reader.onload = function () { processRows(reader.result.split(/\r?\n/).map(l => l.split(","))); };
    reader.readAsText(file);
    return;
  }
  if (typeof XLSX === "undefined") {
    say("Excel reader not loaded. Connect to the internet and refresh, or upload a .csv file.", false);
    return;
  }
  reader.onload = function () {
    try {
      const wb = XLSX.read(reader.result, { type: "array" });
      processRows(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "" }));
    } catch (e) {
      say("Could not read that file. Please use the downloaded template.", false);
    }
  };
  reader.readAsArrayBuffer(file);
}

// ---------- Sample and clear ----------
function loadSample() {
  const rows = [
    ["CSE-A", "Maths", "Ravikumar", "Room 101", 4, "Theory"],
    ["CSE-A", "Physics", "Suresh", "Room 101", 3, "Theory"],
    ["CSE-A", "PPS", "Anitha", "Room 101", 4, "Theory"],
    ["CSE-A", "English", "Meena", "Room 101", 3, "Theory"],
    ["CSE-A", "PPS Lab", "Anitha", "Lab 1", 2, "Lab"],
    ["CSE-B", "Maths", "Ravikumar", "Room 102", 4, "Theory"],
    ["CSE-B", "Physics", "Suresh", "Room 102", 3, "Theory"],
    ["CSE-B", "PPS", "Anitha", "Room 102", 4, "Theory"],
    ["CSE-B", "English", "Meena", "Room 102", 3, "Theory"],
    ["CSE-B", "PPS Lab", "Anitha", "Lab 1", 2, "Lab"]
  ];
  rows.forEach(r => addRow(r[0], r[1], r[2], r[3], r[4], r[5]));
  save();
  showPage("generate");
  generate();
}

function clearData() {
  if (!confirm("Clear ALL data (sections, subjects, faculty, rooms, assignments and timetable)?")) return;
  const settings = data.settings;
  data = { settings: settings };
  fixData();
  save();
  showPage("data");
  say("All data cleared.", true);
}

// ---------- Refresh ----------
function refresh() {
  renderData();
  fillDropdowns();
  renderRequirements();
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
  document.body.classList.toggle("readonly", ro);
  document.getElementById("nav-data").style.display = ro ? "none" : "";
  document.getElementById("nav-generate").style.display = ro ? "none" : "";
  document.getElementById("nav-admin").style.display = cloudConfigured ? "" : "none";
  document.getElementById("toolbar").style.display = ro ? "none" : "";
  document.getElementById("login-box").classList.toggle("hidden", isAdmin);
  document.getElementById("admin-tools").classList.toggle("hidden", !isAdmin);
  document.getElementById("admin-status").textContent = isAdmin
    ? "You are logged in as admin. Publish your timetable to show it to everyone."
    : "Only the admin can edit. Everyone else sees the published timetable.";
  document.getElementById("save-note").textContent = !cloudConfigured ? "● Saved on this device"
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
  isAdmin = false;
  if (cloudConfigured) {
    try {
      const s = await sb.auth.getSession();
      if (s.data && s.data.session) {
        const r = await sb.rpc("kits_is_admin");
        isAdmin = !r.error && r.data === true;
      }
    } catch (e) { isAdmin = false; }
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
  showPage("admin");
  say("Logged in. You can now edit and publish.", true);
}

async function adminLogout() {
  await sb.auth.signOut();
  isAdmin = false;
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
  if (isAdmin) showPage("data");
  else { showPage("view"); await showPublished(); }
}

if (cloudConfigured) { applyRole(); showPage("view"); startCloud(); }
else { applyRole(); showPage("data"); }