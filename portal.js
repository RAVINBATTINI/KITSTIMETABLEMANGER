/* KITS department submission portal (v2).
   Part 1 (top): pure functions to validate a workbook and to merge accepted submissions. No page access.
   Part 2 (bottom): the Submissions screen. Uses SheetJS (XLSX) and the Supabase client `sb` from script.js. */
(function (root) {
  "use strict";

  var DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var RULES = { unavailable: "Unavailable", preferredfree: "Preferred Free", maxperday: "Max Per Day", maxinarow: "Max In A Row" };

  // Expected sheets and columns (the website never guesses: it reads exactly this layout).
  var SPEC = {
    settings: { title: "Settings", req: true, must: ["department", "year", "periods", "lunch"],
      cols: { department: "Department", year: "Year", semester: "Semester", workingDays: "Working Days", periods: "Periods Per Day", lunch: "Lunch After Period" } },
    sections: { title: "Sections", req: true, must: ["name", "room"],
      cols: { name: "Section", strength: "Strength", room: "Classroom", rollFrom: "Roll From", rollTo: "Roll To" } },
    faculty: { title: "Faculty", req: true, must: ["id", "name"],
      cols: { id: "Faculty ID", name: "Name", home: "Home Department", min: "Min Hours", max: "Max Hours" } },
    subjects: { title: "Subjects", req: true, must: ["name", "section", "facultyId", "periods"],
      cols: { code: "Subject Code", name: "Subject Name", section: "Section", facultyId: "Faculty ID", periods: "Periods Per Week", group: "Same-Time Group" } },
    labs: { title: "Labs", req: false, must: ["name", "room", "duration", "section", "facultyIds", "hours"],
      cols: { name: "Lab Name", room: "Room", duration: "Duration Hours", section: "Section", batch: "Batch", rollFrom: "Roll From", rollTo: "Roll To", facultyIds: "Faculty IDs", hours: "Hours Per Week" } },
    activities: { title: "Activities", req: false, must: ["name", "section", "periods"],
      cols: { name: "Activity", section: "Section", periods: "Periods Per Week", days: "Preferred Days", periodPrefs: "Preferred Periods" } },
    preferences: { title: "Preferences", req: false, must: ["facultyId", "rule"],
      cols: { facultyId: "Faculty ID", rule: "Rule", day: "Day", period: "Period", priority: "Priority" } }
  };

  function norm(s) { return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, ""); }
  function str(v) { return v == null ? "" : String(v).trim(); }
  function toInt(v) { var s = str(v); return /^\d+(\.0+)?$/.test(s) ? parseInt(s, 10) : NaN; }
  function splitList(v) { return str(v).split(/[;,]/).map(function (x) { return x.trim(); }).filter(Boolean); }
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

  // Turn one sheet (array of rows) into objects keyed by our column names.
  function readTable(rows, spec, errors) {
    var body = (rows || []).slice(1).filter(function (r) { return r.some(function (c) { return str(c) !== ""; }); });
    if (!body.length && !spec.req) return [];
    var head = ((rows && rows[0]) || []).map(norm), idx = {}, missing = [];
    Object.keys(spec.cols).forEach(function (k) { idx[k] = head.indexOf(norm(spec.cols[k])); });
    spec.must.forEach(function (k) { if (idx[k] < 0) missing.push(spec.cols[k]); });
    if (missing.length) { errors.push(spec.title + ": missing column " + missing.map(function (m) { return '"' + m + '"'; }).join(", ") + ". Use the downloaded blank workbook."); return []; }
    if (!body.length) { errors.push(spec.title + ": the sheet has no rows."); return []; }
    var out = [];
    (rows || []).forEach(function (r, i) {
      if (i === 0 || !r.some(function (c) { return str(c) !== ""; })) return;
      var o = { _row: i + 1 };
      Object.keys(spec.cols).forEach(function (k) { o[k] = idx[k] >= 0 ? str(r[idx[k]]) : ""; });
      out.push(o);
    });
    return out;
  }

  // sheets: { "Sheet name": [[cell, cell...], ...] }.  dept: {name, code}.  year: number.
  function parseSubmission(sheets, dept, year) {
    var errors = [], warnings = [], found = {};
    Object.keys(sheets || {}).forEach(function (n) { found[norm(n)] = sheets[n]; });
    var t = {};
    Object.keys(SPEC).forEach(function (k) {
      var rows = found[norm(SPEC[k].title)];
      if (!rows) { if (SPEC[k].req) errors.push('Sheet "' + SPEC[k].title + '" is missing.'); t[k] = []; return; }
      t[k] = readTable(rows, SPEC[k], errors);
    });
    if (errors.length) return { errors: errors, warnings: warnings };
    function at(sheet, r) { return SPEC[sheet].title + " row " + r._row + ": "; }

    // Settings
    var st = t.settings[0];
    if (t.settings.length > 1) warnings.push("Settings: only the first row is used.");
    var d1 = norm(st.department);
    if (d1 !== norm(dept.name) && d1 !== norm(dept.code)) errors.push('Settings: Department is "' + st.department + '" but you are uploading for ' + dept.name + ".");
    if (yearOf(st.year) !== year) errors.push('Settings: Year is "' + st.year + '" but you are uploading for Year ' + year + ".");
    var P = toInt(st.periods), L = toInt(st.lunch);
    if (!(P >= 1 && P <= 10)) errors.push("Settings: Periods Per Day must be a number from 1 to 10.");
    if (!(L >= 0 && L < P)) errors.push("Settings: Lunch After Period must be 0 (no lunch) or a period before the last one.");
    if (errors.length) return { errors: errors, warnings: warnings };
    var slots = DAYS.length * P;

    // Sections
    var secMap = {}, sections = [];
    t.sections.forEach(function (r) {
      var k = r.name.toUpperCase();
      if (!r.name) { errors.push(at("sections", r) + "Section name is empty."); return; }
      if (secMap[k]) { errors.push(at("sections", r) + 'Section "' + r.name + '" is repeated.'); return; }
      if (!r.room) errors.push(at("sections", r) + "Classroom is empty.");
      if (r.strength && !(toInt(r.strength) >= 0)) errors.push(at("sections", r) + "Strength must be a number.");
      secMap[k] = r.name; sections.push({ name: r.name, strength: toInt(r.strength) || 0, room: r.room, rollFrom: r.rollFrom, rollTo: r.rollTo });
    });
    function sec(v) { return secMap[str(v).toUpperCase()]; }

    // Faculty
    var facMap = {}, faculty = [];
    t.faculty.forEach(function (r) {
      var k = r.id.toUpperCase();
      if (!r.id || !r.name) { errors.push(at("faculty", r) + "Faculty ID and Name are both needed."); return; }
      if (facMap[k]) { errors.push(at("faculty", r) + 'Faculty ID "' + r.id + '" is repeated.'); return; }
      var mn = r.min === "" ? null : toInt(r.min), mx = r.max === "" ? null : toInt(r.max);
      if ((r.min !== "" && isNaN(mn)) || (r.max !== "" && isNaN(mx))) errors.push(at("faculty", r) + "Min Hours and Max Hours must be numbers.");
      else if (mn != null && mx != null && mn > mx) errors.push(at("faculty", r) + "Min Hours is bigger than Max Hours.");
      facMap[k] = r.id; faculty.push({ id: r.id, name: r.name, home: r.home, min: mn, max: mx });
    });
    function fac(v) { return facMap[str(v).toUpperCase()]; }

    var secLoad = {}, facLoad = {}, labBlocks = {};
    function addLoad(map, key, n) { map[key] = (map[key] || 0) + n; }

    // Subjects
    var subjects = [], seenSub = {};
    t.subjects.forEach(function (r) {
      var s = sec(r.section), f = fac(r.facultyId), n = toInt(r.periods);
      if (!r.name) { errors.push(at("subjects", r) + "Subject Name is empty."); return; }
      if (!s) { errors.push(at("subjects", r) + 'Section "' + r.section + '" is not in the Sections sheet.'); return; }
      if (!f) { errors.push(at("subjects", r) + 'Faculty ID "' + r.facultyId + '" is not in the Faculty sheet.'); return; }
      if (!(n >= 1 && n <= slots)) { errors.push(at("subjects", r) + "Periods Per Week must be a whole number from 1 to " + slots + "."); return; }
      var key = s + "|" + r.name.toUpperCase();
      if (seenSub[key]) { errors.push(at("subjects", r) + r.name + " is listed twice for " + s + "."); return; }
      seenSub[key] = 1; addLoad(secLoad, s, n); addLoad(facLoad, f, n);
      subjects.push({ code: r.code, name: r.name, section: s, facultyId: f, periods: n, group: r.group });
    });

    // Labs
    var labs = [], seenLab = {}, fit = L > 0 ? Math.max(L, P - L) : P;
    t.labs.forEach(function (r) {
      var s = sec(r.section), dur = toInt(r.duration), hrs = toInt(r.hours), ids = splitList(r.facultyIds), fs = [];
      if (!r.name || !r.room) { errors.push(at("labs", r) + "Lab Name and Room are both needed."); return; }
      if (!s) { errors.push(at("labs", r) + 'Section "' + r.section + '" is not in the Sections sheet.'); return; }
      if (dur !== 2 && dur !== 3) { errors.push(at("labs", r) + "Duration Hours must be 2 or 3."); return; }
      if (dur > fit) { errors.push(at("labs", r) + "A " + dur + "-hour lab cannot fit before or after lunch with " + P + " periods and lunch after period " + L + "."); return; }
      if (!(hrs >= dur) || hrs % dur !== 0) { errors.push(at("labs", r) + "Hours Per Week must be a multiple of the duration (" + dur + ")."); return; }
      if (!ids.length) { errors.push(at("labs", r) + "At least one Faculty ID is needed."); return; }
      var bad = ids.filter(function (i) { return !fac(i); });
      if (bad.length) { errors.push(at("labs", r) + "Faculty ID not in the Faculty sheet: " + bad.join(", ") + "."); return; }
      ids.forEach(function (i) { if (fs.indexOf(fac(i)) < 0) fs.push(fac(i)); });
      var key = s + "|" + r.name.toUpperCase() + "|" + r.batch.toUpperCase();
      if (seenLab[key]) { errors.push(at("labs", r) + "This lab/batch is listed twice for " + s + "."); return; }
      seenLab[key] = 1; addLoad(secLoad, s, hrs); addLoad(labBlocks, s, hrs / dur);
      fs.forEach(function (f) { addLoad(facLoad, f, hrs); });
      labs.push({ name: r.name, room: r.room, duration: dur, section: s, batch: r.batch, rollFrom: r.rollFrom, rollTo: r.rollTo, facultyIds: fs, hours: hrs });
    });

    // Activities
    var activities = [];
    t.activities.forEach(function (r) {
      var s = sec(r.section), n = toInt(r.periods), days = [], ps = [], bad = false;
      if (!r.name) { errors.push(at("activities", r) + "Activity name is empty."); return; }
      if (!s) { errors.push(at("activities", r) + 'Section "' + r.section + '" is not in the Sections sheet.'); return; }
      if (!(n >= 1 && n <= 10)) { errors.push(at("activities", r) + "Periods Per Week must be from 1 to 10."); return; }
      splitList(r.days).forEach(function (d) { var x = dayOf(d); if (x) days.push(x); else bad = true; });
      splitList(r.periodPrefs).forEach(function (p) { var x = toInt(p); if (x >= 1 && x <= P) ps.push(x); else bad = true; });
      if (bad) { errors.push(at("activities", r) + "Preferred Days must be Mon-Sat and Preferred Periods must be 1-" + P + ", separated by ;"); return; }
      addLoad(secLoad, s, n);
      activities.push({ name: r.name, section: s, periods: n, days: days, periodPrefs: ps });
    });

    // Preferences
    var preferences = [];
    t.preferences.forEach(function (r) {
      var f = fac(r.facultyId), rule = RULES[norm(r.rule)], pr = norm(r.priority);
      if (!f) { errors.push(at("preferences", r) + 'Faculty ID "' + r.facultyId + '" is not in the Faculty sheet.'); return; }
      if (!rule) { errors.push(at("preferences", r) + 'Rule must be Unavailable, Preferred Free, Max Per Day or Max In A Row.'); return; }
      var priority = pr === "preferred" ? "Preferred" : (pr === "mandatory" || pr === "" ? (rule === "Preferred Free" ? "Preferred" : "Mandatory") : null);
      if (!priority) { errors.push(at("preferences", r) + "Priority must be Mandatory or Preferred."); return; }
      var o = { facultyId: f, rule: rule, day: "", period: 0, limit: 0, priority: priority };
      if (rule === "Max Per Day" || rule === "Max In A Row") {
        var lim = toInt(r.period);
        if (!(lim >= 1 && lim <= P)) { errors.push(at("preferences", r) + rule + ": put the limit (1-" + P + ") in the Period column."); return; }
        o.limit = lim;
      } else {
        var dd = dayOf(r.day), pp = r.period === "" ? 0 : toInt(r.period);
        if (dd === null) { errors.push(at("preferences", r) + "Day must be Mon, Tue, Wed, Thu, Fri or Sat (or empty for every day)."); return; }
        if (r.period !== "" && !(pp >= 1 && pp <= P)) { errors.push(at("preferences", r) + "Period must be 1-" + P + " (or empty for the whole day)."); return; }
        o.day = dd; o.period = pp;
      }
      preferences.push(o);
    });

    // Capacity checks inside this file
    Object.keys(secLoad).forEach(function (s) {
      if (secLoad[s] > slots) errors.push("Section " + s + " has " + secLoad[s] + " periods a week but only " + slots + " slots exist.");
    });
    Object.keys(labBlocks).forEach(function (s) {
      if (labBlocks[s] > DAYS.length) errors.push("Section " + s + " has " + labBlocks[s] + " lab blocks a week, but only one lab per day is allowed (" + DAYS.length + " days).");
    });
    Object.keys(facLoad).forEach(function (f) {
      if (facLoad[f] > slots) errors.push("Faculty " + f + " has " + facLoad[f] + " periods a week but only " + slots + " slots exist.");
    });
    if (errors.length) return { errors: errors, warnings: warnings };

    return { errors: [], warnings: warnings, payload: {
      version: 1,
      settings: { department: dept.name, year: year, semester: st.semester, periods: P, lunch: L },
      sections: sections, faculty: faculty, subjects: subjects, labs: labs, activities: activities, preferences: preferences } };
  }

  // Merge accepted submissions into the data the timetable generator uses.
  // accepted: [{department_id, academic_year, payload}], depts: [{id, code, name}]
  function buildData(accepted, depts) {
    var errors = [], warnings = [];
    if (!accepted || !accepted.length) return { errors: ["No accepted submissions yet."], warnings: [] };
    var deptOf = {}; depts.forEach(function (d) { deptOf[d.id] = d; });
    var subs = accepted.slice().sort(function (a, b) {
      var da = deptOf[a.department_id] || {}, db = deptOf[b.department_id] || {};
      return String(da.name).localeCompare(String(db.name)) || a.academic_year - b.academic_year;
    });
    var P = subs[0].payload.settings.periods, L = subs[0].payload.settings.lunch;
    subs.forEach(function (s) {
      var x = s.payload.settings;
      if (x.periods !== P || x.lunch !== L) errors.push(x.department + " Year " + s.academic_year + ": periods/lunch (" + x.periods + "/" + x.lunch + ") differ from the others (" + P + "/" + L + ").");
    });
    if (errors.length) return { errors: errors, warnings: warnings };

    // Faculty by ID, shared across all departments
    var fac = {}, nameCount = {};
    subs.forEach(function (s) {
      s.payload.faculty.forEach(function (f) {
        var k = f.id.toUpperCase();
        if (!fac[k]) fac[k] = { id: f.id, name: f.name, min: f.min, max: f.max };
        else if (fac[k].name.toLowerCase() !== f.name.toLowerCase()) warnings.push("Faculty ID " + f.id + " has two names: " + fac[k].name + " and " + f.name + ". Using " + fac[k].name + ".");
      });
    });
    Object.keys(fac).forEach(function (k) { var n = fac[k].name.toLowerCase(); nameCount[n] = (nameCount[n] || 0) + 1; });
    Object.keys(fac).forEach(function (k) { fac[k].label = nameCount[fac[k].name.toLowerCase()] > 1 ? fac[k].name + " (" + fac[k].id + ")" : fac[k].name; });
    function label(id) { return fac[id.toUpperCase()].label; }

    // Section names: if the same name is used by different department/year files, prefix them.
    var owners = {};
    subs.forEach(function (s) {
      s.payload.sections.forEach(function (x) {
        var k = x.name.toUpperCase(), o = s.department_id + "|" + s.academic_year;
        (owners[k] = owners[k] || {})[o] = 1;
      });
    });
    function secName(s, name) {
      if (Object.keys(owners[name.toUpperCase()]).length < 2) return name;
      var d = deptOf[s.department_id];
      return d.code + "-Y" + s.academic_year + "-" + name;
    }

    var data = { settings: { periods: P, lunch: L }, teachers: [], subjects: [], rooms: [], sections: [], classes: [], requirements: [], prefs: [], facultyMeta: {} };
    function addTo(list, v) { if (v && list.indexOf(v) < 0) list.push(v); }
    Object.keys(fac).forEach(function (k) {
      addTo(data.teachers, fac[k].label);
      data.facultyMeta[fac[k].label] = { min: fac[k].min, max: fac[k].max };
    });
    subs.forEach(function (s) {
      var p = s.payload, room = {}, renamed = {};
      p.sections.forEach(function (x) {
        var n = secName(s, x.name); renamed[x.name] = n; room[x.name] = x.room;
        addTo(data.sections, n); addTo(data.rooms, x.room);
        if (n !== x.name) warnings.push('Section "' + x.name + '" appears in more than one file, so it is shown as "' + n + '".');
      });
      p.subjects.forEach(function (x) {
        addTo(data.subjects, x.name);
        data.requirements.push({ section: renamed[x.section], subject: x.name, teacher: label(x.facultyId), teachers: [label(x.facultyId)],
          room: room[x.section], count: x.periods, type: "Theory", len: 1 });
      });
      p.labs.forEach(function (x) {
        var nm = x.name + (x.batch ? " (" + x.batch + ")" : "");
        var ts = x.facultyIds.map(label);
        addTo(data.subjects, nm); addTo(data.rooms, x.room);
        data.requirements.push({ section: renamed[x.section], subject: nm, teacher: ts[0], teachers: ts, room: x.room, count: x.hours, type: "Lab", len: x.duration });
      });
      p.activities.forEach(function (x) {
        addTo(data.subjects, x.name);
        data.requirements.push({ section: renamed[x.section], subject: x.name, teacher: "", teachers: [], room: "", count: x.periods,
          type: "Activity", len: 1, prefDays: x.days, prefPeriods: x.periodPrefs });
      });
      p.preferences.forEach(function (x) {
        if (!fac[x.facultyId.toUpperCase()]) return;
        data.prefs.push({ teacher: label(x.facultyId), rule: x.rule, day: x.day, period: x.period, limit: x.limit, priority: x.priority });
      });
    });
    return { errors: [], warnings: warnings, data: data };
  }

  var api = { parseSubmission: parseSubmission, buildData: buildData, SPEC: SPEC, norm: norm };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.KITS = api;

  if (typeof document === "undefined") return;     // stop here when running outside a browser (tests)

  /* ================= Part 2: the Submissions screen ================= */
  var $ = function (id) { return document.getElementById(id); };
  var profile = null, depts = [], versions = [], years = 4, target = null;
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var isAdminUser = function () { return profile && profile.role === "college_admin"; };
  var canAct = function (deptId) { return !!profile && (isAdminUser() || profile.department_id === deptId); };
  var ready = function () { return typeof sb !== "undefined" && sb; };

  function feedback(text, ok, list) {
    var e = $("portal-feedback"); if (!e) return;
    e.className = ok ? "success-note" : "error-note";
    var h = esc(text);
    if (list && list.length) h += "<ul>" + list.slice(0, 25).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + (list.length > 25 ? "<li>... and " + (list.length - 25) + " more</li>" : "") + "</ul>";
    e.innerHTML = h;
  }

  async function loadVersions() {
    var r = await sb.from("submission_versions")
      .select("id,department_id,academic_year,version_no,status,source_filename,submitted_at,review_note,reviewed_at")
      .order("submitted_at", { ascending: false });
    if (r.error) throw r.error;
    versions = r.data || [];
  }

  async function loadProfile() {
    var u = await sb.auth.getUser();
    if (u.error || !u.data.user) throw new Error("Please sign in.");
    var p = await sb.from("user_profiles").select("*").eq("user_id", u.data.user.id).maybeSingle();
    if (p.error) throw p.error;
    if (!p.data) throw new Error("This login has no role yet. Ask the administrator to link it (see schema.sql, step 2).");
    if (!p.data.approved) throw new Error("Your account is waiting for approval.");
    profile = p.data;
    var s = await sb.from("kits_settings").select("required_year_count").eq("id", true).single();
    if (s.error) throw s.error;
    years = s.data.required_year_count;
    var d = await sb.from("departments").select("id,code,name").eq("active", true).order("name");
    if (d.error) throw d.error;
    depts = d.data || [];
    await loadVersions();
    $("portal-auth").classList.add("hidden");
    $("portal-user").classList.remove("hidden");
    $("portal-user-label").textContent = profile.display_name;
    var mine = depts.filter(function (x) { return x.id === profile.department_id; })[0];
    $("portal-role-label").textContent = isAdminUser() ? "College administrator - all departments" : "Department staff - " + (mine ? mine.name : "");
    $("portal-admin-panel").classList.toggle("hidden", !isAdminUser());
    if (typeof kitsRefreshRole === "function") await kitsRefreshRole();
    render();
    if (isAdminUser()) await renderStats();
  }

  function slot(d, y) {
    var all = versions.filter(function (v) { return v.department_id === d.id && v.academic_year === y; });
    return {
      accepted: all.filter(function (v) { return v.status === "accepted"; })[0],
      pending: all.filter(function (v) { return v.status === "pending"; })[0],
      rejected: all.filter(function (v) { return v.status === "rejected"; })[0]
    };
  }
  function fmt(d) { return d ? new Date(d).toLocaleDateString() : ""; }

  function statusHtml(d, y, allowed) {
    if (!allowed) return '<span class="st st-lock">Locked</span>';
    var s = slot(d, y), h = [];
    if (s.accepted) h.push('<span class="st st-ok">Accepted</span> v' + s.accepted.version_no + " · " + esc(s.accepted.source_filename || "") + " · " + fmt(s.accepted.reviewed_at));
    if (s.pending) h.push(s.accepted
      ? '<span class="st st-wait">Replacement waiting for approval</span> (the accepted file stays active) · ' + esc(s.pending.source_filename || "")
      : '<span class="st st-wait">Pending review</span> · ' + esc(s.pending.source_filename || "") + " · " + fmt(s.pending.submitted_at));
    if (!s.accepted && !s.pending && s.rejected) h.push('<span class="st st-bad">Rejected</span> ' + esc(s.rejected.review_note || ""));
    if (!h.length) h.push('<span class="st st-none">Not submitted</span>');
    return h.join("<br>");
  }

  function card(d) {
    var allowed = canAct(d.id), admin = isAdminUser();
    var dis = allowed ? "" : ' disabled aria-disabled="true" title="Only this department\'s login or the administrator can use this button"';
    var badge = admin ? "ADMIN ACCESS" : (allowed ? "YOUR DEPARTMENT" : "LOCKED");
    var h = '<div class="dept-card' + (allowed ? "" : " locked") + '"><div class="dept-head"><h3>' + esc(d.name) + '</h3><span class="badge' + (allowed ? " badge-on" : "") + '">' + badge + "</span></div>";
    for (var y = 1; y <= years; y++) {
      var s = slot(d, y), at = ' data-d="' + d.id + '" data-y="' + y + '"';
      h += '<div class="year-row"><div class="yr-label">Year ' + y + '</div><div class="yr-status">' + statusHtml(d, y, allowed) + '</div><div class="yr-actions">' +
        '<button class="btn-gray sm" data-act="tpl"' + at + dis + ">Blank workbook</button>" +
        '<button class="btn-blue sm" data-act="upload"' + at + dis + ">" + (s.accepted ? "Upload replacement" : "Upload") + "</button>";
      if (admin && (s.pending || s.accepted)) h += '<button class="btn-gray sm" data-act="view"' + at + ">View data</button>";
      if (admin && s.pending) h += '<button class="btn-green sm" data-act="accept" data-id="' + s.pending.id + '">Accept</button><button class="sm danger" data-act="reject" data-id="' + s.pending.id + '">Reject</button>';
      h += "</div></div>";
    }
    return h + "</div>";
  }

  function render() {
    var mine = profile.department_id;
    var list = depts.slice().sort(function (a, b) { return ((b.id === mine) - (a.id === mine)) || a.name.localeCompare(b.name); });
    $("portal-grid").innerHTML = list.map(card).join("");
  }

  async function renderStats() {
    var r = await Promise.all([sb.rpc("kits_submission_totals"), sb.rpc("kits_generation_unlocked")]);
    if (r[0].error) throw r[0].error;
    var t = (r[0].data || [])[0] || { required_count: 0, accepted_count: 0, pending_count: 0, missing_count: 0 };
    $("portal-accepted").textContent = t.accepted_count; $("portal-pending").textContent = t.pending_count;
    $("portal-required").textContent = t.required_count; $("portal-missing").textContent = t.missing_count;
    var open = r[1].data === true, el = $("portal-generation-lock");
    el.className = "portal-lock" + (open ? " ready" : "");
    el.textContent = open ? "All " + t.required_count + " required files are accepted. You can build the full college timetable."
      : t.accepted_count + " of " + t.required_count + " files accepted. You can still build a timetable from the accepted files only (you will be warned).";
  }

  async function refresh() { await loadVersions(); render(); if (isAdminUser()) await renderStats(); }

  // ----- Blank workbook -----
  function makeTemplate(d, y) {
    if (typeof XLSX === "undefined") { feedback("The Excel library did not load. Connect to the internet and refresh the page.", false); return; }
    var wb = XLSX.utils.book_new();
    var guide = [
      ["KITS Timetable - blank workbook for " + d.name + ", Year " + y],
      ["Fill the yellow-free sheets below. Do not rename sheets or change the column headings. Delete nothing; just add rows under the headings."],
      [""],
      ["Sheets: Settings, Sections, Faculty, Subjects are required. Labs, Activities, Preferences are optional."],
      ["Use Faculty ID, Section and Room names exactly the same everywhere (spelling matters; capitals do not)."],
      ["When a cell takes several values (Faculty IDs, Preferred Days, Preferred Periods), separate them with ; for example F001;F002"],
      ["Days: Mon, Tue, Wed, Thu, Fri, Sat. Periods are numbers. One period = one hour."],
      ["Lab Duration Hours is 2 or 3 and can be different for every lab. Hours Per Week must be a multiple of the duration."],
      ["Preferences Rule: Unavailable, Preferred Free, Max Per Day, Max In A Row. Priority: Mandatory or Preferred."],
      ["For Max Per Day and Max In A Row, type the limit in the Period column and leave Day empty."],
      ["Shared teachers: give the teacher the SAME Faculty ID in every department's workbook."],
      ["See the Example sheet for one filled row of each sheet. The Example sheet is ignored when you upload."]
    ];
    var gs = XLSX.utils.aoa_to_sheet(guide); gs["!cols"] = [{ wch: 120 }];
    XLSX.utils.book_append_sheet(wb, gs, "Instructions");
    Object.keys(SPEC).forEach(function (k) {
      var spec = SPEC[k], head = Object.keys(spec.cols).map(function (c) { return spec.cols[c]; }), rows = [head];
      if (k === "settings") rows.push([d.name, String(y), "", "Mon-Sat", 6, 3]);
      var ws = XLSX.utils.aoa_to_sheet(rows); ws["!cols"] = head.map(function (h) { return { wch: Math.max(14, h.length + 4) }; });
      XLSX.utils.book_append_sheet(wb, ws, spec.title);
    });
    var ex = XLSX.utils.aoa_to_sheet([
      ["Sections: Section | Strength | Classroom | Roll From | Roll To"], ["CSE-1A | 60 | A101 | 24KT1A0501 | 24KT1A0560"], [""],
      ["Faculty: Faculty ID | Name | Home Department | Min Hours | Max Hours"], ["F001 | Rajendra Prasad | Mechanical | 18 | 23"], [""],
      ["Subjects: Subject Code | Subject Name | Section | Faculty ID | Periods Per Week | Same-Time Group"], ["CS101 | Programming in C | CSE-1A | F001 | 4 | (empty)"], [""],
      ["Labs: Lab Name | Room | Duration Hours | Section | Batch | Roll From | Roll To | Faculty IDs | Hours Per Week"], ["C Programming Lab | LAB-1 | 3 | CSE-1A | B1 | 24KT1A0501 | 24KT1A0530 | F001;F002 | 3"], [""],
      ["Activities: Activity | Section | Periods Per Week | Preferred Days | Preferred Periods"], ["Counselling | CSE-1A | 1 | Fri;Sat | 5;6"], [""],
      ["Preferences: Faculty ID | Rule | Day | Period | Priority"], ["F001 | Unavailable | Mon | 1 | Mandatory"], ["F001 | Max Per Day | (empty) | 4 | Mandatory"]
    ]);
    ex["!cols"] = [{ wch: 110 }];
    XLSX.utils.book_append_sheet(wb, ex, "Example");
    XLSX.writeFile(wb, "KITS-" + d.code + "-Year" + y + "-blank-workbook.xlsx");
    feedback("Blank workbook downloaded for " + d.name + ", Year " + y + ".", true);
  }

  // ----- Upload -----
  async function processUpload(file) {
    var d = depts.filter(function (x) { return x.id === target.d; })[0], y = target.y;
    if (!canAct(d.id)) { feedback("You cannot upload for " + d.name + ".", false); return; }
    if (typeof XLSX === "undefined") { feedback("The Excel reader did not load. Connect to the internet and refresh the page.", false); return; }
    if (!/\.xlsx?$/i.test(file.name)) { feedback("Please upload the Excel workbook (.xlsx).", false); return; }
    try {
      feedback("Checking " + file.name + " ...", true);
      var wb = XLSX.read(await file.arrayBuffer(), { type: "array" }), sheets = {};
      wb.SheetNames.forEach(function (n) { sheets[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "" }); });
      var res = parseSubmission(sheets, d, y);
      if (res.errors.length) { feedback("Not uploaded: " + res.errors.length + " problem(s) in " + file.name + ". Fix them and upload again.", false, res.errors); return; }
      var r = await sb.rpc("kits_submit", { p_department: d.id, p_year: y, p_payload: res.payload, p_filename: file.name, p_note: ($("portal-note").value || "").trim() || null });
      if (r.error) throw r.error;
      await refresh();
      var sum = res.payload.sections.length + " sections, " + res.payload.subjects.length + " subjects, " + res.payload.labs.length + " lab rows";
      feedback(r.data && r.data.replacement
        ? d.name + " Year " + y + ": the accepted file stays active. Your new file (" + sum + ") is waiting for administrator approval."
        : d.name + " Year " + y + " submitted (" + sum + "). Waiting for administrator review.", true, res.warnings);
    } catch (e) { feedback("Upload failed: " + (e.message || e), false); }
  }

  // ----- Admin actions -----
  async function review(id, decision) {
    if (!isAdminUser()) return;
    var note = prompt(decision === "rejected" ? "Reason for rejection (required):" : "Optional note for the department:");
    if (note === null) return;
    if (decision === "rejected" && !note.trim()) { feedback("A reason is required to reject.", false); return; }
    var r = await sb.rpc("kits_review", { p_version: id, p_decision: decision, p_note: note.trim() || null });
    if (r.error) { feedback(r.error.message, false); return; }
    await refresh();
    feedback("Submission " + decision + ".", true);
  }

  async function viewData(deptId, y) {
    var s = slot({ id: deptId }, y), v = s.pending || s.accepted;
    if (!v) return;
    var r = await sb.from("submission_versions").select("payload,status,version_no,source_filename").eq("id", v.id).single();
    if (r.error) { feedback(r.error.message, false); return; }
    var p = r.data.payload, d = depts.filter(function (x) { return x.id === deptId; })[0];
    function tbl(title, rows, cols) {
      if (!rows.length) return "";
      return "<h4>" + title + " (" + rows.length + ')</h4><div class="table-wrap"><table class="mini"><tr>' + cols.map(function (c) { return "<th>" + esc(c[1]) + "</th>"; }).join("") + "</tr>" +
        rows.slice(0, 60).map(function (x) { return "<tr>" + cols.map(function (c) { var val = x[c[0]]; return "<td>" + esc(Array.isArray(val) ? val.join("; ") : val) + "</td>"; }).join("") + "</tr>"; }).join("") + "</table></div>";
    }
    var h = '<div class="viewer-head"><b>' + esc(d.name) + " Year " + y + " · " + esc(r.data.status.toUpperCase()) + " · v" + r.data.version_no + " · " + esc(r.data.source_filename || "") +
      '</b><button class="btn-gray sm" data-act="closeview">Close</button></div>';
    h += tbl("Sections", p.sections, [["name", "Section"], ["strength", "Strength"], ["room", "Classroom"]]);
    h += tbl("Faculty", p.faculty, [["id", "ID"], ["name", "Name"], ["min", "Min"], ["max", "Max"]]);
    h += tbl("Subjects", p.subjects, [["section", "Section"], ["name", "Subject"], ["facultyId", "Faculty"], ["periods", "Periods"]]);
    h += tbl("Labs", p.labs, [["section", "Section"], ["name", "Lab"], ["batch", "Batch"], ["room", "Room"], ["duration", "Hours/block"], ["hours", "Hours/week"], ["facultyIds", "Faculty"]]);
    h += tbl("Activities", p.activities, [["section", "Section"], ["name", "Activity"], ["periods", "Periods"], ["days", "Days"], ["periodPrefs", "Periods"]]);
    h += tbl("Preferences", p.preferences, [["facultyId", "Faculty"], ["rule", "Rule"], ["day", "Day"], ["period", "Period"], ["limit", "Limit"], ["priority", "Priority"]]);
    $("portal-viewer").innerHTML = h; $("portal-viewer").classList.remove("hidden");
    $("portal-viewer").scrollIntoView({ behavior: "smooth" });
  }

  async function buildFromAccepted() {
    if (!isAdminUser()) return;
    try {
      var r = await sb.from("submission_versions").select("department_id,academic_year,payload").eq("status", "accepted");
      if (r.error) throw r.error;
      var res = buildData(r.data || [], depts);
      if (res.errors.length) { feedback("Cannot build the timetable yet:", false, res.errors); return; }
      var d = res.data, total = depts.length * years;
      var ok = confirm("Build the timetable from " + (r.data || []).length + " accepted file(s)" + ((r.data || []).length < total ? " (only " + (r.data || []).length + " of " + total + " required files are accepted)" : "") +
        "?\n\n" + d.sections.length + " sections, " + d.teachers.length + " faculty.\nThis replaces the data and timetable currently in this browser. Download a backup first if you need it.");
      if (!ok) return;
      kitsLoadData(d);
      showPage("generate");
      generate();
      if (res.warnings.length) feedback("Built with notes:", true, res.warnings);
    } catch (e) { feedback("Could not build: " + (e.message || e), false); }
  }

  // ----- Sign in / out -----
  async function portalLogin() {
    if (!ready()) { feedback("The cloud is not set up yet. Put the Supabase URL and key in script.js first.", false); return; }
    var r = await sb.auth.signInWithPassword({ email: $("portal-email").value.trim(), password: $("portal-password").value });
    if (r.error) { feedback(r.error.message, false); return; }
    $("portal-password").value = "";
    try { await loadProfile(); feedback("Signed in.", true); }
    catch (e) { await sb.auth.signOut(); feedback(e.message || String(e), false); }
  }
  async function portalLogout() {
    if (ready()) await sb.auth.signOut();
    profile = null; versions = []; $("portal-grid").innerHTML = ""; $("portal-viewer").classList.add("hidden");
    $("portal-user").classList.add("hidden"); $("portal-auth").classList.remove("hidden");
    if (typeof kitsRefreshRole === "function") await kitsRefreshRole();
    if (typeof showPublished === "function") await showPublished();
    feedback("Signed out.", true);
  }

  window.portalLogin = portalLogin; window.portalLogout = portalLogout; window.portalBuild = buildFromAccepted;

  document.addEventListener("DOMContentLoaded", async function () {
    $("portal-grid").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-act]");
      if (!b || b.disabled || !profile) return;                // frozen buttons do nothing
      var act = b.getAttribute("data-act"), did = b.getAttribute("data-d"), y = Number(b.getAttribute("data-y"));
      var d = depts.filter(function (x) { return x.id === did; })[0];
      if (act === "tpl" && d && canAct(did)) makeTemplate(d, y);
      else if (act === "upload" && d && canAct(did)) { target = { d: did, y: y }; $("portal-file").value = ""; $("portal-file").click(); }
      else if (act === "view") viewData(did, y);
      else if (act === "accept") review(b.getAttribute("data-id"), "accepted");
      else if (act === "reject") review(b.getAttribute("data-id"), "rejected");
    });
    $("portal-viewer").addEventListener("click", function (e) { if (e.target.closest('[data-act="closeview"]')) $("portal-viewer").classList.add("hidden"); });
    $("portal-file").addEventListener("change", function (e) { var f = e.target.files[0]; if (f && target) processUpload(f); });
    $("portal-password").addEventListener("keydown", function (e) { if (e.key === "Enter") portalLogin(); });
    if (!ready()) { $("portal-setup-note").classList.remove("hidden"); return; }
    try { var s = await sb.auth.getSession(); if (s.data.session) await loadProfile(); }
    catch (e) { feedback(e.message || String(e), false); }
  });
})(typeof window !== "undefined" ? window : globalThis);