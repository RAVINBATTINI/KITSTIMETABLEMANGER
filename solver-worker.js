/* KITS timetable solver (solver-worker.js, version 7.1.0).
   solver-worker_1.js is retired: it was an older copy with 32-bit period masks. Deploy only this file.

   Runs inside a Web Worker. If the browser cannot start a Worker (for example the page is opened from file://),
   script.js loads this same file as a normal script and uses window.KITS_SOLVER instead.

   Method: every class period / lab block / same-time group is a "unit". Rooms, sections and faculty are kept in
   indexed occupancy arrays (slot = day * periods + period), with no bit masks, so any number of periods per day is exact.
   The unit with the fewest legal slots left is placed next (MRV). When a unit has no legal slot, a one/two-class
   ejection repair is tried; if that fails the attempt restarts with the stuck unit weighted higher. The final answer
   is re-verified from scratch before it is returned.

   Result contract (every result has: ok, status, seed, solverVersion, attempts, ms, notes, failures, groupsSplit, droppedFixed)
     status "solved"        ok = true, placements:[{u,r,d,p}], violations:[] (script.js refuses a result with violations)
     status "blocked"       a class has no legal slot at all (proved before searching), failures explain why
     status "timeout"       time limit reached, NOT a proof of impossibility
     status "stalled"       no improvement for many attempts, NOT a proof of impossibility
     status "invalid_input" the data cannot be scheduled as given (failures list the problems)
     status "cancelled"     only produced by the page-side runner

   Worker messages: page -> worker {cmd:"solve", reqId, input}; worker -> page {type:"progress"|"done"|"error", reqId} (reqId is echoed unchanged,
   the page ignores any answer for another request). A "fixed" entry is {section, room, teachers, day, period, len, subject, lab, activity, group}:
   len (default 1) is the number of consecutive periods the locked block occupies, so 2- and 3-period labs reserve every period. */
