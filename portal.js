/* KITS department submissions (v8: every read and write is scoped by (year, semester); RPC list is in script.js).
   Part 1 (top): pure functions - read a workbook into an editable model, validate it, merge accepted submissions.
   Part 2: Faculty page ("Submissions") and Administrator page ("Submitted Data").
   Uses SheetJS (XLSX) and the Supabase client `sb` from script.js. Faculty are identified by NAME. */
(function (root) {
  "use strict";

  var DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var RULES = { unavailable: "Unavailable", preferredfree: "Preferred Free", maxperday: "Max Per Day", maxinarow: "Max In A Row" };
  var TITLES = { dr: 1, mr: 1, mrs: 1, ms: 1, miss: 1, prof: 1, professor: 1, sri: 1, shri: 1, smt: 1, sir: 1, madam: 1, mam: 1 };

  // Expected sheets and columns. `alias` lists other headings that are accepted for the same column.
  var SPEC = {
    settings: { title: "Settings", req: true, must: ["department", "year", "periods", "lunch"],
      cols: { department: "Department", year: "Year", semester: "Semester", workingDays: "Working Days", periods: "Periods Per Day", lunch: "Lunch After Period" } },
    sections: { title: "Sections", req: true, must: ["name", "room"],
      cols: { name: "Section", strength: "Strength", room: "Classroom", rollFrom: "Roll From", rollTo: "Roll To" } },
    faculty: { title: "Faculty", req: true, must: ["name"],
      cols: { name: "Name", home: "Home Department", min: "Min Hours", max: "Max Hours" }, alias: { name: ["Faculty Name", "Faculty"] } },
    subjects: { title: "Subjects", req: true, must: ["name", "section", "faculty", "periods"],
      cols: { code: "Subject Code", name: "Subject Name", section: "Section", faculty: "Faculty Name", periods: "Periods Per Week", group: "Same-Time Group" },
      alias: { faculty: ["Faculty", "Faculty ID", "Faculty Names"] } },
    labs: { title: "Labs", req: false, must: ["name", "room", "duration", "section", "faculty", "hours"],
      cols: { name: "Lab Name", room: "Room", duration: "Duration Hours", section: "Section", batch: "Batch", rollFrom: "Roll From", rollTo: "Roll To", faculty: "Faculty Names", hours: "Hours Per Week" },
      alias: { faculty: ["Faculty Name", "Faculty", "Faculty IDs", "Faculty ID"] } },
    activities: { title: "Activities", req: false, must: ["name", "section", "periods"],
      cols: { name: "Activity", section: "Section", periods: "Periods Per Week", days: "Preferred Days", periodPrefs: "Preferred Periods" } },
    preferences: { title: "Preferences", req: false, must: ["faculty", "rule"],
      cols: { faculty: "Faculty Name", rule: "Rule", day: "Day", period: "Period", priority: "Priority" }, alias: { faculty: ["Faculty", "Faculty ID"] } }
  };
  var TABLES = Object.keys(SPEC);

  function norm(s) { return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, ""); }
  function str(v) { return v == null ? "" : String(v).trim(); }
  function toInt(v) { var s = str(v); return /^\d+(\.0+)?$/.test(s) ? parseInt(s, 10) : NaN; }
  // Semester is 1 or 2 only. "Odd", "Even", "3" and blanks are NOT guessed: they return null.
  function parseSemester(v) {
    var s = str(v).toLowerCase();
    var m = /^(?:sem(?:ester)?[\s._-]*)?(1|2|i|ii)(?:\.0+)?$/.exec(s);
    if (!m) return null;
    return (m[1] === "1" || m[1] === "i") ? 1 : 2;
  }
  function splitList(v) { return str(v).split(/[;,]/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function splitNames(v) { return str(v).split(/[;\n]/).map(function (x) { return x.trim(); }).filter(Boolean); }
  // Faculty are matched by name: capitals, dots, extra spaces and titles (Dr., Mr., Prof.) are ignored.
  function nameKey(s) {
    return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(function (w) { return w && !TITLES[w]; }).join(" ");
  }
  function yearOf(v) {
    var s = str(v).toLowerCase(), m = s.match(/\d+/);
    if (m) return Number(m[0]);
    return { first: 1, i: 1, second: 2, ii: 2, third: 3, iii: 3, fourth: 4, iv: 4 }[s] || NaN;
  }
  function dayOf(v) {                       // "" = empty, null = invalid
    var s = str(v); if (!s) return "";
    var d = DAYS.filter(function (x) { return x.toLowerCase() === s.slice(0, 3).toLowerCase(); })[0];
    return d || null;
  }
  function blankRow(t) { var o = {}; Object.keys(SPEC[t].cols).forEach(function (k) { o[k] = ""; }); return o; }

  // ---- Workbook -> editable model (every value is text, exactly as typed in the sheet) ----
  function readTable(rows, spec, errors) {
    var body = (rows || []).slice(1).filter(function (r) { return r.some(function (c) { return str(c) !== ""; }); });
    if (!body.length && !spec.req) return [];
    var head = ((rows && rows[0]) || []).map(norm), idx = {}, missing = [];
    Object.keys(spec.cols).forEach(function (k) {
      var names = [spec.cols[k]].concat((spec.alias && spec.alias[k]) || []);
      idx[k] = -1;
      for (var n = 0; n < names.length && idx[k] < 0; n++) idx[k] = head.indexOf(norm(names[n]));
    });
    spec.must.forEach(function (k) { if (idx[k] < 0) missing.push(spec.cols[k]); });
    if (missing.length) { errors.push(spec.title + ": missing column " + missing.map(function (m) { return '"' + m + '"'; }).join(", ") + ". Use the downloaded blank workbook."); return []; }
    if (!body.length) { errors.push(spec.title + ": the sheet has no rows."); return []; }
    return body.map(function (r) {
      var o = {};
      Object.keys(spec.cols).forEach(function (k) { o[k] = idx[k] >= 0 ? str(r[idx[k]]) : ""; });
      return o;
    });
  }

  // sheets: { "Sheet name": [[cell, cell...], ...] }
  function modelFromSheets(sheets) {
    var errors = [], found = {}, model = {};
    Object.keys(sheets || {}).forEach(function (n) { found[norm(n)] = sheets[n]; });
    TABLES.forEach(function (k) {
      var rows = found[norm(SPEC[k].title)];
      if (!rows) { if (SPEC[k].req) errors.push('Sheet "' + SPEC[k].title + '" is missing.'); model[k] = []; return; }
      model[k] = readTable(rows, SPEC[k], errors);
    });
    if (model.settings && model.settings.length > 1) model.settings = model.settings.slice(0, 1);
    return { model: model, errors: errors };
  }

  // ---- Validate a model. Returns { issues:[{t,i,msg,section}], warnings, payload } (payload only when no issues) ----
  function live(model, t, ignore) {
    return (model[t] || []).map(function (r, i) { return { r: r, i: i }; }).filter(function (x) {
      return Object.keys(x.r).some(function (k) { return (ignore || []).indexOf(k) < 0 && str(x.r[k]) !== ""; });
    });
  }

  function validateModel(model, dept, year, semester) {
    var issues = [], warnings = [];
    function bad(t, i, msg, section) { issues.push({ t: t, i: i, msg: msg, section: section == null ? null : section }); }

    // Safety: HTML characters are never allowed in uploaded text (names are also escaped wherever they are shown)
    TABLES.forEach(function (t) {
      live(model, t).forEach(function (x) {
        Object.keys(x.r).forEach(function (k) {
          if (typeof x.r[k] === "string" && /[<>]/.test(x.r[k])) bad(t, x.i, 'The characters < and > are not allowed (found in "' + k + '"). Please remove them.');
        });
      });
    });

    var st = (model.settings || [])[0];
    if (!st) { bad("settings", -1, "The Settings row is missing."); return { issues: issues, warnings: warnings, payload: null }; }
    var d1 = norm(st.department);
    if (d1 !== norm(dept.name) && d1 !== norm(dept.code)) bad("settings", 0, 'Department is "' + st.department + '" but you are uploading for ' + dept.name + ".");
    if (yearOf(st.year) !== year) bad("settings", 0, 'Year is "' + st.year + '" but you are uploading for Year ' + year + ".");
    var semWant = (semester === 1 || semester === 2) ? semester : null, semHave = null;
    if (str(st.semester) !== "") {
      semHave = parseSemester(st.semester);
      if (semHave === null) bad("settings", 0, 'Semester must be 1 or 2 (found "' + st.semester + '"). Odd/Even or other words are not accepted.');
      else if (semWant !== null && semHave !== semWant) bad("settings", 0, 'Semester is "' + st.semester + '" but you are working on Semester ' + semWant + ".");
    }
    var P = toInt(st.periods), L = toInt(st.lunch);
    if (!(P >= 1 && P <= 10)) bad("settings", 0, "Periods Per Day must be a number from 1 to 10.");
    else if (!(L >= 0 && L < P)) bad("settings", 0, "Lunch After Period must be 0 (no lunch) or a period before the last one.");
    if (issues.length) return { issues: issues, warnings: warnings, payload: null };
    var slots = DAYS.length * P;

    // Sections
    var secMap = {}, secIdx = {}, sections = [];
    live(model, "sections").forEach(function (x) {
      var r = x.r, k = r.name.toUpperCase();
      if (!r.name) { bad("sections", x.i, "Section name is empty."); return; }
      if (secMap[k]) { bad("sections", x.i, 'Section "' + r.name + '" is repeated.'); return; }
      if (!r.room) bad("sections", x.i, "Classroom is empty.", r.name);
      if (r.strength && !(toInt(r.strength) >= 0)) bad("sections", x.i, "Strength must be a number.", r.name);
      secMap[k] = r.name; secIdx[k] = x.i;
      sections.push({ name: r.name, strength: toInt(r.strength) || 0, room: r.room, rollFrom: r.rollFrom, rollTo: r.rollTo });
    });
    if (!sections.length && !issues.length) bad("sections", -1, "Add at least one section.");
    function sec(v) { return secMap[str(v).toUpperCase()]; }

    // Faculty (by name)
    var facMap = {}, facIdx = {}, faculty = [];
    live(model, "faculty").forEach(function (x) {
      var r = x.r, k = nameKey(r.name);
      if (!k) { bad("faculty", x.i, "Name is empty."); return; }
      if (facMap[k]) { bad("faculty", x.i, 'Faculty "' + r.name + '" is repeated.'); return; }
      var mn = r.min === "" ? null : toInt(r.min), mx = r.max === "" ? null : toInt(r.max);
      if ((r.min !== "" && isNaN(mn)) || (r.max !== "" && isNaN(mx))) bad("faculty", x.i, "Min Hours and Max Hours must be numbers.");
      else if (mn != null && mx != null && mn > mx) bad("faculty", x.i, "Min Hours is bigger than Max Hours.");
      facMap[k] = r.name; facIdx[k] = x.i; faculty.push({ name: r.name, home: r.home, min: mn, max: mx });
    });
    if (!faculty.length) bad("faculty", -1, "Add at least one faculty member.");
    (function () {                                   // names that look like the same person written two ways (a warning only)
      var ks = Object.keys(facMap), shown = 0;
      for (var a = 0; a < ks.length && shown < 5; a++) for (var b2 = a + 1; b2 < ks.length && shown < 5; b2++) {
        var wa = ks[a].split(" ").sort(), wb = ks[b2].split(" ").sort(), small = wa.length < wb.length ? wa : wb, big = wa.length < wb.length ? wb : wa;
        if (wa.join(" ") === wb.join(" ") || (wa.length !== wb.length && small.every(function (w) { return big.indexOf(w) >= 0; }))) {
          warnings.push('"' + facMap[ks[a]] + '" and "' + facMap[ks[b2]] + '" may be the same person. If so, write the name the same way everywhere.'); shown++;
        }
      }
    })();
    function fac(v) { return facMap[nameKey(v)]; }

    var secLoad = {}, facLoad = {}, labBlocks = {};
    function addLoad(map, key, n) { map[key] = (map[key] || 0) + n; }

    // Subjects
    var subjects = [], seenSub = {};
    live(model, "subjects", ["section"]).forEach(function (x) {
      var r = x.r, s = sec(r.section), f = fac(r.faculty), n = toInt(r.periods);
      if (!r.name) { bad("subjects", x.i, "Subject Name is empty.", s); return; }
      if (!s) { bad("subjects", x.i, 'Section "' + r.section + '" is not in the Sections table.'); return; }
      if (!f) { bad("subjects", x.i, 'Faculty "' + r.faculty + '" is not in the Faculty table. Write the name exactly as in the Faculty sheet.', s); return; }
      if (!(n >= 1 && n <= slots)) { bad("subjects", x.i, "Periods Per Week must be a whole number from 1 to " + slots + ".", s); return; }
      var key = s + "|" + r.name.toUpperCase();
      if (seenSub[key]) { bad("subjects", x.i, r.name + " is listed twice for " + s + ".", s); return; }
      seenSub[key] = 1; addLoad(secLoad, s, n); addLoad(facLoad, f, n);
      subjects.push({ code: r.code, name: r.name, section: s, faculty: f, periods: n, group: r.group });
    });
    if (!subjects.length && !issues.length) bad("subjects", -1, "Add at least one subject.");

    // Labs
    var labs = [], seenLab = {}, fit = L > 0 ? Math.max(L, P - L) : P;
    live(model, "labs", ["section"]).forEach(function (x) {
      var r = x.r, s = sec(r.section), dur = toInt(r.duration), hrs = toInt(r.hours), names = splitNames(r.faculty), fs = [];
      if (!r.name || !r.room) { bad("labs", x.i, "Lab Name and Room are both needed.", s); return; }
      if (!s) { bad("labs", x.i, 'Section "' + r.section + '" is not in the Sections table.'); return; }
      if (dur !== 2 && dur !== 3) { bad("labs", x.i, "Duration Hours must be 2 or 3.", s); return; }
      if (dur > fit) { bad("labs", x.i, "A " + dur + "-hour lab cannot fit before or after lunch with " + P + " periods and lunch after period " + L + ".", s); return; }
      if (!(hrs >= dur) || hrs % dur !== 0) { bad("labs", x.i, "Hours Per Week must be a multiple of the duration (" + dur + ").", s); return; }
      if (!names.length) { bad("labs", x.i, "At least one faculty name is needed (separate several with ;).", s); return; }
      var unknown = names.filter(function (n) { return !fac(n); });
      if (unknown.length) { bad("labs", x.i, "Faculty not in the Faculty table: " + unknown.join(", ") + ".", s); return; }
      names.forEach(function (n) { if (fs.indexOf(fac(n)) < 0) fs.push(fac(n)); });
      var key = s + "|" + r.name.toUpperCase() + "|" + r.batch.toUpperCase();
      if (seenLab[key]) { bad("labs", x.i, "This lab/batch is listed twice for " + s + ".", s); return; }
      seenLab[key] = 1; addLoad(secLoad, s, hrs); addLoad(labBlocks, s, hrs / dur);
      fs.forEach(function (f) { addLoad(facLoad, f, hrs); });
      labs.push({ name: r.name, room: r.room, duration: dur, section: s, batch: r.batch, rollFrom: r.rollFrom, rollTo: r.rollTo, faculty: fs, hours: hrs });
    });

    // Activities
    var activities = [];
    live(model, "activities", ["section"]).forEach(function (x) {
      var r = x.r, s = sec(r.section), n = toInt(r.periods), days = [], ps = [], wrong = false;
      if (!r.name) { bad("activities", x.i, "Activity name is empty.", s); return; }
      if (!s) { bad("activities", x.i, 'Section "' + r.section + '" is not in the Sections table.'); return; }
      if (!(n >= 1 && n <= 10)) { bad("activities", x.i, "Periods Per Week must be from 1 to 10.", s); return; }
      splitList(r.days).forEach(function (d) { var v = dayOf(d); if (v) days.push(v); else wrong = true; });
      splitList(r.periodPrefs).forEach(function (p) { var v = toInt(p); if (v >= 1 && v <= P) ps.push(v); else wrong = true; });
      if (wrong) { bad("activities", x.i, "Preferred Days must be Mon-Sat and Preferred Periods must be 1-" + P + ", separated by ;", s); return; }
      addLoad(secLoad, s, n);
      activities.push({ name: r.name, section: s, periods: n, days: days, periodPrefs: ps });
    });

    // Preferences
    var preferences = [];
    live(model, "preferences").forEach(function (x) {
      var r = x.r, f = fac(r.faculty), rule = RULES[norm(r.rule)], pr = norm(r.priority);
      if (!f) { bad("preferences", x.i, 'Faculty "' + r.faculty + '" is not in the Faculty table.'); return; }
      if (!rule) { bad("preferences", x.i, "Rule must be Unavailable, Preferred Free, Max Per Day or Max In A Row."); return; }
      var priority = pr === "preferred" ? "Preferred" : (pr === "mandatory" || pr === "" ? (rule === "Preferred Free" ? "Preferred" : "Mandatory") : null);
      if (!priority) { bad("preferences", x.i, "Priority must be Mandatory or Preferred."); return; }
      var o = { faculty: f, rule: rule, day: "", period: 0, limit: 0, priority: priority };
      if (rule === "Max Per Day" || rule === "Max In A Row") {
        var lim = toInt(r.period);
        if (!(lim >= 1 && lim <= P)) { bad("preferences", x.i, rule + ": put the limit (1-" + P + ") in the Period column."); return; }
        o.limit = lim;
      } else {
        var dd = dayOf(r.day), pp = r.period === "" ? 0 : toInt(r.period);
        if (dd === null) { bad("preferences", x.i, "Day must be Mon, Tue, Wed, Thu, Fri or Sat (or empty for every day)."); return; }
        if (r.period !== "" && !(pp >= 1 && pp <= P)) { bad("preferences", x.i, "Period must be 1-" + P + " (or empty for the whole day)."); return; }
        o.day = dd; o.period = pp;
      }
      preferences.push(o);
    });

    // Capacity checks inside this year
    Object.keys(secLoad).forEach(function (s) {
      if (secLoad[s] > slots) bad("sections", secIdx[s.toUpperCase()], "Section " + s + " has " + secLoad[s] + " periods a week but only " + slots + " slots exist.", s);
    });
    Object.keys(labBlocks).forEach(function (s) {
      if (labBlocks[s] > DAYS.length) bad("sections", secIdx[s.toUpperCase()], "Section " + s + " has " + labBlocks[s] + " lab blocks a week, but only one lab per day is allowed (" + DAYS.length + " days).", s);
    });
    Object.keys(facLoad).forEach(function (f) {
      if (facLoad[f] > slots) bad("faculty", facIdx[nameKey(f)], "Faculty " + f + " has " + facLoad[f] + " periods a week but only " + slots + " slots exist.");
    });
    if (issues.length) return { issues: issues, warnings: warnings, payload: null };

    return { issues: [], warnings: warnings, payload: {
      version: 2,
      settings: { department: dept.name, year: year, semester: semHave || semWant || st.semester, periods: P, lunch: L },
      sections: sections, faculty: faculty, subjects: subjects, labs: labs, activities: activities, preferences: preferences } };
  }

  function issueText(it) {
    if (it.t && it.i >= 0) return SPEC[it.t].title + " row " + (it.i + 1) + ": " + it.msg;
    return it.t ? SPEC[it.t].title + ": " + it.msg : it.msg;
  }

  // Quick check used by tests: workbook rows -> errors list + payload
  function parseSubmission(sheets, dept, year, semester) {
    var m = modelFromSheets(sheets);
    if (m.errors.length) return { errors: m.errors, warnings: [] };
    var v = validateModel(m.model, dept, year, semester);
    return { errors: v.issues.map(issueText), warnings: v.warnings, payload: v.payload || undefined };
  }

  // Data saved by the earlier version identified faculty by ID. Turn it into the name-based format.
  function upgradePayload(p) {
    if (!p || (p.version && p.version >= 2)) return p;
    var nm = {}; (p.faculty || []).forEach(function (f) { if (f.id != null) nm[String(f.id).toUpperCase()] = f.name; });
    function n(id) { return nm[String(id).toUpperCase()] || String(id); }
    var q = JSON.parse(JSON.stringify(p)); q.version = 2;
    q.faculty = (p.faculty || []).map(function (f) { return { name: f.name, home: f.home, min: f.min, max: f.max }; });
    q.subjects = (p.subjects || []).map(function (x) { return { code: x.code, name: x.name, section: x.section, faculty: x.faculty || n(x.facultyId), periods: x.periods, group: x.group }; });
    q.labs = (p.labs || []).map(function (x) { return { name: x.name, room: x.room, duration: x.duration, section: x.section, batch: x.batch, rollFrom: x.rollFrom, rollTo: x.rollTo, faculty: x.faculty || (x.facultyIds || []).map(n), hours: x.hours }; });
    q.preferences = (p.preferences || []).map(function (x) { return { faculty: x.faculty || n(x.facultyId), rule: x.rule, day: x.day, period: x.period, limit: x.limit, priority: x.priority }; });
    return q;
  }

  // A saved payload back to an editable model
  function modelFromPayload(p0) {
    var p = upgradePayload(p0);
    function S(v) { return v == null ? "" : String(v); }
    var s = p.settings || {};
    return {
      settings: [{ department: S(s.department), year: S(s.year), semester: S(s.semester), workingDays: "Mon-Sat", periods: S(s.periods), lunch: S(s.lunch) }],
      sections: (p.sections || []).map(function (x) { return { name: S(x.name), strength: x.strength ? S(x.strength) : "", room: S(x.room), rollFrom: S(x.rollFrom), rollTo: S(x.rollTo) }; }),
      faculty: (p.faculty || []).map(function (x) { return { name: S(x.name), home: S(x.home), min: x.min == null ? "" : S(x.min), max: x.max == null ? "" : S(x.max) }; }),
      subjects: (p.subjects || []).map(function (x) { return { code: S(x.code), name: S(x.name), section: S(x.section), faculty: S(x.faculty), periods: S(x.periods), group: S(x.group) }; }),
      labs: (p.labs || []).map(function (x) { return { name: S(x.name), room: S(x.room), duration: S(x.duration), section: S(x.section), batch: S(x.batch), rollFrom: S(x.rollFrom), rollTo: S(x.rollTo), faculty: (x.faculty || []).join(";"), hours: S(x.hours) }; }),
      activities: (p.activities || []).map(function (x) { return { name: S(x.name), section: S(x.section), periods: S(x.periods), days: (x.days || []).join(";"), periodPrefs: (x.periodPrefs || []).join(";") }; }),
      preferences: (p.preferences || []).map(function (x) {
        var maxRule = x.rule === "Max Per Day" || x.rule === "Max In A Row";
        return { faculty: S(x.faculty), rule: S(x.rule), day: S(x.day), period: maxRule ? S(x.limit) : (x.period ? S(x.period) : ""), priority: S(x.priority) };
      })
    };
  }

  // ---- Merge accepted submissions into the data the timetable generator uses ----
  // accepted: [{department_id, academic_year, payload}], depts: [{id, code, name}]
  function buildData(accepted0, depts, semester) {
    var errors = [], warnings = [];
    var sem = (semester === 1 || semester === 2) ? semester : null;      // never defaulted: the caller must say which semester
    if (!accepted0 || !accepted0.length) return { errors: ["No accepted submissions yet."], warnings: [] };
    var accepted = accepted0.map(function (a) { return { department_id: a.department_id, academic_year: a.academic_year, payload: upgradePayload(a.payload) }; });
    var deptOf = {}; depts.forEach(function (d) { deptOf[d.id] = d; });
    var subs = accepted.slice().sort(function (a, b) {
      var da = deptOf[a.department_id] || {}, db = deptOf[b.department_id] || {};
      return String(da.name).localeCompare(String(db.name)) || a.academic_year - b.academic_year;
    });
    var P = subs[0].payload.settings.periods, L = subs[0].payload.settings.lunch;
    subs.forEach(function (s) {
      var x = s.payload.settings;
      if (!(x.periods >= 1 && x.periods <= 10 && x.periods === Math.floor(x.periods))) errors.push(x.department + " Year " + s.academic_year + ": Periods Per Day must be a whole number from 1 to 10 (found " + x.periods + ").");
      if (x.periods !== P || x.lunch !== L) errors.push(x.department + " Year " + s.academic_year + ": periods/lunch (" + x.periods + "/" + x.lunch + ") differ from the others (" + P + "/" + L + ").");
    });
    if (errors.length) return { errors: errors, warnings: warnings };

    // Faculty by name, shared across all departments
    var fac = {};
    function deptName(s) { return (deptOf[s.department_id] || {}).name || "a department"; }
    function deptCode(s) { return (deptOf[s.department_id] || {}).code || String(s.department_id).slice(0, 4); }
    subs.forEach(function (s) {
      s.payload.faculty.forEach(function (f) {
        var k = nameKey(f.name);
        if (!fac[k]) fac[k] = { name: f.name, min: null, max: null, depts: {}, src: [], conflict: null };
        fac[k].depts[s.department_id] = 1;
        fac[k].src.push({ dept: deptName(s), year: s.academic_year, min: f.min, max: f.max, home: str(f.home) });
      });
    });
    // A person listed by several departments may have different Min/Max hours. Nothing is overwritten silently:
    // the strictest range is used (largest minimum, smallest maximum) and every difference is reported.
    Object.keys(fac).forEach(function (k) {
      var f = fac[k], mins = [], maxs = [];
      f.src.forEach(function (x) { if (x.min != null) mins.push(x.min); if (x.max != null) maxs.push(x.max); });
      f.min = mins.length ? Math.max.apply(null, mins) : null;
      f.max = maxs.length ? Math.min.apply(null, maxs) : null;
      var differ = (mins.length > 1 && Math.min.apply(null, mins) !== Math.max.apply(null, mins)) || (maxs.length > 1 && Math.min.apply(null, maxs) !== Math.max.apply(null, maxs));
      var infeasible = f.min != null && f.max != null && f.min > f.max;
      if (differ || infeasible) {
        var parts = f.src.map(function (x) { return x.dept + " Year " + x.year + ": " + (x.min == null ? "-" : x.min) + " to " + (x.max == null ? "-" : x.max); });
        f.conflict = { infeasible: infeasible, note: "Min/Max hours differ between files (" + parts.join("; ") + ")" + (infeasible ? ". Together they are impossible (minimum above maximum)." : ". Using minimum " + f.min + " and maximum " + (f.max == null ? "none" : f.max) + ".") };
        if (infeasible) errors.push(f.name + ": " + f.conflict.note);
        else warnings.push(f.name + ": " + f.conflict.note);
      }
    });
    // The same name with different Home Departments may be two different people. They stay merged (one person, shared hours), but it is reported.
    Object.keys(fac).forEach(function (k) {
      var homes = {}, list = [];
      fac[k].src.forEach(function (x) { var h = norm(x.home); if (h && !homes[h]) { homes[h] = 1; list.push(x.home); } });
      if (list.length > 1) warnings.push('"' + fac[k].name + '" is listed with different Home Departments (' + list.join(" / ") + "). They are treated as ONE person with shared hours. If they are two different people, give them different names in the workbooks.");
    });
    if (errors.length) return { errors: errors, warnings: warnings };
    function label(name) { return fac[nameKey(name)].name; }
    // Warn about names that may be the same person written differently
    var keys = Object.keys(fac), seenPair = 0;
    for (var i = 0; i < keys.length && seenPair < 15; i++) {
      for (var j = i + 1; j < keys.length && seenPair < 15; j++) {
        var a = keys[i].split(" ").sort(), b = keys[j].split(" ").sort();
        var sameWords = a.join(" ") === b.join(" ");
        var subset = a.length !== b.length && (function (x, y) { return x.every(function (w) { return y.indexOf(w) >= 0; }); })(a.length < b.length ? a : b, a.length < b.length ? b : a);
        if (sameWords || subset) { warnings.push('Check: "' + fac[keys[i]].name + '" and "' + fac[keys[j]].name + '" may be the same person. They are treated as different people.'); seenPair++; }
      }
    }

    var owners = {};
    subs.forEach(function (s) {
      s.payload.sections.forEach(function (x) {
        var k = x.name.toUpperCase(), o = s.department_id + "|" + s.academic_year;
        (owners[k] = owners[k] || {})[o] = 1;
      });
    });
    function secName(s, name) {
      if (Object.keys(owners[name.toUpperCase()]).length < 2) return name;
      return deptCode(s) + "-Y" + s.academic_year + "-" + name;
    }

    var data = { settings: { periods: P, lunch: L }, teachers: [], subjects: [], rooms: [], sections: [], classes: [], requirements: [], prefs: [], facultyMeta: {}, locks: {}, sectionMeta: {} };
    function addTo(list, v) { if (v && list.indexOf(v) < 0) list.push(v); }
    Object.keys(fac).forEach(function (k) {
      addTo(data.teachers, fac[k].name);
      data.facultyMeta[fac[k].name] = { min: fac[k].min, max: fac[k].max, conflict: fac[k].conflict };
    });
    subs.forEach(function (s) {
      var p = s.payload, room = {}, renamed = {};
      p.sections.forEach(function (x) {
        var n = secName(s, x.name); renamed[x.name] = n; room[x.name] = x.room;
        addTo(data.sections, n); addTo(data.rooms, x.room);
        data.sectionMeta[n] = sem ? { dept: deptCode(s), year: s.academic_year, semester: sem } : { dept: deptCode(s), year: s.academic_year };
        if (n !== x.name) warnings.push('Section "' + x.name + '" appears in more than one file, so it is shown as "' + n + '".');
      });
      p.subjects.forEach(function (x) {
        addTo(data.subjects, x.name);
        var grp = str(x.group);
        data.requirements.push({ section: renamed[x.section], subject: x.name, teacher: label(x.faculty), teachers: [label(x.faculty)],
          room: room[x.section], count: x.periods, type: "Theory", len: 1, year: s.academic_year, dept: deptCode(s),
          group: grp, groupKey: grp ? deptCode(s) + "|" + s.academic_year + "|" + grp.toUpperCase() : "" });
      });
      p.labs.forEach(function (x) {
        var nm = x.name + (x.batch ? " (" + x.batch + ")" : "");
        var ts = x.faculty.map(label);
        addTo(data.subjects, nm); addTo(data.rooms, x.room);
        data.requirements.push({ section: renamed[x.section], subject: nm, teacher: ts[0], teachers: ts, room: x.room, count: x.hours, type: "Lab", len: x.duration, year: s.academic_year, dept: deptCode(s) });
      });
      p.activities.forEach(function (x) {
        addTo(data.subjects, x.name);
        data.requirements.push({ section: renamed[x.section], subject: x.name, teacher: "", teachers: [], room: "", count: x.periods,
          type: "Activity", len: 1, prefDays: x.days, prefPeriods: x.periodPrefs, year: s.academic_year, dept: deptCode(s) });
      });
      p.preferences.forEach(function (x) {
        if (!fac[nameKey(x.faculty)]) return;
        data.prefs.push({ teacher: label(x.faculty), rule: x.rule, day: x.day, period: x.period, limit: x.limit, priority: x.priority });
      });
    });
    var gm = {};
    data.requirements.forEach(function (r) { if (r.groupKey) (gm[r.groupKey] = gm[r.groupKey] || []).push(r); });
    Object.keys(gm).forEach(function (k) {
      if (gm[k].length < 2) warnings.push('Same-Time Group "' + gm[k][0].group + '" (' + gm[k][0].dept + " Year " + gm[k][0].year + ") has only one subject, so it has no effect.");
    });
    return { errors: [], warnings: warnings, data: data };
  }

  var api = { parseSubmission: parseSubmission, modelFromSheets: modelFromSheets, validateModel: validateModel, modelFromPayload: modelFromPayload,
              upgradePayload: upgradePayload, parseSemester: parseSemester, buildData: buildData, issueText: issueText, blankRow: blankRow, nameKey: nameKey, yearOf: yearOf, SPEC: SPEC, norm: norm };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.KITS = api;

  if (typeof document === "undefined") return;     // stop here when running outside a browser (tests)

  /* ====================== Part 2: screens ====================== */
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var ready = function () { return typeof sb !== "undefined" && sb; };
  // OPT-04: known Postgres / PostgREST error CODES become plain-language messages. The raw text and the code are kept in KITS_DIAG (script.js).
  // Not mapped on purpose: P0001 (our own RPC messages are already written for people) and 42883 / PGRST202 ("function not found"), because
  // the "Accept all" / "Delete" handlers below recognise a missing database function from the original message text.
  var ERR_FRIENDLY = {
    "23505": "That record already exists. Refresh the page and check the list.",
    "23503": "That record is still linked to other data, so the change was refused.",
    "23502": "A required value is missing.",
    "23514": "Some data is not in an allowed form. Check the values and try again.",
    "22P02": "A value has the wrong format.",
    "42501": "You do not have permission to do that. Sign out and sign in again, or ask the administrator.",
    "40001": "The database was busy. Please try again.",
    "40P01": "The database was busy. Please try again.",
    "55P03": "The database was busy. Please try again.",
    "57014": "The database took too long to answer. Please try again.",
    "PGRST301": "Your session has expired. Please sign out and sign in again.",
    "PGRST303": "Your session has expired. Please sign out and sign in again."
  };
  function errMsg(e) {
    var raw = (e && (e.message || e.error_description || e.details)) || String(e || "Unknown error");
    var code = e && typeof e === "object" && e.code != null ? String(e.code) : "";
    if (code && Object.prototype.hasOwnProperty.call(ERR_FRIENDLY, code)) {
      if (typeof root.kitsIgnore === "function") root.kitsIgnore({ message: "db " + code + ": " + raw });
      return ERR_FRIENDLY[code];
    }
    return raw;
  }

  // One action at a time per key. The buttons that are enabled inside `scope` are switched off while the action runs and put back
  // exactly as they were (buttons that were already disabled, such as the locked departments, are never touched).
  var BUSY = {};
  async function withBusy(key, scope, fn) {
    if (BUSY[key]) return;
    BUSY[key] = true;
    var held = [], root = scope || null;
    if (root) {
      root.setAttribute("aria-busy", "true");
      root.querySelectorAll("button").forEach(function (b) { if (!b.disabled) { b.disabled = true; held.push(b); } });
    }
    try { return await fn(); }
    catch (e) { throw e; }
    finally {
      held.forEach(function (b) { if (b.isConnected) b.disabled = false; });
      if (root) root.removeAttribute("aria-busy");
      BUSY[key] = false;
    }
  }

  // Size limits. The database refuses a payload over 5,000,000 characters of jsonb text, which is a little longer than compact JSON,
  // so the website stops at 4,000,000 bytes and an uploaded workbook at 15 MB, before anything is parsed or sent.
  var MAX_PAYLOAD_BYTES = 4000000, MAX_FILE_BYTES = 15 * 1024 * 1024;
  function utf8Bytes(text) { return typeof TextEncoder !== "undefined" ? new TextEncoder().encode(text).length : unescape(encodeURIComponent(text)).length; }
  function mb(n) { return (n / 1048576).toFixed(1) + " MB"; }
  function payloadProblem(obj) {
    var n = utf8Bytes(JSON.stringify(obj));
    return n > MAX_PAYLOAD_BYTES ? "This data is too large to send (" + mb(n) + "; the limit is " + mb(MAX_PAYLOAD_BYTES) + "). Remove unused rows or split it into fewer sections." : "";
  }
  async function refreshFaculty() {                      // a reload that fails must never turn a finished save into a "failure"
    try { await loadVersions(); return ""; }
    catch (e) { return " The list could not be refreshed (" + errMsg(e) + "). Press F5 to see the latest status."; }
  }
  function fmt(d) { return d ? new Date(d).toLocaleDateString() : ""; }
  function fmtDT(d) { return d ? new Date(d).toLocaleString() : ""; }
  function msg(elId, text, ok, list) {
    var e = $(elId); if (!e) return;
    e.className = ok ? "success-note" : "error-note";
    var h = esc(text);
    if (list && list.length) h += "<ul>" + list.slice(0, 25).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + (list.length > 25 ? "<li>... and " + (list.length - 25) + " more</li>" : "") + "</ul>";
    e.innerHTML = h;
  }
  function latest(arr) { return arr.slice().sort(function (a, b) { return b.version_no - a.version_no; })[0]; }
  var META = "id,department_id,academic_year,semester,version_no,status,source_filename,submitted_at,submitted_by,review_note,reviewed_at";
  async function getPayload(id) {
    var r = await sb.from("submission_versions").select("payload").eq("id", id).single();
    if (r.error) throw r.error;
    return r.data.payload;
  }
  async function loadDepts() {
    var s = await sb.from("kits_settings").select("required_year_count").eq("id", true).single();
    if (s.error) throw s.error;
    var d = await sb.from("departments").select("id,code,name").eq("active", true).order("name");
    if (d.error) throw d.error;
    return { years: s.data.required_year_count, depts: d.data || [] };
  }

  /* ---------- Shared editor: one drop-down block per section ----------
     ctx = { root, uid, dept, year, mode: 'edit' | 'admin' | 'view', model, verified, open, filename, dirty, issues } */
  function ensureModel(m) { TABLES.forEach(function (t) { if (!Array.isArray(m[t])) m[t] = []; }); return m; }
  function newCtx(root, uid, dept, year, mode, model, filename) {
    return { root: root, uid: uid, dept: dept, year: year, mode: mode, model: ensureModel(model), verified: {}, open: {}, init: false, filename: filename || "", dirty: false, issues: [], perBlock: {}, sem: curSem() };
  }
  function matchSec(m, name) {
    var k = str(name).toUpperCase(); if (!k) return -1;
    for (var i = 0; i < m.sections.length; i++) if (str(m.sections[i].name).toUpperCase() === k) return i;
    return -1;
  }
  function groupRows(m) {
    var g = { names: [], s: {}, fix: { subjects: [], labs: [], activities: [] } }, seen = {};
    m.sections.forEach(function (s, i) {
      var k = str(s.name).toUpperCase(); if (!k || seen[k]) return; seen[k] = 1;
      g.names.push(i); g.s[i] = { subjects: [], labs: [], activities: [] };
    });
    ["subjects", "labs", "activities"].forEach(function (t) {
      m[t].forEach(function (r, i) {
        var si = matchSec(m, r.section);
        if (si >= 0 && g.s[si]) g.s[si][t].push(i);
        else if (str(r.section) !== "" || Object.keys(r).some(function (k) { return k !== "section" && str(r[k]) !== ""; })) g.fix[t].push(i);
      });
    });
    return g;
  }
  var COLS = {
    subjects: [["code", "Code"], ["name", "Subject"], ["faculty", "Faculty name", "fac"], ["periods", "Periods/week"], ["group", "Same-time group"]],
    labs: [["name", "Lab"], ["room", "Room"], ["duration", "Hours per block", "dur"], ["batch", "Batch"], ["rollFrom", "Roll from"], ["rollTo", "Roll to"], ["faculty", "Faculty names (a;b)", "fac"], ["hours", "Hours/week"]],
    activities: [["name", "Activity"], ["periods", "Periods/week"], ["days", "Days (a;b)"], ["periodPrefs", "Periods (a;b)"]],
    faculty: [["name", "Name"], ["home", "Home department"], ["min", "Min hours"], ["max", "Max hours"]],
    preferences: [["faculty", "Faculty name", "fac"], ["rule", "Rule", "rule"], ["day", "Day"], ["period", "Period / limit"], ["priority", "Priority", "prio"]],
    fixSub: [["section", "Section", "sec"], ["code", "Code"], ["name", "Subject"], ["faculty", "Faculty name", "fac"], ["periods", "Periods/week"], ["group", "Same-time group"]],
    fixLab: [["section", "Section", "sec"], ["name", "Lab"], ["room", "Room"], ["duration", "Hours per block", "dur"], ["batch", "Batch"], ["faculty", "Faculty names", "fac"], ["hours", "Hours/week"]],
    fixAct: [["section", "Section", "sec"], ["name", "Activity"], ["periods", "Periods/week"], ["days", "Days"], ["periodPrefs", "Periods"]]
  };

  function cellHtml(ctx, t, i, c) {
    var k = c[0], kind = c[2], v = str(ctx.model[t][i][k]), base = ' data-t="' + t + '" data-i="' + i + '" data-k="' + k + '"';
    var dis = ctx.mode === "view" ? " disabled" : "";
    function sel(opts) {
      if (opts.indexOf(v) < 0) opts = opts.concat([v]);
      return "<select" + base + dis + ">" + opts.map(function (o) { return '<option value="' + esc(o) + '"' + (o === v ? " selected" : "") + ">" + esc(o || "-") + "</option>"; }).join("") + "</select>";
    }
    if (kind === "dur") return sel(["", "2", "3"]);
    if (kind === "rule") return sel(["", "Unavailable", "Preferred Free", "Max Per Day", "Max In A Row"]);
    if (kind === "prio") return sel(["", "Mandatory", "Preferred"]);
    return "<input" + base + ' value="' + esc(v) + '"' + (kind === "ro" || ctx.mode === "view" ? " readonly" : "") +
      (kind === "fac" ? ' list="dl-fac-' + ctx.uid + '"' : "") + (kind === "sec" ? ' list="dl-sec-' + ctx.uid + '"' : "") + ">";
  }
  function tableHtml(ctx, t, idxs, cols, noDelete) {
    var del = !noDelete && ctx.mode !== "view";
    var h = '<div class="table-wrap"><table class="edit-table"><tr>' + cols.map(function (c) { return "<th>" + esc(c[1]) + "</th>"; }).join("") + (del ? "<th></th>" : "") + "</tr>";
    idxs.forEach(function (i) {
      h += '<tr data-r="' + t + ":" + i + '">' + cols.map(function (c) { return "<td>" + cellHtml(ctx, t, i, c) + "</td>"; }).join("") +
        (del ? '<td><button class="del-x" data-act="del" data-t="' + t + '" data-i="' + i + '" title="Delete this row">×</button></td>' : "") + "</tr>";
    });
    return h + "</table></div>";
  }
  function addBtn(ctx, t, label, si) {
    return ctx.mode === "view" ? "" : '<button class="btn-gray sm" data-act="add" data-t="' + t + '"' + (si != null ? ' data-s="' + si + '"' : "") + ">" + label + "</button>";
  }
  function sectionStats(ctx, si) {
    var m = ctx.model, name = m.sections[si].name, st = (m.settings || [])[0] || {}, P = toInt(st.periods) || 6, acad = 0, extra = 0, subs = 0, labs = 0, acts = 0;
    function me(r) { return str(r.section).toUpperCase() === str(name).toUpperCase(); }
    m.subjects.filter(me).forEach(function (r) { if (str(r.name)) { subs++; acad += toInt(r.periods) || 0; } });
    m.labs.filter(me).forEach(function (r) { if (str(r.name)) { labs++; acad += toInt(r.hours) || 0; } });
    m.activities.filter(me).forEach(function (r) { if (str(r.name)) { acts++; extra += toInt(r.periods) || 0; } });
    var cap = 6 * P, used = acad + extra;
    return { subs: subs, labs: labs, acts: acts, acad: acad, extra: extra, used: used, cap: cap,
      text: used + " / " + cap + " hrs · Academic " + acad + " · Extracurricular " + extra + " · " + subs + " subjects, " + labs + " labs, " + acts + " activities" };
  }
  function blockHead(ctx, key, title, extra, counts) {
    var open = !!ctx.open[key];
    return '<div class="sec-head"><button type="button" class="sec-toggle" data-act="toggle" data-blk="' + key + '"><span class="arrow">' + (open ? "▾" : "▸") + "</span> " + title + "</button>" +
      '<span class="sec-counts" data-counts="' + key + '">' + (counts || "") + '</span><span class="sec-status" data-status="' + key + '"></span><span class="issue-badge" data-badge="' + key + '"></span>' + (extra || "") + "</div>";
  }
  function sectionBlock(ctx, si, g) {
    var m = ctx.model, s = m.sections[si], key = "s" + si, open = !!ctx.open[key];
    var tick = ctx.mode === "edit" ? '<label class="tick"><input type="checkbox" data-act="tick" data-s="' + si + '"' + (ctx.verified[s.name] ? " checked" : "") + "> I have verified this section</label>" : "";
    var counts = sectionStats(ctx, si).text;
    var h = '<div class="sec-block' + (open ? "" : " collapsed") + '" data-block="' + key + '">' + blockHead(ctx, key, "Section " + esc(s.name), tick, counts) + '<div class="sec-body"><div class="issues" data-issues="' + key + '"></div>';
    h += tableHtml(ctx, "sections", [si], [["name", "Section", "ro"], ["strength", "Strength"], ["room", "Classroom"], ["rollFrom", "Roll from"], ["rollTo", "Roll to"]], true);
    h += "<h4>Subjects</h4>" + tableHtml(ctx, "subjects", g.subjects, COLS.subjects) + addBtn(ctx, "subjects", "+ Add subject", si);
    h += "<h4>Labs</h4>" + tableHtml(ctx, "labs", g.labs, COLS.labs) + addBtn(ctx, "labs", "+ Add lab", si);
    h += "<h4>Activity periods</h4>" + tableHtml(ctx, "activities", g.activities, COLS.activities) + addBtn(ctx, "activities", "+ Add activity", si);
    return h + "</div></div>";
  }

  function renderEditor(ctx) {
    var m = ctx.model, g = groupRows(m), edit = ctx.mode !== "view", keepScroll = window.pageYOffset;
    var h = '<datalist id="dl-fac-' + ctx.uid + '">' + m.faculty.filter(function (f) { return str(f.name); }).map(function (f) { return '<option value="' + esc(f.name) + '">'; }).join("") + "</datalist>" +
            '<datalist id="dl-sec-' + ctx.uid + '">' + g.names.map(function (i) { return '<option value="' + esc(m.sections[i].name) + '">'; }).join("") + "</datalist>";
    var title = ctx.mode === "view" ? "Read-only view" : (ctx.mode === "admin" ? "Administrator correction" : "Check your data section by section");
    h += '<div class="ed-top"><div><h3>' + title + " · Year " + esc(ctx.year) + " · Sem " + esc(ctx.sem) + " · " + esc(ctx.dept.name) + '</h3><div class="hint">' + (ctx.filename ? "From: " + esc(ctx.filename) + " · " : "") +
         (ctx.mode === "edit" ? "Open each section, fix anything in red, then tick it." : (ctx.mode === "admin" ? "Change what is wrong, then press Save corrections." : "Open a section to see its data.")) + "</div></div>" +
         '<div class="ed-top-actions"><button class="btn-gray sm" data-act="expandall">Open all</button><button class="btn-gray sm" data-act="collapseall">Close all</button>' +
         (edit ? '<button class="btn-gray sm" data-act="addsec">+ Add section</button>' : "") +
         (ctx.mode === "view" && ctx.uid === "f" ? '<button class="btn-gray sm" data-act="closeview">Close</button>' : "") + "</div></div>";
    if (edit) h += '<div class="ed-summary"></div>';
    var cOpen = !!ctx.open.c;
    h += '<div class="sec-block common' + (cOpen ? "" : " collapsed") + '" data-block="c">' + blockHead(ctx, "c", "Common data (faculty and rules)", "", m.faculty.length + " faculty") +
         '<div class="sec-body"><div class="issues" data-issues="c"></div>' +
         "<h4>Settings</h4>" + tableHtml(ctx, "settings", [0], [["department", "Department", "ro"], ["year", "Year", "ro"], ["semester", "Semester"], ["periods", "Periods per day"], ["lunch", "Lunch after period"]], true) +
         "<h4>Faculty</h4>" + tableHtml(ctx, "faculty", m.faculty.map(function (_, i) { return i; }), COLS.faculty) + addBtn(ctx, "faculty", "+ Add faculty") +
         "<h4>Faculty rules (optional)</h4>" + tableHtml(ctx, "preferences", m.preferences.map(function (_, i) { return i; }), COLS.preferences) + addBtn(ctx, "preferences", "+ Add rule") + "</div></div>";
    g.names.forEach(function (si) { h += sectionBlock(ctx, si, g.s[si]); });
    var fixN = g.fix.subjects.length + g.fix.labs.length + g.fix.activities.length;
    if (fixN) {
      var fOpen = ctx.open.f !== false;
      h += '<div class="sec-block fixit' + (fOpen ? "" : " collapsed") + '" data-block="f">' + blockHead(ctx, "f", "Rows that need a section", "", fixN + " rows") +
           '<div class="sec-body"><div class="issues" data-issues="f"></div><p class="hint">These rows name a section that is not in your list. Pick a section in the Section column.</p>';
      if (g.fix.subjects.length) h += "<h4>Subjects</h4>" + tableHtml(ctx, "subjects", g.fix.subjects, COLS.fixSub);
      if (g.fix.labs.length) h += "<h4>Labs</h4>" + tableHtml(ctx, "labs", g.fix.labs, COLS.fixLab);
      if (g.fix.activities.length) h += "<h4>Activity periods</h4>" + tableHtml(ctx, "activities", g.fix.activities, COLS.fixAct);
      h += "</div></div>";
      if (ctx.open.f === undefined) ctx.open.f = true;
    }
    if (ctx.mode === "edit") {
      h += '<div class="ed-footer"><label>Note for the administrator (optional)<input class="ed-note" placeholder="e.g. Semester 1 data"></label>' +
           '<div class="ed-footer-actions"><button class="btn-gray" data-act="save">Save draft</button><button class="btn-green ed-submit" data-act="submit" disabled>Submit to administrator</button>' +
           '<button class="btn-gray" data-act="cancel">Close without saving</button></div><div class="hint ed-hint"></div></div>';
    } else if (ctx.mode === "admin") {
      h += '<div class="ed-footer"><label>Note about this correction (kept in the history, optional)<input class="ed-note" placeholder="e.g. Fixed faculty name spelling"></label>' +
           '<div class="ed-footer-actions"><button class="btn-green ed-submit" data-act="adm-save" disabled>Save corrections</button><button class="btn-gray" data-act="adm-cancel">Cancel</button></div><div class="hint ed-hint"></div></div>';
    }
    ctx.root.innerHTML = h;
    refreshIssues(ctx);
    if (edit) {
      if (!ctx.init) {                                   // first time: open the sections that have problems
        ctx.init = true;
        Object.keys(ctx.perBlock).forEach(function (key) {
          ctx.open[key] = true;
          var b = ctx.root.querySelector('[data-block="' + key + '"]');
          if (b) { b.classList.remove("collapsed"); var ar = b.querySelector(".arrow"); if (ar) ar.textContent = "▾"; }
        });
      }
    }
    window.scrollTo(0, keepScroll);
  }

  function sectionKeyOf(ctx, it) {                 // which block does an issue belong to? "c", "f" or "s<index>"
    var m = ctx.model, si = -1;
    if (it.section) si = matchSec(m, it.section);
    else if (it.t === "sections" && it.i >= 0) si = matchSec(m, m.sections[it.i].name);
    else if ((it.t === "subjects" || it.t === "labs" || it.t === "activities") && it.i >= 0) si = matchSec(m, m[it.t][it.i].section);
    if (si >= 0) return "s" + si;
    if ((it.t === "subjects" || it.t === "labs" || it.t === "activities") && it.i >= 0) return "f";
    return "c";
  }

  function refreshIssues(ctx) {
    var root = ctx.root, v = validateModel(ctx.model, ctx.dept, ctx.year, ctx.sem);
    ctx.issues = v.issues;
    root.querySelectorAll(".bad").forEach(function (e) { e.classList.remove("bad"); });
    root.querySelectorAll("[data-issues]").forEach(function (e) { e.innerHTML = ""; });
    root.querySelectorAll("[data-badge]").forEach(function (e) { e.textContent = ""; });
    var perBlock = {};
    v.issues.forEach(function (it) {
      var key = sectionKeyOf(ctx, it); (perBlock[key] = perBlock[key] || []).push(it);
      if (it.i >= 0) { var tr = root.querySelector('tr[data-r="' + it.t + ":" + it.i + '"]'); if (tr) tr.classList.add("bad"); }
    });
    ctx.perBlock = perBlock;
    ctx.model.sections.forEach(function (s, si) {                      // live hours, ratio and status for every section
      if (!str(s.name) || matchSec(ctx.model, s.name) !== si) return;
      var c = root.querySelector('[data-counts="s' + si + '"]'), stt = root.querySelector('[data-status="s' + si + '"]'), info = sectionStats(ctx, si);
      if (c) c.textContent = info.text;
      if (stt) {
        var label = perBlock["s" + si] ? "Error" : (ctx.mode === "edit" ? (ctx.verified[s.name] ? "Verified" : "Not verified") : "Valid");
        stt.textContent = label; stt.className = "sec-status " + (label === "Error" ? "s-err" : (label === "Not verified" ? "s-warn" : "s-ok"));
      }
    });
    Object.keys(perBlock).forEach(function (key) {
      var box = root.querySelector('[data-issues="' + key + '"]');
      if (box) box.innerHTML = "<ul>" + perBlock[key].map(function (it) { return "<li>" + esc(issueText(it)) + "</li>"; }).join("") + "</ul>";
      var bd = root.querySelector('[data-badge="' + key + '"]');
      if (bd) bd.textContent = perBlock[key].length + " problem" + (perBlock[key].length > 1 ? "s" : "");
    });
    var names = [], ticked = 0, allTicked = true;
    ctx.model.sections.forEach(function (s, si) {
      if (!str(s.name) || matchSec(ctx.model, s.name) !== si) return;
      names.push(s.name);
      if (ctx.mode !== "edit") return;
      var box = root.querySelector('input[data-act="tick"][data-s="' + si + '"]'), blocked = !!perBlock["s" + si];
      if (blocked) ctx.verified[s.name] = false;
      if (box) { box.disabled = blocked; box.checked = !!ctx.verified[s.name]; }
      if (ctx.verified[s.name]) ticked++; else allTicked = false;
    });
    ctx.model.sections.forEach(function (s, si) {                      // keep the status words in step with the ticks
      var stt = root.querySelector('[data-status="s' + si + '"]');
      if (stt && ctx.mode === "edit" && !perBlock["s" + si]) { stt.textContent = ctx.verified[s.name] ? "Verified" : "Not verified"; stt.className = "sec-status " + (ctx.verified[s.name] ? "s-ok" : "s-warn"); }
    });
    var n = v.issues.length, sum = root.querySelector(".ed-summary");
    if (sum) {
      sum.className = "ed-summary " + (n ? "has-issues" : "all-good");
      sum.textContent = (n ? n + " problem" + (n > 1 ? "s" : "") + " to fix (marked in red)." : "No problems found.") + (ctx.mode === "edit" ? "  " + ticked + " of " + names.length + " sections ticked." : "");
    }
    var ok = n === 0 && names.length > 0 && (ctx.mode !== "edit" || allTicked);
    var btn = root.querySelector(".ed-submit"), hint = root.querySelector(".ed-hint");
    if (btn) btn.disabled = !ok;
    if (hint) hint.textContent = ok ? (v.warnings && v.warnings.length ? "Notice: " + v.warnings.slice(0, 3).join(" ") : "") : (n ? "Fix the problems first." : (names.length ? "Tick every section to enable Submit." : "Add at least one section."));
  }

  function rowSection(ctx, t, i) {
    var m = ctx.model;
    if (t === "sections") return str(m.sections[i].name);
    if (t === "subjects" || t === "labs" || t === "activities") { var si = matchSec(m, m[t][i].section); return si >= 0 ? m.sections[si].name : ""; }
    return "";
  }
  function onEdit(ctx, e, final) {
    var el = e.target, t = el.getAttribute("data-t");
    if (!t || ctx.mode === "view") return;
    var i = Number(el.getAttribute("data-i")), k = el.getAttribute("data-k");
    ctx.model[t][i][k] = el.value; ctx.dirty = true;
    var sec = rowSection(ctx, t, i);
    if (sec) ctx.verified[sec] = false;
    if (final && k === "section") { renderEditor(ctx); return; }          // the row may move to another block
    refreshIssues(ctx);
  }
  function setOpen(ctx, key, open) {
    ctx.open[key] = open;
    var b = ctx.root.querySelector('[data-block="' + key + '"]');
    if (!b) return;
    b.classList.toggle("collapsed", !open);
    var ar = b.querySelector(".arrow"); if (ar) ar.textContent = open ? "▾" : "▸";
  }
  // Clicks shared by both editors. Returns true when handled.
  function editorClick(ctx, act, b) {
    if (act === "toggle") { var key = b.getAttribute("data-blk"); setOpen(ctx, key, !ctx.open[key]); return true; }
    if (act === "expandall" || act === "collapseall") {
      ctx.root.querySelectorAll("[data-block]").forEach(function (blk) { setOpen(ctx, blk.getAttribute("data-block"), act === "expandall"); });
      return true;
    }
    if (ctx.mode === "view") return false;
    if (act === "tick") { var nm = ctx.model.sections[Number(b.getAttribute("data-s"))].name; ctx.verified[nm] = b.checked; ctx.dirty = true; refreshIssues(ctx); return true; }
    if (act === "addsec") {
      var name = (prompt("New section name (for example CSE-1C):") || "").trim();
      if (!name) return true;
      if (matchSec(ctx.model, name) >= 0) { alert("That section already exists."); return true; }
      var row = blankRow("sections"); row.name = name; ctx.model.sections.push(row); ctx.dirty = true; ctx.open["s" + (ctx.model.sections.length - 1)] = true; renderEditor(ctx); return true;
    }
    if (act === "add") {
      var t = b.getAttribute("data-t"), nr = blankRow(t), si = b.getAttribute("data-s");
      if (si !== null && si !== "") { nr.section = ctx.model.sections[Number(si)].name; ctx.open["s" + si] = true; }
      ctx.model[t].push(nr); ctx.dirty = true; renderEditor(ctx); return true;
    }
    if (act === "del") {
      var dt = b.getAttribute("data-t"), di = Number(b.getAttribute("data-i")), sc = rowSection(ctx, dt, di);
      ctx.model[dt].splice(di, 1); ctx.dirty = true; if (sc) ctx.verified[sc] = false; renderEditor(ctx); return true;
    }
    return false;
  }
  // Typing is picked up by whichever editor is open inside `host`.
  function bindEditor(host, getCtx) {
    host.addEventListener("input", function (e) { var c = getCtx(); if (c && c.root && c.root.contains(e.target) && e.target.tagName === "INPUT" && e.target.hasAttribute("data-t")) onEdit(c, e, false); });
    host.addEventListener("change", function (e) { var c = getCtx(); if (c && c.root && c.root.contains(e.target) && e.target.hasAttribute("data-t")) onEdit(c, e, true); });
  }
  function inCtx(ctx, el) { return ctx && ctx.root && ctx.root.contains(el); }

  /* ====================== Faculty dashboard ("Submissions") ====================== */
  /* ---- v8 semester context. The value lives in script.js (window.kitsSemester) or the #ctx-semester selector. ---- */
  var SEM = { epoch: 0 };            // bumped on every semester change / sign-out: answers started earlier are discarded
  function curSem() {
    if (typeof root.kitsSemester === "function") { var s = Number(root.kitsSemester()); if (s === 1 || s === 2) return s; }
    var el = document.getElementById("ctx-semester"), v = el ? parseInt(el.value, 10) : 1;
    return (v === 1 || v === 2) ? v : 1;
  }
  // v8: an answer is stale when the epoch moved OR the selected semester no longer matches the one the request was made for.
  // script.js changes the semester before it calls portalOnSemesterChange (which bumps the epoch), so the epoch alone leaves a gap.
  function stale(ep, sm) { return ep !== SEM.epoch || sm !== curSem(); }
  // Effective-date lock hooks (implemented in script.js; absent = nothing locked). scope: {semester, year|null, action}
  function lockFor(year, action) {
    return typeof root.kitsCheckLocks === "function" ? (root.kitsCheckLocks({ semester: curSem(), year: year || null, action: action }) || null) : null;
  }
  async function showLock(info) {
    if (typeof root.kitsShowLockModal === "function") { await root.kitsShowLockModal(info); return; }
    root.alert("Locked: " + (info.year ? "Year " + info.year + ", " : "") + "Semester " + info.semester + (info.effective_to ? ", until " + info.effective_to : "") + ".");
  }

  var S = { profile: null, depts: [], versions: [], years: 4, ctx: null, target: null, timer: null };
  var isStaff = function () { return S.profile && S.profile.role === "department_staff"; };
  var canAct = function (deptId) { return isStaff() && S.profile.department_id === deptId; };
  var deptById = function (id) { return S.depts.filter(function (x) { return x.id === id; })[0]; };
  var fbF = function (t, ok, l) { msg("portal-feedback", t, ok, l); };

  async function loadVersions() {
    var ep = SEM.epoch, sm = curSem();
    var r = await sb.from("submission_versions").select(META).eq("semester", sm).order("submitted_at", { ascending: false });
    if (r.error) throw r.error;
    if (stale(ep, sm)) return false;                         // the semester changed (or the user signed out) while this was loading
    S.versions = r.data || [];
    return true;
  }
  function slot(deptId, y) {
    var all = S.versions.filter(function (v) { return v.department_id === deptId && v.academic_year === y; });
    function pick(st) { return latest(all.filter(function (v) { return v.status === st; })); }
    return { accepted: pick("accepted"), pending: pick("pending"), rejected: pick("rejected"), draft: pick("draft") };
  }
  // One clear status per year
  function info(deptId, y) {
    var s = slot(deptId, y), o = { s: s, label: "Not submitted", cls: "st-none", detail: "", reason: "", note: "" };
    if (s.pending) {
      o.label = s.accepted ? "Replacement pending" : "Pending review"; o.cls = "st-wait";
      o.detail = (s.pending.source_filename || "") + " · " + fmt(s.pending.submitted_at);
      if (s.accepted) o.detail += " (the accepted data stays active)";
    } else if (s.accepted) {
      o.label = "Accepted"; o.cls = "st-ok"; o.detail = "v" + s.accepted.version_no + " · " + (s.accepted.source_filename || "") + " · " + fmt(s.accepted.reviewed_at);
      o.note = s.accepted.review_note || "";
      if (s.rejected && s.rejected.version_no > s.accepted.version_no) o.reason = "Your last replacement was rejected: " + (s.rejected.review_note || "no reason given");
    } else if (s.rejected) {
      o.label = "Rejected"; o.cls = "st-bad"; o.detail = (s.rejected.source_filename || "") + " · " + fmt(s.rejected.reviewed_at);
      o.reason = "Reason: " + (s.rejected.review_note || "no reason given");
    } else if (s.draft) { o.label = "Draft"; o.cls = "st-draft"; o.detail = "saved " + fmt(s.draft.submitted_at); }
    if (s.draft && (s.pending || s.accepted || s.rejected)) o.detail += " · draft saved " + fmt(s.draft.submitted_at);
    return o;
  }

  async function loadProfile() {
    var u = await sb.auth.getUser();
    if (u.error || !u.data.user) throw new Error("Please sign in.");
    var p = await sb.from("user_profiles").select("*").eq("user_id", u.data.user.id).maybeSingle();
    if (p.error) throw p.error;
    if (!p.data) throw new Error("This login has no role yet. Ask the administrator to link it.");
    if (!p.data.approved) throw new Error("Your account is waiting for approval.");
    if (p.data.role === "college_admin") {
      if (typeof kitsRefreshRole === "function") await kitsRefreshRole();
      if (typeof kitsMode !== "undefined" && kitsMode === "admin") showPage("adminsubs");
      return;
    }
    S.profile = p.data;
    var d = await loadDepts(); S.depts = d.depts; S.years = d.years;
    await loadVersions();
    $("portal-auth")?.classList.add("hidden");
    $("portal-user")?.classList.remove("hidden");
    $("portal-user-label").textContent = S.profile.display_name;
    var mine = deptById(S.profile.department_id);
    $("portal-role-label").textContent = "Department staff - " + (mine ? mine.name : "");
    if (typeof kitsRefreshRole === "function") await kitsRefreshRole();
    S.ctx = null; renderHome(); startPolling();
    await loadPendingForCoordinator();
    if (!S.profile) throw new Error(MSG_EXPIRED);                    // FIND-03: the pending-list load ended the session (revoked / expired): do not enter the portal
  }

  function rowActions(d, y, allowed) {
    var at = ' data-d="' + esc(d.id) + '" data-y="' + esc(y) + '"';
    var lockTitle = ' disabled aria-disabled="true" title="Only this department\'s login can use this button"';
    var h = '<span class="tpl-col"><button class="btn-gray sm" data-act="tpl"' + at + (allowed ? "" : lockTitle) + ">Blank workbook (.xlsx)</button>" +
            '<button class="btn-gray sm" data-act="tpl-xls"' + at + (allowed ? "" : lockTitle) + ' title="For old computers: Excel 97-2003 format">Blank workbook (.xls)</button></span>';
    if (!allowed) return h + '<button class="btn-blue sm" data-act="upload"' + at + lockTitle + ">Upload</button>";
    var i = info(d.id, y), s = i.s;
    if (s.pending) {
      h += '<button class="btn-blue sm" disabled title="Waiting for administrator review">Upload</button><button class="btn-gray sm" data-act="viewv" data-id="' + esc(s.pending.id) + '"' + at + ">View submitted data</button>";
      if (s.accepted) h += '<button class="btn-gray sm" data-act="viewv" data-id="' + esc(s.accepted.id) + '"' + at + ">View accepted data</button>";
      return h;
    }
    h += '<button class="btn-blue sm" data-act="upload"' + at + ">" + (s.accepted ? "Upload replacement" : "Upload") + "</button>";
    if (s.draft) h += '<button class="btn-green sm" data-act="continue" data-id="' + esc(s.draft.id) + '"' + at + '>Continue draft</button><button class="sm danger" data-act="discard"' + at + ">Delete draft</button>";
    if (s.rejected && !s.accepted) h += '<button class="btn-green sm" data-act="fixrej" data-id="' + esc(s.rejected.id) + '"' + at + ">Correct rejected data</button>";
    if (s.accepted) h += '<button class="btn-gray sm" data-act="viewv" data-id="' + esc(s.accepted.id) + '"' + at + '>View accepted data</button><button class="btn-gray sm" data-act="editcur" data-id="' + esc(s.accepted.id) + '"' + at + ">Edit (needs approval)</button>";
    return h;
  }
  function rowStatus(d, y, allowed) {
    if (!allowed) return '<span class="st st-lock">Locked</span>';
    var i = info(d.id, y), h = '<span class="st ' + i.cls + '">' + i.label + "</span> " + esc(i.detail);
    if (i.s.pending) h += '<div class="lock-note">Waiting for administrator review. You can upload again after it is accepted or rejected.</div>';
    if (i.reason) h += '<div class="reject-note">' + esc(i.reason) + (i.s.accepted ? "" : "<br>Correct your data and submit again. No permission is needed.") + "</div>";
    else if (i.note) h += '<div class="hint">Administrator note: ' + esc(i.note) + "</div>";
    return h;
  }
  function homeCard(d) {
    var allowed = canAct(d.id);
    var h = '<div class="dept-card' + (allowed ? "" : " locked") + '"><div class="dept-head"><h3>' + esc(d.name) + '</h3><span class="badge' + (allowed ? " badge-on" : "") + '">' + (allowed ? "YOUR DEPARTMENT" : "LOCKED") + "</span></div>";
    for (var y = 1; y <= S.years; y++) {
      var active = S.ctx && S.ctx.dept.id === d.id && S.ctx.year === y;
      h += '<div class="year-block' + (active ? " active" : "") + '"><div class="year-row"><div class="yr-label">Year ' + esc(y) + '</div><div class="yr-status">' + rowStatus(d, y, allowed) +
           '</div><div class="yr-actions">' + rowActions(d, y, allowed) + "</div></div>" + (active ? '<div class="inline-editor"></div>' : "") + "</div>";
    }
    return h + "</div>";
  }
  function renderHome() {
    if (!S.profile) return;                          // signed out while a request was still running
    var mine = S.profile.department_id;
    var list = S.depts.slice().sort(function (a, b) { return ((b.id === mine) - (a.id === mine)) || a.name.localeCompare(b.name); });
    $("portal-grid").innerHTML = list.map(homeCard).join("");
    if (S.ctx) {
      S.ctx.root = $("portal-grid").querySelector(".inline-editor");
      if (S.ctx.root) renderEditor(S.ctx);
    }
  }

  function makeTemplate(d, y, legacy) {
    if (typeof XLSX === "undefined") { fbF("The Excel library did not load. Connect to the internet and refresh the page.", false); return; }
    var wb = XLSX.utils.book_new();
    var guide = [
      ["KITS Timetable - blank workbook for " + d.name + ", Year " + y + ", Semester " + curSem()],
      ["Semester must be 1 or 2 and must match the semester selected at the top of the page. It is already filled in."],
      ["Fill the sheets below. Do not rename sheets or change the column headings. Just add rows under the headings."],
      [""],
      ["Settings, Sections, Faculty, Subjects are required. Labs, Activities, Preferences are optional. Put all sections of the year in this one file."],
      ["Teachers are written by NAME. Write each name the same way everywhere (Faculty sheet, Subjects, Labs, Preferences). Capitals, dots and Dr./Mr./Prof. are ignored."],
      ["When a cell takes several values (Faculty Names in Labs, Preferred Days, Preferred Periods), separate them with ; for example Anitha;Meena"],
      ["Days: Mon, Tue, Wed, Thu, Fri, Sat. Periods are numbers. One period = one hour."],
      ["Lab Duration Hours is 2 or 3 and can be different for every lab. Hours Per Week must be a multiple of the duration."],
      ["Preferences Rule: Unavailable, Preferred Free, Max Per Day, Max In A Row. Priority: Mandatory or Preferred."],
      ["For Max Per Day and Max In A Row, type the limit in the Period column and leave Day empty."],
      ["A teacher who works in two departments must be written with the SAME name in both workbooks."],
      ["See the Example sheet for one filled row of each sheet. The Example sheet is ignored when you upload."]
    ];
    var gs = XLSX.utils.aoa_to_sheet(guide); gs["!cols"] = [{ wch: 120 }];
    XLSX.utils.book_append_sheet(wb, gs, "Instructions");
    TABLES.forEach(function (k) {
      var spec = SPEC[k], head = Object.keys(spec.cols).map(function (c) { return spec.cols[c]; }), rows = [head];
      if (k === "settings") rows.push([d.name, String(y), String(curSem()), "Mon-Sat", 6, 3]);
      var ws = XLSX.utils.aoa_to_sheet(rows); ws["!cols"] = head.map(function (h) { return { wch: Math.max(14, h.length + 4) }; });
      XLSX.utils.book_append_sheet(wb, ws, spec.title);
    });
    var ex = XLSX.utils.aoa_to_sheet([
      ["Sections: Section | Strength | Classroom | Roll From | Roll To"], ["CSE-1A | 60 | A101 | 24KT1A0501 | 24KT1A0560"], [""],
      ["Faculty: Name | Home Department | Min Hours | Max Hours"], ["Rajendra Prasad | Mechanical | 18 | 23"], [""],
      ["Subjects: Subject Code | Subject Name | Section | Faculty Name | Periods Per Week | Same-Time Group"], ["CS101 | Programming in C | CSE-1A | Rajendra Prasad | 4 | (leave empty)"], [""],
      ["Labs: Lab Name | Room | Duration Hours | Section | Batch | Roll From | Roll To | Faculty Names | Hours Per Week"], ["C Programming Lab | LAB-1 | 3 | CSE-1A | B1 | 24KT1A0501 | 24KT1A0530 | Rajendra Prasad;Anitha | 3"], [""],
      ["Activities: Activity | Section | Periods Per Week | Preferred Days | Preferred Periods"], ["Counselling | CSE-1A | 1 | Fri;Sat | 5;6"], [""],
      ["Preferences: Faculty Name | Rule | Day | Period | Priority"], ["Rajendra Prasad | Unavailable | Mon | 1 | Mandatory"], ["Rajendra Prasad | Max Per Day | (leave empty) | 4 | Mandatory"]
    ]);
    ex["!cols"] = [{ wch: 110 }];
    XLSX.utils.book_append_sheet(wb, ex, "Example");
    var base = "KITS-" + d.code + "-Year" + y + "-Sem" + curSem() + "-blank-workbook";
    if (legacy) XLSX.writeFile(wb, base + ".xls", { bookType: "biff8" });        // Excel 97-2003
    else XLSX.writeFile(wb, base + ".xlsx");
    fbF("Blank workbook (" + (legacy ? ".xls, Excel 97-2003" : ".xlsx") + ") downloaded for " + d.name + ", Year " + y + ", Semester " + curSem() + ".", true);
  }

  function ask(text) { return typeof root.appConfirmText === "function" ? root.appConfirmText(text) : Promise.resolve(confirm(text)); }
  function askNote(title) {
    if (typeof root.appModal !== "function") return Promise.resolve(prompt(title));
    return root.appModal({ title: title, html: "", input: { label: title }, escValue: false,
      buttons: [{ label: "Cancel", value: false, kind: "gray" }, { label: "OK", value: true, kind: "primary" }] })
      .then(function (r) { return r.value === true ? r.text : null; });
  }
  function leaveOk() { return !S.ctx || !S.ctx.dirty || confirm("You have changes that are not saved. Leave without saving?"); }
  function startEditor(d, y, model, filename, mode) {
    S.ctx = newCtx(null, "f", d, y, mode || "edit", model, filename);
    S.ctx.dirty = (mode || "edit") === "edit";
    renderHome();
    if (S.ctx.root) S.ctx.root.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function processUpload(file) {
    var t = S.target; if (!t) return;
    var d = deptById(t.d), y = t.y, sm = curSem();
    if (!canAct(d.id)) { fbF("You cannot upload for " + d.name + ".", false); return; }
    var lk = lockFor(y, "upload"); if (lk) { await showLock(lk); return; }
    if (slot(d.id, y).pending) { fbF("A submission for Year " + y + " is waiting for administrator review. You can upload again after it is accepted or rejected.", false); return; }
    if (typeof XLSX === "undefined") { fbF("The Excel reader did not load. Connect to the internet and refresh the page.", false); return; }
    if (!/\.xlsx?$/i.test(file.name)) { fbF("Please choose the Excel workbook (.xlsx or .xls).", false); return; }
    if (file.size > MAX_FILE_BYTES) { fbF("This file is " + mb(file.size) + ", which is too large (the limit is " + mb(MAX_FILE_BYTES) + "). Nothing was loaded. Remove unused sheets or rows and try again.", false); return; }
    if (!leaveOk()) return;
    try {
      var buf = await file.arrayBuffer();
      if (sm !== curSem()) { fbF("The semester was changed while the file was loading. Nothing was loaded.", false); return; }
      if (typeof root.kitsReadWorkbook !== "function") { fbF("The page did not load completely. Refresh the page (Ctrl+F5) and try again.", false); return; }
      var wb = root.kitsReadWorkbook(buf), sheets = {};          // FIX-09: sheet / row / column / cell limits are enforced here, before any sheet_to_json()
      wb.SheetNames.forEach(function (n) { sheets[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "" }); });
      var m = modelFromSheets(sheets);
      if (m.errors.length) { fbF("This file cannot be read: " + m.errors.length + " problem(s). Use the blank workbook for this year.", false, m.errors); return; }
      var st = m.model.settings[0] || blankRow("settings");
      if (str(st.department) === "") st.department = d.name;
      else if (norm(st.department) !== norm(d.name) && norm(st.department) !== norm(d.code)) { fbF('This workbook is for "' + st.department + '", but you are in ' + d.name + ". Nothing was loaded.", false); return; }
      if (str(st.year) === "") st.year = String(y);
      else if (yearOf(st.year) !== y) { fbF('This workbook is for Year "' + st.year + '", but you pressed Upload on Year ' + y + ". Nothing was loaded.", false); return; }
      if (str(st.semester) === "") st.semester = String(sm);
      else {
        var ps = parseSemester(st.semester);
        if (ps === null) { fbF('The Semester in this workbook ("' + st.semester + '") must be 1 or 2. Nothing was loaded.', false); return; }
        if (ps !== sm) { fbF("This workbook is for Semester " + ps + ", but Semester " + sm + " is selected at the top of the page. Switch the semester or use the matching workbook. Nothing was loaded.", false); return; }
        st.semester = String(ps);
      }
      if (!str(st.workingDays)) st.workingDays = "Mon-Sat";
      m.model.settings = [st];
      startEditor(d, y, m.model, file.name, "edit");
      fbF("Loaded " + file.name + ". Open each section below, fix anything in red, tick the section, then submit.", true);
    } catch (e) { fbF("Could not read that file: " + (e.message || e), false); }
  }

  async function saveDraft() {
    var c = S.ctx; if (!c) return;
    await withBusy("fac:save", $("portal-user"), async function () {
      var payload = { draft: true, model: c.model, verified: c.verified, filename: c.filename };
      var big = payloadProblem(payload);
      if (big) { fbF(big, false); return; }
      var r;
      try { r = await sb.rpc("kits_save_draft", { p_department: c.dept.id, p_year: c.year, p_semester: c.sem, p_payload: payload }); } catch (e) { r = { error: e }; }
      if (r.error) {
        var more = await refreshFaculty();                 // the status on screen may be out of date (for example a submission is now pending)
        renderHome();
        fbF("Could not save the draft: " + errMsg(r.error) + more, false);
        return;
      }
      c.dirty = false;
      var warn = await refreshFaculty();
      fbF("Draft saved. You can leave and continue later; it is not sent to the administrator." + warn, true);
    });
  }
  async function submitEditor() {
    if (!S.ctx) return;
    await withBusy("fac:submit", $("portal-user"), async function () {
      var c = S.ctx, d = c.dept, v = validateModel(c.model, d, c.year, c.sem);
      if (v.issues.length) { fbF("Fix the problems first.", false); refreshIssues(c); return; }
      var big = payloadProblem(v.payload);
      if (big) { fbF(big, false); return; }
      var note = (c.root.querySelector(".ed-note").value || "").trim() || null;
      var r;
      try { r = await sb.rpc("kits_submit", { p_department: d.id, p_year: c.year, p_semester: c.sem, p_payload: v.payload, p_filename: c.filename || "edited on the website", p_note: note }); } catch (e) { r = { error: e }; }
      if (r.error) {
        var more = await refreshFaculty();
        renderHome();
        fbF("Submit failed: " + errMsg(r.error) + more, false);
        return;
      }
      var y = c.year; S.ctx = null;
      var replacement = !!(r.data && r.data.replacement);
      var warn = await refreshFaculty();
      renderHome();
      fbF(replacement
        ? d.name + " Year " + y + ": the accepted data stays active. Your new data is waiting for administrator approval." + warn
        : d.name + " Year " + y + " submitted. Waiting for administrator review." + warn, true);
    });
  }

  // Faculty see changes made by the administrator within seconds (and when they return to the tab)
  function pollProblem(e) { return /jwt|token|session|not authenticated|401/i.test((e && (e.message || e.code)) || "") ? "Your session has expired. Please sign out and sign in again." : "Could not reach the server (" + ((e && e.message) || e) + "). Showing the last data; retrying every few seconds."; }
  // FIND-03(c): an account that was revoked (or whose session ended) mid-session is signed out cleanly. The database is the authority:
  // every read already returns nothing for such an account, so the page asks kits_role() instead of trusting an empty list.
  var MSG_REVOKED = "Your access to the coordinator portal has ended (it was revoked or is no longer approved). Contact the college administrator.";
  var MSG_EXPIRED = "Your session has expired. Please sign in again.";
  function isAuthLoss(e) {
    var code = e && e.code != null ? String(e.code) : "", text = (e && (e.message || e.error_description)) || "";
    return code === "42501" || code === "PGRST301" || code === "PGRST303" ||
      /not approved|revoked|waiting for approval|approved account|not authenticated|jwt expired/i.test(text);
  }
  function authLossText(e) {
    var code = e && e.code != null ? String(e.code) : "", text = (e && (e.message || e.error_description)) || "";
    return (code === "PGRST301" || code === "PGRST303" || /jwt|not authenticated/i.test(text)) ? MSG_EXPIRED : MSG_REVOKED;
  }
  async function forceSignOut(why) {
    if (S.leaving) return;
    S.leaving = true;
    try {
      portalReset();                                                   // stops polling and clears the lists and the access panel
      if (typeof root.kitsAfterCoordinatorLogout === "function") root.kitsAfterCoordinatorLogout();   // cover page (goCover sets kitsMode = null first, so the generic "signed out" handler stays quiet)
      if (typeof root.coverError === "function") root.coverError(why);
      if (ready()) { try { await sb.auth.signOut(); } catch (e2) { if (typeof root.kitsIgnore === "function") root.kitsIgnore(e2); } }
      if (typeof root.kitsRefreshRole === "function") await root.kitsRefreshRole();
    } finally { S.leaving = false; }
  }
  async function pollFaculty() {
    if (!S.profile || document.hidden || !ready()) return;
    try {
      var before = {}; S.versions.forEach(function (v) { before[v.id] = v.status; });
      if (await loadVersions() === false) return;                      // semester changed mid-request: ignore this answer
      S.pollN = (S.pollN || 0) + 1;
      if (S.pollN % 6 === 0 || (Object.keys(before).length && !S.versions.length)) {   // about once a minute, and at once if the list suddenly became empty
        var ep0 = SEM.epoch, rl = await sb.rpc("kits_role");
        if (!S.profile || ep0 !== SEM.epoch) return;
        if (rl.error) throw rl.error;
        if (rl.data !== "department_staff") { await forceSignOut(MSG_REVOKED); return; }
      }
      var notes = [], ctxChanged = false;
      S.versions.forEach(function (v) {
        if (S.ctx && v.department_id === S.ctx.dept.id && v.academic_year === S.ctx.year && before[v.id] !== v.status) ctxChanged = true;
        if (before[v.id] && before[v.id] !== v.status) {
          if (v.status === "rejected") notes.push("Year " + v.academic_year + " was REJECTED: " + (v.review_note || "no reason given"));
          if (v.status === "accepted") notes.push("Year " + v.academic_year + " was ACCEPTED.");
        }
      });
      if (!S.ctx || ctxChanged) renderHome();                       // an open editor is redrawn only when its own year changed
      if (ctxChanged && !notes.length) fbF("The status of Year " + S.ctx.year + " changed while you were editing. Your changes are still here.", false);
      if (S.failed) { S.failed = 0; fbF("Connection restored.", true); }
      if (notes.length) fbF("Update from the administrator: " + notes.join(" · "), notes.join("").indexOf("REJECTED") < 0);
    } catch (e) {
      if (!S.profile) return;
      if (isAuthLoss(e)) { await forceSignOut(authLossText(e)); return; }       // revoked / session ended: stop retrying, sign out
      S.failed = (S.failed || 0) + 1;
      if (S.failed === 2 || S.failed % 30 === 0) fbF(pollProblem(e), false);        // one blip is ignored; a lasting problem is shown
    }
  }
  // OPT-03: 10 s while all is well; after consecutive errors the wait doubles (20, 40, 80 s) up to 2 minutes, and returns to 10 s after one success.
  function pollDelay() { return typeof root.kitsBackoffMs === "function" ? root.kitsBackoffMs(S.failed || 0, 10000, 120000) : 10000; }
  function schedulePoll() {
    if (S.timer) clearTimeout(S.timer);
    S.timer = setTimeout(async function () {
      S.timer = null;
      try { await pollFaculty(); } catch (e) { /* pollFaculty reports its own errors */ }
      if (S.profile) schedulePoll();                                 // signed out meanwhile: the loop ends here
    }, pollDelay());
  }
  function startPolling() { if (S.timer) clearTimeout(S.timer); S.timer = null; schedulePoll(); }

  async function facultyClick(e) {
    var b = e.target.closest("[data-act]");
    if (!b || b.disabled || !S.profile) return;
    var act = b.getAttribute("data-act"), id = b.getAttribute("data-id");
    var did = b.getAttribute("data-d"), y = Number(b.getAttribute("data-y")), d = did ? deptById(did) : null;
    try {
      if (inCtx(S.ctx, b) && editorClick(S.ctx, act, b)) return;
      if ((act === "tpl" || act === "tpl-xls") && d && canAct(did)) makeTemplate(d, y, act === "tpl-xls");
      else if (act === "upload" && d && canAct(did)) {
        if (slot(did, y).pending) { fbF("Waiting for administrator review. You can upload again after it is accepted or rejected.", false); return; }
        if (!leaveOk()) return;
        var lk = lockFor(y, "upload"); if (lk) { await showLock(lk); return; }     // no await before the picker opens when nothing is locked
        S.target = { d: did, y: y }; $("portal-file").value = ""; $("portal-file").click();
      }
      else if (act === "continue" && d && canAct(did)) {
        if (!leaveOk()) return;
        var p = await getPayload(id);
        if (!p || !p.model) { fbF("This draft could not be read.", false); return; }
        startEditor(d, y, p.model, p.filename, "edit"); S.ctx.verified = p.verified || {}; S.ctx.dirty = false; renderEditor(S.ctx);
        fbF("Draft restored.", true);
      }
      else if (act === "discard" && d && canAct(did)) {
        if (!confirm("Delete the saved draft for Year " + y + "? This cannot be undone.")) return;
        await withBusy("fac:discard:" + did + ":" + y, $("portal-user"), async function () {
          var r;
          try { r = await sb.rpc("kits_discard_draft", { p_department: did, p_year: y, p_semester: curSem() }); } catch (e2) { r = { error: e2 }; }
          if (r.error) { var more = await refreshFaculty(); renderHome(); fbF("Could not delete the draft: " + errMsg(r.error) + more, false); return; }
          var warn = await refreshFaculty(); renderHome();
          fbF("Draft deleted." + warn, true);
        });
      }
      else if ((act === "editcur" || act === "fixrej") && d && canAct(did)) {
        if (!leaveOk()) return;
        var v = S.versions.filter(function (x) { return x.id === id; })[0];
        startEditor(d, y, modelFromPayload(await getPayload(id)), v ? v.source_filename : "", "edit");
        fbF(act === "fixrej" ? "Loaded the rejected data. Correct it, tick the sections and submit again." : "Loaded the accepted data. Change what you need and submit; the accepted data stays active until the administrator approves.", true);
      }
      else if (act === "viewv" && d && canAct(did)) {
        if (!leaveOk()) return;
        var vv = S.versions.filter(function (x) { return x.id === id; })[0];
        startEditor(d, y, modelFromPayload(await getPayload(id)), vv ? vv.source_filename : "", "view");
      }
      else if (act === "closeview") { S.ctx = null; renderHome(); }
      else if (act === "save") await saveDraft();
      else if (act === "submit") await submitEditor();
      else if (act === "cancel") { if (!leaveOk()) return; S.ctx = null; renderHome(); }
      else if (act === "acc-approve" || act === "acc-reject") await handleAccessAction(act, b.getAttribute("data-uid"), b.getAttribute("data-name") || "", true);
    } catch (err) { fbF(err.message || String(err), false); }
  }

  async function portalLogin() {
    if (!ready()) { fbF("The cloud is not set up yet. Put the Supabase URL and key in script.js first.", false); return; }
    await withBusy("fac:login", $("portal-auth"), async function () {
      var r;
      try { r = await sb.auth.signInWithPassword({ email: $("portal-email").value.trim(), password: $("portal-password").value }); }
      catch (e) { fbF("Could not sign in: " + errMsg(e), false); return; }
      if (r.error) { fbF(r.error.message, false); return; }
      $("portal-password").value = "";
      try { await loadProfile(); if (S.profile) fbF("Signed in.", true); }
      catch (e) { try { await sb.auth.signOut(); } catch (x) { /* already signed out */ } fbF(errMsg(e), false); }
    });
  }
  function portalReset() {
    if (S.timer) clearTimeout(S.timer);
    S.timer = null; S.profile = null; S.versions = []; S.ctx = null; S.failed = 0; S.pollN = 0; S.target = null; SEM.epoch++;
    $("portal-grid").innerHTML = "";
    var cpl = $("coord-pending-list"), cpp = $("coord-access-panel");          // FIND-03(b): the previous coordinator's pending list must never survive a sign-out
    if (cpl) cpl.innerHTML = "";
    if (cpp) cpp.classList.add("hidden");
    $("portal-user")?.classList.add("hidden"); $("portal-auth")?.classList.remove("hidden");
  }
  // PORT-01: administrator state is cleared when the session ends (script.js goCover() calls this; portalReset() never runs for an admin sign-out
  // because goCover() has already set kitsMode to null by the time the SIGNED_OUT handler checks it). A.timer === -1 means a refresh is in flight:
  // it is left alone, because that loop ends itself (and sets A.timer = 0) once isAdminNow() is false.
  function adminReset() {
    if (A.timer && A.timer !== -1) clearTimeout(A.timer);
    if (A.timer !== -1) A.timer = null;
    A.failed = 0; A.loaded = false; A.depts = []; A.versions = []; A.names = {}; A.ctx = null; A.cur = null; A.modal = null;
    SEM.epoch++;                                             // an admin request still in flight becomes stale and is never drawn
    ["adm-table", "adm-editor", "adm-detail-head", "adm-modal-actions", "adm-modal-body", "adm-lock", "adm-feedback", "adm-pending-list", "adm-active-list", "adm-access-feedback"].forEach(function (id) { var e = $(id); if (e) e.innerHTML = ""; });
    ["adm-detail", "adm-modal"].forEach(function (id) { var e = $(id); if (e) e.classList.add("hidden"); });
    ["adm-accepted", "adm-pending", "adm-required", "adm-missing"].forEach(function (id) { var e = $(id); if (e) e.textContent = "0"; });
  }
  async function portalLogout() {
    if (!leaveOk()) return;
    if (ready()) await sb.auth.signOut();
    portalReset();
    if (typeof kitsRefreshRole === "function") await kitsRefreshRole();
    fbF("Signed out.", true);
    if (typeof kitsAfterCoordinatorLogout === "function") kitsAfterCoordinatorLogout();    // back to the cover page
  }

  /* ====================== Administrator page ("Submitted Data") ====================== */
  var A = { depts: [], versions: [], names: {}, years: 4, ctx: null, cur: null, timer: null, loaded: false, modal: null };
  var fbA = function (t, ok, l) { msg("adm-feedback", t, ok, l); };
  var isAdminNow = function () { return typeof adminActive === "function" ? adminActive() : (typeof isAdmin !== "undefined" && isAdmin === true); };

  async function adminLoad() {
    if (!ready()) return;
    if (!isAdminNow()) { fbA("Sign in as administrator on the Admin Login page to see the submitted data.", false); return; }
    var sm = curSem(), ep = SEM.epoch;
    try {
      var d = await loadDepts(); A.depts = d.depts; A.years = d.years;
      var v = await sb.from("submission_versions").select(META).eq("semester", sm).neq("status", "draft").order("submitted_at", { ascending: false });
      if (v.error) throw v.error;
      if (stale(ep, sm)) return;                                      // semester changed while loading: a newer load owns the screen
      A.versions = v.data || [];
      var u = await sb.from("user_profiles").select("user_id,display_name");
      if (stale(ep, sm)) return;                                      // the semester can also change during this second request
      A.names = {}; (u.data || []).forEach(function (x) { A.names[x.user_id] = x.display_name; });
      A.loaded = true;
      fillFilters(); renderAdminTable(); await renderAdminStats();
      if (u.error) fbA("Loaded, but the names of the people who submitted could not be read (" + errMsg(u.error) + "). The \"Submitted by\" column shows a dash.", false);
      if (!A.timer) startAdminPolling();
      await loadAdminAccess();
    } catch (e) { fbA("Could not load the submissions: " + (e.message || e), false); }
  }
  // OPT-03: 30 s normally; doubles after consecutive errors (60, 120, 240 s) up to 5 minutes; one success returns it to 30 s.
  function startAdminPolling() {
    if (A.timer && A.timer !== -1) clearTimeout(A.timer);           // never two pending timers
    var delay = typeof root.kitsBackoffMs === "function" ? root.kitsBackoffMs(A.failed || 0, 30000, 300000) : 30000;
    A.timer = setTimeout(async function () {
      A.timer = -1;                                                  // truthy while a refresh runs, so the page loader cannot start a second loop
      try {
        if (!document.hidden && isAdminNow() && !(A.ctx && A.ctx.dirty) && !$("page-adminsubs")?.classList.contains("hidden")) await adminRefreshQuiet();
      } catch (e) { /* adminRefreshQuiet reports its own errors */ }
      if (isAdminNow()) startAdminPolling(); else A.timer = 0;      // the loop ends when the administrator signs out
    }, delay);
  }
  async function adminRefreshQuiet() {
    var sm = curSem(), ep = SEM.epoch;
    try {
      var v = await sb.from("submission_versions").select(META).eq("semester", sm).neq("status", "draft").order("submitted_at", { ascending: false });
      if (v.error) throw v.error;
      if (stale(ep, sm)) return false;
      A.versions = v.data || []; renderAdminTable(); await renderAdminStats();
      if (A.failed) { A.failed = 0; fbA("Connection restored.", true); }
      return true;
    } catch (e) {
      A.failed = (A.failed || 0) + 1;
      if (A.failed === 2 || A.failed % 20 === 0) fbA(pollProblem(e), false);
      return false;
    }
  }
  async function reopenQuiet(id) { try { await admOpen(id); return true; } catch (e) { return false; } }
  async function renderAdminStats() {
    var sm = curSem(), ep = SEM.epoch;
    var r = await Promise.all([sb.rpc("kits_submission_totals", { p_semester: sm }), sb.rpc("kits_generation_unlocked", { p_semester: sm })]);
    if (stale(ep, sm)) return;
    if (r[0].error) throw r[0].error;
    var t = (r[0].data || [])[0] || { required_count: 0, accepted_count: 0, pending_count: 0, missing_count: 0 };
    $("adm-accepted").textContent = t.accepted_count; $("adm-pending").textContent = t.pending_count;
    $("adm-required").textContent = t.required_count; $("adm-missing").textContent = t.missing_count;
    var open = r[1].data === true, el = $("adm-lock");
    el.className = "portal-lock" + (open ? " ready" : "");
    el.textContent = open ? "Semester " + sm + ": all " + t.required_count + " required submissions are accepted. You can build the full college timetable."
      : "Semester " + sm + ": " + t.accepted_count + " of " + t.required_count + " submissions accepted. Only accepted submissions are used; you can still build from those (you will be warned).";
  }
  function fillFilters() {
    var sel = $("adm-f-dept"), old = sel.value;
    sel.innerHTML = '<option value="">All departments</option>' + A.depts.map(function (d) { return '<option value="' + esc(d.id) + '">' + esc(d.name) + "</option>"; }).join("");
    sel.value = old;
  }
  function admRows() {
    var rows = [], fd = $("adm-f-dept").value, fs = $("adm-f-status").value;
    A.depts.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (d) {
      if (fd && fd !== d.id) return;
      for (var y = 1; y <= A.years; y++) {
        var all = A.versions.filter(function (v) { return v.department_id === d.id && v.academic_year === y; });
        var pick = function (st) { return latest(all.filter(function (v) { return v.status === st; })); };
        var pend = pick("pending"), acc = pick("accepted"), rej = pick("rejected"), list = [];
        if (pend) list.push({ v: pend, tag: acc ? "Replacement" : "" });
        if (acc) list.push({ v: acc, tag: "" });
        if (!pend && !acc && rej) list.push({ v: rej, tag: "" });
        if (!list.length) list.push({ v: null });
        list.forEach(function (x) {
          var st = x.v ? x.v.status : "none";
          if (fs && fs !== st) return;
          rows.push({ d: d, y: y, v: x.v, tag: x.tag || "", st: st });
        });
      }
    });
    return rows;
  }
  // Buttons for one submission (used in the table and in the pop-up lists)
  function admBtns(v) {
    if (!v) return "";
    var h = '<button class="btn-gray sm" data-act="adm-open" data-id="' + esc(v.id) + '">Open</button>';
    if (v.status === "pending") h += ' <button class="btn-green sm" data-act="adm-accept" data-id="' + esc(v.id) + '">Accept</button> <button class="sm danger" data-act="adm-reject" data-id="' + esc(v.id) + '">Reject</button>';
    if (v.status === "pending" || v.status === "accepted" || v.status === "rejected") h += ' <button class="sm danger" data-act="adm-delete" data-id="' + esc(v.id) + '">Delete</button>';
    return h;
  }
  // One entry per department and year, for the pop-up lists: kind = accepted | pending | required | missing
  function admSlots(kind) {
    var out = [];
    A.depts.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (d) {
      for (var y = 1; y <= A.years; y++) {
        var all = A.versions.filter(function (v) { return v.department_id === d.id && v.academic_year === y; });
        var pick = function (st) { return latest(all.filter(function (v) { return v.status === st; })); };
        var pend = pick("pending"), acc = pick("accepted"), rej = pick("rejected");
        if (kind === "accepted") { if (acc) out.push({ d: d, y: y, v: acc }); }
        else if (kind === "pending") { if (pend) out.push({ d: d, y: y, v: pend, tag: acc ? "Replacement" : "" }); }
        else if (kind === "missing") { if (!acc && !pend) out.push({ d: d, y: y, v: rej || null }); }
        else out.push({ d: d, y: y, v: pend || acc || rej || null, tag: pend && acc ? "Replacement" : "" });
      }
    });
    return out;
  }
  var MODAL_TITLE = { accepted: "Accepted submissions", pending: "Submissions waiting for review", required: "All required submissions", missing: "Not submitted yet" };
  function renderModal() {
    if (!A.modal) return;
    var kind = A.modal, list = admSlots(kind);
    $("adm-modal-title").textContent = MODAL_TITLE[kind] + " (" + list.length + ")";
    var acts = "";
    if (kind === "pending" && list.length) acts = '<button class="btn-green" data-act="adm-accept-all">Accept all (' + list.length + ")</button>";
    $("adm-modal-actions").innerHTML = acts;
    var h = '<div class="table-wrap"><table class="mini adm-table"><tr><th>Department</th><th>Year</th><th>Uploaded</th><th>Submitted by</th><th>File</th><th>Status</th><th>Actions</th></tr>';
    if (!list.length) h += '<tr><td colspan="7">' + ({ accepted: "Nothing has been accepted yet.", pending: "Nothing is waiting for review.", required: "No departments found.", missing: "Every required submission has been received." }[kind]) + "</td></tr>";
    list.forEach(function (x) {
      var v = x.v, st = v ? v.status : "none";
      var label = { pending: x.tag ? "Replacement pending" : "Pending", accepted: "Accepted", rejected: "Rejected", none: "Not submitted" }[st];
      var cls = { pending: "st-wait", accepted: "st-ok", rejected: "st-bad", none: "st-none" }[st];
      h += "<tr><td>" + esc(x.d.name) + "</td><td>" + esc(x.y) + "</td><td>" + (v ? esc(fmtDT(v.submitted_at)) : "—") + "</td><td>" + (v ? esc(A.names[v.submitted_by] || "—") : "—") +
           "</td><td>" + (v ? "v" + esc(v.version_no) + " · " + esc(v.source_filename || "") : "—") + '</td><td><span class="st ' + cls + '">' + label + "</span></td><td>" + admBtns(v) + "</td></tr>";
    });
    $("adm-modal-body").innerHTML = h + "</table></div>";
  }
  function modalItems() {
    var m = $("adm-modal"); if (!m) return [];
    return Array.prototype.filter.call(m.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])'), function (e) { return !e.disabled && e.offsetParent !== null; });
  }
  function trapModalTab(e) {
    if (e.key !== "Tab" || !A.modal) return;
    var f = modalItems(), app = $("app-modal"); if (!f.length || (app && !app.classList.contains("hidden"))) return;
    var i = f.indexOf(document.activeElement);
    if (i < 0 || (e.shiftKey ? i === 0 : i === f.length - 1)) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
  }
  function openModal(kind) {
    A.opener = document.activeElement; A.modal = kind; renderModal(); $("adm-modal")?.classList.remove("hidden");
    var f = modalItems(); if (f.length) f[0].focus();
  }
  function closeModal() {
    A.modal = null; $("adm-modal")?.classList.add("hidden");
    if (A.opener && A.opener.isConnected) A.opener.focus();
    A.opener = null;
  }

  var MISSING_RPC = /could not find the function|does not exist|PGRST202/i;
  async function admAcceptAll() {
    if (!isAdminNow()) return;
    if (A.ctx && A.ctx.dirty) { fbA("Save or cancel your corrections first.", false); return; }
    await withBusy("adm:acceptall", $("page-adminsubs"), async function () {
      var sm = curSem();
      await adminRefreshQuiet();                         // the list shown in the question is the list the database will see
      var list = admSlots("pending");
      if (!list.length) { fbA("There are no pending submissions to accept.", false); return; }
      if (!await ask("Accept all " + list.length + " Semester " + sm + " submission(s) that are pending right now?\n\nAccepted data is used to build the timetable. A replacement for data that is already accepted will take its place.")) return;
      var r;
      try { r = await sb.rpc("kits_review_all_pending", { p_note: null, p_semester: sm }); } catch (e) { r = { error: e }; }   // all or nothing, in one database call
      if (r.error) {
        var missing = MISSING_RPC.test(errMsg(r.error) + (r.error.code || ""));
        await adminRefreshQuiet();
        fbA(missing ? "Accept all is not set up in the database yet. Run the latest database migration (function kits_review_all_pending) once in Supabase." : "Nothing was accepted: " + errMsg(r.error), false);
        return;
      }
      var n = (r.data && r.data.accepted_count) || 0;
      closeModal();
      var text = n + " submission(s) accepted." + (n !== list.length ? " (" + list.length + " were pending when you confirmed; " + n + " were accepted.)" : "");
      var ok = await adminRefreshQuiet();
      if (A.cur && A.ctx && !A.ctx.dirty && !(await reopenQuiet(A.cur.id))) ok = false;
      fbA(text + (ok ? "" : " The list could not be refreshed; press Refresh."), true);
    });
  }
  async function admDelete(id) {
    if (!isAdminNow()) return;
    var v = A.versions.filter(function (x) { return x.id === id; })[0]; if (!v) return;
    if (A.ctx && A.ctx.dirty && A.cur && A.cur.id === id) { fbA("Save or cancel your corrections first.", false); return; }
    var d = A.depts.filter(function (x) { return x.id === v.department_id; })[0];
    if (!await ask("Delete this submission?\n\n" + (d ? d.name : "") + " · Year " + v.academic_year + " · v" + v.version_no + " (" + v.status + ")\nFile: " + (v.source_filename || "—") +
      "\n\nThe department will be able to upload this year again." + (v.status === "accepted" ? "\nIt will no longer be used to build the timetable." : ""))) return;
    await withBusy("adm:delete:" + id, $("page-adminsubs"), async function () {
      var r;
      try { r = await sb.rpc("kits_admin_delete_submission", { p_version: id, p_note: null }); } catch (e) { r = { error: e }; }
      if (r.error) {
        var missing = MISSING_RPC.test(errMsg(r.error) + (r.error.code || ""));
        await adminRefreshQuiet();
        fbA(missing ? "Delete is not set up in the database yet. Run the latest database migration (function kits_admin_delete_submission) once in Supabase." : "Could not delete: " + errMsg(r.error), false);
        return;
      }
      if (A.cur && A.cur.id === id) { A.ctx = null; A.cur = null; $("adm-detail")?.classList.add("hidden"); }
      var ok = await adminRefreshQuiet();
      fbA("Submission deleted." + (ok ? "" : " The list could not be refreshed; press Refresh."), true);
    });
  }

  function renderAdminTable() {
    var rows = admRows();
    var ab = $("adm-acceptall");
    if (ab) { var np = admSlots("pending").length; ab.disabled = np === 0; ab.textContent = "Accept all pending" + (np ? " (" + np + ")" : ""); }
    if (A.modal) renderModal();
    var h = '<div class="table-wrap"><table class="mini adm-table"><tr><th>Department</th><th>Year</th><th>Uploaded</th><th>Submitted by</th><th>File</th><th>Status</th><th>Actions</th></tr>';
    if (!rows.length) h += '<tr><td colspan="7">No submissions match this filter.</td></tr>';
    rows.forEach(function (r) {
      var v = r.v, label = { pending: "Pending", accepted: "Accepted", rejected: "Rejected", none: "Not submitted" }[r.st], cls = { pending: "st-wait", accepted: "st-ok", rejected: "st-bad", none: "st-none" }[r.st];
      if (r.tag) label = "Replacement pending";
      h += "<tr" + (A.cur && v && A.cur.id === v.id ? ' class="cur"' : "") + "><td>" + esc(r.d.name) + "</td><td>" + esc(r.y) + "</td><td>" + (v ? esc(fmtDT(v.submitted_at)) : "—") + "</td><td>" + (v ? esc(A.names[v.submitted_by] || "—") : "—") +
           "</td><td>" + (v ? "v" + esc(v.version_no) + " · " + esc(v.source_filename || "") : "—") + '</td><td><span class="st ' + cls + '">' + label + "</span>" +
           (v && v.status === "rejected" && v.review_note ? '<div class="reason">' + esc(v.review_note) + "</div>" : "") + "</td><td>";
      h += admBtns(v);
      h += "</td></tr>";
    });
    $("adm-table").innerHTML = h + "</table></div>";
  }

  async function admReview(id, decision) {
    if (!isAdminNow()) return;
    if (A.ctx && A.ctx.dirty) { fbA("Save or cancel your corrections first.", false); return; }
    var note = await askNote(decision === "rejected" ? "Reason for rejection (required - the department will see it):" : "Optional note for the department:");
    if (note === null) return;
    if (decision === "rejected" && !note.trim()) { fbA("A reason is required to reject.", false); return; }
    await withBusy("adm:review:" + id, $("page-adminsubs"), async function () {
      var r;
      try { r = await sb.rpc("kits_review", { p_version: id, p_decision: decision, p_note: note.trim() || null }); } catch (e) { r = { error: e }; }
      if (r.error) {
        await adminRefreshQuiet();                       // somebody else may have reviewed it already: show the real status
        if (A.cur && A.cur.id === id) await reopenQuiet(id);
        fbA("Could not mark it " + decision + ": " + errMsg(r.error), false);
        return;
      }
      var ok = await adminRefreshQuiet();
      if (A.cur && A.cur.id === id && !(await reopenQuiet(id))) ok = false;
      fbA("Submission " + decision + "." + (ok ? "" : " The list could not be refreshed; press Refresh."), true);
    });
  }
  async function admOpen(id) {
    var v = A.versions.filter(function (x) { return x.id === id; })[0]; if (!v) return;
    var d = A.depts.filter(function (x) { return x.id === v.department_id; })[0];
    if (!d) { fbA("This submission belongs to a department that is missing or no longer active, so it cannot be opened. Press Refresh, or ask the database owner to check the department list.", false); return; }
    var p = await getPayload(id);
    A.cur = { id: id, status: v.status, deptName: d.name, year: v.academic_year, sem: v.semester, v: v };
    A.ctx = newCtx($("adm-editor"), "a", d, v.academic_year, "view", modelFromPayload(p), v.source_filename); A.ctx.sem = Number(v.semester) || curSem();
    renderAdminDetail(); renderAdminTable();
    $("adm-detail")?.classList.remove("hidden"); $("adm-detail").scrollIntoView({ behavior: "smooth" });
  }
  function renderAdminDetail() {
    var c = A.cur, ctx = A.ctx, v = c.v;
    var h = '<div class="viewer-head"><div><b>' + esc(c.deptName) + " · Year " + esc(c.year) + " · Sem " + esc(c.sem) + " · v" + esc(v.version_no) + " · " + esc(c.status.toUpperCase()) + "</b>" +
      '<div class="hint">Submitted by ' + esc(A.names[v.submitted_by] || "—") + " on " + esc(fmtDT(v.submitted_at)) + (v.review_note ? " · Note: " + esc(v.review_note) : "") + '</div></div><div class="panel-actions">';
    if (ctx.mode === "view") {
      if (c.status === "pending") h += '<button class="btn-green sm" data-act="adm-accept" data-id="' + esc(c.id) + '">Accept</button><button class="sm danger" data-act="adm-reject" data-id="' + esc(c.id) + '">Reject</button>';
      if (c.status === "pending" || c.status === "accepted") h += '<button class="btn-blue sm" data-act="adm-edit">Edit data</button>';
      if (c.status === "pending" || c.status === "accepted" || c.status === "rejected") h += '<button class="sm danger" data-act="adm-delete" data-id="' + esc(c.id) + '">Delete</button>';
    }
    h += '<button class="btn-gray sm" data-act="adm-close">Close</button></div></div>';
    $("adm-detail-head").innerHTML = h;
    renderEditor(ctx);
  }
  async function admSave() {
    var ctx = A.ctx, v = validateModel(ctx.model, ctx.dept, ctx.year, ctx.sem);
    if (v.issues.length) { fbA("Fix the problems first.", false); refreshIssues(ctx); return; }
    var big = payloadProblem(v.payload);
    if (big) { fbA(big, false); return; }
    var note = (ctx.root.querySelector(".ed-note").value || "").trim() || null, id = A.cur.id;
    if (ctx.sem !== curSem() && !confirm("This submission is for Semester " + ctx.sem + ", but the planner is currently on Semester " + curSem() + ".\n\nThe corrections will be saved to the Semester " + ctx.sem + " submission only. Save anyway?")) return;
    await withBusy("adm:save", $("page-adminsubs"), async function () {
      var r;
      try { r = await sb.rpc("kits_admin_update_submission", { p_version: id, p_payload: v.payload, p_note: note }); } catch (e) { r = { error: e }; }
      if (r.error) {
        await adminRefreshQuiet();
        var cur = A.versions.filter(function (x) { return x.id === id; })[0], extra = "";
        if (!cur || (cur.status !== "pending" && cur.status !== "accepted")) {       // the submission changed under the admin: keep the typing, stop further saves
          var saveBtn = ctx.root.querySelector('[data-act="adm-save"]');
          if (saveBtn) saveBtn.disabled = true;
          extra = " This submission is now " + (cur ? cur.status : "deleted") + ", so the corrections can no longer be saved. They are still on screen.";
        }
        fbA("Could not save the corrections: " + errMsg(r.error) + extra, false);
        return;
      }
      ctx.dirty = false;
      var ok = await adminRefreshQuiet();
      if (!(await reopenQuiet(id))) ok = false;
      fbA("Corrections saved. The department will see the corrected data." + (ok ? "" : " The screen could not be refreshed; press Refresh."), true);
    });
  }
  function admClose() {
    if (A.ctx && A.ctx.dirty && !confirm("You have corrections that are not saved. Close without saving?")) return;
    A.ctx = null; A.cur = null; $("adm-detail")?.classList.add("hidden"); renderAdminTable();
  }
  async function adminClick(e) {
    var b = e.target.closest("[data-act]");
    if (!b || b.disabled || !isAdminNow()) return;
    var act = b.getAttribute("data-act"), id = b.getAttribute("data-id");
    try {
      if (inCtx(A.ctx, b) && editorClick(A.ctx, act, b)) return;
      if (act === "adm-open") { if (A.ctx && A.ctx.dirty && !confirm("You have corrections that are not saved. Open another submission anyway?")) return; closeModal(); await admOpen(id); }
      else if (act === "adm-stat") openModal(b.getAttribute("data-kind"));
      else if (act === "adm-modal-close") closeModal();
      else if (act === "adm-accept-all") await admAcceptAll();
      else if (act === "adm-delete") await admDelete(id);
      else if (act === "adm-accept") await admReview(id, "accepted");
      else if (act === "adm-reject") await admReview(id, "rejected");
      else if (act === "adm-edit") { A.ctx.mode = "admin"; A.ctx.dirty = false; A.ctx.init = false; renderAdminDetail(); }
      else if (act === "adm-cancel") { if (A.ctx.dirty && !confirm("Discard your corrections?")) return; await admOpen(A.cur.id); }
      else if (act === "adm-save") await admSave();
      else if (act === "adm-close") admClose();
      else if (act === "adm-refresh") { await adminLoad(); fbA("Refreshed.", true); }
      else if (act === "acc-approve" || act === "acc-reject" || act === "acc-revoke") await handleAccessAction(act, b.getAttribute("data-uid"), b.getAttribute("data-name"), false);
    } catch (err) { fbA(err.message || String(err), false); }
  }

  async function buildFromAccepted() {
    if (!isAdminNow()) return;
    var sm = curSem(), ep = SEM.epoch;
    try {
      var lk = lockFor(null, "build");
      for (var tries = 0; lk && lk.loading && tries < 4; tries++) {      // "still loading" is not a lock: give a slow lock refresh a moment before blocking
        await new Promise(function (ok) { setTimeout(ok, 400); });
        if (stale(ep, sm)) { fbA("The semester was changed while checking locks. Nothing was built.", false); return; }
        lk = lockFor(null, "build");
      }
      if (lk) { await showLock(lk); return; }
      var depts = A.depts.length ? A.depts : (await loadDepts()).depts;
      var r = await sb.from("submission_versions").select("department_id,academic_year,version_no,payload").eq("status", "accepted").eq("semester", sm);
      if (r.error) throw r.error;
      if (stale(ep, sm)) { fbA("The semester was changed while loading. Nothing was built.", false); return; }
      var newest = {}, dup = 0;                                   // older databases could hold two accepted versions of one year: use the newest only
      (r.data || []).forEach(function (x) {
        var k = x.department_id + "|" + x.academic_year;
        if (newest[k]) { dup++; if (x.version_no <= newest[k].version_no) return; }
        newest[k] = x;
      });
      r.data = Object.keys(newest).map(function (k) { return newest[k]; });
      var res = buildData(r.data, depts, sm);
      if (dup) res.warnings = (res.warnings || []).concat([dup + " older accepted version(s) were ignored. Run the latest database migration to clean this up for good."]);
      if (res.errors.length) { fbA("Cannot build the timetable yet:", false, res.errors); return; }
      var d = res.data, total = depts.length * (A.years || 4), n = (r.data || []).length;
      var ok = await ask("Build the Semester " + sm + " timetable from " + n + " accepted submission(s)" + (n < total ? " (only " + n + " of " + total + " are accepted)" : "") +
        "?\n\n" + d.sections.length + " sections, " + d.teachers.length + " faculty.\nThis replaces the data and timetable currently in this browser.");
      if (!ok) return;
      if (stale(ep, sm)) { fbA("The semester was changed. Nothing was built.", false); return; }
      if (!kitsLoadData(d, sm)) { fbA("The timetable was not built: the planner refused the data (see the message above, or a lock is active).", false); return; }
      showPage("generate");
      generate();
      if (res.warnings.length) fbA("Built with notes:", true, res.warnings);
    } catch (e) { fbA("Could not build: " + (e.message || e), false); }
  }

  /* ====================== v8.3 Access & Approval Management ====================== */
  var fbAcc = function (t, ok) { msg("adm-access-feedback", t, ok); };

  async function loadPendingForCoordinator() {
    var panel = $("coord-access-panel"), box = $("coord-pending-list");
    if (!panel || !box || !S.profile || !ready()) return;
    var ep = SEM.epoch, sm = curSem();
    try {
      var r = await sb.rpc("kits_pending_requests");
      if (stale(ep, sm) || !S.profile) return;                       // FIND-03: sign-out or semester switch while loading: draw nothing
      if (r.error) throw r.error;
      var list = r.data || [];
      panel.classList.toggle("hidden", !list.length);
      if (!list.length) { box.innerHTML = ""; return; }
      var h = '<div class="table-wrap"><table class="mini adm-table"><tr><th>Name</th><th>Email</th><th>Requested</th><th>Actions</th></tr>';
      list.forEach(function (x) {
        h += "<tr><td>" + esc(x.full_name) + "</td><td>" + esc(x.email) + "</td><td>" + esc(fmtDT(x.requested_at)) +
          '</td><td><button class="btn-green sm" data-act="acc-approve" data-uid="' + esc(x.user_id) + '">Approve</button> ' +
          '<button class="sm danger" data-act="acc-reject" data-uid="' + esc(x.user_id) + '" data-name="' + esc(x.full_name) + '">Reject</button></td></tr>';
      });
      box.innerHTML = h + "</table></div>";
    } catch (e) {
      if (stale(ep, sm) || !S.profile) return;
      if (isAuthLoss(e)) { await forceSignOut(authLossText(e)); return; }
      fbF("Could not load branch access requests: " + errMsg(e), false);
    }
  }

  async function loadAdminAccess() {
    var pBox = $("adm-pending-list"), aBox = $("adm-active-list");
    if (!pBox || !aBox || !isAdminNow() || !ready()) return;
    var ep = SEM.epoch, sm = curSem();
    try {
      var res = await Promise.all([sb.rpc("kits_pending_requests"), sb.rpc("kits_active_members")]);
      if (stale(ep, sm) || !isAdminNow()) return;                    // FIND-03: signed out or semester switched while loading
      if (res[0].error) throw res[0].error;
      if (res[1].error) throw res[1].error;
      var pend = res[0].data || [], act = res[1].data || [];
      var ses = await sb.auth.getSession();                         // FIND-08: who is signed in (read from the browser session, no network)
      if (stale(ep, sm) || !isAdminNow()) return;
      var myId = ses && ses.data && ses.data.session && ses.data.session.user ? ses.data.session.user.id : null;
      var adminCount = act.filter(function (m) { return m.role === "college_admin"; }).length;

      var ph = '<div class="table-wrap"><table class="mini adm-table"><tr><th>Name</th><th>Email</th><th>Role</th><th>Branch</th><th>Routing</th><th>Requested</th><th>Actions</th></tr>';
      if (!pend.length) ph += '<tr><td colspan="7">No pending access requests.</td></tr>';
      pend.forEach(function (x) {
        ph += "<tr><td>" + esc(x.full_name) + "</td><td>" + esc(x.email) + "</td><td>" + esc(x.requested_role) + "</td><td>" +
          esc(x.branch_name ? x.branch_name + " (" + x.branch_code + ")" : "—") + '</td><td><span class="route-tag">' + esc(x.routing) + "</span></td><td>" +
          esc(fmtDT(x.requested_at)) + '</td><td><button class="btn-green sm" data-act="acc-approve" data-uid="' + esc(x.user_id) + '">Approve</button> ' +
          '<button class="sm danger" data-act="acc-reject" data-uid="' + esc(x.user_id) + '" data-name="' + esc(x.full_name) + '">Reject</button></td></tr>';
      });
      pBox.innerHTML = ph + "</table></div>";

      var ah = '<div class="table-wrap"><table class="mini adm-table"><tr><th>Name</th><th>Email</th><th>Role</th><th>Branch</th><th>Actions</th></tr>';
      if (!act.length) ah += '<tr><td colspan="5">No active accounts found.</td></tr>';
      act.forEach(function (x) {
        var rLabel = x.role === "college_admin" ? "Administrator" : "Coordinator";
        var why = [];
        if (myId && x.user_id === myId) why.push("Current session");
        if (x.role === "college_admin" && adminCount <= 1) why.push("Last active admin");
        ah += "<tr><td>" + esc(x.display_name) + "</td><td>" + esc(x.email || "—") + "</td><td>" + esc(rLabel) + "</td><td>" +
          esc(x.branch_name ? x.branch_name + " (" + x.branch_code + ")" : "All / Admin") + '</td><td>' +
          (why.length ? '<span class="hint">' + esc(why.join(" · ")) + "</span>"
                      : '<button class="sm danger" data-act="acc-revoke" data-uid="' + esc(x.user_id) + '" data-name="' + esc(x.display_name) + '">Remove / Revoke</button>') + "</td></tr>";
      });
      aBox.innerHTML = ah + "</table></div>";
    } catch (e) {
      if (stale(ep, sm) || !isAdminNow()) return;
      fbAcc("Could not load accounts: " + errMsg(e), false);
    }
  }

  // FIND-03(d): one access action at a time; the buttons of the list are switched off meanwhile, so a double click cannot send the call twice.
  async function handleAccessAction(act, uid, name, isCoord) {
    var scope = isCoord ? $("coord-pending-list") : (act === "acc-revoke" ? $("adm-active-list") : $("adm-pending-list"));
    return withBusy("access", scope, function () { return doAccessAction(act, uid, name, isCoord); });
  }
  async function doAccessAction(act, uid, name, isCoord) {
    var out = isCoord ? fbF : fbAcc;
    if (act === "acc-approve") {
      var r = await sb.rpc("approve_user_request", { target_user_id: uid });
      if (r.error) { out("Could not approve: " + errMsg(r.error), false); return; }
      var msgText = (r.data && r.data.outcome === "already_processed") ? "Request was already processed." : "Access approved.";
      out(msgText, true);
    } else if (act === "acc-reject") {
      var note = null;
      if (typeof root.appModal === "function") {                     // FIND-08: the page's own dialog (prompt() only if it is missing)
        var dlg = await root.appModal({ title: "Reject access request?", escValue: false,
          html: "<p>Reject the request from <b>" + esc(name || "this person") + "</b>?</p><p class=\"hint\">The reason is optional. They can send a new request later.</p>",
          input: { label: "Reason for rejection (optional)", placeholder: "Reason (optional)" },
          buttons: [{ label: "Cancel", value: false, kind: "gray" }, { label: "Reject request", value: true, kind: "danger", submit: true }] });
        if (!dlg || dlg.value !== true) return;
        note = dlg.text || "";
      } else {
        note = prompt("Reason for rejection (optional):");
        if (note === null) return;
      }
      var rr = await sb.rpc("reject_user_request", { target_user_id: uid, p_note: note.trim() || null });
      if (rr.error) { out("Could not reject: " + errMsg(rr.error), false); return; }
      out((rr.data && rr.data.outcome === "already_processed") ? "Request was already processed." : "Request rejected.", true);
    } else if (act === "acc-revoke") {
      var ok = typeof root.appConfirmText === "function"
        ? await root.appConfirmText("Revoke portal access for " + (name || "this account") + "?\n\nThey will be blocked immediately on their next request.", { title: "Revoke access?", okLabel: "Revoke access", danger: true })
        : confirm("Revoke portal access for " + (name || "this account") + "?");
      if (!ok) return;
      var rv = await sb.rpc("revoke_coordinator_access", { target_user_id: uid });
      if (rv.error) { out("Could not revoke: " + errMsg(rv.error), false); return; }
      out("Access revoked.", true);
    }
    if (isCoord) await loadPendingForCoordinator(); else await loadAdminAccess();
  }

  window.portalLogin = portalLogin; window.portalLogout = portalLogout; window.portalReset = portalReset; window.portalAdminReset = adminReset; window.portalBuild = buildFromAccepted;
  window.portalLoadProfile = loadProfile;   // used by the cover page after a coordinator signs in
  // v8: called by script.js around a change of the #ctx-semester selector.
  window.portalCanChangeSemester = function () {
    // withBusy() keeps its own BUSY map, which script.js cannot see: refuse here while a save, submit, review or delete is in flight.
    if (Object.keys(BUSY).some(function (k) { return BUSY[k]; })) {
      var wait = "Wait for the current save or review to finish before switching semester.";
      fbF(wait, false); fbA(wait, false);
      return false;
    }
    return !((S.ctx && S.ctx.dirty) || (A.ctx && A.ctx.dirty)) || confirm("You have changes that are not saved. Switch semester and discard them?");
  };
  window.portalOnSemesterChange = async function () {
    SEM.epoch++;                                             // every request still in flight becomes stale
    var ep = SEM.epoch;
    S.ctx = null; S.target = null; S.versions = [];
    A.ctx = null; A.cur = null; A.versions = []; A.modal = null;
    var pf = $("portal-file"), dm = $("adm-modal"), dd = $("adm-detail");
    if (pf) pf.value = "";
    if (dm) dm.classList.add("hidden");
    if (dd) dd.classList.add("hidden");
    try {
      if (S.profile) {
        if (!(await loadVersions())) return;                 // a newer switch owns the screen: never draw this answer or say "Showing"
        renderHome(); fbF("Showing Semester " + curSem() + ".", true);
      }
      if (isAdminNow() && A.loaded) await adminLoad();
    } catch (e) {
      if (ep !== SEM.epoch) return;                          // the failed request was already superseded by a newer switch
      var text = "Could not load Semester " + curSem() + ": " + errMsg(e);
      if (S.profile) fbF(text, false); else fbA(text, false);
    }
  };
  window.portalOnShow = function (name) {
    if (name === "adminsubs") adminLoad();
    else if (name === "submissions" && S.profile) pollFaculty();
  };

  document.addEventListener("DOMContentLoaded", async function () {
    $("portal-user").addEventListener("click", facultyClick);
    bindEditor($("portal-user"), function () { return S.ctx; });
    $("page-adminsubs").addEventListener("click", adminClick);
    bindEditor($("page-adminsubs"), function () { return A.ctx; });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && A.modal) closeModal(); else trapModalTab(e); });
    $("adm-f-dept").addEventListener("change", renderAdminTable);
    $("adm-f-status").addEventListener("change", renderAdminTable);
    $("portal-file").addEventListener("change", function (e) { var f = e.target.files[0]; if (f && S.profile) processUpload(f); });
    $("portal-password").addEventListener("keydown", function (e) { if (e.key === "Enter") portalLogin(); });
    window.addEventListener("beforeunload", function (e) { if ((S.ctx && S.ctx.dirty) || (A.ctx && A.ctx.dirty)) { e.preventDefault(); e.returnValue = ""; } });
    document.addEventListener("visibilitychange", function () { if (!document.hidden) { if (S.profile) pollFaculty(); if (isAdminNow() && A.loaded) adminRefreshQuiet(); } });
    if (!ready()) { $("portal-setup-note")?.classList.remove("hidden"); }
    // The coordinator's profile is loaded when the Coordinator door is chosen (script.js: coverChoose / coverLoginSubmit).
  });
})(typeof window !== "undefined" ? window : globalThis);