(function (root) {
  "use strict";

  var SOLVER_VERSION = "7.1.0";

  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Day shapes are read from the per-slot occupancy arrays (no bit masks), so any number of periods per day is exact.
  // A "shape" is { n: classes that day, lo: first period, hi: last period }.
  function gapsOf(n, lo, hi) { return n < 2 ? 0 : (hi - lo + 1) - n; }
  function gapDeltaShape(n, lo, hi, p, len) {
    var lo2 = n ? Math.min(lo, p) : p, hi2 = n ? Math.max(hi, p + len - 1) : p + len - 1;
    return gapsOf(n + len, lo2, hi2) - gapsOf(n, lo, hi);
  }

  function uniq(list) { var seen = Object.create(null); return list.filter(function (x) { if (seen[x]) return false; seen[x] = 1; return true; }); }
  function mkIds() { return { m: Object.create(null), names: [] }; }
  function idOf(o, k) { var v = o.m[k]; if (v === undefined) { v = o.names.length; o.m[k] = v; o.names.push(k); } return v; }
  function teachersOf(r) { return (r.teachers && r.teachers.length) ? r.teachers : (r.teacher ? [r.teacher] : []); }

  /* input: { dayNames, periods, lunch, requirements, fixed, prefs, timeLimitMs, seed }
     requirement: { section, subject, teachers, room, count, type, len, groupKey, prefDays, prefPeriods }
     fixed:       { section, room, teachers, day, period, len, subject, lab, activity, group }   (locked classes: they only occupy slots)
     yields progress objects; returns { ok, placements:[{u,r,d,p}], attempts, ms, notes, violations, failures } */
  function* solveGen(input) {
    var t0 = Date.now();
    var dayNames = input.dayNames || ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    var D = dayNames.length, P = input.periods, L = input.lunch || 0, S = D * P;
    var reqs = input.requirements || [], fixed = input.fixed || [], prefs = input.prefs || [];
    var deadline = t0 + (input.timeLimitMs || 30000);
    var seed = (Number(input.seed) >>> 0) || 20240607;
    var rand = rng(seed);
    var notes = [], groupsSplit = [], droppedFixed = [];
    function finish(status, extra) {
      var out = { ok: status === "solved", status: status, seed: seed, solverVersion: SOLVER_VERSION, attempts: 0, ms: Date.now() - t0,
                  notes: notes, failures: [], groupsSplit: groupsSplit, droppedFixed: droppedFixed, total: 0 };
      Object.keys(extra || {}).forEach(function (k) { out[k] = extra[k]; });
      return out;
    }
    // ---------- input checks: refuse data that cannot be scheduled instead of quietly changing it ----------
    var problems = [];
    if (!(D >= 1)) problems.push("The week has no working days.");
    if (!(P >= 1) || P !== Math.floor(P)) problems.push("Periods per day must be a whole number of at least 1.");
    if (L < 0 || L !== Math.floor(L) || L >= P) { if (P >= 1) problems.push("Lunch must come after a period that exists (0 for no lunch, or a number below " + P + ")."); }
    reqs.forEach(function (r, ri) {
      var tag = (r && r.subject ? r.subject : "requirement " + (ri + 1)) + " (" + (r && r.section ? r.section : "no section") + ")";
      if (!r || !r.section || !r.subject) { problems.push("Requirement " + (ri + 1) + " has no section or subject."); return; }
      if (!(r.count >= 0) || r.count !== Math.floor(r.count)) { problems.push(tag + ": periods per week must be a whole number."); return; }
      if (r.type === "Lab") {
        var len = r.len || 2;
        if (!(len >= 1) || len !== Math.floor(len)) problems.push(tag + ": lab duration must be a whole number.");
        else if (r.count % len !== 0) problems.push(tag + ": " + r.count + " lab hours are not a multiple of the " + len + "-hour duration.");
        else if (len > P) problems.push(tag + ": a " + len + "-period lab does not fit in a " + P + "-period day.");
      }
    });
    (input.prefs || []).forEach(function (pf) {
      if (pf && pf.day && dayNames.indexOf(pf.day) < 0) notes.push("A rule for " + pf.teacher + " names the day \"" + pf.day + "\", which is not a working day, so that rule was ignored.");
    });
    if (problems.length) return finish("invalid_input", { failures: problems.slice(0, 25) });
    var SEC = mkIds(), ROOM = mkIds(), TCH = mkIds(), SUB = mkIds();
    function dayIdx(d) { return dayNames.indexOf(d); }

    // ---------- units ----------
    var units = [];
    function mkMember(ri, len) {
      var r = reqs[ri], ts = [];
      teachersOf(r).forEach(function (t) { var i = idOf(TCH, t); if (ts.indexOf(i) < 0) ts.push(i); });
      return { ri: ri, sec: idOf(SEC, r.section), room: r.room ? idOf(ROOM, r.room) : -1, ts: ts, len: len, sub: idOf(SUB, r.subject),
               act: r.type === "Activity", lab: r.type === "Lab",
               prefDays: (r.prefDays || []).map(dayIdx).filter(function (x) { return x >= 0; }), prefPeriods: r.prefPeriods || [] };
    }
    var byGroup = Object.create(null), groupOrder = [];
    reqs.forEach(function (r, ri) {
      var type = r.type || "Theory", i;
      if (type === "Lab") {
        var len = r.len || 2, blocks = Math.floor(r.count / len);
        for (i = 0; i < blocks; i++) units.push({ members: [mkMember(ri, len)], len: len, kind: "lab" });
      } else if (type === "Activity") {
        for (i = 0; i < r.count; i++) units.push({ members: [mkMember(ri, 1)], len: 1, kind: "act" });
      } else if (r.groupKey) {
        if (!byGroup[r.groupKey]) { byGroup[r.groupKey] = []; groupOrder.push(r.groupKey); }
        byGroup[r.groupKey].push(ri);
      } else {
        for (i = 0; i < r.count; i++) units.push({ members: [mkMember(ri, 1)], len: 1, kind: "theory" });
      }
    });
    groupOrder.forEach(function (g) {
      var list = byGroup[g], seen = Object.create(null), clash = false, maxC = 0, minC = Infinity, i;
      list.forEach(function (ri) {
        teachersOf(reqs[ri]).forEach(function (t) { if (seen[t]) clash = true; seen[t] = 1; });
        maxC = Math.max(maxC, reqs[ri].count); minC = Math.min(minC, reqs[ri].count);
      });
      var label = reqs[list[0]].group || g;
      if (list.length > 1 && clash) {
        notes.push('Same-time group "' + label + '": two members share a faculty member, so they cannot run together. They are scheduled separately.');
        groupsSplit.push(label);
        list.forEach(function (ri) { for (i = 0; i < reqs[ri].count; i++) units.push({ members: [mkMember(ri, 1)], len: 1, kind: "theory" }); });
        return;
      }
      if (maxC !== minC) notes.push('Same-time group "' + label + '": members have different periods per week (' + minC + " to " + maxC + "). The extra periods of the larger members are placed on their own.");
      for (var round = 1; round <= maxC; round++) {
        var ms = list.filter(function (ri) { return reqs[ri].count >= round; }).map(function (ri) { return mkMember(ri, 1); });
        units.push({ members: ms, len: 1, kind: "theory", group: label });
      }
    });
    var U = units.length;
    var fixedRows = [], fixedSeen = Object.create(null), fixedDupes = 0;
    fixed.forEach(function (f) {
      var d = dayIdx(f.day), p = f.period, flen = (f.len === undefined || f.len === null) ? 1 : f.len;
      if (!f.section || d < 0 || !(p >= 0 && p < P) || p !== Math.floor(p)) {
        droppedFixed.push('Locked class "' + (f.subject || "?") + '" (' + (f.section || "no section") + ") on " + f.day + " period " + (p + 1) + " is outside the current week grid.");
        return;
      }
      if (!(flen >= 1) || flen !== Math.floor(flen) || p + flen > P) {
        droppedFixed.push('Locked class "' + (f.subject || "?") + '" (' + f.section + ") on " + f.day + " period " + (p + 1) + " lasts " + flen + " periods, which does not fit the " + P + "-period day.");
        return;
      }
      var ts = []; teachersOf(f).forEach(function (t) { var i = idOf(TCH, t); if (ts.indexOf(i) < 0) ts.push(i); });
      var row = { sec: idOf(SEC, f.section), room: f.room ? idOf(ROOM, f.room) : -1, ts: ts, len: flen, sub: idOf(SUB, f.subject || ""), act: !!f.activity, lab: !!f.lab, d: d, p: p };
      var fk = [row.sec, row.room, ts.slice().sort().join(","), d, p, flen, row.sub, row.act ? 1 : 0, row.lab ? 1 : 0].join("|");
      if (fixedSeen[fk]) { fixedDupes++; return; }          // the same locked block listed twice is counted once
      fixedSeen[fk] = 1;
      fixedRows.push(row);
    });
    if (droppedFixed.length) return finish("invalid_input", { failures: droppedFixed.slice(0, 25), total: U });
    if (fixedDupes) notes.push(fixedDupes + " duplicate locked class entries were counted once.");
    // two different locked blocks that already share a section, room or faculty member in one period cannot be made clash-free by any search
    var fixedClash = [], fixedOwner = Object.create(null);
    fixedRows.forEach(function (f, fi) {
      for (var k = 0; k < f.len; k++) {
        var s = f.d * P + f.p + k, where = dayNames[f.d] + " period " + (f.p + k + 1), keys = [["S", f.sec, "section " + SEC.names[f.sec]]];
        if (f.room >= 0) keys.push(["R", f.room, "room " + ROOM.names[f.room]]);
        f.ts.forEach(function (t) { keys.push(["T", t, TCH.names[t]]); });
        keys.forEach(function (kk) {
          var key = kk[0] + ":" + kk[1] + ":" + s, o = fixedOwner[key];
          if (o !== undefined && o !== fi) { if (fixedClash.length < 25) fixedClash.push("Locked classes already clash: " + kk[2] + " is booked twice on " + where + " (" + (SUB.names[fixedRows[o].sub] || "?") + " and " + (SUB.names[f.sub] || "?") + ")."); }
          else fixedOwner[key] = fi;
        });
      }
    });
    if (fixedClash.length) return finish("invalid_input", { failures: uniq(fixedClash), total: U });
    var nSec = SEC.names.length, nRoom = ROOM.names.length, nT = TCH.names.length, nSub = Math.max(1, SUB.names.length);

    // adjacency
    var bySec = [], byRoom = [], byT = [], i, j;
    for (i = 0; i < nSec; i++) bySec.push([]);
    for (i = 0; i < nRoom; i++) byRoom.push([]);
    for (i = 0; i < nT; i++) byT.push([]);
    units.forEach(function (u, ui) {
      u.members.forEach(function (m) {
        if (bySec[m.sec].indexOf(ui) < 0) bySec[m.sec].push(ui);
        if (m.room >= 0 && byRoom[m.room].indexOf(ui) < 0) byRoom[m.room].push(ui);
        m.ts.forEach(function (t) { if (byT[t].indexOf(ui) < 0) byT[t].push(ui); });
      });
    });

    // ---------- faculty rules ----------
    var tHard = new Uint8Array(nT * S + 1), tSoft = new Uint8Array(nT * S + 1);
    var dayHard = new Int16Array(nT).fill(99), daySoft = new Int16Array(nT).fill(99), rowHard = new Int16Array(nT).fill(99), rowSoft = new Int16Array(nT).fill(99);
    prefs.forEach(function (pf) {
      var t = TCH.m[pf.teacher]; if (t === undefined) return;
      var soft = pf.rule === "Preferred Free" || pf.priority === "Preferred";
      if (pf.rule === "Unavailable" || pf.rule === "Preferred Free") {
        for (var d = 0; d < D; d++) {
          if (pf.day && dayIdx(pf.day) !== d) continue;
          for (var p = 0; p < P; p++) { if (pf.period && pf.period - 1 !== p) continue; (soft ? tSoft : tHard)[t * S + d * P + p] = 1; }
        }
      } else if (pf.rule === "Max Per Day") {
        if (soft) daySoft[t] = Math.min(daySoft[t], pf.limit); else dayHard[t] = Math.min(dayHard[t], pf.limit);
      } else if (pf.rule === "Max In A Row") {
        if (soft) rowSoft[t] = Math.min(rowSoft[t], pf.limit); else rowHard[t] = Math.min(rowHard[t], pf.limit);
      }
    });
    var who = -1;
    // longest run of consecutive periods for faculty t on `day` if a block (p, len) were added; lunch breaks a run
    function runWith(t, day, p, len) {
      var run = 0, best = 0, base = t * S + day * P, i, taken;
      for (i = 0; i < P; i++) {
        if (L > 0 && i === L) run = 0;
        taken = occT[base + i] !== -1 || (i >= p && i < p + len);
        if (taken) { run++; if (run > best) best = run; } else run = 0;
      }
      return best;
    }
    function countT(t, day) {
      var n = 0, base = t * S + day * P, i;
      for (i = 0; i < P; i++) if (occT[base + i] !== -1) n++;
      return n;
    }
    function hardRule(t, day, p, len) {
      var s = t * S + day * P + p, k;
      for (k = 0; k < len; k++) if (tHard[s + k]) return true;
      if (dayHard[t] < 99 && countT(t, day) + len > dayHard[t]) return true;
      if (rowHard[t] < 99 && runWith(t, day, p, len) > rowHard[t]) return true;
      return false;
    }
    function softCount(t, day, p, len) {
      var s = t * S + day * P + p, k, c = 0;
      for (k = 0; k < len; k++) if (tSoft[s + k]) { c++; break; }
      if (daySoft[t] < 99 && countT(t, day) + len > daySoft[t]) c++;
      if (rowSoft[t] < 99 && runWith(t, day, p, len) > rowSoft[t]) c++;
      return c;
    }

    // ---------- state ----------
    var occSec = new Int32Array(nSec * S + 1), occRoom = new Int32Array(nRoom * S + 1), occT = new Int32Array(nT * S + 1);
    var secCnt = new Uint8Array(nSec * S + 1), secLab = new Uint8Array(nSec * D + 1);
    var ssd = new Uint8Array(nSec * nSub * D + 1);
    var placed = new Uint8Array(U), posDay = new Int32Array(U), posP = new Int32Array(U), dom = new Int16Array(U);
    var weight = new Float32Array(U), ejectCount = new Uint16Array(U), tie = new Float32Array(U), stamp = new Int32Array(U), stampNo = 0;

    function applyMember(m, uid, day, p, sign) {
      var k, s, i;
      for (k = 0; k < m.len; k++) {
        s = day * P + p + k;
        occSec[m.sec * S + s] = sign > 0 ? uid : -1;
        if (m.room >= 0) occRoom[m.room * S + s] = sign > 0 ? uid : -1;
        for (i = 0; i < m.ts.length; i++) occT[m.ts[i] * S + s] = sign > 0 ? uid : -1;
        ssd[(m.sec * nSub + m.sub) * D + day] += sign;
        if (!m.act) secCnt[m.sec * S + s] += sign;
      }
      if (m.lab) secLab[m.sec * D + day] += sign;
    }
    function resetState() {
      occSec.fill(-1); occRoom.fill(-1); occT.fill(-1); secCnt.fill(0); secLab.fill(0); ssd.fill(0);
      placed.fill(0); ejectCount.fill(0);
      fixedRows.forEach(function (f) { applyMember(f, -2, f.d, f.p, 1); });
    }
    function placeUnit(u, day, p) {
      placed[u] = 1; posDay[u] = day; posP[u] = p;
      units[u].members.forEach(function (m) { applyMember(m, u, day, p, 1); });
    }
    function unplaceUnit(u) {
      units[u].members.forEach(function (m) { applyMember(m, u, posDay[u], posP[u], -1); });
      placed[u] = 0;
    }

    // 0 = fits. 1 lunch/overflow, 2 second lab that day, 3 section busy, 4 room busy, 5 faculty busy, 6 mandatory faculty rule
    function check(un, day, p) {
      var len = un.len, mi, m, k, s, i, t;
      if (p + len > P) return 1;
      if (L > 0 && p < L && p + len > L) return 1;
      for (mi = 0; mi < un.members.length; mi++) {
        m = un.members[mi];
        if (m.lab && secLab[m.sec * D + day] > 0) return 2;
        for (k = 0; k < m.len; k++) {
          s = day * P + p + k;
          if (occSec[m.sec * S + s] !== -1) { who = m.sec; return 3; }
          if (m.room >= 0 && occRoom[m.room * S + s] !== -1) { who = m.room; return 4; }
          for (i = 0; i < m.ts.length; i++) if (occT[m.ts[i] * S + s] !== -1) { who = m.ts[i]; return 5; }
        }
        for (i = 0; i < m.ts.length; i++) { t = m.ts[i]; if (hardRule(t, day, p, m.len)) { who = t; return 6; } }
      }
      return 0;
    }
    function domCount(un) {
      var c = 0, day, p;
      for (day = 0; day < D; day++) for (p = 0; p + un.len <= P; p++) if (check(un, day, p) === 0) c++;
      return c;
    }
    var shN = 0, shLo = 0, shHi = 0;
    function shapeOf(arr, base, section) {                 // reads one day of a section (class counts) or a faculty member (owners)
      var i, on;
      shN = 0; shLo = 0; shHi = -1;
      for (i = 0; i < P; i++) {
        on = section ? arr[base + i] > 0 : arr[base + i] !== -1;
        if (on) { if (!shN) shLo = i; shHi = i; shN++; }
      }
    }
    function score(un, day, p) {
      var cost = 0, len = un.len, mi, m, i, t;
      for (mi = 0; mi < un.members.length; mi++) {
        m = un.members[mi];
        cost += ssd[(m.sec * nSub + m.sub) * D + day] * 100;
        if (m.act) {
          if (m.prefDays.length && m.prefDays.indexOf(day) < 0) cost += 60;
          if (m.prefPeriods.length && m.prefPeriods.indexOf(p + 1) < 0) cost += 60;
          continue;
        }
        shapeOf(secCnt, m.sec * S + day * P, true);
        cost += shN * 20 + gapDeltaShape(shN, shLo, shHi, p, len) * 30 + (shN === 0 ? p * 8 : 0) + p * 3;
        for (i = 0; i < m.ts.length; i++) {
          t = m.ts[i];
          shapeOf(occT, t * S + day * P, false);
          cost += shN * 2;
          if (shN) cost += gapDeltaShape(shN, shLo, shHi, p, len) * 4;
          cost += softCount(t, day, p, len) * 40;
        }
      }
      return cost;
    }
    function bestOption(un, jit) {
      var best = null, day, p, sc;
      for (day = 0; day < D; day++) for (p = 0; p + un.len <= P; p++) {
        if (check(un, day, p) !== 0) continue;
        sc = score(un, day, p) + rand() * jit;
        if (!best || sc < best.s) best = { day: day, p: p, s: sc };
      }
      return best;
    }
    function touch(list) {
      stampNo++;
      list.forEach(function (u) {
        units[u].members.forEach(function (m) {
          var lists = [bySec[m.sec]];
          if (m.room >= 0) lists.push(byRoom[m.room]);
          m.ts.forEach(function (t) { lists.push(byT[t]); });
          lists.forEach(function (ls) {
            for (var a = 0; a < ls.length; a++) { var v = ls[a]; if (!placed[v] && stamp[v] !== stampNo) { stamp[v] = stampNo; dom[v] = domCount(units[v]); } }
          });
        });
      });
    }

    // units that block `un` at (day, p); null when no ejection can help
    function blockersAt(un, day, p) {
      var len = un.len, out = [], mi, m, k, s, i, o, v, a;
      function add(x) { if (x === -2) return false; if (out.indexOf(x) < 0) out.push(x); return true; }
      if (p + len > P || (L > 0 && p < L && p + len > L)) return null;
      for (mi = 0; mi < un.members.length; mi++) {
        m = un.members[mi];
        if (m.lab && secLab[m.sec * D + day] > 0) {
          var found = false;
          for (a = 0; a < bySec[m.sec].length; a++) { v = bySec[m.sec][a]; if (placed[v] && units[v].kind === "lab" && posDay[v] === day) { found = true; if (!add(v)) return null; } }
          if (!found) return null;
        }
        for (k = 0; k < m.len; k++) {
          s = day * P + p + k;
          o = occSec[m.sec * S + s]; if (o !== -1 && !add(o)) return null;
          if (m.room >= 0) { o = occRoom[m.room * S + s]; if (o !== -1 && !add(o)) return null; }
          for (i = 0; i < m.ts.length; i++) {
            o = occT[m.ts[i] * S + s]; if (o !== -1 && !add(o)) return null;
            if (tHard[m.ts[i] * S + s]) return null;
          }
        }
      }
      return out;
    }
    function tryEject(u, jit) {
      var un = units[u], cands = [], day, p, bl, c, ci, bi, b, saved, ok, pos, order = [];
      for (day = 0; day < D; day++) for (p = 0; p + un.len <= P; p++) {
        bl = blockersAt(un, day, p);
        if (bl && bl.length >= 1 && bl.length <= 2) {
          if (bl.some(function (x) { return ejectCount[x] > 6; })) continue;
          cands.push({ day: day, p: p, b: bl, r: rand() });
        }
      }
      cands.sort(function (a, b2) { return (a.b.length - b2.b.length) || (a.r - b2.r); });
      for (ci = 0; ci < cands.length && ci < 40; ci++) {
        c = cands[ci];
        saved = c.b.map(function (x) { return { u: x, d: posDay[x], p: posP[x] }; });
        c.b.forEach(unplaceUnit);
        if (check(un, c.day, c.p) !== 0) { saved.forEach(function (sv) { placeUnit(sv.u, sv.d, sv.p); }); continue; }
        placeUnit(u, c.day, c.p);
        ok = true; order = [];
        for (bi = 0; bi < c.b.length; bi++) {
          b = c.b[bi]; pos = bestOption(units[b], jit);
          if (!pos) { ok = false; break; }
          placeUnit(b, pos.day, pos.p); order.push(b);
        }
        if (ok) { c.b.forEach(function (x) { ejectCount[x]++; }); touch([u].concat(c.b)); return true; }
        order.forEach(unplaceUnit);
        unplaceUnit(u);
        saved.forEach(function (sv) { placeUnit(sv.u, sv.d, sv.p); });
      }
      return false;
    }

    function explain(u) {
      var un = units[u], tally = [0, 0, 0, 0, 0, 0, 0], byName = Object.create(null), day, p, c, m = un.members[0], r = reqs[m.ri];
      for (day = 0; day < D; day++) for (p = 0; p + un.len <= P; p++) {
        c = check(un, day, p); tally[c]++;
        if (c === 4) byName["room " + ROOM.names[who]] = (byName["room " + ROOM.names[who]] || 0) + 1;
        if (c === 5) byName[TCH.names[who]] = (byName[TCH.names[who]] || 0) + 1;
        if (c === 6) byName["rule of " + TCH.names[who]] = (byName["rule of " + TCH.names[who]] || 0) + 1;
      }
      var parts = [];
      if (tally[3]) parts.push("section " + r.section + " is already busy in " + tally[3] + " slots");
      Object.keys(byName).sort(function (a, b) { return byName[b] - byName[a]; }).slice(0, 3).forEach(function (k) {
        parts.push(k + (k.indexOf("rule of") === 0 ? " blocks " : " is busy in ") + byName[k] + " slots");
      });
      if (tally[2]) parts.push("only one lab per day (" + tally[2] + " slots)");
      if (tally[1]) parts.push("lunch/day length rules (" + tally[1] + " slots)");
      return r.subject + " (" + r.section + (un.kind === "lab" ? ", " + un.len + "-period lab" : "") + (un.group ? ", group " + un.group : "") + "): no free slot. " + (parts.join("; ") || "no legal slot exists");
    }

    // ---------- a class with no legal slot at all can never be placed: say so before searching ----------
    resetState();
    var impossible = [], domInit = new Int16Array(U);
    // Right after resetState() the board holds only the (already validated) locked blocks, and domCount() reads nothing but the board and the fixed
    // input rules, so these counts are identical at the start of every attempt (seed, jitter, weights and ordering never enter domCount).
    for (i = 0; i < U; i++) { domInit[i] = domCount(units[i]); if (domInit[i] === 0) impossible.push(i); }
    if (impossible.length) {
      return finish("blocked", { failures: uniq(impossible.map(explain)).slice(0, 12), unplacedCount: impossible.length, bestPlaced: 0, total: U });
    }

    // ---------- search ----------
    var best = { placed: -1, failures: [] };
    var attempts = 0, iter = 0, maxAttempts = input.maxAttempts || 100000, stallLimit = input.stallAttempts || 20000, lastImprove = 0;
    var result = null;

    while (!result && attempts < maxAttempts && attempts - lastImprove < stallLimit && Date.now() < deadline) {
      attempts++;
      resetState();
      var jit = attempts === 1 ? 0.5 : Math.min(40, 2 + attempts * 1.5), ejects = 0, budget = Math.max(50, U), placedN = 0, stuck = -1, timedOut = false;
      for (i = 0; i < U; i++) tie[i] = rand() * 0.0009 - units[i].len * 0.01 - units[i].members.length * 0.001;
      dom.set(domInit);
      while (placedN < U) {
        if ((++iter & 63) === 0) {
          if (Date.now() > deadline) { timedOut = true; break; }
          if ((iter & 511) === 0) yield { attempt: attempts, placed: placedN, total: U };
        }
        var pick = -1, pk = Infinity, key;
        for (i = 0; i < U; i++) {
          if (placed[i]) continue;
          key = dom[i] / (1 + weight[i]) + tie[i];
          if (key < pk) { pk = key; pick = i; }
        }
        if (dom[pick] === 0) {
          if (ejects < budget && tryEject(pick, jit)) { ejects++; placedN++; continue; }
          stuck = pick; break;
        }
        var o = bestOption(units[pick], jit);
        if (!o) { dom[pick] = 0; continue; }
        placeUnit(pick, o.day, o.p); placedN++;
        touch([pick]);
      }
      if (placedN === U) {
        result = { ok: true, placements: [] };
        units.forEach(function (un, ui) { un.members.forEach(function (m) { result.placements.push({ u: ui, r: m.ri, d: posDay[ui], p: posP[ui] }); }); });
        break;
      }
      if (stuck >= 0) weight[stuck] += 1;
      if (placedN > best.placed) {
        best.placed = placedN; lastImprove = attempts;
        var un2 = [];
        for (i = 0; i < U; i++) if (!placed[i]) un2.push(i);
        var rest = un2.filter(function (x) { return x !== stuck; });
        best.failures = uniq((stuck >= 0 ? [stuck] : []).concat(rest).map(explain)).slice(0, 12);
        best.unplaced = un2.length;
      }
      if (timedOut) break;
      yield { attempt: attempts, placed: placedN, total: U, best: best.placed };
    }

    var ms = Date.now() - t0;
    if (!result) {
      if (!best.failures.length) {
        var left = [];
        for (i = 0; i < U; i++) if (!placed[i]) left.push(i);
        best.failures = uniq((left.length ? left : [0]).map(explain)).slice(0, 12);
      }
      var timedOutNow = Date.now() >= deadline;
      return finish(timedOutNow ? "timeout" : "stalled", { attempts: attempts, total: U, bestPlaced: best.placed, unplacedCount: best.unplaced == null ? U : best.unplaced,
                     failures: best.failures, timedOut: timedOutNow });
    }

    // ---------- independent verification ----------
    var bad = [], seen = Object.create(null), labDay = Object.create(null), cover = new Array(reqs.length).fill(0);
    function claim(kind, id, s, owner, text) {
      var k = kind + ":" + id + ":" + s, o = seen[k];
      if (o !== undefined && o !== owner) { if (bad.length < 25) bad.push(text); } else seen[k] = owner;
    }
    fixedRows.forEach(function (f) {
      for (var fk2 = 0; fk2 < f.len; fk2++) {
        var s = f.d * P + f.p + fk2;
        claim("S", f.sec, s, -2, ""); if (f.room >= 0) claim("R", f.room, s, -2, ""); f.ts.forEach(function (t) { claim("T", t, s, -2, ""); });
      }
    });
    result.placements.forEach(function (pl) {
      var un = units[pl.u], m = un.members.filter(function (x) { return x.ri === pl.r; })[0], k, s;
      cover[pl.r] += m.len;
      if (L > 0 && pl.p < L && pl.p + m.len > L) bad.push(reqs[pl.r].subject + " (" + reqs[pl.r].section + ") crosses lunch");
      if (m.lab) { var lk = m.sec + ":" + pl.d; if (labDay[lk] !== undefined && labDay[lk] !== pl.u) bad.push("Section " + reqs[pl.r].section + " has two labs on " + dayNames[pl.d]); labDay[lk] = pl.u; }
      for (k = 0; k < m.len; k++) {
        s = pl.d * P + pl.p + k;
        claim("S", m.sec, s, pl.u, "Section " + reqs[pl.r].section + " is double-booked on " + dayNames[pl.d] + " P" + (pl.p + k + 1));
        if (m.room >= 0) claim("R", m.room, s, pl.u, "Room " + reqs[pl.r].room + " is double-booked on " + dayNames[pl.d] + " P" + (pl.p + k + 1));
        m.ts.forEach(function (t) { claim("T", t, s, pl.u, TCH.names[t] + " is double-booked on " + dayNames[pl.d] + " P" + (pl.p + k + 1)); });
      }
    });
    reqs.forEach(function (r, ri) {
      var expect = (r.type === "Lab") ? Math.floor(r.count / (r.len || 2)) * (r.len || 2) : r.count;
      if (cover[ri] !== expect) bad.push(r.subject + " (" + r.section + "): placed " + cover[ri] + " of " + expect + " periods");
    });
    return finish("solved", { placements: result.placements, attempts: attempts, ms: ms, violations: bad, total: U });
  }

  function runSync(input, onProgress) {
    var g = solveGen(input), r;
    while (!(r = g.next()).done) { if (onProgress && r.value) onProgress(r.value); }
    return r.value;
  }
  function runAsync(input, onProgress, isCancelled) {
    return new Promise(function (resolve) {
      var g = solveGen(input);
      (function step() {
        if (isCancelled && isCancelled()) { resolve({ ok: false, status: "cancelled", cancelled: true, seed: (Number(input.seed) >>> 0) || 20240607, solverVersion: SOLVER_VERSION, notes: [], failures: [], groupsSplit: [], droppedFixed: [] }); return; }
        var t = Date.now(), r;
        do {
          r = g.next();
          if (r.done) { resolve(r.value); return; }
          if (onProgress && r.value) onProgress(r.value);
        } while (Date.now() - t < 25);
        setTimeout(step, 0);
      })();
    });
  }

  root.KITS_SOLVER = { solve: runSync, solveAsync: runAsync, version: SOLVER_VERSION };
  if (typeof module !== "undefined" && module.exports) module.exports = root.KITS_SOLVER;   // lets tests run it in Node

  if (typeof WorkerGlobalScope !== "undefined" && typeof self !== "undefined" && self instanceof WorkerGlobalScope) {
    self.onmessage = function (e) {
      var msg = e.data;
      if (msg && msg.cmd === "ping") { self.postMessage({ type: "ready", version: SOLVER_VERSION }); return; }
      if (!msg || msg.cmd !== "solve" || !msg.input) return;
      var reqId = msg.reqId, last = 0, out;                     // reqId is echoed on every answer so the page can reject answers for another request
      try {
        out = runSync(msg.input, function (info) { var now = Date.now(); if (now - last > 250) { last = now; self.postMessage({ type: "progress", reqId: reqId, info: info }); } });
      } catch (err) {
        self.postMessage({ type: "error", reqId: reqId, message: String(err && err.message || err) });
        return;
      }
      self.postMessage({ type: "done", reqId: reqId, result: out });
    };
  }
})(typeof self !== "undefined" ? self : this);
