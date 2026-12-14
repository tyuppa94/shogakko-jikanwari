(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    var io = null;
    try { io = require('./excel-io.js'); } catch (e) {}
    if (!io && typeof globalThis !== 'undefined' && globalThis.TimetableIO) {
      io = globalThis.TimetableIO;
    }
    module.exports = factory(io, root);
  } else {
    root.TimetableSolver = factory(root.TimetableIO || null, root);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (TimetableIO, root) {
  'use strict';

  var STAGE_INFO = [
    {
      stage: 1,
      title: '1. 理科（5・6年）',
      description: '5・6年の理科（2時間続き優先・理科室1室運用・教務主任不可枠回避）を配置します。'
    },
    {
      stage: 2,
      title: '2. 音楽（3〜6年・特支）',
      description: '音楽室2室制と専科重複ゼロを守り、5・6年片週枠は家庭科の相方として配置します。'
    },
    {
      stage: 3,
      title: '3. 家庭科（5・6年）',
      description: '5・6年の調理実習（2時間続き・家庭科室1室非重複）を音楽片週の相方と連携して配置します。'
    },
    {
      stage: 4,
      title: '4. 図工・GS・3/4年書写',
      description: '図工2時間続き（時短1・5・6校時不可対応、A/B互い違い書写交換含む）、GS、3/4年書写を配置します。'
    },
    {
      stage: 5,
      title: '5. 6年生（教科担任＋担任教科）',
      description: '6年生の体育片週を図工空きへ配置し、国語+書写1日1h・算数1日1h・社会・担任教科を配置します。'
    },
    {
      stage: 6,
      title: '6. 5年生（教科担任＋担任教科）',
      description: '5年生の教科担任制と学級担任教科を、重複ゼロ・日別制約順守で配置します。'
    },
    {
      stage: 7,
      title: '7. 4年生・1〜3年生',
      description: '4年生教科担任制（A/B調整含む）と1〜3年生（図工・理科2時間続き、体育上限）を満枠配置します。'
    }
  ];

  // =========================================================================
  // 1. ユーティリティ & 乱数 (Mulberry32)
  // =========================================================================
  function getIO() {
    if (TimetableIO) return TimetableIO;
    if (root && root.TimetableIO) return root.TimetableIO;
    throw new Error('TimetableIO が読み込まれていません。');
  }

  function createRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s += 0x6D2B79F5;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffleWithRng(arr, rng) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function sortCandidatesWithNoise(cands, scoreFn, rng) {
    var wrapped = [];
    for (var i = 0; i < cands.length; i++) {
      wrapped.push({ item: cands[i], sc: scoreFn(cands[i]) + (rng ? rng() * 0.25 : 0) });
    }
    wrapped.sort(function (a, b) { return b.sc - a.sc; });
    return wrapped.map(function (w) { return w.item; });
  }

  function getSubjectLabel(subId) {
    var io = getIO();
    for (var i = 0; i < io.SUBJECTS.length; i++) {
      if (io.SUBJECTS[i].id === subId) return io.SUBJECTS[i].name;
    }
    return subId;
  }

  function getTeacherLabel(plan, teacherId) {
    if (plan.homeroomNames && plan.homeroomNames[teacherId]) return plan.homeroomNames[teacherId];
    for (var i = 0; i < plan.specialists.length; i++) {
      if (plan.specialists[i].id === teacherId) return plan.specialists[i].name;
    }
    return teacherId;
  }

  function getSpecObj(plan, teacherId) {
    for (var i = 0; i < plan.specialists.length; i++) {
      if (plan.specialists[i].id === teacherId) return plan.specialists[i];
    }
    return null;
  }

  function getRoomForSubject(plan, grade, subject, teacherId) {
    if (subject === 'science' && grade >= 5) return 'science';
    if (subject === 'music' && grade >= 3) {
      var sp = getSpecObj(plan, teacherId);
      return (sp && sp.musicRoom) ? sp.musicRoom : 'music1';
    }
    if (subject === 'home') return 'home';
    if (subject === 'art') return 'art';
    if (subject === 'pe') return 'pe';
    if (subject === 'club') return 'club';
    return 'classroom';
  }

  function isPairStart(period) {
    return period === 1 || period === 3 || period === 5;
  }

  // =========================================================================
  // 2. コンテキスト・制約検査
  // =========================================================================
  function buildContext(plan, rng, deadlineMs) {
    var unavail = {};
    var specById = {};
    for (var s = 0; s < plan.specialists.length; s++) {
      var sp = plan.specialists[s];
      specById[sp.id] = sp;
      unavail[sp.id] = {};
      for (var ui = 0; ui < sp.unavailable.length; ui++) {
        var u = sp.unavailable[ui];
        unavail[sp.id][u.day + '-' + u.period] = true;
      }
      if (sp.shortTime) {
        for (var sd = 0; sd < 5; sd++) {
          unavail[sp.id][sd + '-1'] = true;
          unavail[sp.id][sd + '-5'] = true;
          unavail[sp.id][sd + '-6'] = true;
        }
      }
    }
    var hrKeys = Object.keys(plan.homeroomUnavailable || {});
    for (var hi = 0; hi < hrKeys.length; hi++) {
      var hid = hrKeys[hi];
      unavail[hid] = {};
      var hArr = plan.homeroomUnavailable[hid] || [];
      for (var hui = 0; hui < hArr.length; hui++) {
        unavail[hid][hArr[hui].day + '-' + hArr[hui].period] = true;
      }
    }

    var allClassIds = [];
    var teacherClasses = {};
    for (var g = 1; g <= 6; g++) {
      for (var c = 1; c <= plan.counts[g]; c++) {
        var cid = g + '-' + c;
        allClassIds.push(cid);
        var assign = plan.assignments[cid] || {};
        var aKeys = Object.keys(assign);
        for (var ak = 0; ak < aKeys.length; ak++) {
          var tid = assign[aKeys[ak]];
          if (!teacherClasses[tid]) teacherClasses[tid] = {};
          teacherClasses[tid][cid] = true;
        }
      }
    }
    var teacherClassList = {};
    var tcKeys = Object.keys(teacherClasses);
    for (var tk = 0; tk < tcKeys.length; tk++) {
      teacherClassList[tcKeys[tk]] = Object.keys(teacherClasses[tcKeys[tk]]);
    }

    return {
      plan: plan,
      rng: rng || createRng(1),
      deadline: deadlineMs || (Date.now() + 500),
      timedOut: false,
      nodes: 0,
      maxNodes: 8000,
      unavail: unavail,
      specById: specById,
      allClassIds: allClassIds,
      teacherClassList: teacherClassList
    };
  }

  function isTimeOver(ctx) {
    if (ctx.timedOut) return true;
    ctx.nodes++;
    if ((ctx.nodes & 15) === 0 && Date.now() > ctx.deadline) {
      ctx.timedOut = true;
      return true;
    }
    if (ctx.nodes > ctx.maxNodes) {
      ctx.timedOut = true;
      return true;
    }
    return false;
  }

  function gradeOf(cid) {
    return cid.charCodeAt(0) - 48;
  }

  function isClubSlot(plan, cid, day, period) {
    var g = gradeOf(cid);
    return g >= 4 && day === 3 && period === 6 && ((plan.hours[cid] && plan.hours[cid].club) || 0) > 0;
  }

  function isTeacherUnavailable(ctx, teacherId, day, period) {
    return !!(ctx.unavail[teacherId] && ctx.unavail[teacherId][day + '-' + period]);
  }

  function isTeacherFree(ctx, teacherId, week, day, period, ignoreCid) {
    if (isTeacherUnavailable(ctx, teacherId, day, period)) return false;
    var plan = ctx.plan;
    var exArr = plan.extraSlots;
    for (var ei = 0; ei < exArr.length; ei++) {
      var ex = exArr[ei];
      if (ex.teacherId === teacherId && ex.week === week && ex.day === day && ex.period === period) {
        return false;
      }
    }
    var relClasses = ctx.teacherClassList[teacherId] || ctx.allClassIds;
    for (var i = 0; i < relClasses.length; i++) {
      var cid = relClasses[i];
      if (cid === ignoreCid) continue;
      var sl = plan.timetable[cid][week][day][period];
      if (sl && sl.teacherId === teacherId) return false;
    }
    return true;
  }

  function getClassWeekSlot(plan, cid, week, day, period) {
    return plan.timetable[cid][week][day][period] || null;
  }

  function isClassSlotFree(ctx, cid, week, day, period, allowClubSelf) {
    var g = gradeOf(cid);
    if (period < 1 || period > ctx.plan.periods[g][day]) return false;
    if (!allowClubSelf && isClubSlot(ctx.plan, cid, day, period)) return false;
    return !ctx.plan.timetable[cid][week][day][period];
  }

  function isGradeHomeroom(teacherId, grade) {
    if (!teacherId) return false;
    var dash = teacherId.indexOf('-');
    if (dash <= 0) return false;
    return parseInt(teacherId.slice(0, dash), 10) === grade;
  }

  function gradeHasHomeroomUnavail(plan, grade) {
    if (!plan.homeroomUnavailable) return false;
    var n = plan.counts[grade] || 0;
    for (var c = 1; c <= n; c++) {
      var arr = plan.homeroomUnavailable[grade + '-' + c];
      if (arr && arr.length > 0) return true;
    }
    return false;
  }

  function maxBipartiteMatchingKuhn(adjList, numRight) {
    var L = adjList.length;
    if (L === 0 || numRight === 0) return 0;
    var matchR = new Int16Array(numRight);
    matchR.fill(-1);
    var seen = new Uint8Array(numRight);
    function dfsKuhn(u) {
      var edges = adjList[u];
      for (var i = 0; i < edges.length; i++) {
        var v = edges[i];
        if (seen[v]) continue;
        seen[v] = 1;
        if (matchR[v] < 0 || dfsKuhn(matchR[v])) {
          matchR[v] = u;
          return true;
        }
      }
      return false;
    }
    var cnt = 0;
    for (var u = 0; u < L; u++) {
      seen.fill(0);
      if (dfsKuhn(u)) cnt++;
    }
    return cnt;
  }

  function getSlotMatchingDeficit(ctx, grade, week, day, period, extraCid, extraTid) {
    var plan = ctx.plan;
    var n = plan.counts[grade] || 0;
    if (n <= 0) return 0;
    if (period < 1 || period > (plan.periods[grade][day] || 0)) return 0;
    var earlySubs = { science: 1, music: 1, home: 1, art: 1, gs: 1, club: 1 };
    if (grade <= 4) earlySubs.writing = 1;

    var rMap = {};
    var rCount = 0;
    var adjList = [];

    for (var c = 1; c <= n; c++) {
      var cid = grade + '-' + c;
      if (extraCid && cid === extraCid) continue;
      if (isClubSlot(plan, cid, day, period)) continue;
      if (plan.timetable[cid][week][day][period]) continue;

      var h = plan.hours[cid] || {};
      var a = plan.assignments[cid] || {};
      var seenT = {};
      var edges = [];
      var hKeys = Object.keys(h);
      for (var k = 0; k < hKeys.length; k++) {
        var sub = hKeys[k];
        if (earlySubs[sub]) continue;
        if ((Number(h[sub]) || 0) <= 0) continue;
        var tid = a[sub] || cid;
        if (seenT[tid]) continue;
        seenT[tid] = true;
        if (extraTid && tid === extraTid) continue;
        if (!isTeacherFree(ctx, tid, week, day, period, cid)) continue;
        if (rMap[tid] === undefined) {
          rMap[tid] = rCount++;
        }
        edges.push(rMap[tid]);
      }
      adjList.push(edges);
    }
    if (adjList.length === 0) return 0;
    return adjList.length - maxBipartiteMatchingKuhn(adjList, rCount);
  }

  function checkExternalCoverageForGrade(ctx, grade) {
    var plan = ctx.plan;
    var n = plan.counts[grade] || 0;
    if (n <= 0 || !gradeHasHomeroomUnavail(plan, grade)) return true;
    var slackAB = 0;
    for (var c = 1; c <= n; c++) {
      var cid = grade + '-' + c;
      var h = plan.hours[cid] || {};
      var perSum = 0;
      for (var d0 = 0; d0 < 5; d0++) perSum += (plan.periods[grade][d0] || 0);
      var hSum = 0;
      var hKeys = Object.keys(h);
      for (var k = 0; k < hKeys.length; k++) {
        hSum += (Number(h[hKeys[k]]) || 0);
      }
      if (perSum > hSum) slackAB += (perSum - hSum) * 2;
    }
    var totalDeficit = 0;
    var weeks = ['A', 'B'];
    for (var w = 0; w < 2; w++) {
      for (var d = 0; d < 5; d++) {
        for (var p = 1; p <= (plan.periods[grade][d] || 0); p++) {
          totalDeficit += getSlotMatchingDeficit(ctx, grade, weeks[w], d, p, null, null);
          if (totalDeficit > slackAB + 1e-6) return false;
        }
      }
    }
    return totalDeficit <= slackAB + 1e-6;
  }

  function scoreSlotDeficitDelta(ctx, grade, cid, teacherId, week, day, period, gainWeight) {
    if (!gradeHasHomeroomUnavail(ctx.plan, grade)) return 0;
    var gw = gainWeight || 40;
    var defBefore = getSlotMatchingDeficit(ctx, grade, week, day, period, null, null);
    var defAfter = getSlotMatchingDeficit(ctx, grade, week, day, period, cid, teacherId);
    if (defAfter < defBefore) return gw * (defBefore - defAfter);
    if (defAfter > defBefore) return -35 * (defAfter - defBefore);
    return 0;
  }

  function countScienceAt(ctx, week, day, period) {
    var plan = ctx.plan;
    var list = [];
    for (var g = 5; g <= 6; g++) {
      for (var c = 1; c <= plan.counts[g]; c++) {
        var cid = g + '-' + c;
        var sl = plan.timetable[cid][week][day][period];
        if (sl && sl.subject === 'science') {
          list.push({ cid: cid, teacherId: sl.teacherId });
        }
      }
    }
    return list;
  }

  function isPartOfScienceDouble(plan, cid, week, day, period) {
    var pairOther = (period % 2 === 1) ? (period + 1) : (period - 1);
    var g = gradeOf(cid);
    if (pairOther < 1 || pairOther > plan.periods[g][day]) return false;
    var other = plan.timetable[cid][week][day][pairOther];
    return !!(other && other.subject === 'science');
  }

  function canUseRoom(ctx, grade, cid, subject, teacherId, week, day, period, opts) {
    opts = opts || {};
    var plan = ctx.plan;
    var rules = plan.rules;

    if (subject === 'science' && grade >= 5 && rules.scienceNoOverlap56) {
      var sciList = countScienceAt(ctx, week, day, period);
      if (sciList.length > 0) {
        if (!opts.allowScienceOverlap || sciList.length >= 2) return false;
        if (opts.isDouble) return false;
        var occ = sciList[0];
        if (occ.teacherId === teacherId) return false;
      }
    }

    if (subject === 'music' && grade >= 3) {
      var myRoom = getRoomForSubject(plan, grade, 'music', teacherId);
      var exArr = plan.extraSlots;
      for (var ei = 0; ei < exArr.length; ei++) {
        var ex = exArr[ei];
        if (ex.week === week && ex.day === day && ex.period === period && ex.room && ex.room.indexOf('music') === 0) {
          if (!rules.musicTwoRooms || ex.room === myRoom) return false;
        }
      }
      for (var g = 3; g <= 6; g++) {
        for (var c = 1; c <= plan.counts[g]; c++) {
          var ocid = g + '-' + c;
          if (ocid === cid) continue;
          var osl = plan.timetable[ocid][week][day][period];
          if (osl && osl.subject === 'music') {
            var oRoom = getRoomForSubject(plan, g, 'music', osl.teacherId);
            if (!rules.musicTwoRooms || oRoom === myRoom) return false;
          }
        }
      }
    }

    if (subject === 'home' && grade >= 5 && rules.homeNoOverlap56) {
      for (var g2 = 5; g2 <= 6; g2++) {
        for (var c2 = 1; c2 <= plan.counts[g2]; c2++) {
          var ocid2 = g2 + '-' + c2;
          if (ocid2 === cid) continue;
          var osl2 = plan.timetable[ocid2][week][day][period];
          if (osl2 && osl2.subject === 'home') return false;
        }
      }
    }

    if (subject === 'art' && grade >= 5 && rules.artRoomMode === 'exclusive') {
      for (var g3 = 5; g3 <= 6; g3++) {
        for (var c3 = 1; c3 <= plan.counts[g3]; c3++) {
          var ocid3 = g3 + '-' + c3;
          if (ocid3 === cid) continue;
          var osl3 = plan.timetable[ocid3][week][day][period];
          if (osl3 && osl3.subject === 'art') return false;
        }
      }
    }

    if (subject === 'pe') {
      var totalPe = 0;
      var allIds4 = ctx.allClassIds;
      for (var i4 = 0; i4 < allIds4.length; i4++) {
        var ocid4 = allIds4[i4];
        if (ocid4 === cid) continue;
        var osl4 = plan.timetable[ocid4][week][day][period];
        if (osl4 && osl4.subject === 'pe') {
          if (rules.sameGradePeNoOverlap && gradeOf(ocid4) === grade) return false;
          totalPe++;
        }
      }
      if (totalPe + 1 > rules.maxSimultaneousPe) return false;
    }

    return true;
  }

  function countSubjectInDay(plan, cid, week, day, subject) {
    var cnt = 0;
    var row = plan.timetable[cid][week][day];
    var pMax = plan.periods[gradeOf(cid)][day];
    for (var p = 1; p <= pMax; p++) {
      var sl = row[p];
      if (sl && sl.subject === subject) cnt++;
    }
    return cnt;
  }

  function canPlaceDaily(ctx, grade, cid, subject, week, day, opts) {
    opts = opts || {};
    var plan = ctx.plan;
    var rules = plan.rules;
    var h = plan.hours[cid] || {};

    if (subject === 'math' && rules.mathDailyMax1) {
      if ((h.math || 0) <= 5 && countSubjectInDay(plan, cid, week, day, 'math') >= 1) return false;
    }

    if ((subject === 'jp' || subject === 'writing') && rules.jpWritingDailyMax1) {
      var totalJpW = (h.jp || 0) + (h.writing || 0);
      var row = plan.timetable[cid][week][day];
      var pMax = plan.periods[grade][day];
      var cntJp = 0;
      var cntWr = 0;
      for (var p = 1; p <= pMax; p++) {
        var sl = row[p];
        if (sl) {
          if (sl.subject === 'jp') cntJp++;
          else if (sl.subject === 'writing') cntWr++;
        }
      }
      var curJpW = cntJp + cntWr;
      if (totalJpW <= 5) {
        if (curJpW >= 1) return false;
      } else {
        if (curJpW >= 2) return false;
        if (subject === 'writing' && cntWr >= 1) return false;
      }
    }

    if (subject === 'science') {
      var curSci = countSubjectInDay(plan, cid, week, day, 'science');
      if (opts.isDouble && curSci > 0) return false;
      if (!opts.isDouble && curSci >= 1) return false;
    }

    if (subject === 'art' || subject === 'home') {
      var curA = countSubjectInDay(plan, cid, week, day, subject);
      if (opts.isDouble && curA > 0) return false;
      if (!opts.isDouble && !opts.allowSameDayPair && curA >= 1) return false;
    }

    if (subject === 'social' || subject === 'pe' || subject === 'gs' || subject === 'life' ||
        subject === 'music' || subject === 'ethics' || subject === 'activity' || subject === 'integrated' || subject === 'jp_math') {
      if (countSubjectInDay(plan, cid, week, day, subject) >= 1) {
        if ((h[subject] || 0) <= 5) return false;
      }
    }

    return true;
  }

  function canPlaceSingle(ctx, cid, subject, teacherId, week, day, period, opts) {
    var grade = gradeOf(cid);
    if (!isClassSlotFree(ctx, cid, week, day, period, opts && opts.allowClubSelf)) return false;
    if (!isTeacherFree(ctx, teacherId, week, day, period, cid)) return false;
    if (!canUseRoom(ctx, grade, cid, subject, teacherId, week, day, period, opts)) return false;
    if (!canPlaceDaily(ctx, grade, cid, subject, week, day, opts)) return false;
    return true;
  }

  function placeSlot(plan, cid, week, day, period, subject, teacherId, stage, undoList) {
    var grade = gradeOf(cid);
    var prev = plan.timetable[cid][week][day][period] || null;
    if (undoList) {
      undoList.push({ type: 'cell', cid: cid, week: week, day: day, period: period, prev: prev });
    }
    plan.timetable[cid][week][day][period] = {
      subject: subject,
      teacherId: teacherId,
      room: getRoomForSubject(plan, grade, subject, teacherId),
      locked: false,
      stage: stage
    };
  }

  function rollbackUndo(plan, undoList) {
    for (var i = undoList.length - 1; i >= 0; i--) {
      var u = undoList[i];
      if (u.type === 'cell') {
        if (u.prev) plan.timetable[u.cid][u.week][u.day][u.period] = u.prev;
        else delete plan.timetable[u.cid][u.week][u.day][u.period];
      } else if (u.type === 'extra_push') {
        plan.extraSlots.pop();
      }
    }
  }

  function countPlacedSubject(plan, cid, subject) {
    var cntA = 0;
    var cntB = 0;
    var grade = gradeOf(cid);
    for (var d = 0; d < 5; d++) {
      var pMax = plan.periods[grade][d];
      for (var p = 1; p <= pMax; p++) {
        var sA = plan.timetable[cid].A[d][p];
        var sB = plan.timetable[cid].B[d][p];
        if (sA && sA.subject === subject) cntA++;
        if (sB && sB.subject === subject) cntB++;
      }
    }
    return { A: cntA, B: cntB, avg: (cntA + cntB) / 2 };
  }

  function hasDoubleBlockInWeek(plan, cid, week, subject) {
    var grade = gradeOf(cid);
    for (var d = 0; d < 5; d++) {
      var pMax = plan.periods[grade][d];
      for (var p = 1; p <= 5; p += 2) {
        if (p + 1 > pMax) continue;
        var s1 = plan.timetable[cid][week][d][p];
        var s2 = plan.timetable[cid][week][d][p + 1];
        if (s1 && s2 && s1.subject === subject && s2.subject === subject) return true;
      }
    }
    return false;
  }

  function maxBipartiteMatchingSize(masks, idx, usedColsMask) {
    if (idx >= masks.length) return 0;
    var best = maxBipartiteMatchingSize(masks, idx + 1, usedColsMask);
    if (best === masks.length - idx) return best;
    var m = masks[idx] & ~usedColsMask;
    while (m) {
      var lsb = m & -m;
      var sub = 1 + maxBipartiteMatchingSize(masks, idx + 1, usedColsMask | lsb);
      if (sub > best) {
        best = sub;
        if (best === masks.length - idx) return best;
      }
      m ^= lsb;
    }
    return best;
  }

  // 4〜6年生の日別必須教科（算数5h=毎日1回、5・6年国語4+書写1=毎日1回）が全曜日で実現可能か事前検証（教員単位二部マッチング含む）
  function checkDailyFeasibility(ctx, gradesList, reserveArtEmpty, onlyCid) {
    var plan = ctx.plan;
    var rules = plan.rules;
    var weeks = ['A', 'B'];
    var targets = [];
    var checkGradesMap = {};
    if (onlyCid) {
      var og = gradeOf(onlyCid);
      if (og >= 4) {
        targets.push(onlyCid);
        checkGradesMap[og] = true;
      }
    } else {
      for (var gi = 0; gi < gradesList.length; gi++) {
        var g0 = gradesList[gi];
        if (g0 < 4) continue;
        checkGradesMap[g0] = true;
        for (var c0 = 1; c0 <= plan.counts[g0]; c0++) targets.push(g0 + '-' + c0);
      }
    }

    for (var ti = 0; ti < targets.length; ti++) {
      var cid = targets[ti];
      var g = gradeOf(cid);
      var h = plan.hours[cid] || {};
      var assign = plan.assignments[cid] || {};
      var needMath = rules.mathDailyMax1 ? (h.math || 0) : 0;
      var mathTid = assign.math || cid;
      var needJp = h.jp || 0;
      var needWr = h.writing || 0;
      var needJpWr = (rules.jpWritingDailyMax1 && (needJp + needWr <= 5)) ? (needJp + needWr) : 0;
      var jpTid = assign.jp || cid;
      var wrTid = assign.writing || cid;
      if (needMath <= 0 && needJpWr <= 0) continue;

      for (var wi = 0; wi < 2; wi++) {
        var wk = weeks[wi];
        var otherWk = wk === 'A' ? 'B' : 'A';
        var wrPlacedCnt = 0;
        if (needJpWr > 0) {
          for (var dw = 0; dw < 5; dw++) {
            if (countSubjectInDay(plan, cid, wk, dw, 'writing') > 0) wrPlacedCnt++;
          }
        }
        var wrPlaced = wrPlacedCnt >= needWr;

        var mathDaysOk = 0;
        var jwDaysOk = 0;
        var jpOnlyDaysOk = 0;
        var jointDaysOk = 0;

        for (var d = 0; d < 5; d++) {
          var pMax = plan.periods[g][d];
          var hasMathToday = needMath > 0 && countSubjectInDay(plan, cid, wk, d, 'math') >= 1;
          var hasJpToday = needJpWr > 0 && countSubjectInDay(plan, cid, wk, d, 'jp') >= 1;
          var hasWrToday = needJpWr > 0 && countSubjectInDay(plan, cid, wk, d, 'writing') >= 1;

          var mathMask = 0;
          var jpMask = 0;
          var wrMask = 0;

          if (!hasMathToday || (!hasJpToday && !hasWrToday)) {
            for (var p = 1; p <= pMax; p++) {
              if (isClubSlot(plan, cid, d, p)) continue;
              if (plan.timetable[cid][wk][d][p]) continue;
              if (reserveArtEmpty && g >= 5) {
                var otherS = plan.timetable[cid][otherWk][d][p];
                if (otherS && otherS.subject === 'art') continue;
              }
              var bit = 1 << p;
              if (needMath > 0 && !hasMathToday && isTeacherFree(ctx, mathTid, wk, d, p, cid)) {
                mathMask |= bit;
              }
              if (needJpWr > 0 && !hasJpToday && !hasWrToday) {
                if (isTeacherFree(ctx, jpTid, wk, d, p, cid)) jpMask |= bit;
                if (!wrPlaced && isTeacherFree(ctx, wrTid, wk, d, p, cid)) wrMask |= bit;
              }
            }
          }

          var okM = hasMathToday || (mathMask !== 0);
          var jwMask = jpMask | wrMask;
          var okJp = hasJpToday || (jpMask !== 0);
          var okJw = hasJpToday || hasWrToday || (jwMask !== 0);

          if (okM) mathDaysOk++;
          if (okJp) jpOnlyDaysOk++;
          if (okJw) jwDaysOk++;

          if (needMath === 5 && needJpWr === 5) {
            if (hasMathToday && (hasJpToday || hasWrToday)) {
              jointDaysOk++;
            } else if (hasMathToday) {
              if (jwMask !== 0) jointDaysOk++;
            } else if (hasJpToday || hasWrToday) {
              if (mathMask !== 0) jointDaysOk++;
            } else {
              var unionMask = mathMask | jwMask;
              if (mathMask !== 0 && jwMask !== 0 && (unionMask & (unionMask - 1)) !== 0) {
                jointDaysOk++;
              }
            }
          }
        }

        if (needMath > 0 && needMath <= 5 && mathDaysOk < needMath) return false;
        if (needJpWr > 0 && (jwDaysOk < needJpWr || jpOnlyDaysOk < needJp)) return false;
        if (needMath === 5 && needJpWr === 5 && jointDaysOk < 5) return false;
      }

      if (reserveArtEmpty && needMath === 5) {
        for (var dm = 0; dm < 5; dm++) {
          if (countSubjectInDay(plan, cid, 'A', dm, 'math') >= 1 || countSubjectInDay(plan, cid, 'B', dm, 'math') >= 1) continue;
          var pMaxM = plan.periods[g][dm];
          var hasCommonM = false;
          for (var pm = 1; pm <= pMaxM; pm++) {
            if (isClubSlot(plan, cid, dm, pm)) continue;
            if (plan.timetable[cid].A[dm][pm] || plan.timetable[cid].B[dm][pm]) continue;
            if (isTeacherFree(ctx, mathTid, 'A', dm, pm, cid) && isTeacherFree(ctx, mathTid, 'B', dm, pm, cid)) {
              hasCommonM = true;
              break;
            }
          }
          if (!hasCommonM) return false;
        }
      }
    }

    // 教員単位の日別二部マッチング検証（同じ算数の先生・国語の先生・社会の先生が複数クラスで同日同時衝突しないか）
    if (!onlyCid) {
      var grKeys = Object.keys(checkGradesMap);
      for (var gk = 0; gk < grKeys.length; gk++) {
        var gr = parseInt(grKeys[gk], 10);
        if (gr < 4 || plan.counts[gr] <= 1) continue;
        // 算数担当教員ごと(math===5のクラス) & 国語担当教員ごと(gr>=5のjp===4) & 社会担当教員ごと(gr>=5のsocial===3)
        var mathTeachers = {};
        var jpTeachers = {};
        for (var c2 = 1; c2 <= plan.counts[gr]; c2++) {
          var cid2 = gr + '-' + c2;
          var h2 = plan.hours[cid2] || {};
          var a2 = plan.assignments[cid2] || {};
          if (rules.mathDailyMax1 && (h2.math || 0) === 5) {
            var mt = a2.math || cid2;
            if (!mathTeachers[mt]) mathTeachers[mt] = [];
            mathTeachers[mt].push(cid2);
          }
          if (gr >= 5 && rules.jpWritingDailyMax1 && (h2.jp || 0) === 4 && (h2.writing || 0) === 1) {
            var jt = a2.jp || cid2;
            if (!jpTeachers[jt]) jpTeachers[jt] = [];
            jpTeachers[jt].push(cid2);
          }
        }

        for (var wi2 = 0; wi2 < 2; wi2++) {
          var wk2 = weeks[wi2];
          var mtKeys = Object.keys(mathTeachers);
          for (var mi = 0; mi < mtKeys.length; mi++) {
            var mTid = mtKeys[mi];
            var mCids = mathTeachers[mTid];
            if (mCids.length <= 1) continue;
            for (var d3 = 0; d3 < 5; d3++) {
              var masks = [];
              var pMax3 = plan.periods[gr][d3];
              for (var ci3 = 0; ci3 < mCids.length; ci3++) {
                var mc = mCids[ci3];
                if (countSubjectInDay(plan, mc, wk2, d3, 'math') >= 1) continue;
                var mk = 0;
                for (var p3 = 1; p3 <= pMax3; p3++) {
                  if (isClubSlot(plan, mc, d3, p3)) continue;
                  if (plan.timetable[mc][wk2][d3][p3]) continue;
                  if (isTeacherFree(ctx, mTid, wk2, d3, p3, mc)) mk |= (1 << p3);
                }
                if (mk === 0) return false;
                masks.push(mk);
              }
              if (masks.length > 1 && maxBipartiteMatchingSize(masks, 0, 0) < masks.length) {
                return false;
              }
              if (reserveArtEmpty && wi2 === 0) {
                var masksCommon = [];
                for (var ci3c = 0; ci3c < mCids.length; ci3c++) {
                  var mcc = mCids[ci3c];
                  if (countSubjectInDay(plan, mcc, 'A', d3, 'math') >= 1 || countSubjectInDay(plan, mcc, 'B', d3, 'math') >= 1) continue;
                  var mkC = 0;
                  for (var p3c = 1; p3c <= pMax3; p3c++) {
                    if (isClubSlot(plan, mcc, d3, p3c)) continue;
                    if (plan.timetable[mcc].A[d3][p3c] || plan.timetable[mcc].B[d3][p3c]) continue;
                    if (isTeacherFree(ctx, mTid, 'A', d3, p3c, mcc) && isTeacherFree(ctx, mTid, 'B', d3, p3c, mcc)) mkC |= (1 << p3c);
                  }
                  if (mkC === 0) return false;
                  masksCommon.push(mkC);
                }
                if (masksCommon.length > 1 && maxBipartiteMatchingSize(masksCommon, 0, 0) < masksCommon.length) {
                  return false;
                }
              }
            }
          }

          var jtKeys = Object.keys(jpTeachers);
          for (var ji = 0; ji < jtKeys.length; ji++) {
            var jTid = jtKeys[ji];
            var jCids = jpTeachers[jTid];
            if (jCids.length <= 1) continue;
            var remTotalJp = 0;
            var capTotalJp = 0;
            for (var ci4 = 0; ci4 < jCids.length; ci4++) {
              var jc = jCids[ci4];
              var cntJ = 0;
              for (var dj = 0; dj < 5; dj++) cntJ += countSubjectInDay(plan, jc, wk2, dj, 'jp');
              remTotalJp += Math.max(0, 4 - cntJ);
            }
            if (remTotalJp === 0) continue;
            for (var d4 = 0; d4 < 5; d4++) {
              var jMasks = [];
              var pMax4 = plan.periods[gr][d4];
              for (var ci5 = 0; ci5 < jCids.length; ci5++) {
                var jc2 = jCids[ci5];
                if (countSubjectInDay(plan, jc2, wk2, d4, 'jp') >= 1 || countSubjectInDay(plan, jc2, wk2, d4, 'writing') >= 1) continue;
                var jk = 0;
                for (var p4 = 1; p4 <= pMax4; p4++) {
                  if (isClubSlot(plan, jc2, d4, p4)) continue;
                  if (plan.timetable[jc2][wk2][d4][p4]) continue;
                  if (isTeacherFree(ctx, jTid, wk2, d4, p4, jc2)) jk |= (1 << p4);
                }
                if (jk !== 0) jMasks.push(jk);
              }
              capTotalJp += maxBipartiteMatchingSize(jMasks, 0, 0);
            }
            if (capTotalJp < remTotalJp) return false;
          }
        }
      }
    }
    // 担任不在（初任研・出張等）枠が、残りの「担任以外が担当する授業（専科・交換授業）」で埋まる余地があるか検証
    for (var hi0 = 0; hi0 < targets.length; hi0++) {
      var hcid = targets[hi0];
      var hrArr = (plan.homeroomUnavailable && plan.homeroomUnavailable[hcid]) || [];
      if (hrArr.length === 0) continue;
      var hg = gradeOf(hcid);
      var hh = plan.hours[hcid] || {};
      var ha = plan.assignments[hcid] || {};
      var hrKeys0 = Object.keys(hh);
      var remNonHrAB = 0;
      var remNonHrByWk = { A: 0, B: 0 };
      for (var kh = 0; kh < hrKeys0.length; kh++) {
        var subH = hrKeys0[kh];
        if (subH === 'club') continue;
        var reqH = Number(hh[subH]) || 0;
        if (reqH <= 0) continue;
        if ((ha[subH] || hcid) === hcid) continue;
        var plH = countPlacedSubject(plan, hcid, subH);
        remNonHrAB += Math.max(0, Math.round(reqH * 2) - (plH.A + plH.B));
        for (var wkh = 0; wkh < 2; wkh++) {
          var wkStrH = weeks[wkh];
          var otherWkH = wkStrH === 'A' ? 'B' : 'A';
          var maxThisWk = (reqH % 1 > 0.1 && plH[otherWkH] > Math.floor(reqH) + 0.01) ? Math.floor(reqH) : Math.ceil(reqH);
          if (maxThisWk > plH[wkStrH]) remNonHrByWk[wkStrH] += (maxThisWk - plH[wkStrH]);
        }
      }
      var unavailEmptyAB = 0;
      for (var wkh2 = 0; wkh2 < 2; wkh2++) {
        var wkS2 = weeks[wkh2];
        var unavailEmptyW = 0;
        for (var ui0 = 0; ui0 < hrArr.length; ui0++) {
          var ud = hrArr[ui0].day, up = hrArr[ui0].period;
          if (up < 1 || up > plan.periods[hg][ud]) continue;
          if (isClubSlot(plan, hcid, ud, up)) continue;
          if (!plan.timetable[hcid][wkS2][ud][up]) unavailEmptyW++;
        }
        if (unavailEmptyW > remNonHrByWk[wkS2]) return false;
        unavailEmptyAB += unavailEmptyW;
      }
      if (unavailEmptyAB > remNonHrAB) return false;
    }

    return true;
  }

  // =========================================================================
  // 3. Stage 1: 理科 (5・6年)
  // =========================================================================
  function solveStage1(ctx) {
    var plan = ctx.plan;
    var doubleTasks = [];
    var singleTasks = [];
    var totalNeeded56 = 0;
    var sciTeachers = {};

    for (var g = 5; g <= 6; g++) {
      for (var c = 1; c <= plan.counts[g]; c++) {
        var cid = g + '-' + c;
        var req = Number((plan.hours[cid] && plan.hours[cid].science) || 0);
        if (req <= 0) continue;
        totalNeeded56 += req;
        var tid = plan.assignments[cid].science || cid;
        sciTeachers[tid] = true;
        var placed = countPlacedSubject(plan, cid, 'science');
        var hasDblA = hasDoubleBlockInWeek(plan, cid, 'A', 'science');
        var hasDblB = hasDoubleBlockInWeek(plan, cid, 'B', 'science');
        var remA = Math.max(0, Math.round(req - placed.A));
        var remB = Math.max(0, Math.round(req - placed.B));

        if (!hasDblA && !hasDblB && remA >= 2 && remB >= 2) {
          doubleTasks.push({ cid: cid, grade: g, teacherId: tid });
          remA -= 2;
          remB -= 2;
        }
        var comS = Math.min(remA, remB);
        for (var k = 0; k < comS; k++) {
          singleTasks.push({ cid: cid, grade: g, teacherId: tid, weeks: ['A', 'B'] });
          remA--;
          remB--;
        }
        for (var kA = 0; kA < remA; kA++) {
          singleTasks.push({ cid: cid, grade: g, teacherId: tid, weeks: ['A'] });
        }
        for (var kB = 0; kB < remB; kB++) {
          singleTasks.push({ cid: cid, grade: g, teacherId: tid, weeks: ['B'] });
        }
      }
    }

    // 制約が厳しい教員（不可枠が多い教員、次いで担任不在が多い学級）から優先配置
    doubleTasks.sort(function (a, b) {
      var ua = Object.keys(ctx.unavail[a.teacherId] || {}).length;
      var ub = Object.keys(ctx.unavail[b.teacherId] || {}).length;
      if (ub !== ua) return ub - ua;
      var ha = Object.keys(ctx.unavail[a.cid] || {}).length;
      var hb = Object.keys(ctx.unavail[b.cid] || {}).length;
      return hb - ha;
    });

    function getDoubleCands(task) {
      var cands = [];
      for (var d = 0; d < 5; d++) {
        var pMax = plan.periods[task.grade][d];
        for (var p = 1; p <= 5; p += 2) {
          if (p + 1 > pMax) continue;
          if (isClubSlot(plan, task.cid, d, p) || isClubSlot(plan, task.cid, d, p + 1)) continue;
          if (canPlaceSingle(ctx, task.cid, 'science', task.teacherId, 'A', d, p, { isDouble: true }) &&
              canPlaceSingle(ctx, task.cid, 'science', task.teacherId, 'A', d, p + 1, { isDouble: true }) &&
              canPlaceSingle(ctx, task.cid, 'science', task.teacherId, 'B', d, p, { isDouble: true }) &&
              canPlaceSingle(ctx, task.cid, 'science', task.teacherId, 'B', d, p + 1, { isDouble: true })) {
            cands.push({ day: d, pStart: p });
          }
        }
      }
      return sortCandidatesWithNoise(cands, function (cand) {
        // 曜日分散＋担任不在枠への充填を優先
        var daySci = 0;
        for (var g = 5; g <= 6; g++) {
          for (var c = 1; c <= plan.counts[g]; c++) {
            daySci += countSubjectInDay(plan, g + '-' + c, 'A', cand.day, 'science');
          }
        }
        var hrBonus = 0;
        if (!isGradeHomeroom(task.teacherId, task.grade)) {
          hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, 'A', cand.day, cand.pStart);
          hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, 'B', cand.day, cand.pStart);
          hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, 'A', cand.day, cand.pStart + 1);
          hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, 'B', cand.day, cand.pStart + 1);
        }
        if (task.teacherId !== task.cid) {
          if (isTeacherUnavailable(ctx, task.cid, cand.day, cand.pStart)) hrBonus += 6;
          if (isTeacherUnavailable(ctx, task.cid, cand.day, cand.pStart + 1)) hrBonus += 6;
        }
        return -daySci * 2 + (cand.pStart === 3 ? 0.5 : 0) + hrBonus;
      }, ctx.rng);
    }

    function dfsDoubles(idx, undo) {
      if (idx >= doubleTasks.length) return true;
      if (isTimeOver(ctx)) return false;
      var task = doubleTasks[idx];
      var cands = getDoubleCands(task);
      for (var i = 0; i < cands.length; i++) {
        var ca = cands[i];
        var snap = undo.length;
        placeSlot(plan, task.cid, 'A', ca.day, ca.pStart, 'science', task.teacherId, 1, undo);
        placeSlot(plan, task.cid, 'A', ca.day, ca.pStart + 1, 'science', task.teacherId, 1, undo);
        placeSlot(plan, task.cid, 'B', ca.day, ca.pStart, 'science', task.teacherId, 1, undo);
        placeSlot(plan, task.cid, 'B', ca.day, ca.pStart + 1, 'science', task.teacherId, 1, undo);
        if (checkDailyFeasibility(ctx, [5, 6]) && dfsDoubles(idx + 1, undo)) return true;
        rollbackUndo(plan, undo.splice(snap));
      }
      return false;
    }

    var undoAll = [];
    if (!dfsDoubles(0, undoAll)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: '理科（5・6年）の2時間続きを配置できませんでした。教員の不可枠や学級数を確認してください。' };
    }

    // 1時間枠の配置（利用可能枠数の和集合を超えるときのみ最小重複許容）
    var availCount = 0;
    var sciTeacherIds = Object.keys(sciTeachers);
    for (var d0 = 0; d0 < 5; d0++) {
      var pMax0 = Math.max(plan.counts[5] > 0 ? plan.periods[5][d0] : 0, plan.counts[6] > 0 ? plan.periods[6][d0] : 0);
      for (var p0 = 1; p0 <= pMax0; p0++) {
        if (d0 === 3 && p0 === 6) continue;
        var anyFree = false;
        for (var st0 = 0; st0 < sciTeacherIds.length; st0++) {
          if (!isTeacherUnavailable(ctx, sciTeacherIds[st0], d0, p0)) {
            anyFree = true;
            break;
          }
        }
        if (anyFree) availCount++;
      }
    }
    var maxAllowedOverlap = Math.max(0, totalNeeded56 - availCount);

    singleTasks.sort(function (a, b) {
      var ua = Object.keys(ctx.unavail[a.teacherId] || {}).length;
      var ub = Object.keys(ctx.unavail[b.teacherId] || {}).length;
      if (ub !== ua) return ub - ua;
      var ha = Object.keys(ctx.unavail[a.cid] || {}).length;
      var hb = Object.keys(ctx.unavail[b.cid] || {}).length;
      return hb - ha;
    });

    function getSingleCands(task, allowOverlap) {
      var cands = [];
      for (var d = 0; d < 5; d++) {
        var pMax = plan.periods[task.grade][d];
        for (var p = 1; p <= pMax; p++) {
          var ok = true;
          var overlapAdded = 0;
          var hitsDouble = false;
          for (var wi = 0; wi < task.weeks.length; wi++) {
            var wk = task.weeks[wi];
            if (!canPlaceSingle(ctx, task.cid, 'science', task.teacherId, wk, d, p, { allowScienceOverlap: allowOverlap })) {
              ok = false;
              break;
            }
            var sciHere = countScienceAt(ctx, wk, d, p);
            if (sciHere.length > 0) {
              overlapAdded++;
              if (isPartOfScienceDouble(plan, sciHere[0].cid, wk, d, p)) hitsDouble = true;
            }
          }
          if (ok) {
            // ペアの相方が空いている枠を残さない(単独5校時等を優先)スコア。2時間続き枠との重複は最大限避ける
            var mate = (p % 2 === 1) ? (p + 1) : (p - 1);
            var isSoloSlot = (p === 5 && d === 0) || (p === 5 && d === 3 && plan.periods[task.grade][d] === 6 && isClubSlot(plan, task.cid, d, 6));
            var mateBusy = mate > pMax || countScienceAt(ctx, 'A', d, mate).length > 0;
            cands.push({ day: d, period: p, overlap: overlapAdded > 0 ? 1 : 0, hitsDouble: hitsDouble ? 1 : 0, solo: isSoloSlot ? 1 : 0, mateBusy: mateBusy ? 1 : 0 });
          }
        }
      }
      return sortCandidatesWithNoise(cands, function (ca) {
        var hrBonus = (task.teacherId !== task.cid && isTeacherUnavailable(ctx, task.cid, ca.day, ca.period)) ? 6 : 0;
        if (!isGradeHomeroom(task.teacherId, task.grade)) {
          for (var wi2 = 0; wi2 < task.weeks.length; wi2++) {
            hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, task.weeks[wi2], ca.day, ca.period);
          }
        }
        return -ca.overlap * 100 - ca.hitsDouble * 400 + ca.solo * 5 + ca.mateBusy * 3 + hrBonus;
      }, ctx.rng);
    }

    function dfsSingles(idx, usedOverlap, undo) {
      if (idx >= singleTasks.length) return true;
      if (isTimeOver(ctx)) return false;
      var task = singleTasks[idx];
      var allowOv = usedOverlap < maxAllowedOverlap;
      var cands = getSingleCands(task, allowOv);
      for (var i = 0; i < cands.length; i++) {
        var ca = cands[i];
        if (usedOverlap + ca.overlap > maxAllowedOverlap) continue;
        var snap = undo.length;
        for (var wi = 0; wi < task.weeks.length; wi++) {
          placeSlot(plan, task.cid, task.weeks[wi], ca.day, ca.period, 'science', task.teacherId, 1, undo);
        }
        if (checkDailyFeasibility(ctx, [5, 6]) && dfsSingles(idx + 1, usedOverlap + ca.overlap, undo)) return true;
        rollbackUndo(plan, undo.splice(snap));
      }
      return false;
    }

    if (!dfsSingles(0, 0, undoAll)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: '理科（5・6年）の1時間枠を収容できませんでした（許容重複上限=' + maxAllowedOverlap + '）。' };
    }

    return { ok: true };
  }

  // =========================================================================
  // 4. Stage 2: 音楽 (3〜6年＋特支)
  // =========================================================================
  function solveStage2(ctx) {
    var plan = ctx.plan;
    var undoAll = [];

    // 4-1. 特別支援学級の音楽 2コマ配置
    if (plan.hasSpecialNeeds) {
      var tokSpec = null;
      for (var s = 0; s < plan.specialists.length; s++) {
        if ((plan.specialists[s].roleLabel || '').indexOf('特支') >= 0) {
          tokSpec = plan.specialists[s];
          break;
        }
      }
      if (!tokSpec) {
        for (var s2 = 0; s2 < plan.specialists.length; s2++) {
          if (plan.specialists[s2].musicRoom) {
            tokSpec = plan.specialists[s2];
            break;
          }
        }
      }
      if (tokSpec) {
        var tokCount = 0;
        var tokDays = {};
        for (var ei = 0; ei < plan.extraSlots.length; ei++) {
          var ex = plan.extraSlots[ei];
          if (ex.teacherId === tokSpec.id && ex.week === 'A' && ex.label === '特支') {
            tokCount++;
            tokDays[ex.day] = true;
          }
        }
        var tokRoom = tokSpec.musicRoom || 'music1';
        var tokPrefs = [
          { day: 2, period: 5 }, { day: 3, period: 4 }, { day: 1, period: 5 },
          { day: 4, period: 4 }, { day: 0, period: 4 }, { day: 3, period: 2 },
          { day: 2, period: 4 }, { day: 4, period: 5 }, { day: 1, period: 4 }
        ];
        for(let day=0;day<5;day++) for(let period=1;period<=5;period++) tokPrefs.push({day,period});
        for (var tp = 0; tp < tokPrefs.length && tokCount < 2; tp++) {
          var cand = tokPrefs[tp];
          if (tokDays[cand.day]) continue;
          if (isTeacherFree(ctx, tokSpec.id, 'A', cand.day, cand.period) &&
              isTeacherFree(ctx, tokSpec.id, 'B', cand.day, cand.period) &&
              canUseRoom(ctx, 3, 'special', 'music', tokSpec.id, 'A', cand.day, cand.period) &&
              canUseRoom(ctx, 3, 'special', 'music', tokSpec.id, 'B', cand.day, cand.period)) {
            plan.extraSlots.push({ teacherId: tokSpec.id, week: 'A', day: cand.day, period: cand.period, label: '特支', room: tokRoom, locked: false, stage: 2 });
            undoAll.push({ type: 'extra_push' });
            plan.extraSlots.push({ teacherId: tokSpec.id, week: 'B', day: cand.day, period: cand.period, label: '特支', room: tokRoom, locked: false, stage: 2 });
            undoAll.push({ type: 'extra_push' });
            tokDays[cand.day] = true;
            tokCount++;
          }
        }
      }
    }

    if(plan.hasSpecialNeeds && (!tokSpec || tokCount<2)){
      rollbackUndo(plan,undoAll);
      return {ok:false,reason:'特別支援学級の合同音楽を週2コマ確保できません。専科の役割、音楽室、勤務時間を確認してください。'};
    }
    // 4-2. 5・6年の「片週音楽（家庭科2hペア予約）」タスクを作成
    var half56Tasks = [];
    var common56Tasks = [];
    var half34Tasks = [];
    var common34Tasks = [];

    for (var g = 5; g <= 6; g++) {
      for (var c = 1; c <= plan.counts[g]; c++) {
        var cid = g + '-' + c;
        var req = Number((plan.hours[cid] && plan.hours[cid].music) || 0);
        if (req <= 0) continue;
        var tid = plan.assignments[cid].music || cid;
        var homeTid = plan.assignments[cid].home || cid;
        var hasHome = Number((plan.hours[cid] && plan.hours[cid].home) || 0) >= 1.5;
        var placed = countPlacedSubject(plan, cid, 'music');

        var remAvg = Math.max(0, req - placed.avg);
        // 既に片週が置かれているか？
        var diffAB = placed.A - placed.B;
        if (Math.abs(diffAB) === 1 && remAvg >= 0) {
          // 既に片週が存在するので残りは共通のみ
          var comDone = Math.round(remAvg);
          for (var ck = 0; ck < comDone; ck++) {
            common56Tasks.push({ cid: cid, grade: g, teacherId: tid });
          }
        } else {
          var comCnt = Math.floor(remAvg + 1e-6);
          var hasHalf = (remAvg - comCnt) >= 0.4;
          for (var ck2 = 0; ck2 < comCnt; ck2++) {
            common56Tasks.push({ cid: cid, grade: g, teacherId: tid });
          }
          if (hasHalf) {
            half56Tasks.push({ cid: cid, grade: g, teacherId: tid, homeTeacherId: homeTid, hasHome: hasHome });
          }
        }
      }
    }

    for (var g34 = 3; g34 <= 4; g34++) {
      for (var c34 = 1; c34 <= plan.counts[g34]; c34++) {
        var cid34 = g34 + '-' + c34;
        var req34 = Number((plan.hours[cid34] && plan.hours[cid34].music) || 0);
        if (req34 <= 0) continue;
        var tid34 = plan.assignments[cid34].music || cid34;
        var pl34 = countPlacedSubject(plan, cid34, 'music');
        var rem34 = Math.max(0, req34 - pl34.avg);
        if (Math.abs(pl34.A - pl34.B) === 1) {
          var com34 = Math.round(rem34);
          for (var k34 = 0; k34 < com34; k34++) common34Tasks.push({ cid: cid34, grade: g34, teacherId: tid34 });
        } else {
          var cInt = Math.floor(rem34 + 1e-6);
          var hHalf = (rem34 - cInt) >= 0.4;
          for (var k34b = 0; k34b < cInt; k34b++) common34Tasks.push({ cid: cid34, grade: g34, teacherId: tid34 });
          if (hHalf) half34Tasks.push({ cid: cid34, grade: g34, teacherId: tid34 });
        }
      }
    }

    // 5・6年片週音楽：家庭科ペアブロック (day, pStart) が全5・6年で互いに重複しないように予約
    var reservedHomePairs = {}; // 'day-pStart' -> cid
    // すでにロック等で5・6年家庭科が置かれているペアがあれば予約済みにする
    for (var hg = 5; hg <= 6; hg++) {
      for (var hc = 1; hc <= plan.counts[hg]; hc++) {
        var hcid = hg + '-' + hc;
        for (var d = 0; d < 5; d++) {
          for (var p = 1; p <= 5; p += 2) {
            if (p + 1 > plan.periods[hg][d]) continue;
            var s1A = plan.timetable[hcid].A[d][p];
            var s1B = plan.timetable[hcid].B[d][p];
            var s2A = plan.timetable[hcid].A[d][p + 1];
            var s2B = plan.timetable[hcid].B[d][p + 1];
            if ((s1A && s1A.subject === 'home') || (s1B && s1B.subject === 'home') ||
                (s2A && s2A.subject === 'home') || (s2B && s2B.subject === 'home')) {
              reservedHomePairs[d + '-' + p] = hcid;
            }
          }
        }
      }
    }

    // 5・6年片週音楽の配置先として、A週/B週均等に振り分けつつ、相方の家庭科コマも確保できる場所を探す
    // 家庭科専科の負荷バランスで並べる（同じ教員のクラス同士で先読み）
    half56Tasks.sort(function (a, b) {
      if (a.teacherId !== b.teacherId) return a.teacherId < b.teacherId ? -1 : 1;
      return a.cid < b.cid ? -1 : 1;
    });

    function getHalf56Cands(task, weekCountsBySpec) {
      var cands = [];
      for (var d = 0; d < 5; d++) {
        var pMax = plan.periods[task.grade][d];
        for (var ps = 1; ps <= 5; ps += 2) {
          if (ps + 1 > pMax) continue;
          if (isClubSlot(plan, task.cid, d, ps) || isClubSlot(plan, task.cid, d, ps + 1)) continue;
          if (task.hasHome && plan.rules.homeNoOverlap56 && reservedHomePairs[d + '-' + ps]) continue;

          // 相方側(pOther)と片週音楽側(pMusic)の両パターンを試す
          var pairOpts = [
            { pMusic: ps + 1, pHomeCommon: ps },
            { pMusic: ps, pHomeCommon: ps + 1 }
          ];
          for (var po = 0; po < pairOpts.length; po++) {
            var pM = pairOpts[po].pMusic;
            var pH = pairOpts[po].pHomeCommon;
            // 相方の共通家庭科枠がA/Bともに空いていること、かつ家庭科教員が空いていること
            if (task.hasHome) {
              if (!isClassSlotFree(ctx, task.cid, 'A', d, pH) || !isClassSlotFree(ctx, task.cid, 'B', d, pH)) continue;
              if (!isTeacherFree(ctx, task.homeTeacherId, 'A', d, pH, task.cid) ||
                  !isTeacherFree(ctx, task.homeTeacherId, 'B', d, pH, task.cid)) continue;
            }
            var wks = ['A', 'B'];
            for (var wi = 0; wi < 2; wi++) {
              var wk = wks[wi];
              var otherWk = wk === 'A' ? 'B' : 'A';
              if (!canPlaceSingle(ctx, task.cid, 'music', task.teacherId, wk, d, pM)) continue;
              if (task.hasHome) {
                if (!isClassSlotFree(ctx, task.cid, otherWk, d, pM)) continue;
                if (!isTeacherFree(ctx, task.homeTeacherId, otherWk, d, pM, task.cid)) continue;
              }
              var spW = weekCountsBySpec[task.teacherId] || { A: 0, B: 0 };
              var balPenalty = Math.abs((spW[wk] + 1) - spW[otherWk]);
              cands.push({
                day: d, pStart: ps, pMusic: pM, pHomeCommon: pH, week: wk,
                balPenalty: balPenalty,
                is56: ps === 5 ? 1 : 0
              });
            }
          }
        }
      }
      return sortCandidatesWithNoise(cands, function (ca) {
        var hrBonus = 0;
        if (!isGradeHomeroom(task.teacherId, task.grade)) {
          hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, ca.week, ca.day, ca.pMusic);
        }
        if (task.teacherId !== task.cid && isTeacherUnavailable(ctx, task.cid, ca.day, ca.pMusic)) hrBonus += 6;
        if (task.hasHome && !isGradeHomeroom(task.homeTeacherId, task.grade) && isTeacherUnavailable(ctx, task.cid, ca.day, ca.pHomeCommon)) hrBonus += 18;
        return -ca.balPenalty * 5 + (ca.pStart === 3 ? 0.5 : 0) + hrBonus;
      }, ctx.rng);
    }

    var weekCounts56 = {};
    function dfsHalf56(idx, undo) {
      if (idx >= half56Tasks.length) return true;
      if (isTimeOver(ctx)) return false;
      var task = half56Tasks[idx];
      var cands = getHalf56Cands(task, weekCounts56);
      for (var i = 0; i < cands.length; i++) {
        var ca = cands[i];
        var snap = undo.length;
        placeSlot(plan, task.cid, ca.week, ca.day, ca.pMusic, 'music', task.teacherId, 2, undo);
        if (task.hasHome) reservedHomePairs[ca.day + '-' + ca.pStart] = task.cid;
        if (!weekCounts56[task.teacherId]) weekCounts56[task.teacherId] = { A: 0, B: 0 };
        weekCounts56[task.teacherId][ca.week]++;

        if (checkDailyFeasibility(ctx, [5, 6]) && dfsHalf56(idx + 1, undo)) return true;

        weekCounts56[task.teacherId][ca.week]--;
        if (task.hasHome) delete reservedHomePairs[ca.day + '-' + ca.pStart];
        rollbackUndo(plan, undo.splice(snap));
      }
      return false;
    }

    if (!dfsHalf56(0, undoAll)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: '5・6年の音楽（片週＋家庭科ペア枠）の配置に失敗しました。' };
    }

    // 4-3. 5・6年共通音楽 + 3・4年片週音楽 + 3・4年共通音楽
    // 5・6年の共通音楽は、予約済みの家庭科ペアをなるべく壊さない位置を優先！
    var remMusicTasks = [];
    for (var i2 = 0; i2 < common56Tasks.length; i2++) {
      remMusicTasks.push({ cid: common56Tasks[i2].cid, grade: common56Tasks[i2].grade, teacherId: common56Tasks[i2].teacherId, isHalf: false });
    }
    for (var i3 = 0; i3 < half34Tasks.length; i3++) {
      remMusicTasks.push({ cid: half34Tasks[i3].cid, grade: half34Tasks[i3].grade, teacherId: half34Tasks[i3].teacherId, isHalf: true });
    }
    for (var i4 = 0; i4 < common34Tasks.length; i4++) {
      remMusicTasks.push({ cid: common34Tasks[i4].cid, grade: common34Tasks[i4].grade, teacherId: common34Tasks[i4].teacherId, isHalf: false });
    }

    // 片週を先に置き、各音楽専科でA/Bを均等に保つ
    remMusicTasks.sort(function (a, b) {
      if (a.isHalf !== b.isHalf) return a.isHalf ? -1 : 1;
      return b.grade - a.grade;
    });

    var halfBalance34 = {};
    function getRemMusicCands(task) {
      var cands = [];
      var wksList = task.isHalf ? ['A', 'B'] : ['AB'];
      for (var d = 0; d < 5; d++) {
        var pMax = plan.periods[task.grade][d];
        for (var p = 1; p <= pMax; p++) {
          if (isClubSlot(plan, task.cid, d, p)) continue;
          // 5・6年では、そのクラス自身が予約した家庭科ペアブロック内には共通音楽を入れない
          var pairKey = d + '-' + ((p % 2 === 1) ? p : (p - 1));
          if (task.grade >= 5 && reservedHomePairs[pairKey] === task.cid) continue;

          for (var wi = 0; wi < wksList.length; wi++) {
            var wkOpt = wksList[wi];
            if (wkOpt === 'AB') {
              if (!canPlaceSingle(ctx, task.cid, 'music', task.teacherId, 'A', d, p) ||
                  !canPlaceSingle(ctx, task.cid, 'music', task.teacherId, 'B', d, p)) continue;
            } else {
              if (!canPlaceSingle(ctx, task.cid, 'music', task.teacherId, wkOpt, d, p)) continue;
            }
            var touchesReserved = (task.grade >= 5 && reservedHomePairs[pairKey]) ? 1 : 0;
            var bal = 0;
            if (wkOpt !== 'AB') {
              var hb = halfBalance34[task.teacherId] || { A: 0, B: 0 };
              var oW = wkOpt === 'A' ? 'B' : 'A';
              bal = Math.abs((hb[wkOpt] + 1) - hb[oW]);
            }
            cands.push({ day: d, period: p, weekOpt: wkOpt, touchesReserved: touchesReserved, bal: bal });
          }
        }
      }
      return sortCandidatesWithNoise(cands, function (ca) {
        var dlA = 0, dlB = 0;
        var pm = plan.periods[task.grade][ca.day];
        for (var pp = 1; pp <= pm; pp++) {
          if (plan.timetable[task.cid].A[ca.day][pp]) dlA++;
          if (plan.timetable[task.cid].B[ca.day][pp]) dlB++;
        }
        var dlPen = Math.max(dlA, dlB) * (pm === 5 ? 4 : 2.5);
        var hrBonus = (task.teacherId !== task.cid && isTeacherUnavailable(ctx, task.cid, ca.day, ca.period)) ? 6 : 0;
        if (!isGradeHomeroom(task.teacherId, task.grade)) {
          if (ca.weekOpt === 'AB') {
            hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, 'A', ca.day, ca.period);
            hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, 'B', ca.day, ca.period);
          } else {
            hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, ca.weekOpt, ca.day, ca.period);
          }
        }
        return -ca.bal * 4 - ca.touchesReserved * 1.5 - dlPen + hrBonus;
      }, ctx.rng);
    }

    function dfsRemMusic(idx, undo) {
      if (idx >= remMusicTasks.length) return true;
      if (isTimeOver(ctx)) return false;
      var task = remMusicTasks[idx];
      var bestCands = getRemMusicCands(task);
      for (var j = 0; j < bestCands.length; j++) {
        var ca = bestCands[j];
        var snap = undo.length;
        if (ca.weekOpt === 'AB') {
          placeSlot(plan, task.cid, 'A', ca.day, ca.period, 'music', task.teacherId, 2, undo);
          placeSlot(plan, task.cid, 'B', ca.day, ca.period, 'music', task.teacherId, 2, undo);
        } else {
          placeSlot(plan, task.cid, ca.weekOpt, ca.day, ca.period, 'music', task.teacherId, 2, undo);
          if (!halfBalance34[task.teacherId]) halfBalance34[task.teacherId] = { A: 0, B: 0 };
          halfBalance34[task.teacherId][ca.weekOpt]++;
        }
        if (checkDailyFeasibility(ctx, null, false, task.cid) && dfsRemMusic(idx + 1, undo)) return true;
        if (ca.weekOpt !== 'AB') halfBalance34[task.teacherId][ca.weekOpt]--;
        rollbackUndo(plan, undo.splice(snap));
      }
      return false;
    }

    if (!dfsRemMusic(0, undoAll)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: '音楽（3・4年および5・6年共通枠）の配置に失敗しました。' };
    }

    return { ok: true };
  }

  // =========================================================================
  // 5. Stage 3: 家庭科 (5・6年)
  // =========================================================================
  function solveStage3(ctx) {
    var plan = ctx.plan;
    var undoAll = [];
    var tasks = [];

    for (var g = 5; g <= 6; g++) {
      for (var c = 1; c <= plan.counts[g]; c++) {
        var cid = g + '-' + c;
        var req = Number((plan.hours[cid] && plan.hours[cid].home) || 0);
        if (req <= 0) continue;
        var tid = plan.assignments[cid].home || cid;
        var placed = countPlacedSubject(plan, cid, 'home');
        var remAvg = req - placed.avg;
        if (remAvg <= 0.01) continue;
        tasks.push({ cid: cid, grade: g, teacherId: tid, req: req, placed: placed });
      }
    }

    tasks.sort(function (a, b) {
      var ha = Object.keys(ctx.unavail[a.cid] || {}).length;
      var hb = Object.keys(ctx.unavail[b.cid] || {}).length;
      if (hb !== ha) return hb - ha;
      return b.grade - a.grade;
    });

    function getHomeCands(task) {
      var cands = [];
      // 1. まず音楽の片週枠がある2時間ペアを最優先で検索
      for (var d = 0; d < 5; d++) {
        var pMax = plan.periods[task.grade][d];
        for (var ps = 1; ps <= 5; ps += 2) {
          if (ps + 1 > pMax) continue;
          if (isClubSlot(plan, task.cid, d, ps) || isClubSlot(plan, task.cid, d, ps + 1)) continue;

          // このペアの中に音楽の片週があるかチェック
          for (var idxM = 0; idxM < 2; idxM++) {
            var pM = ps + idxM;
            var pO = ps + (1 - idxM);
            var mA = plan.timetable[task.cid].A[d][pM];
            var mB = plan.timetable[task.cid].B[d][pM];
            var mWeek = null;
            if (mA && mA.subject === 'music' && !mB) mWeek = 'A';
            else if (mB && mB.subject === 'music' && !mA) mWeek = 'B';

            if (mWeek && task.req >= 1.4 && task.placed.avg === 0) {
              var hWeek = mWeek === 'A' ? 'B' : 'A';
              if (canPlaceSingle(ctx, task.cid, 'home', task.teacherId, 'A', d, pO, { allowSameDayPair: true }) &&
                  canPlaceSingle(ctx, task.cid, 'home', task.teacherId, 'B', d, pO, { allowSameDayPair: true }) &&
                  canPlaceSingle(ctx, task.cid, 'home', task.teacherId, hWeek, d, pM, { allowSameDayPair: true })) {
                cands.push({
                  priority: 100,
                  slots: [
                    { week: 'A', day: d, period: pO },
                    { week: 'B', day: d, period: pO },
                    { week: hWeek, day: d, period: pM }
                  ]
                });
              }
            }
          }

          // 2. フォールバック：任意の空いている2時間ペアに 2h+1h を配置
          if (task.req >= 1.4 && task.placed.avg === 0) {
            var wks = ['A', 'B'];
            for (var wi = 0; wi < 2; wi++) {
              var wk2 = wks[wi];
              var wk1 = wk2 === 'A' ? 'B' : 'A';
              for (var idxS = 0; idxS < 2; idxS++) {
                var pCommon = ps + idxS;
                var pHalf = ps + (1 - idxS);
                if (canPlaceSingle(ctx, task.cid, 'home', task.teacherId, wk2, d, pCommon, { allowSameDayPair: true }) &&
                    canPlaceSingle(ctx, task.cid, 'home', task.teacherId, wk1, d, pCommon, { allowSameDayPair: true }) &&
                    canPlaceSingle(ctx, task.cid, 'home', task.teacherId, wk2, d, pHalf, { allowSameDayPair: true })) {
                  cands.push({
                    priority: 10,
                    slots: [
                      { week: wk2, day: d, period: pCommon },
                      { week: wk1, day: d, period: pCommon },
                      { week: wk2, day: d, period: pHalf }
                    ]
                  });
                }
              }
            }
          }
        }
      }

      // 3. 既に一部ロック等で単発残り(1h or 0.5h)が必要な場合
      if (cands.length === 0) {
        var needA = Math.max(0, Math.round(task.req * 2) / 2 - task.placed.A);
        var needB = Math.max(0, Math.round(task.req * 2) / 2 - task.placed.B);
        for (var d2 = 0; d2 < 5; d2++) {
          for (var p2 = 1; p2 <= plan.periods[task.grade][d2]; p2++) {
            if (isClubSlot(plan, task.cid, d2, p2)) continue;
            if (needA >= 1 && needB >= 1 &&
                canPlaceSingle(ctx, task.cid, 'home', task.teacherId, 'A', d2, p2, { allowSameDayPair: true }) &&
                canPlaceSingle(ctx, task.cid, 'home', task.teacherId, 'B', d2, p2, { allowSameDayPair: true })) {
              cands.push({ priority: 5, slots: [{ week: 'A', day: d2, period: p2 }, { week: 'B', day: d2, period: p2 }] });
            } else if (needA >= 1 && canPlaceSingle(ctx, task.cid, 'home', task.teacherId, 'A', d2, p2, { allowSameDayPair: true })) {
              cands.push({ priority: 3, slots: [{ week: 'A', day: d2, period: p2 }] });
            } else if (needB >= 1 && canPlaceSingle(ctx, task.cid, 'home', task.teacherId, 'B', d2, p2, { allowSameDayPair: true })) {
              cands.push({ priority: 3, slots: [{ week: 'B', day: d2, period: p2 }] });
            }
          }
        }
      }

      return sortCandidatesWithNoise(cands, function (ca) {
        var hrBonus = 0;
        if (ca.slots) {
          for (var si = 0; si < ca.slots.length; si++) {
            hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, ca.slots[si].week, ca.slots[si].day, ca.slots[si].period, 30);
            if (!isGradeHomeroom(task.teacherId, task.grade) && isTeacherUnavailable(ctx, task.cid, ca.slots[si].day, ca.slots[si].period)) {
              hrBonus += 6;
            }
          }
        }
        return ca.priority + hrBonus;
      }, ctx.rng);
    }

    function dfsHome(idx, undo) {
      if (idx >= tasks.length) return true;
      if (isTimeOver(ctx)) return false;
      var task = tasks[idx];
      var cands = getHomeCands(task);
      for (var i = 0; i < cands.length; i++) {
        var ca = cands[i];
        var snap = undo.length;
        for (var si = 0; si < ca.slots.length; si++) {
          var sl = ca.slots[si];
          placeSlot(plan, task.cid, sl.week, sl.day, sl.period, 'home', task.teacherId, 3, undo);
        }
        if (checkDailyFeasibility(ctx, [5, 6]) && dfsHome(idx + 1, undo)) return true;
        rollbackUndo(plan, undo.splice(snap));
      }
      return false;
    }

    if (!dfsHome(0, undoAll)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: '家庭科（5・6年）の調理実習（2時間続き・家庭科室非重複）を配置できませんでした。' };
    }
    return { ok: true };
  }

  // =========================================================================
  // 6. Stage 4: 図工・GS・3/4年書写
  // =========================================================================
  function solveStage4(ctx) {
    var plan = ctx.plan;
    var undoAll = [];
    var isExclusive = plan.rules.artRoomMode === 'exclusive';

    // 4-A. 図工タスク収集（3〜6年＋ exclusive時は1〜2年も図工室予約の配慮、あるいは図工専科がつく全学級）
    var artTasks = [];
    for (var g = 1; g <= 6; g++) {
      for (var c = 1; c <= plan.counts[g]; c++) {
        var cid = g + '-' + c;
        var req = Number((plan.hours[cid] && plan.hours[cid].art) || 0);
        if (req <= 0) continue;
        var tid = plan.assignments[cid].art || cid;
        var isSpec = !!ctx.specById[tid];
        // Stage 4 の図工対象は 3〜6年（および 1〜2年でも専科がついている学級）
        if (g >= 3 || isSpec) {
          var placed = countPlacedSubject(plan, cid, 'art');
          var remAvg = req - placed.avg;
          if (remAvg > 0.01) {
            artTasks.push({ cid: cid, grade: g, teacherId: tid, req: req, placed: placed, isSpec: isSpec });
          }
        }
      }
    }

    // 制約の厳しい図工（時短専科 > 通常専科 > 担任、高学年優先して [5,6] 枠を使えるなら使い、1-2年を残す）
    artTasks.sort(function (a, b) {
      var ua = Object.keys(ctx.unavail[a.teacherId] || {}).length;
      var ub = Object.keys(ctx.unavail[b.teacherId] || {}).length;
      if (ub !== ua) return ub - ua;
      if (a.isSpec !== b.isSpec) return a.isSpec ? -1 : 1;
      if (b.grade !== a.grade) return b.grade - a.grade;
      var ha = Object.keys(ctx.unavail[a.cid] || {}).length;
      var hb = Object.keys(ctx.unavail[b.cid] || {}).length;
      return hb - ha;
    });

    // 同じ専科に属する図工クラス数、および書写兼務があるか把握
    var artBySpec = {};
    var writingBySpec = {};
    for (var gW = 3; gW <= 4; gW++) {
      for (var cW = 1; cW <= plan.counts[gW]; cW++) {
        var cidW = gW + '-' + cW;
        if ((plan.hours[cidW] && plan.hours[cidW].writing || 0) > 0) {
          var wTid = plan.assignments[cidW].writing || cidW;
          if (!writingBySpec[wTid]) writingBySpec[wTid] = [];
          writingBySpec[wTid].push({ cid: cidW, grade: gW, teacherId: wTid });
        }
      }
    }
    for (var ai = 0; ai < artTasks.length; ai++) {
      var at = artTasks[ai];
      if (!artBySpec[at.teacherId]) artBySpec[at.teacherId] = [];
      artBySpec[at.teacherId].push(at);
    }

    // 4年の音楽の片週偏り（A多めかB多めか）を確認して逆向きを優先する
    function getMusicBias(cid) {
      var mPlaced = countPlacedSubject(plan, cid, 'music');
      if (mPlaced.A > mPlaced.B) return 'A';
      if (mPlaced.B > mPlaced.A) return 'B';
      return null;
    }

    var artEmptyWeeksBySpec = {}; // teacherId -> { A: count, B: count } (体育側空き＝逆週が図工)
    var artEmptySlots = {}; // cid -> { week, day, period } (5・6年の体育受皿)

    function getArtCands(task) {
      var cands = [];
      var sp = ctx.specById[task.teacherId];
      var isShort = !!(sp && sp.shortTime);
      var hasWritingCross = !!(writingBySpec[task.teacherId] && writingBySpec[task.teacherId].length > 5 && isShort);
      var mBias = getMusicBias(task.cid);
      var peTid = task.grade >= 5 ? (plan.assignments[task.cid].pe || task.cid) : null;

      for (var d = 0; d < 5; d++) {
        var pMax = plan.periods[task.grade][d];
        for (var ps = 1; ps <= 5; ps += 2) {
          if (ps + 1 > pMax) continue;
          if (isClubSlot(plan, task.cid, d, ps) || isClubSlot(plan, task.cid, d, ps + 1)) continue;

          if (task.req >= 1.9 && task.placed.avg === 0) {
            // 2時間続き A/B 共通（1・2年等）
            if (canPlaceSingle(ctx, task.cid, 'art', task.teacherId, 'A', d, ps, { isDouble: true }) &&
                canPlaceSingle(ctx, task.cid, 'art', task.teacherId, 'A', d, ps + 1, { isDouble: true }) &&
                canPlaceSingle(ctx, task.cid, 'art', task.teacherId, 'B', d, ps, { isDouble: true }) &&
                canPlaceSingle(ctx, task.cid, 'art', task.teacherId, 'B', d, ps + 1, { isDouble: true })) {
              cands.push({
                score: (ps === 3 ? 2 : 0),
                slots: [
                  { week: 'A', day: d, period: ps }, { week: 'A', day: d, period: ps + 1 },
                  { week: 'B', day: d, period: ps }, { week: 'B', day: d, period: ps + 1 }
                ],
                emptySlot: null
              });
            }
          } else if (task.req >= 1.4 && task.placed.avg === 0) {
            // 1.5h: 共通1h + 片週1h (2hペアブロック)
            var wks = ['A', 'B'];
            for (var wi = 0; wi < 2; wi++) {
              var artWk = wks[wi];
              var emptyWk = artWk === 'A' ? 'B' : 'A';
              for (var idxS = 0; idxS < 2; idxS++) {
                var pCommon = ps + idxS;
                var pHalf = ps + (1 - idxS);
                if (canPlaceSingle(ctx, task.cid, 'art', task.teacherId, 'A', d, pCommon, { allowSameDayPair: true }) &&
                    canPlaceSingle(ctx, task.cid, 'art', task.teacherId, 'B', d, pCommon, { allowSameDayPair: true }) &&
                    canPlaceSingle(ctx, task.cid, 'art', task.teacherId, artWk, d, pHalf, { allowSameDayPair: true })) {
                  var sc = 0;
                  // exclusive モード時は、3〜6年生が [5,6] 校時（1・2年が使えない枠）を優先利用して [1,2]/[3,4] を温存！
                  if (isExclusive && task.grade >= 3 && ps === 5) sc += 30;
                  // 3・4年では音楽と反対週を優先し、A/Bの合計を合わせる
                  if (task.grade <= 4 && mBias) {
                    if (artWk !== mBias) sc += 20;
                    else sc -= 10;
                  }
                  // 時短専科で書写兼務（6組など）がある場合、空き週(emptyWk)がA/B両方に出るようバランスをとる
                  var eb = artEmptyWeeksBySpec[task.teacherId] || { A: 0, B: 0 };
                  var otherE = emptyWk === 'A' ? 'B' : 'A';
                  if (eb[emptyWk] < eb[otherE]) sc += 15;
                  else if (eb[emptyWk] > eb[otherE]) sc -= (hasWritingCross ? 25 : 5);
                  // 5・6年で片週空きを将来体育に使うとき、同じ体育担当の同じ曜日に偏らないか・3校時/4校時
                  if (task.grade >= 5 && peTid) {
                    // 同じ曜日の別クラスで同体育担当が既に図工片週空きを持っていないか軽く優遇
                    sc += (pHalf === 3 ? 1 : 0);
                  }
                  cands.push({
                    score: sc,
                    emptyWk: emptyWk,
                    emptyDay: d,
                    emptyPeriod: pHalf,
                    slots: [
                      { week: 'A', day: d, period: pCommon },
                      { week: 'B', day: d, period: pCommon },
                      { week: artWk, day: d, period: pHalf }
                    ]
                  });
                }
              }
            }
          }
        }
      }
      return sortCandidatesWithNoise(cands, function (ca) {
        var hrBonus = 0;
        if (!isGradeHomeroom(task.teacherId, task.grade) && ca.slots) {
          for (var si = 0; si < ca.slots.length; si++) {
            hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, ca.slots[si].week, ca.slots[si].day, ca.slots[si].period);
          }
        }
        if (task.teacherId !== task.cid && ca.slots) {
          for (var si2 = 0; si2 < ca.slots.length; si2++) {
            if (isTeacherUnavailable(ctx, task.cid, ca.slots[si2].day, ca.slots[si2].period)) hrBonus += 6;
          }
        }
        return ca.score + hrBonus;
      }, ctx.rng);
    }

    function dfsArt(idx, undo) {
      if (idx >= artTasks.length) return true;
      if (isTimeOver(ctx)) return false;
      var task = artTasks[idx];
      var cands = getArtCands(task);
      for (var i = 0; i < cands.length; i++) {
        var ca = cands[i];
        var snap = undo.length;
        for (var si = 0; si < ca.slots.length; si++) {
          var sl = ca.slots[si];
          placeSlot(plan, task.cid, sl.week, sl.day, sl.period, 'art', task.teacherId, 4, undo);
        }
        if (ca.emptyWk) {
          if (!artEmptyWeeksBySpec[task.teacherId]) artEmptyWeeksBySpec[task.teacherId] = { A: 0, B: 0 };
          artEmptyWeeksBySpec[task.teacherId][ca.emptyWk]++;
          if (task.grade >= 5) {
            artEmptySlots[task.cid] = { week: ca.emptyWk, day: ca.emptyDay, period: ca.emptyPeriod };
          }
        }
        if (checkDailyFeasibility(ctx, null, true, task.cid) && dfsArt(idx + 1, undo)) return true;
        if (ca.emptyWk) {
          artEmptyWeeksBySpec[task.teacherId][ca.emptyWk]--;
          delete artEmptySlots[task.cid];
        }
        rollbackUndo(plan, undo.splice(snap));
      }
      return false;
    }

    if (!dfsArt(0, undoAll)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: '図工（2時間続き・時短勤務・図工室条件）の配置に失敗しました。' };
    }

    // 4-B. 3・4年書写（時短専科の2校時5枠＋6組目A/B互い違い対応）
    var writingTasks34 = [];
    for (var gw = 3; gw <= 4; gw++) {
      for (var cw = 1; cw <= plan.counts[gw]; cw++) {
        var cidw = gw + '-' + cw;
        var reqw = Number((plan.hours[cidw] && plan.hours[cidw].writing) || 0);
        if (reqw <= 0) continue;
        var tidw = plan.assignments[cidw].writing || cidw;
        var plw = countPlacedSubject(plan, cidw, 'writing');
        if (plw.avg >= reqw - 0.01) continue;
        writingTasks34.push({ cid: cidw, grade: gw, teacherId: tidw, placed: plw, req: reqw });
      }
    }

    // 制約の厳しい専科（時短かつ多クラス担当）から先に配置
    writingTasks34.sort(function (a, b) {
      var la = (writingBySpec[a.teacherId] || []).length;
      var lb = (writingBySpec[b.teacherId] || []).length;
      if (lb !== la) return lb - la;
      var ua = Object.keys(ctx.unavail[a.teacherId] || {}).length;
      var ub = Object.keys(ctx.unavail[b.teacherId] || {}).length;
      return ub - ua;
    });

    function getWritingCands(task) {
      var cands = [];
      // 1. A/B共通1h枠（2校時などの空き）
      for (var d = 0; d < 5; d++) {
        for (var p = 1; p <= plan.periods[task.grade][d]; p++) {
          if (isClubSlot(plan, task.cid, d, p)) continue;
          if (canPlaceSingle(ctx, task.cid, 'writing', task.teacherId, 'A', d, p) &&
              canPlaceSingle(ctx, task.cid, 'writing', task.teacherId, 'B', d, p)) {
            var sp = ctx.specById[task.teacherId];
            var isTwo = (sp && sp.shortTime && p === 2) ? 20 : 0;
            cands.push({
              score: 100 + isTwo,
              slots: [{ week: 'A', day: d, period: p }, { week: 'B', day: d, period: p }]
            });
          }
        }
      }
      // 2. 専科が2校時満杯のときの A週空き + B週空き 互い違い組み合わせ（例：6年図工の3・4校時空き同士）
      if (cands.length === 0 || (ctx.specById[task.teacherId] && ctx.specById[task.teacherId].shortTime)) {
        var freeA = [];
        var freeB = [];
        for (var d2 = 0; d2 < 5; d2++) {
          for (var p2 = 1; p2 <= plan.periods[task.grade][d2]; p2++) {
            if (isClubSlot(plan, task.cid, d2, p2)) continue;
            var okA = canPlaceSingle(ctx, task.cid, 'writing', task.teacherId, 'A', d2, p2);
            var okB = canPlaceSingle(ctx, task.cid, 'writing', task.teacherId, 'B', d2, p2);
            if (okA && !okB) freeA.push({ day: d2, period: p2 });
            if (okB && !okA) freeB.push({ day: d2, period: p2 });
          }
        }
        // さらにクラス側も確認して、異なる曜日 (A用とB用) のペアを作成
        for (var ia = 0; ia < freeA.length; ia++) {
          for (var ib = 0; ib < freeB.length; ib++) {
            var fa = freeA[ia];
            var fb = freeB[ib];
            if (fa.day === fb.day) continue;
            // 相方の空き（道徳交換用：faのB週とfbのA週がクラス側で空いていると最高！）
            var classCanSwapA = isClassSlotFree(ctx, task.cid, 'B', fa.day, fa.period);
            var classCanSwapB = isClassSlotFree(ctx, task.cid, 'A', fb.day, fb.period);
            var swapBonus = (classCanSwapA && classCanSwapB) ? 40 : 0;
            cands.push({
              score: 20 + swapBonus,
              slots: [{ week: 'A', day: fa.day, period: fa.period }, { week: 'B', day: fb.day, period: fb.period }]
            });
          }
        }
      }
      return sortCandidatesWithNoise(cands, function (ca) {
        var hrBonus = 0;
        if (!isGradeHomeroom(task.teacherId, task.grade) && ca.slots) {
          for (var si = 0; si < ca.slots.length; si++) {
            hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, ca.slots[si].week, ca.slots[si].day, ca.slots[si].period);
          }
        }
        if (task.teacherId !== task.cid && ca.slots) {
          for (var si2 = 0; si2 < ca.slots.length; si2++) {
            if (isTeacherUnavailable(ctx, task.cid, ca.slots[si2].day, ca.slots[si2].period)) hrBonus += 6;
          }
        }
        return ca.score + hrBonus;
      }, ctx.rng);
    }

    function dfsWriting(idx, undo) {
      if (idx >= writingTasks34.length) return true;
      if (isTimeOver(ctx)) return false;
      var task = writingTasks34[idx];
      var cands = getWritingCands(task);
      for (var i = 0; i < cands.length; i++) {
        var ca = cands[i];
        var snap = undo.length;
        for (var si = 0; si < ca.slots.length; si++) {
          var sl = ca.slots[si];
          placeSlot(plan, task.cid, sl.week, sl.day, sl.period, 'writing', task.teacherId, 4, undo);
        }
        if (checkDailyFeasibility(ctx, null, false, task.cid) && dfsWriting(idx + 1, undo)) return true;
        rollbackUndo(plan, undo.splice(snap));
      }
      return false;
    }

    if (!dfsWriting(0, undoAll)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: '3・4年の書写（時短専科・A/B互い違い交換含む）の配置に失敗しました。' };
    }

    // 4-C. 5・6年 GS (週 2h 異曜日・MRV配置)
    var gsTasks = [];
    for (var g56 = 5; g56 <= 6; g56++) {
      for (var c56 = 1; c56 <= plan.counts[g56]; c56++) {
        var cid56 = g56 + '-' + c56;
        var reqGs = Number((plan.hours[cid56] && plan.hours[cid56].gs) || 0);
        if (reqGs <= 0) continue;
        var tidGs = plan.assignments[cid56].gs || cid56;
        var plGs = countPlacedSubject(plan, cid56, 'gs');
        var remGs = Math.max(0, Math.round(reqGs - plGs.avg));
        for (var kg = 0; kg < remGs; kg++) {
          gsTasks.push({ cid: cid56, grade: g56, teacherId: tidGs });
        }
      }
    }

    function countGsCands(task) {
      var cnt = 0;
      var reservedEmpty = artEmptySlots[task.cid];
      for (var d = 0; d < 5; d++) {
        for (var p = 1; p <= plan.periods[task.grade][d]; p++) {
          if (isClubSlot(plan, task.cid, d, p)) continue;
          if (reservedEmpty && reservedEmpty.day === d && reservedEmpty.period === p) continue;
          if (canPlaceSingle(ctx, task.cid, 'gs', task.teacherId, 'A', d, p) &&
              canPlaceSingle(ctx, task.cid, 'gs', task.teacherId, 'B', d, p)) {
            cnt++;
          }
        }
      }
      return cnt;
    }

    function getGsCands(task) {
      var cands = [];
      var reservedEmpty = artEmptySlots[task.cid];
      for (var d = 0; d < 5; d++) {
        for (var p = 1; p <= plan.periods[task.grade][d]; p++) {
          if (isClubSlot(plan, task.cid, d, p)) continue;
          if (reservedEmpty && reservedEmpty.day === d && reservedEmpty.period === p) continue;
          if (canPlaceSingle(ctx, task.cid, 'gs', task.teacherId, 'A', d, p) &&
              canPlaceSingle(ctx, task.cid, 'gs', task.teacherId, 'B', d, p)) {
            cands.push({ day: d, period: p });
          }
        }
      }
      return sortCandidatesWithNoise(cands, function (ca) {
        var dayUse = 0;
        for (var g2 = 5; g2 <= 6; g2++) {
          for (var c2 = 1; c2 <= plan.counts[g2]; c2++) {
            dayUse += countSubjectInDay(plan, g2 + '-' + c2, 'A', ca.day, 'gs');
          }
        }
        var hrBonus = (task.teacherId !== task.cid && isTeacherUnavailable(ctx, task.cid, ca.day, ca.period)) ? 6 : 0;
        if (!isGradeHomeroom(task.teacherId, task.grade)) {
          hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, 'A', ca.day, ca.period);
          hrBonus += scoreSlotDeficitDelta(ctx, task.grade, task.cid, task.teacherId, 'B', ca.day, ca.period);
        }
        return -dayUse + hrBonus;
      }, ctx.rng);
    }

    var gsUsed = new Array(gsTasks.length);
    for (var gu = 0; gu < gsUsed.length; gu++) gsUsed[gu] = false;

    function dfsGs(placedGs, undo) {
      if (placedGs >= gsTasks.length) return true;
      if (isTimeOver(ctx)) return false;

      var bestIdx = -1;
      var bestCnt = 1e9;
      var seenC = {};
      for (var i = 0; i < gsTasks.length; i++) {
        if (gsUsed[i]) continue;
        if (seenC[gsTasks[i].cid]) continue;
        seenC[gsTasks[i].cid] = true;
        var cCnt = countGsCands(gsTasks[i]);
        if (cCnt === 0) return false;
        if (cCnt < bestCnt) {
          bestIdx = i;
          bestCnt = cCnt;
          if (cCnt === 1) break;
        }
      }
      if (bestIdx < 0) return true;

      var task = gsTasks[bestIdx];
      var bestCands = getGsCands(task);
      gsUsed[bestIdx] = true;
      for (var j = 0; j < bestCands.length; j++) {
        var ca = bestCands[j];
        var snap = undo.length;
        placeSlot(plan, task.cid, 'A', ca.day, ca.period, 'gs', task.teacherId, 4, undo);
        placeSlot(plan, task.cid, 'B', ca.day, ca.period, 'gs', task.teacherId, 4, undo);
        if (checkDailyFeasibility(ctx, null, true, task.cid) && dfsGs(placedGs + 1, undo)) return true;
        rollbackUndo(plan, undo.splice(snap));
      }
      gsUsed[bestIdx] = false;
      return false;
    }

    if (!dfsGs(0, undoAll)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: '5・6年のGS（週2時間・異曜日・専科重複ゼロ）を配置できませんでした。' };
    }

    if (!checkDailyFeasibility(ctx, [4, 5, 6], true)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: 'Stage4終了時点で4〜6年の算数・国語日別両立枠が不足しました。再試行します。' };
    }

    if (!checkExternalCoverageForGrade(ctx, 5) || !checkExternalCoverageForGrade(ctx, 6)) {
      rollbackUndo(plan, undoAll);
      return { ok: false, reason: '担任不在時間帯に対する専科カバー枠が不足しました。再試行します。' };
    }

    return { ok: true };
  }

  // =========================================================================
  // 7. 汎用タスク分解・MRV + Forward Checking バックトラッキング (Stage 5, 6, 7)
  // =========================================================================
  function placeClubForGrade(ctx, grade, stage, undo) {
    var plan = ctx.plan;
    if (grade < 4) return;
    for (var c = 1; c <= plan.counts[grade]; c++) {
      var cid = grade + '-' + c;
      if (((plan.hours[cid] && plan.hours[cid].club) || 0) <= 0) continue;
      if (plan.periods[grade][3] < 6) continue;
      var tid = plan.assignments[cid].club || cid;
      if (!plan.timetable[cid].A[3][6]) {
        placeSlot(plan, cid, 'A', 3, 6, 'club', tid, stage, undo);
      }
      if (!plan.timetable[cid].B[3][6]) {
        placeSlot(plan, cid, 'B', 3, 6, 'club', tid, stage, undo);
      }
    }
  }

  function findArtEmptyRecipientSlot(plan, cid) {
    var g = parseInt(cid.split('-')[0], 10);
    for (var d = 0; d < 5; d++) {
      for (var p = 1; p <= plan.periods[g][d]; p++) {
        var sA = plan.timetable[cid].A[d][p];
        var sB = plan.timetable[cid].B[d][p];
        if (sA && sA.subject === 'art' && !sB) return { week: 'B', day: d, period: p };
        if (sB && sB.subject === 'art' && !sA) return { week: 'A', day: d, period: p };
      }
    }
    return null;
  }

  // 学級ごとの A週 / B週 残空き数と各教科必要時数を整合させてタスクリストを作る
  function buildGradeTasksWithABAlignment(ctx, grade, stage, undo) {
    var plan = ctx.plan;
    var tasks = [];
    var cids = [];
    for (var c = 1; c <= plan.counts[grade]; c++) cids.push(grade + '-' + c);

    // 1. まず5・6年は図工の片週空きへ体育の片週分(0.5h)を先行予約配置（日別可能性を保つ場合）
    if (grade >= 5) {
      for (var ci = 0; ci < cids.length; ci++) {
        var cid = cids[ci];
        var peReq = Number((plan.hours[cid] && plan.hours[cid].pe) || 0);
        var pePl = countPlacedSubject(plan, cid, 'pe');
        if (peReq - Math.floor(peReq) >= 0.4 && pePl.A === pePl.B) {
          var rec = findArtEmptyRecipientSlot(plan, cid);
          var peTid = plan.assignments[cid].pe || cid;
          if (rec && canPlaceSingle(ctx, cid, 'pe', peTid, rec.week, rec.day, rec.period)) {
            var snapPe = undo.length;
            placeSlot(plan, cid, rec.week, rec.day, rec.period, 'pe', peTid, stage, undo);
            if (!checkDailyFeasibility(ctx, [grade], false)) {
              rollbackUndo(plan, undo.splice(snapPe));
            }
          }
        }
      }
    }

    // 2. 各クラスの未配置教科・A/B不均衡を調整し、タスク化する
    for (var ci2 = 0; ci2 < cids.length; ci2++) {
      var cid2 = cids[ci2];
      var h = plan.hours[cid2] || {};
      var assign = plan.assignments[cid2] || {};

      // 現在空いている A週のみ枠・B週のみ枠・共通枠 をカウント
      var onlyA = [];
      var onlyB = [];
      var bothCount = 0;
      for (var d = 0; d < 5; d++) {
        for (var p = 1; p <= plan.periods[grade][d]; p++) {
          var sA = plan.timetable[cid2].A[d][p];
          var sB = plan.timetable[cid2].B[d][p];
          if (!sA && !sB) bothCount++;
          else if (!sA && sB) onlyA.push({ day: d, period: p });
          else if (sA && !sB) onlyB.push({ day: d, period: p });
        }
      }

      // 各教科の目標A週数・目標B週数を計算
      var needMap = {};
      var subKeys = Object.keys(h);
      var oddToggle = 0;
      for (var sk = 0; sk < subKeys.length; sk++) {
        var sub = subKeys[sk];
        var reqH = Number(h[sub] || 0);
        if (reqH <= 0) continue;
        var pl = countPlacedSubject(plan, cid2, sub);
        var remTotal = Math.round((reqH - pl.avg) * 2);
        if (remTotal <= 0) continue;
        var nA, nB;
        if (pl.A > pl.B) {
          nA = Math.floor(remTotal / 2);
          nB = remTotal - nA;
        } else if (pl.B > pl.A) {
          nB = Math.floor(remTotal / 2);
          nA = remTotal - nB;
        } else if (remTotal % 2 === 1) {
          var halfLo = Math.floor(remTotal / 2);
          var halfHi = halfLo + 1;
          var favorA = (oddToggle % 2 === 0);
          if (sub === 'pe') {
            var recSlot = findArtEmptyRecipientSlot(plan, cid2);
            if (recSlot) favorA = (recSlot.week === 'A');
          }
          oddToggle++;
          nA = favorA ? halfHi : halfLo;
          nB = favorA ? halfLo : halfHi;
        } else {
          nA = remTotal / 2;
          nB = remTotal / 2;
        }
        needMap[sub] = { A: nA, B: nB, tid: assign[sub] || cid2 };
      }

      // A/Bの空き差が「音楽+図工の偏り」などで生じている場合（例：onlyA=0, onlyB=2 のとき sum(nB) - sum(nA) = 2 等）
      var sumNA = 0;
      var sumNB = 0;
      var nKeys = Object.keys(needMap);
      for (var nk = 0; nk < nKeys.length; nk++) {
        sumNA += needMap[nKeys[nk]].A;
        sumNB += needMap[nKeys[nk]].B;
      }
      var availTotalA = bothCount + onlyA.length;
      var availTotalB = bothCount + onlyB.length;
      // もし A週の必要数 vs B週の必要数 が 空き差 とズレていたら、社会・道徳・学活・国語で微調整（平均は保つ）
      var diffNeed = (sumNA - sumNB) - (availTotalA - availTotalB);
      var adjCandidates = ['social', 'ethics', 'activity', 'jp', 'integrated'];
      if (diffNeed >= 2) {
        for (var ac = 0; ac < adjCandidates.length && diffNeed >= 2; ac++) {
          var adjSub = adjCandidates[ac];
          if (!needMap[adjSub]) continue;
          while (diffNeed >= 2 && needMap[adjSub].A >= 1) {
            needMap[adjSub].A--;
            needMap[adjSub].B++;
            diffNeed -= 2;
          }
        }
      } else if (diffNeed <= -2) {
        for (var ac2 = 0; ac2 < adjCandidates.length && diffNeed <= -2; ac2++) {
          var adjSub2 = adjCandidates[ac2];
          if (!needMap[adjSub2]) continue;
          while (diffNeed <= -2 && needMap[adjSub2].B >= 1) {
            needMap[adjSub2].B--;
            needMap[adjSub2].A++;
            diffNeed += 2;
          }
        }
      }

      // まず3・4年理科(3h未配置)、1・2年図工(2h未配置)の 2時間続きタスクを切り出す
      if (needMap.science && needMap.science.A >= 2 && needMap.science.B >= 2 &&
          !hasDoubleBlockInWeek(plan, cid2, 'A', 'science') && !hasDoubleBlockInWeek(plan, cid2, 'B', 'science')) {
        tasks.push({
          cid: cid2, grade: grade, subject: 'science', teacherId: needMap.science.tid,
          kind: 'double_common', priority: 95
        });
        needMap.science.A -= 2;
        needMap.science.B -= 2;
      }
      if (needMap.art && needMap.art.A >= 2 && needMap.art.B >= 2 &&
          !hasDoubleBlockInWeek(plan, cid2, 'A', 'art') && !hasDoubleBlockInWeek(plan, cid2, 'B', 'art')) {
        tasks.push({
          cid: cid2, grade: grade, subject: 'art', teacherId: needMap.art.tid,
          kind: 'double_common', priority: 96
        });
        needMap.art.A -= 2;
        needMap.art.B -= 2;
      }

      // 片週空き枠(onlyA と onlyB)に対応する教科の片週タスクを作成
      var halfSubs = ['ethics', 'social', 'science', 'activity', 'integrated', 'pe', 'jp', 'gs', 'math'];
      var nmKeys = Object.keys(needMap);
      for (var k2 = 0; k2 < nmKeys.length; k2++) {
        var sb = nmKeys[k2];
        var entry = needMap[sb];
        while (entry.A > entry.B) {
          tasks.push({ cid: cid2, grade: grade, subject: sb, teacherId: entry.tid, kind: 'single_A', priority: 88 });
          entry.A--;
          if (onlyA.length > 0) onlyA.pop();
        }
        while (entry.B > entry.A) {
          tasks.push({ cid: cid2, grade: grade, subject: sb, teacherId: entry.tid, kind: 'single_B', priority: 88 });
          entry.B--;
          if (onlyB.length > 0) onlyB.pop();
        }
      }
      var pairHalfCount = Math.min(onlyA.length, onlyB.length);
      for (var ph = 0; ph < pairHalfCount; ph++) {
        for (var hs = 0; hs < halfSubs.length; hs++) {
          var hSub = halfSubs[hs];
          if (needMap[hSub] && needMap[hSub].A >= 1 && needMap[hSub].B >= 1) {
            needMap[hSub].A--;
            needMap[hSub].B--;
            tasks.push({ cid: cid2, grade: grade, subject: hSub, teacherId: needMap[hSub].tid, kind: 'single_A', priority: 89 });
            tasks.push({ cid: cid2, grade: grade, subject: hSub, teacherId: needMap[hSub].tid, kind: 'single_B', priority: 89 });
            break;
          }
        }
      }

      // 残りを共通1h枠タスクへ（全クラス横断の体育・社会・国語/書写を先に置き、独立クラスタの算数を後に置くことでThrashing根絶）
      var prioMap = {
        pe: 86, social: 84, jp: 80, writing: 80, math: 75,
        science: 74, music: 72, art: 70, life: 65, jp_math: 64,
        gs: 62, ethics: 40, activity: 38, integrated: 36
      };
      for (var k3 = 0; k3 < nmKeys.length; k3++) {
        var sb3 = nmKeys[k3];
        var en3 = needMap[sb3];
        var com3 = Math.min(en3.A, en3.B);
        for (var cc = 0; cc < com3; cc++) {
          tasks.push({
            cid: cid2, grade: grade, subject: sb3, teacherId: en3.tid,
            kind: 'single_AB', priority: prioMap[sb3] || 50
          });
        }
        for (var rA = com3; rA < en3.A; rA++) {
          tasks.push({ cid: cid2, grade: grade, subject: sb3, teacherId: en3.tid, kind: 'single_A', priority: 89 });
        }
        for (var rB = com3; rB < en3.B; rB++) {
          tasks.push({ cid: cid2, grade: grade, subject: sb3, teacherId: en3.tid, kind: 'single_B', priority: 89 });
        }
      }
    }

    return tasks;
  }

  function solveGradeTasks(ctx, grade, stage, tasks, undoAll) {
    var plan = ctx.plan;
    var teacherRemNeedA = {};
    var teacherRemNeedB = {};

    for (var ti = 0; ti < tasks.length; ti++) {
      var t = tasks[ti];
      if (t.kind === 'double_common') {
        teacherRemNeedA[t.teacherId] = (teacherRemNeedA[t.teacherId] || 0) + 2;
        teacherRemNeedB[t.teacherId] = (teacherRemNeedB[t.teacherId] || 0) + 2;
      } else if (t.kind === 'single_AB') {
        teacherRemNeedA[t.teacherId] = (teacherRemNeedA[t.teacherId] || 0) + 1;
        teacherRemNeedB[t.teacherId] = (teacherRemNeedB[t.teacherId] || 0) + 1;
      } else if (t.kind === 'single_A') {
        teacherRemNeedA[t.teacherId] = (teacherRemNeedA[t.teacherId] || 0) + 1;
      } else if (t.kind === 'single_B') {
        teacherRemNeedB[t.teacherId] = (teacherRemNeedB[t.teacherId] || 0) + 1;
      }
    }

    var selfClassRemA = {};
    var selfClassRemB = {};
    for (var ti2 = 0; ti2 < tasks.length; ti2++) {
      var t2 = tasks[ti2];
      if (t2.teacherId === t2.cid) {
        if (t2.kind === 'double_common' || t2.kind === 'single_AB') {
          var add = t2.kind === 'double_common' ? 2 : 1;
          selfClassRemA[t2.cid] = (selfClassRemA[t2.cid] || 0) + add;
          selfClassRemB[t2.cid] = (selfClassRemB[t2.cid] || 0) + add;
        } else if (t2.kind === 'single_A') {
          selfClassRemA[t2.cid] = (selfClassRemA[t2.cid] || 0) + 1;
        } else if (t2.kind === 'single_B') {
          selfClassRemB[t2.cid] = (selfClassRemB[t2.cid] || 0) + 1;
        }
      }
    }

    tasks.sort(function (a, b) {
      if (b.priority !== a.priority) return b.priority - a.priority;
      var ta = teacherRemNeedA[a.teacherId] || 0;
      var tb = teacherRemNeedA[b.teacherId] || 0;
      if (tb !== ta) return tb - ta;
      return a.cid < b.cid ? -1 : 1;
    });

    function forwardCheckOk(affectedTid, affectedCid) {
      if (grade >= 4) {
        var checkCids = {};
        if (affectedCid) checkCids[affectedCid] = true;
        if (affectedTid && affectedTid.indexOf(grade + '-') === 0) checkCids[affectedTid] = true;
        var ckKeys = Object.keys(checkCids);
        for (var i = 0; i < ckKeys.length; i++) {
          var ccid = ckKeys[i];
          var sNeedA = selfClassRemA[ccid] || 0;
          var sNeedB = selfClassRemB[ccid] || 0;
          var oNeedA = Math.max(0, (teacherRemNeedA[ccid] || 0) - sNeedA);
          var oNeedB = Math.max(0, (teacherRemNeedB[ccid] || 0) - sNeedB);
          if (sNeedA === 0 && sNeedB === 0 && oNeedA === 0 && oNeedB === 0) continue;
          var bothA = 0, tOnlyA = 0;
          var bothB = 0, tOnlyB = 0;
          for (var d = 0; d < 5; d++) {
            var pMax = plan.periods[grade][d];
            for (var p = 1; p <= pMax; p++) {
              if (isClubSlot(plan, ccid, d, p)) continue;
              if (isTeacherFree(ctx, ccid, 'A', d, p, ccid)) {
                if (!plan.timetable[ccid].A[d][p]) bothA++;
                else tOnlyA++;
              }
              if (isTeacherFree(ctx, ccid, 'B', d, p, ccid)) {
                if (!plan.timetable[ccid].B[d][p]) bothB++;
                else tOnlyB++;
              }
            }
          }
          if (bothA < sNeedA || bothB < sNeedB) return false;
          if (bothA + Math.min(tOnlyA, oNeedA) < sNeedA + oNeedA) return false;
          if (bothB + Math.min(tOnlyB, oNeedB) < sNeedB + oNeedB) return false;
        }
        if (!checkDailyFeasibility(ctx, [grade], false)) return false;
      }
      return true;
    }

    function countTaskCands(task) {
      var cnt = 0;
      if (task.kind === 'double_common') {
        for (var d = 0; d < 5; d++) {
          var pMax = plan.periods[grade][d];
          if (!canPlaceDaily(ctx, grade, task.cid, task.subject, 'A', d, { isDouble: true }) ||
              !canPlaceDaily(ctx, grade, task.cid, task.subject, 'B', d, { isDouble: true })) continue;
          for (var ps = 1; ps <= 5; ps += 2) {
            if (ps + 1 > pMax) continue;
            if (isClubSlot(plan, task.cid, d, ps) || isClubSlot(plan, task.cid, d, ps + 1)) continue;
            if (isClassSlotFree(ctx, task.cid, 'A', d, ps) && isClassSlotFree(ctx, task.cid, 'A', d, ps + 1) &&
                isClassSlotFree(ctx, task.cid, 'B', d, ps) && isClassSlotFree(ctx, task.cid, 'B', d, ps + 1) &&
                isTeacherFree(ctx, task.teacherId, 'A', d, ps, task.cid) && isTeacherFree(ctx, task.teacherId, 'A', d, ps + 1, task.cid) &&
                isTeacherFree(ctx, task.teacherId, 'B', d, ps, task.cid) && isTeacherFree(ctx, task.teacherId, 'B', d, ps + 1, task.cid) &&
                canUseRoom(ctx, grade, task.cid, task.subject, task.teacherId, 'A', d, ps, { isDouble: true }) &&
                canUseRoom(ctx, grade, task.cid, task.subject, task.teacherId, 'A', d, ps + 1, { isDouble: true }) &&
                canUseRoom(ctx, grade, task.cid, task.subject, task.teacherId, 'B', d, ps, { isDouble: true }) &&
                canUseRoom(ctx, grade, task.cid, task.subject, task.teacherId, 'B', d, ps + 1, { isDouble: true })) {
              cnt++;
            }
          }
        }
      } else {
        var checkA = (task.kind === 'single_AB' || task.kind === 'single_A');
        var checkB = (task.kind === 'single_AB' || task.kind === 'single_B');
        for (var d2 = 0; d2 < 5; d2++) {
          if (checkA && !canPlaceDaily(ctx, grade, task.cid, task.subject, 'A', d2)) continue;
          if (checkB && !canPlaceDaily(ctx, grade, task.cid, task.subject, 'B', d2)) continue;
          var pMax2 = plan.periods[grade][d2];
          for (var p2 = 1; p2 <= pMax2; p2++) {
            if (isClubSlot(plan, task.cid, d2, p2)) continue;
            if (checkA) {
              if (plan.timetable[task.cid].A[d2][p2] || !isTeacherFree(ctx, task.teacherId, 'A', d2, p2, task.cid) ||
                  !canUseRoom(ctx, grade, task.cid, task.subject, task.teacherId, 'A', d2, p2)) continue;
            }
            if (checkB) {
              if (plan.timetable[task.cid].B[d2][p2] || !isTeacherFree(ctx, task.teacherId, 'B', d2, p2, task.cid) ||
                  !canUseRoom(ctx, grade, task.cid, task.subject, task.teacherId, 'B', d2, p2)) continue;
            }
            cnt++;
          }
        }
      }
      return cnt;
    }

    function getTaskCands(task) {
      var cands = [];
      if (task.kind === 'double_common') {
        for (var d = 0; d < 5; d++) {
          var pMax = plan.periods[grade][d];
          for (var ps = 1; ps <= 5; ps += 2) {
            if (ps + 1 > pMax) continue;
            if (isClubSlot(plan, task.cid, d, ps) || isClubSlot(plan, task.cid, d, ps + 1)) continue;
            if (canPlaceSingle(ctx, task.cid, task.subject, task.teacherId, 'A', d, ps, { isDouble: true }) &&
                canPlaceSingle(ctx, task.cid, task.subject, task.teacherId, 'A', d, ps + 1, { isDouble: true }) &&
                canPlaceSingle(ctx, task.cid, task.subject, task.teacherId, 'B', d, ps, { isDouble: true }) &&
                canPlaceSingle(ctx, task.cid, task.subject, task.teacherId, 'B', d, ps + 1, { isDouble: true })) {
              cands.push({ day: d, pStart: ps, score: ps === 3 ? 1 : 0 });
            }
          }
        }
      } else {
        var checkA = (task.kind === 'single_AB' || task.kind === 'single_A');
        var checkB = (task.kind === 'single_AB' || task.kind === 'single_B');
        for (var d2 = 0; d2 < 5; d2++) {
          if (checkA && !canPlaceDaily(ctx, grade, task.cid, task.subject, 'A', d2)) continue;
          if (checkB && !canPlaceDaily(ctx, grade, task.cid, task.subject, 'B', d2)) continue;
          var pMax2 = plan.periods[grade][d2];
          for (var p2 = 1; p2 <= pMax2; p2++) {
            if (isClubSlot(plan, task.cid, d2, p2)) continue;
            if (checkA) {
              if (plan.timetable[task.cid].A[d2][p2] || !isTeacherFree(ctx, task.teacherId, 'A', d2, p2, task.cid) ||
                  !canUseRoom(ctx, grade, task.cid, task.subject, task.teacherId, 'A', d2, p2)) continue;
            }
            if (checkB) {
              if (plan.timetable[task.cid].B[d2][p2] || !isTeacherFree(ctx, task.teacherId, 'B', d2, p2, task.cid) ||
                  !canUseRoom(ctx, grade, task.cid, task.subject, task.teacherId, 'B', d2, p2)) continue;
            }

            var sc = 0;
            if (task.kind === 'single_A' && plan.timetable[task.cid].B[d2][p2]) sc += 150;
            if (task.kind === 'single_B' && plan.timetable[task.cid].A[d2][p2]) sc += 150;
            if (task.subject === 'pe') {
              var simPe = 0;
              for (var gi = 0; gi < ctx.allClassIds.length; gi++) {
                var oc = ctx.allClassIds[gi];
                if (plan.timetable[oc].A[d2][p2] && plan.timetable[oc].A[d2][p2].subject === 'pe') simPe++;
              }
              sc -= simPe * 3;
            }
            // 自クラス空き温存＆他クラス交換噛み合わせヒューリスティック
            if (task.teacherId !== task.cid) {
              // 自クラス(task.cid)の担任が既に別クラスを教えている（不在）時間帯なら、自クラスの同時空きを全く減らさないので最優先！
              if (grade >= 4 && !isTeacherFree(ctx, task.cid, 'A', d2, p2, task.cid)) sc += 60;
              if (grade >= 4 && !isTeacherFree(ctx, task.cid, 'B', d2, p2, task.cid)) sc += 60;
              if (plan.timetable[task.teacherId]) {
                // 教える側のクラスが今専科などで埋まっているなら他クラスへ出る絶好のタイミング！
                var busyA = !!plan.timetable[task.teacherId].A[d2][p2];
                var busyB = !!plan.timetable[task.teacherId].B[d2][p2];
                if (busyA && busyB) sc += 30;
                else if (busyA || busyB) sc += 10;
                else sc -= 5;
              }
            } else if (task.teacherId === task.cid && grade >= 4) {
              // 自クラスを教えるなら、自分の他の担当クラスが既に埋まっている時間を選ぶと無駄がない
              var rel = ctx.teacherClassList[task.cid] || [];
              var busyMates = 0;
              for (var ri = 0; ri < rel.length; ri++) {
                if (rel[ri] !== task.cid && plan.timetable[rel[ri]].A[d2][p2]) busyMates++;
              }
              sc += busyMates * 6;
            }
            if (task.subject === 'jp' && countSubjectInDay(plan, task.cid, 'A', d2, 'writing') > 0) sc -= 5;
            if (task.subject === 'jp' && countSubjectInDay(plan, task.cid, 'A', d2, 'jp') > 0) sc -= 3;
            if (task.subject === 'jp_math' && countSubjectInDay(plan, task.cid, 'A', d2, 'jp') >= 2) sc -= 5;
            cands.push({ day: d2, period: p2, score: sc });
          }
        }
      }
      return sortCandidatesWithNoise(cands, function (ca) { return ca.score; }, ctx.rng);
    }

    var used = new Array(tasks.length);
    for (var u = 0; u < used.length; u++) used[u] = false;

    function selectNextTaskIdx() {
      // 未配置タスクの最高優先度ティア（同じティア内だけでMRVしてクロスバックトラックを防ぐ）
      var maxTier = -1;
      for (var p = 0; p < tasks.length; p++) {
        if (!used[p]) {
          var tier = tasks[p].priority >= 88 ? 4 : (tasks[p].priority >= 80 ? 3 : (tasks[p].priority >= 60 ? 2 : 1));
          if (tier > maxTier) maxTier = tier;
        }
      }
      if (maxTier < 0) return null;

      var bestIdx = -1;
      var bestMetric = 1e9;
      var seenGroup = {};
      for (var i = 0; i < tasks.length; i++) {
        if (used[i]) continue;
        var tTier = tasks[i].priority >= 88 ? 4 : (tasks[i].priority >= 80 ? 3 : (tasks[i].priority >= 60 ? 2 : 1));
        if (tTier !== maxTier) continue;
        var gKey = tasks[i].cid + '|' + tasks[i].subject + '|' + tasks[i].kind;
        if (seenGroup[gKey]) continue;
        seenGroup[gKey] = true;

        var cCount = countTaskCands(tasks[i]);
        if (cCount === 0) return { idx: i, cands: [] };
        if (cCount === 1) {
          return { idx: i, cands: getTaskCands(tasks[i]) };
        }
        var metric = cCount * 10 - tasks[i].priority * 0.05;
        if (metric < bestMetric) {
          bestMetric = metric;
          bestIdx = i;
        }
      }
      return bestIdx >= 0 ? { idx: bestIdx, cands: getTaskCands(tasks[bestIdx]) } : null;
    }

    function dfs(placedCount, undo) {
      if (placedCount >= tasks.length) return true;
      if (isTimeOver(ctx)) return false;

      var pick = selectNextTaskIdx();
      if (!pick) return true;
      if (pick.cands.length === 0) return false;

      var idx = pick.idx;
      var task = tasks[idx];
      var cands = pick.cands;
      used[idx] = true;

      var decA = (task.kind === 'double_common') ? 2 : ((task.kind === 'single_AB' || task.kind === 'single_A') ? 1 : 0);
      var decB = (task.kind === 'double_common') ? 2 : ((task.kind === 'single_AB' || task.kind === 'single_B') ? 1 : 0);
      teacherRemNeedA[task.teacherId] -= decA;
      teacherRemNeedB[task.teacherId] -= decB;
      if (task.teacherId === task.cid) {
        selfClassRemA[task.cid] -= decA;
        selfClassRemB[task.cid] -= decB;
      }

      for (var i = 0; i < cands.length; i++) {
        var ca = cands[i];
        var snap = undo.length;
        if (task.kind === 'double_common') {
          placeSlot(plan, task.cid, 'A', ca.day, ca.pStart, task.subject, task.teacherId, stage, undo);
          placeSlot(plan, task.cid, 'A', ca.day, ca.pStart + 1, task.subject, task.teacherId, stage, undo);
          placeSlot(plan, task.cid, 'B', ca.day, ca.pStart, task.subject, task.teacherId, stage, undo);
          placeSlot(plan, task.cid, 'B', ca.day, ca.pStart + 1, task.subject, task.teacherId, stage, undo);
        } else {
          if (task.kind === 'single_AB' || task.kind === 'single_A') {
            placeSlot(plan, task.cid, 'A', ca.day, ca.period, task.subject, task.teacherId, stage, undo);
          }
          if (task.kind === 'single_AB' || task.kind === 'single_B') {
            placeSlot(plan, task.cid, 'B', ca.day, ca.period, task.subject, task.teacherId, stage, undo);
          }
        }
        if (forwardCheckOk(task.teacherId, task.cid) && dfs(placedCount + 1, undo)) {
          return true;
        }
        rollbackUndo(plan, undo.splice(snap));
      }

      teacherRemNeedA[task.teacherId] += decA;
      teacherRemNeedB[task.teacherId] += decB;
      if (task.teacherId === task.cid) {
        selfClassRemA[task.cid] += decA;
        selfClassRemB[task.cid] += decB;
      }
      used[idx] = false;
      return false;
    }

    if (!dfs(0, undoAll)) {
      return false;
    }
    return true;
  }

  // =========================================================================
  // 7B. 高速 Typed-Array Min-Conflicts + 焼きなましハイブリッドソルバー (Stage 5, 6, 7)
  // =========================================================================
  function placeFixedAndDoublesForGrade(ctx, grade, stage, undoAll) {
    var plan = ctx.plan;
    var cids = [];
    for (var c = 1; c <= plan.counts[grade]; c++) cids.push(grade + '-' + c);

    // 1. 4〜6年木6 クラブ/委員会
    placeClubForGrade(ctx, grade, stage, undoAll);

    // 2. 5・6年図工の片週空きへ体育の片週分を先行配置（日別可能性を保つ場合）
    if (grade >= 5) {
      for (var ci = 0; ci < cids.length; ci++) {
        var cid = cids[ci];
        var peReq = Number((plan.hours[cid] && plan.hours[cid].pe) || 0);
        var pePl = countPlacedSubject(plan, cid, 'pe');
        if (peReq - Math.floor(peReq) >= 0.4 && pePl.A === pePl.B) {
          var rec = findArtEmptyRecipientSlot(plan, cid);
          var peTid = plan.assignments[cid].pe || cid;
          if (rec && canPlaceSingle(ctx, cid, 'pe', peTid, rec.week, rec.day, rec.period)) {
            var snapPe = undoAll.length;
            placeSlot(plan, cid, rec.week, rec.day, rec.period, 'pe', peTid, stage, undoAll);
            if (!checkDailyFeasibility(ctx, [grade], false)) {
              rollbackUndo(plan, undoAll.splice(snapPe));
            }
          }
        }
      }
    }

    // 3. 1〜4年の未配置2時間続きブロック (図工2h, 理科3hのうち2h分) をバックトラッキングで確定配置
    if (grade <= 4) {
      var dblTasks = [];
      for (var ci2 = 0; ci2 < cids.length; ci2++) {
        var cid2 = cids[ci2];
        var h2 = plan.hours[cid2] || {};
        var a2 = plan.assignments[cid2] || {};
        if ((h2.art || 0) >= 2 && !hasDoubleBlockInWeek(plan, cid2, 'A', 'art') && !hasDoubleBlockInWeek(plan, cid2, 'B', 'art')) {
          var plA = countPlacedSubject(plan, cid2, 'art');
          if ((h2.art - plA.avg) >= 1.9) {
            dblTasks.push({ cid: cid2, subject: 'art', teacherId: a2.art || cid2 });
          }
        }
        if ((h2.science || 0) >= 2 && !hasDoubleBlockInWeek(plan, cid2, 'A', 'science') && !hasDoubleBlockInWeek(plan, cid2, 'B', 'science')) {
          var plS = countPlacedSubject(plan, cid2, 'science');
          if ((h2.science - plS.avg) >= 1.9) {
            dblTasks.push({ cid: cid2, subject: 'science', teacherId: a2.science || cid2 });
          }
        }
      }

      function dfsDbl(idx, undo) {
        if (idx >= dblTasks.length) return true;
        if (isTimeOver(ctx)) return false;
        var dt = dblTasks[idx];
        var cands = [];
        for (var d = 0; d < 5; d++) {
          var pMax = plan.periods[grade][d];
          if (!canPlaceDaily(ctx, grade, dt.cid, dt.subject, 'A', d, { isDouble: true }) ||
              !canPlaceDaily(ctx, grade, dt.cid, dt.subject, 'B', d, { isDouble: true })) continue;
          for (var ps = 1; ps <= 5; ps += 2) {
            if (ps + 1 > pMax) continue;
            if (isClubSlot(plan, dt.cid, d, ps) || isClubSlot(plan, dt.cid, d, ps + 1)) continue;
            if (canPlaceSingle(ctx, dt.cid, dt.subject, dt.teacherId, 'A', d, ps, { isDouble: true }) &&
                canPlaceSingle(ctx, dt.cid, dt.subject, dt.teacherId, 'A', d, ps + 1, { isDouble: true }) &&
                canPlaceSingle(ctx, dt.cid, dt.subject, dt.teacherId, 'B', d, ps, { isDouble: true }) &&
                canPlaceSingle(ctx, dt.cid, dt.subject, dt.teacherId, 'B', d, ps + 1, { isDouble: true })) {
              var dl = 0;
              for (var p0 = 1; p0 <= pMax; p0++) if (plan.timetable[dt.cid].A[d][p0]) dl++;
              cands.push({ day: d, pStart: ps, score: -dl * 2 + (ps === 3 ? 0.5 : 0) });
            }
          }
        }
        cands = sortCandidatesWithNoise(cands, function (ca) { return ca.score; }, ctx.rng);
        for (var i = 0; i < cands.length; i++) {
          var ca = cands[i];
          var snap = undo.length;
          placeSlot(plan, dt.cid, 'A', ca.day, ca.pStart, dt.subject, dt.teacherId, stage, undo);
          placeSlot(plan, dt.cid, 'A', ca.day, ca.pStart + 1, dt.subject, dt.teacherId, stage, undo);
          placeSlot(plan, dt.cid, 'B', ca.day, ca.pStart, dt.subject, dt.teacherId, stage, undo);
          placeSlot(plan, dt.cid, 'B', ca.day, ca.pStart + 1, dt.subject, dt.teacherId, stage, undo);
          if (dfsDbl(idx + 1, undo)) return true;
          rollbackUndo(plan, undo.splice(snap));
        }
        return false;
      }

      if (!dfsDbl(0, undoAll)) return false;
    }
    return true;
  }

  function solveGradeMinConflicts(ctx, grade, stage, undoAll, budgetMs) {
    var plan = ctx.plan;
    var rng = ctx.rng;
    var rules = plan.rules;
    var cids = [];
    for (var c = 1; c <= plan.counts[grade]; c++) cids.push(grade + '-' + c);
    var C = cids.length;
    if (C === 0) return true;

    // 事前インデックス準備（2時間続き済みの理科・図工がある曜日を記録し、単発追加と重複しないようにする）
    var hasDoubleSciDay = [];
    var hasDoubleArtDay = [];
    for (var ci0 = 0; ci0 < C; ci0++) {
      var cid0 = cids[ci0];
      hasDoubleSciDay.push([false, false, false, false, false]);
      hasDoubleArtDay.push([false, false, false, false, false]);
      for (var d0 = 0; d0 < 5; d0++) {
        for (var ps0 = 1; ps0 <= 5; ps0 += 2) {
          if (ps0 + 1 > plan.periods[grade][d0]) continue;
          var a1 = plan.timetable[cid0].A[d0][ps0], a2 = plan.timetable[cid0].A[d0][ps0 + 1];
          var b1 = plan.timetable[cid0].B[d0][ps0], b2 = plan.timetable[cid0].B[d0][ps0 + 1];
          if ((a1 && a2 && a1.subject === 'science' && a2.subject === 'science') ||
              (b1 && b2 && b1.subject === 'science' && b2.subject === 'science')) {
            hasDoubleSciDay[ci0][d0] = true;
          }
          if ((a1 && a2 && a1.subject === 'art' && a2.subject === 'art') ||
              (b1 && b2 && b1.subject === 'art' && b2.subject === 'art')) {
            hasDoubleArtDay[ci0][d0] = true;
          }
        }
      }
    }

    // クラスごとに残余スロットと残余教科を抽出
    var classSpec = [];
    for (var ci = 0; ci < C; ci++) {
      var cid = cids[ci];
      var h = plan.hours[cid] || {};
      var assign = plan.assignments[cid] || {};
      var emptyBoth = [], emptyA = [], emptyB = [];
      for (var d = 0; d < 5; d++) {
        for (var p = 1; p <= plan.periods[grade][d]; p++) {
          var sA = plan.timetable[cid].A[d][p];
          var sB = plan.timetable[cid].B[d][p];
          if (!sA && !sB) emptyBoth.push({ d: d, pr: p });
          else if (!sA) emptyA.push({ d: d, pr: p });
          else if (!sB) emptyB.push({ d: d, pr: p });
        }
      }

      var cntA = {}, cntB = {};
      var subKeys = Object.keys(h);
      var oddToggle = 0;
      for (var sk = 0; sk < subKeys.length; sk++) {
        var sub = subKeys[sk];
        var req = Number(h[sub] || 0);
        if (req <= 0) continue;
        var pl = countPlacedSubject(plan, cid, sub);
        var remTot = Math.round((req - pl.avg) * 2);
        if (remTot <= 0) continue;
        var nA, nB;
        if (pl.A > pl.B) {
          nA = Math.floor(remTot / 2); nB = remTot - nA;
        } else if (pl.B > pl.A) {
          nB = Math.floor(remTot / 2); nA = remTot - nB;
        } else if (remTot % 2 === 1) {
          var lo = Math.floor(remTot / 2);
          var favorA = (oddToggle % 2 === 0);
          oddToggle++;
          nA = favorA ? (lo + 1) : lo;
          nB = favorA ? lo : (lo + 1);
        } else {
          nA = remTot / 2; nB = remTot / 2;
        }
        cntA[sub] = nA; cntB[sub] = nB;
      }

      // 空き枠の差 (emptyA.length - emptyB.length) と必要数の差を一致させる
      var sumCA = 0, sumCB = 0;
      var cKeys = Object.keys(cntA);
      for (var ck = 0; ck < cKeys.length; ck++) {
        sumCA += cntA[cKeys[ck]];
        sumCB += cntB[cKeys[ck]];
      }
      var diffAB = (sumCA - sumCB) - (emptyA.length - emptyB.length);
      var adjList = ['ethics', 'activity', 'integrated', 'social', 'jp'];
      if (diffAB >= 2) {
        var trapSlotB = (emptyB.length === 1) ? emptyB[0] : null;
        for (var passB = 0; passB < (trapSlotB ? 2 : 1) && diffAB >= 2; passB++) {
          for (var ac = 0; ac < adjList.length && diffAB >= 2; ac++) {
            var as = adjList[ac];
            if (passB === 0 && trapSlotB && !isTeacherFree(ctx, assign[as] || cid, 'B', trapSlotB.d, trapSlotB.pr, cid)) continue;
            while (diffAB >= 2 && (cntA[as] || 0) >= 1) {
              cntA[as]--; cntB[as] = (cntB[as] || 0) + 1; diffAB -= 2;
            }
          }
        }
      } else if (diffAB <= -2) {
        var trapSlotA = (emptyA.length === 1) ? emptyA[0] : null;
        for (var passA = 0; passA < (trapSlotA ? 2 : 1) && diffAB <= -2; passA++) {
          for (var ac2 = 0; ac2 < adjList.length && diffAB <= -2; ac2++) {
            var as2 = adjList[ac2];
            if (passA === 0 && trapSlotA && !isTeacherFree(ctx, assign[as2] || cid, 'A', trapSlotA.d, trapSlotA.pr, cid)) continue;
            while (diffAB <= -2 && (cntB[as2] || 0) >= 1) {
              cntB[as2]--; cntA[as2] = (cntA[as2] || 0) + 1; diffAB += 2;
            }
          }
        }
      }

      var comItems = [], onlyAItems = [], onlyBItems = [];
      for (var ck2 = 0; ck2 < cKeys.length; ck2++) {
        var sb = cKeys[ck2];
        var vA = cntA[sb] || 0, vB = cntB[sb] || 0;
        var cm = Math.min(vA, vB);
        var tid = assign[sb] || cid;
        for (var k1 = 0; k1 < cm; k1++) comItems.push({ subject: sb, teacherId: tid });
        for (var k2 = cm; k2 < vA; k2++) onlyAItems.push({ subject: sb, teacherId: tid });
        for (var k3 = cm; k3 < vB; k3++) onlyBItems.push({ subject: sb, teacherId: tid });
      }

      // emptyA/emptyB を埋める分が不足していれば、共通教科(道徳・社会・理科・学活等)から1対を片週へ分割
      var splitOrder = ['ethics', 'social', 'science', 'activity', 'integrated', 'pe', 'jp', 'gs', 'math'];
      while (emptyA.length > onlyAItems.length && emptyB.length > onlyBItems.length) {
        var splitIdx = -1;
        for (var so = 0; so < splitOrder.length && splitIdx < 0; so++) {
          for (var ci3 = 0; ci3 < comItems.length; ci3++) {
            if (comItems[ci3].subject === splitOrder[so]) { splitIdx = ci3; break; }
          }
        }
        if (splitIdx < 0 && comItems.length > 0) splitIdx = 0;
        if (splitIdx < 0) break;
        var spItem = comItems.splice(splitIdx, 1)[0];
        onlyAItems.push({ subject: spItem.subject, teacherId: spItem.teacherId });
        onlyBItems.push({ subject: spItem.subject, teacherId: spItem.teacherId });
      }

      // 片週1枠のみ空き＋その1教科が教員不可で身動き不能な場合、共通1対を片週へ逃がして入れ替え余地を作る
      var trapWk = null, trapPos = null;
      if (emptyA.length === 1 && onlyAItems.length === 1 && emptyB.length === 0 && onlyBItems.length === 0 &&
          !isTeacherFree(ctx, onlyAItems[0].teacherId, 'A', emptyA[0].d, emptyA[0].pr, cid)) {
        trapWk = 'A'; trapPos = emptyA[0];
      } else if (emptyB.length === 1 && onlyBItems.length === 1 && emptyA.length === 0 && onlyAItems.length === 0 &&
          !isTeacherFree(ctx, onlyBItems[0].teacherId, 'B', emptyB[0].d, emptyB[0].pr, cid)) {
        trapWk = 'B'; trapPos = emptyB[0];
      }
      if (trapWk && emptyBoth.length > 0 && comItems.length > 0) {
        var trapOrder = ['ethics', 'activity', 'integrated', 'social', 'jp'];
        var trapSplitIdx = -1;
        for (var tpPass = 0; tpPass < 2 && trapSplitIdx < 0; tpPass++) {
          for (var to = 0; to < trapOrder.length && trapSplitIdx < 0; to++) {
            for (var tci = 0; tci < comItems.length; tci++) {
              if (comItems[tci].subject !== trapOrder[to]) continue;
              if (tpPass === 0 && !isTeacherFree(ctx, comItems[tci].teacherId, trapWk, trapPos.d, trapPos.pr, cid)) continue;
              trapSplitIdx = tci; break;
            }
          }
        }
        if (trapSplitIdx < 0) trapSplitIdx = 0;
        var trapItem = comItems.splice(trapSplitIdx, 1)[0];
        onlyAItems.push({ subject: trapItem.subject, teacherId: trapItem.teacherId });
        onlyBItems.push({ subject: trapItem.subject, teacherId: trapItem.teacherId });
      }

      // A週用とB週用で余った分があれば emptyBoth から必要数だけ単週枠を切り出す
      var extraSinglePos = [];
      while ((onlyAItems.length > emptyA.length + extraSinglePos.length || onlyBItems.length > emptyB.length + extraSinglePos.length) && emptyBoth.length > 0) {
        var pickIdx = emptyBoth.length - 1;
        for (var eiP = emptyBoth.length - 1; eiP >= 0; eiP--) {
          var candP = emptyBoth[eiP];
          var badUnavail = false;
          for (var ua = 0; ua < onlyAItems.length && !badUnavail; ua++) {
            if (isTeacherUnavailable(ctx, onlyAItems[ua].teacherId, candP.d, candP.pr)) badUnavail = true;
          }
          for (var ub = 0; ub < onlyBItems.length && !badUnavail; ub++) {
            if (isTeacherUnavailable(ctx, onlyBItems[ub].teacherId, candP.d, candP.pr)) badUnavail = true;
          }
          if (!badUnavail) { pickIdx = eiP; break; }
        }
        extraSinglePos.push(emptyBoth.splice(pickIdx, 1)[0]);
      }
      var allSingleA = emptyA.concat(extraSinglePos);
      var allSingleB = emptyB.concat(extraSinglePos);
      // 授業時数の合計が校時数より少ない場合は、余り枠を「空きコマ」で埋める（固有IDで教員衝突を起こさない）
      var emptySeq = 0;
      while (comItems.length < emptyBoth.length) {
        comItems.push({ subject: '__empty__', teacherId: '__empty_' + cid + '_' + (emptySeq++) });
      }
      while (onlyAItems.length < allSingleA.length) {
        onlyAItems.push({ subject: '__empty__', teacherId: '__empty_' + cid + '_' + (emptySeq++) });
      }
      while (onlyBItems.length < allSingleB.length) {
        onlyBItems.push({ subject: '__empty__', teacherId: '__empty_' + cid + '_' + (emptySeq++) });
      }
      if (allSingleA.length !== onlyAItems.length || allSingleB.length !== onlyBItems.length || emptyBoth.length !== comItems.length) {
        return false;
      }

      classSpec.push({
        cid: cid,
        emptyBoth: emptyBoth,
        allSingleA: allSingleA,
        allSingleB: allSingleB,
        comItems: comItems,
        onlyAItems: onlyAItems,
        onlyBItems: onlyBItems,
        jwLimit: ((h.jp || 0) + (h.writing || 0) <= 5) ? 1 : 2,
        mathMax1: rules.mathDailyMax1 && (h.math || 0) <= 5,
        jpWrMax1: rules.jpWritingDailyMax1,
        dailyMax1Subs: {}
      });
      var checkSubs = ['social', 'pe', 'gs', 'life', 'music', 'ethics', 'activity', 'integrated', 'jp_math', 'science'];
      for (var cs = 0; cs < checkSubs.length; cs++) {
        if ((h[checkSubs[cs]] || 0) > 0 && (h[checkSubs[cs]] || 0) <= 5) {
          classSpec[ci].dailyMax1Subs[checkSubs[cs]] = true;
        }
      }
    }

    // 教科・教員の密な整数テーブルを構築
    var subIdxMap = {}, subNames = [];
    var tIdxMap = {}, tNames = [];
    function getSubIdx(s) {
      if (subIdxMap[s] === undefined) { subIdxMap[s] = subNames.length; subNames.push(s); }
      return subIdxMap[s];
    }
    function getTIdx(t) {
      if (tIdxMap[t] === undefined) { tIdxMap[t] = tNames.length; tNames.push(t); }
      return tIdxMap[t];
    }
    var baseSubs = ['math', 'jp', 'writing', 'social', 'pe', 'ethics', 'activity', 'integrated', 'gs', 'science', 'music', 'art', 'home', 'club', 'life', 'jp_math', '__empty__'];
    for (var bs = 0; bs < baseSubs.length; bs++) getSubIdx(baseSubs[bs]);

    for (var g0 = 1; g0 <= 6; g0++) {
      for (var c0 = 1; c0 <= plan.counts[g0]; c0++) {
        var ocid0 = g0 + '-' + c0;
        for (var wk0 = 0; wk0 < 2; wk0++) {
          var wkStr0 = wk0 === 0 ? 'A' : 'B';
          for (var d00 = 0; d00 < 5; d00++) {
            for (var p00 = 1; p00 <= plan.periods[g0][d00]; p00++) {
              var sl0 = plan.timetable[ocid0][wkStr0][d00][p00];
              if (sl0) { getSubIdx(sl0.subject); getTIdx(sl0.teacherId); }
            }
          }
        }
      }
    }
    for (var ei0 = 0; ei0 < plan.extraSlots.length; ei0++) getTIdx(plan.extraSlots[ei0].teacherId);
    for (var ci4 = 0; ci4 < C; ci4++) {
      var sp4 = classSpec[ci4];
      for (var k4 = 0; k4 < sp4.comItems.length; k4++) getTIdx(sp4.comItems[k4].teacherId);
      for (var k5 = 0; k5 < sp4.onlyAItems.length; k5++) getTIdx(sp4.onlyAItems[k5].teacherId);
      for (var k6 = 0; k6 < sp4.onlyBItems.length; k6++) getTIdx(sp4.onlyBItems[k6].teacherId);
    }

    var T = tNames.length;
    var S = subNames.length;
    var S_MATH = getSubIdx('math'), S_JP = getSubIdx('jp'), S_WR = getSubIdx('writing');
    var S_SOC = getSubIdx('social'), S_PE = getSubIdx('pe'), S_ETH = getSubIdx('ethics');
    var S_ACT = getSubIdx('activity'), S_INT = getSubIdx('integrated'), S_GS = getSubIdx('gs');
    var S_SCI = getSubIdx('science'), S_ART = getSubIdx('art'), S_LIFE = getSubIdx('life');
    var S_MUS = getSubIdx('music'), S_JPM = getSubIdx('jp_math'), S_HOME = getSubIdx('home');

    // 不可枠テーブル: tUnavail[si_day_p * T + ti] (si_day_p = d*7 + pr, 0..34)
    var tUnavail = new Uint8Array(35 * T);
    for (var ti3 = 0; ti3 < T; ti3++) {
      var tid3 = tNames[ti3];
      for (var d3 = 0; d3 < 5; d3++) {
        for (var p3 = 1; p3 <= 6; p3++) {
          if (isTeacherUnavailable(ctx, tid3, d3, p3)) {
            tUnavail[(d3 * 7 + p3) * T + ti3] = 1;
          }
        }
      }
    }

    // 外部（他学年 + extraSlots）からの占有を事前計算
    var baseTBusy = new Int16Array(70 * T);
    var basePeTot = new Int16Array(70);
    var baseArtTot = new Int16Array(70);
    for (var gExt = 1; gExt <= 6; gExt++) {
      if (gExt === grade) continue;
      for (var cExt = 1; cExt <= plan.counts[gExt]; cExt++) {
        var ecid = gExt + '-' + cExt;
        for (var wke = 0; wke < 2; wke++) {
          var wkES = wke === 0 ? 'A' : 'B';
          for (var de = 0; de < 5; de++) {
            for (var pe = 1; pe <= plan.periods[gExt][de]; pe++) {
              var sle = plan.timetable[ecid][wkES][de][pe];
              if (!sle) continue;
              var sie = wke * 35 + de * 7 + pe;
              baseTBusy[sie * T + getTIdx(sle.teacherId)]++;
              if (sle.subject === 'pe') basePeTot[sie]++;
              if (sle.subject === 'art' && gExt >= 5) baseArtTot[sie]++;
            }
          }
        }
      }
    }
    for (var exi = 0; exi < plan.extraSlots.length; exi++) {
      var exS = plan.extraSlots[exi];
      var exSi = (exS.week === 'A' ? 0 : 35) + exS.day * 7 + exS.period;
      baseTBusy[exSi * T + getTIdx(exS.teacherId)]++;
    }

    // 日別上限制約フラグを整数配列化
    var dailyLimit1 = new Uint8Array(C * S);
    for (var ci5 = 0; ci5 < C; ci5++) {
      var dm = classSpec[ci5].dailyMax1Subs;
      var dmKeys = Object.keys(dm);
      for (var dk = 0; dk < dmKeys.length; dk++) {
        dailyLimit1[ci5 * S + getSubIdx(dmKeys[dk])] = 1;
      }
    }

    var globalDeadline = Math.min(ctx.deadline, Date.now() + (budgetMs || 180));
    var maxRestarts = (budgetMs >= 160) ? 9 : 6;
    var maxPe = rules.maxSimultaneousPe;
    var checkSamePe = !!rules.sameGradePeNoOverlap;
    var checkArtExcl = (grade >= 5 && rules.artRoomMode === 'exclusive');

    for (var restart = 0; restart < maxRestarts; restart++) {
      if (Date.now() > globalDeadline) break;

      var tBusy = new Int16Array(baseTBusy);
      var peSame = new Int16Array(70);
      var peTot = new Int16Array(basePeTot);
      var artTot = new Int16Array(baseArtTot);
      var daySubCnt = new Int16Array(C * 2 * 5 * S);
      var gridSub = new Int16Array(C * 70);
      var gridT = new Int16Array(C * 70);
      gridSub.fill(-1);
      gridT.fill(-1);

      // 既配置（Stage1..4 + club + locked）をグリッドへ反映
      for (var ci6 = 0; ci6 < C; ci6++) {
        var cid6 = cids[ci6];
        for (var wk6 = 0; wk6 < 2; wk6++) {
          var wkS6 = wk6 === 0 ? 'A' : 'B';
          for (var d6 = 0; d6 < 5; d6++) {
            for (var p6 = 1; p6 <= plan.periods[grade][d6]; p6++) {
              var sl6 = plan.timetable[cid6][wkS6][d6][p6];
              if (!sl6) continue;
              var si6 = wk6 * 35 + d6 * 7 + p6;
              var subi6 = getSubIdx(sl6.subject);
              var ti6 = getTIdx(sl6.teacherId);
              gridSub[ci6 * 70 + si6] = subi6;
              gridT[ci6 * 70 + si6] = ti6;
              tBusy[si6 * T + ti6]++;
              daySubCnt[((ci6 * 2 + wk6) * 5 + d6) * S + subi6]++;
              if (subi6 === S_PE) { peSame[si6]++; peTot[si6]++; }
              if (subi6 === S_ART && grade >= 5) { artTot[si6]++; }
            }
          }
        }
      }

      // 今回のリスタート用に制約厳しい順・最小違反貪欲初期配置
      var itemPriority = {};
      itemPriority[S_PE] = 6; itemPriority[S_MATH] = 5; itemPriority[S_JP] = 4;
      itemPriority[S_WR] = 4; itemPriority[S_SOC] = 3; itemPriority[S_SCI] = 3;
      itemPriority[S_GS] = 2; itemPriority[S_MUS] = 2; itemPriority[S_ART] = 2;

      // 全クラスの共通アイテムと単週アイテムを重要度順に並べて貪欲配置
      var greedyTasks = [];
      var freeBothFlag = [];
      var freeAFlag = [];
      var freeBFlag = [];
      for (var ciG = 0; ciG < C; ciG++) {
        var spG = classSpec[ciG];
        var fb = new Uint8Array(35);
        for (var kb0 = 0; kb0 < spG.emptyBoth.length; kb0++) fb[spG.emptyBoth[kb0].d * 7 + spG.emptyBoth[kb0].pr] = 1;
        freeBothFlag.push(fb);
        var fa = new Uint8Array(35);
        for (var ka0 = 0; ka0 < spG.allSingleA.length; ka0++) fa[spG.allSingleA[ka0].d * 7 + spG.allSingleA[ka0].pr] = 1;
        freeAFlag.push(fa);
        var fbb = new Uint8Array(35);
        for (var kb1 = 0; kb1 < spG.allSingleB.length; kb1++) fbb[spG.allSingleB[kb1].d * 7 + spG.allSingleB[kb1].pr] = 1;
        freeBFlag.push(fbb);

        for (var m0 = 0; m0 < spG.comItems.length; m0++) {
          var itm0 = spG.comItems[m0];
          var subI0 = getSubIdx(itm0.subject);
          var hasUn0 = (ctx.unavail[itm0.teacherId] && Object.keys(ctx.unavail[itm0.teacherId]).length > 0) ? 3 : 0;
          greedyTasks.push({ kind: 'C', ci: ciG, subIdx: subI0, tIdx: getTIdx(itm0.teacherId), prio: (itemPriority[subI0] || 1) + hasUn0 + rng() * 0.4 });
        }
        for (var mA0 = 0; mA0 < spG.onlyAItems.length; mA0++) {
          var itmA0 = spG.onlyAItems[mA0];
          var subIA0 = getSubIdx(itmA0.subject);
          var hasUnA = (ctx.unavail[itmA0.teacherId] && Object.keys(ctx.unavail[itmA0.teacherId]).length > 0) ? 3 : 0;
          greedyTasks.push({ kind: 'A', ci: ciG, subIdx: subIA0, tIdx: getTIdx(itmA0.teacherId), prio: 10 + hasUnA + rng() * 0.4 });
        }
        for (var mB0 = 0; mB0 < spG.onlyBItems.length; mB0++) {
          var itmB0 = spG.onlyBItems[mB0];
          var subIB0 = getSubIdx(itmB0.subject);
          var hasUnB = (ctx.unavail[itmB0.teacherId] && Object.keys(ctx.unavail[itmB0.teacherId]).length > 0) ? 3 : 0;
          greedyTasks.push({ kind: 'B', ci: ciG, subIdx: subIB0, tIdx: getTIdx(itmB0.teacherId), prio: 10 + hasUnB + rng() * 0.4 });
        }
      }
      greedyTasks.sort(function (a, b) { return b.prio - a.prio; });

      function dayPenLocal(ci, wk, d) {
        var sp = classSpec[ci];
        var base = ((ci * 2 + wk) * 5 + d) * S;
        var p = 0;
        if (sp.mathMax1) {
          var mv = daySubCnt[base + S_MATH];
          if (mv > 1) p += (mv - 1) * 10;
        }
        if (sp.jpWrMax1) {
          var jv = daySubCnt[base + S_JP];
          var wv = daySubCnt[base + S_WR];
          if (sp.jwLimit === 1) {
            if (jv + wv > 1) p += (jv + wv - 1) * 10;
          } else {
            if (jv + wv > 2) p += (jv + wv - 2) * 10;
            if (wv > 1) p += (wv - 1) * 10;
          }
        }
        if (dailyLimit1[ci * S + S_SCI]) {
          var scv = daySubCnt[base + S_SCI];
          var sciLim = hasDoubleSciDay[ci][d] ? 2 : 1;
          if (scv > sciLim) p += (scv - sciLim) * 10;
        }
        var oneSubs = [S_SOC, S_PE, S_GS, S_LIFE, S_MUS, S_ETH, S_ACT, S_INT, S_JPM];
        for (var oi = 0; oi < oneSubs.length; oi++) {
          var sId = oneSubs[oi];
          if (dailyLimit1[ci * S + sId]) {
            var cnt = daySubCnt[base + sId];
            if (cnt > 1) p += (cnt - 1) * 7;
          }
        }
        return p;
      }

      for (var giT = 0; giT < greedyTasks.length; giT++) {
        var gt = greedyTasks[giT];
        var gCi = gt.ci, gSub = gt.subIdx, gT = gt.tIdx;
        var spGt = classSpec[gCi];
        var candList = gt.kind === 'C' ? spGt.emptyBoth : (gt.kind === 'A' ? spGt.allSingleA : spGt.allSingleB);
        var flagArr = gt.kind === 'C' ? freeBothFlag[gCi] : (gt.kind === 'A' ? freeAFlag[gCi] : freeBFlag[gCi]);
        var bestPos = null, bestScore = 1e9;
        for (var li0 = 0; li0 < candList.length; li0++) {
          var pos0 = candList[li0];
          var dp0 = pos0.d * 7 + pos0.pr;
          if (!flagArr[dp0]) continue;
          var sc0 = rng() * 0.5;
          if (tUnavail[dp0 * T + gT]) sc0 += 100;
          if (gt.kind === 'C') {
            var sA0 = dp0, sB0 = 35 + dp0;
            if (tBusy[sA0 * T + gT] > 0) sc0 += 20;
            if (tBusy[sB0 * T + gT] > 0) sc0 += 20;
            if (gSub === S_PE) {
              if ((checkSamePe && (peSame[sA0] > 0 || peSame[sB0] > 0)) || peTot[sA0] >= maxPe || peTot[sB0] >= maxPe) sc0 += 20;
            }
            if (checkArtExcl && gSub === S_ART && (artTot[sA0] > 0 || artTot[sB0] > 0)) sc0 += 30;
            daySubCnt[((gCi * 2 + 0) * 5 + pos0.d) * S + gSub]++;
            daySubCnt[((gCi * 2 + 1) * 5 + pos0.d) * S + gSub]++;
            sc0 += (dayPenLocal(gCi, 0, pos0.d) + dayPenLocal(gCi, 1, pos0.d)) * 2;
            daySubCnt[((gCi * 2 + 0) * 5 + pos0.d) * S + gSub]--;
            daySubCnt[((gCi * 2 + 1) * 5 + pos0.d) * S + gSub]--;
            // 自クラス空き温存ボーナス
            var selfT = getTIdx(spGt.cid);
            if (gT !== selfT && tBusy[sA0 * T + selfT] > 0) sc0 -= 3;
          } else {
            var wkG = gt.kind === 'A' ? 0 : 1;
            var sW0 = wkG * 35 + dp0;
            if (tBusy[sW0 * T + gT] > 0) sc0 += 20;
            if (gSub === S_PE && ((checkSamePe && peSame[sW0] > 0) || peTot[sW0] >= maxPe)) sc0 += 20;
            daySubCnt[((gCi * 2 + wkG) * 5 + pos0.d) * S + gSub]++;
            sc0 += dayPenLocal(gCi, wkG, pos0.d) * 2;
            daySubCnt[((gCi * 2 + wkG) * 5 + pos0.d) * S + gSub]--;
          }
          if (sc0 < bestScore) { bestScore = sc0; bestPos = pos0; }
        }
        var dpSel = bestPos.d * 7 + bestPos.pr;
        flagArr[dpSel] = 0;
        if (gt.kind === 'C') {
          for (var w7 = 0; w7 < 2; w7++) {
            var si7 = w7 * 35 + dpSel;
            gridSub[gCi * 70 + si7] = gSub;
            gridT[gCi * 70 + si7] = gT;
            tBusy[si7 * T + gT]++;
            daySubCnt[((gCi * 2 + w7) * 5 + bestPos.d) * S + gSub]++;
            if (gSub === S_PE) { peSame[si7]++; peTot[si7]++; }
            if (gSub === S_ART) artTot[si7]++;
          }
        } else {
          var wkG2 = gt.kind === 'A' ? 0 : 1;
          var siW = wkG2 * 35 + dpSel;
          gridSub[gCi * 70 + siW] = gSub;
          gridT[gCi * 70 + siW] = gT;
          tBusy[siW * T + gT]++;
          daySubCnt[((gCi * 2 + wkG2) * 5 + bestPos.d) * S + gSub]++;
          if (gSub === S_PE) { peSame[siW]++; peTot[siW]++; }
          if (gSub === S_ART) artTot[siW]++;
        }
      }

      var curPen = 0;
      for (var iT = 0; iT < 70 * T; iT++) if (tBusy[iT] > 1) curPen += (tBusy[iT] - 1) * 12;
      for (var siP = 0; siP < 70; siP++) {
        if (checkSamePe && peSame[siP] > 1) curPen += (peSame[siP] - 1) * 12;
        if (peTot[siP] > maxPe) curPen += (peTot[siP] - maxPe) * 12;
        if (checkArtExcl && artTot[siP] > 1) curPen += (artTot[siP] - 1) * 20;
      }
      for (var ciP = 0; ciP < C; ciP++) {
        for (var wkP = 0; wkP < 2; wkP++) {
          for (var dP = 0; dP < 5; dP++) curPen += dayPenLocal(ciP, wkP, dP);
        }
        for (var siU = 0; siU < 70; siU++) {
          var tiU = gridT[ciP * 70 + siU];
          if (tiU >= 0) {
            var dpU = siU >= 35 ? (siU - 35) : siU;
            if (tUnavail[dpU * T + tiU]) curPen += 25;
          }
        }
      }

      function evalCommonDelta(ci, d1, pr1, d2, pr2) {
        var siA1 = d1 * 7 + pr1, siA2 = d2 * 7 + pr2;
        var sub1 = gridSub[ci * 70 + siA1], sub2 = gridSub[ci * 70 + siA2];
        var t1 = gridT[ci * 70 + siA1], t2 = gridT[ci * 70 + siA2];
        if (sub1 === sub2 && t1 === t2) return 0;

        var before = dayPenLocal(ci, 0, d1) + dayPenLocal(ci, 1, d1);
        if (d1 !== d2) before += dayPenLocal(ci, 0, d2) + dayPenLocal(ci, 1, d2);
        if (tUnavail[siA1 * T + t1]) before += 50;
        if (tUnavail[siA2 * T + t2]) before += 50;

        for (var wk = 0; wk < 2; wk++) {
          var s1 = wk * 35 + siA1, s2 = wk * 35 + siA2;
          if (t1 !== t2) {
            var b1 = tBusy[s1 * T + t1], b1n = tBusy[s1 * T + t2];
            var b2 = tBusy[s2 * T + t2], b2n = tBusy[s2 * T + t1];
            if (b1 > 1) before += (b1 - 1) * 12;
            if (b1n > 1) before += (b1n - 1) * 12;
            if (b2 > 1) before += (b2 - 1) * 12;
            if (b2n > 1) before += (b2n - 1) * 12;
          }
          if ((sub1 === S_PE) !== (sub2 === S_PE)) {
            if (checkSamePe && peSame[s1] > 1) before += (peSame[s1] - 1) * 12;
            if (peTot[s1] > maxPe) before += (peTot[s1] - maxPe) * 12;
            if (checkSamePe && peSame[s2] > 1) before += (peSame[s2] - 1) * 12;
            if (peTot[s2] > maxPe) before += (peTot[s2] - maxPe) * 12;
          }
          if (checkArtExcl && ((sub1 === S_ART) !== (sub2 === S_ART))) {
            if (artTot[s1] > 1) before += (artTot[s1] - 1) * 20;
            if (artTot[s2] > 1) before += (artTot[s2] - 1) * 20;
          }
        }

        for (var wk2 = 0; wk2 < 2; wk2++) {
          var s1b = wk2 * 35 + siA1, s2b = wk2 * 35 + siA2;
          daySubCnt[((ci * 2 + wk2) * 5 + d1) * S + sub1]--;
          daySubCnt[((ci * 2 + wk2) * 5 + d1) * S + sub2]++;
          daySubCnt[((ci * 2 + wk2) * 5 + d2) * S + sub2]--;
          daySubCnt[((ci * 2 + wk2) * 5 + d2) * S + sub1]++;
          if (t1 !== t2) {
            tBusy[s1b * T + t1]--; tBusy[s1b * T + t2]++;
            tBusy[s2b * T + t2]--; tBusy[s2b * T + t1]++;
          }
          if (sub1 === S_PE && sub2 !== S_PE) { peSame[s1b]--; peTot[s1b]--; peSame[s2b]++; peTot[s2b]++; }
          else if (sub2 === S_PE && sub1 !== S_PE) { peSame[s2b]--; peTot[s2b]--; peSame[s1b]++; peTot[s1b]++; }
          if (sub1 === S_ART && sub2 !== S_ART) { artTot[s1b]--; artTot[s2b]++; }
          else if (sub2 === S_ART && sub1 !== S_ART) { artTot[s2b]--; artTot[s1b]++; }
        }

        var after = dayPenLocal(ci, 0, d1) + dayPenLocal(ci, 1, d1);
        if (d1 !== d2) after += dayPenLocal(ci, 0, d2) + dayPenLocal(ci, 1, d2);
        if (tUnavail[siA1 * T + t2]) after += 50;
        if (tUnavail[siA2 * T + t1]) after += 50;

        for (var wk3 = 0; wk3 < 2; wk3++) {
          var s1c = wk3 * 35 + siA1, s2c = wk3 * 35 + siA2;
          if (t1 !== t2) {
            var a1 = tBusy[s1c * T + t1], a1n = tBusy[s1c * T + t2];
            var a2 = tBusy[s2c * T + t2], a2n = tBusy[s2c * T + t1];
            if (a1 > 1) after += (a1 - 1) * 12;
            if (a1n > 1) after += (a1n - 1) * 12;
            if (a2 > 1) after += (a2 - 1) * 12;
            if (a2n > 1) after += (a2n - 1) * 12;
          }
          if ((sub1 === S_PE) !== (sub2 === S_PE)) {
            if (checkSamePe && peSame[s1c] > 1) after += (peSame[s1c] - 1) * 12;
            if (peTot[s1c] > maxPe) after += (peTot[s1c] - maxPe) * 12;
            if (checkSamePe && peSame[s2c] > 1) after += (peSame[s2c] - 1) * 12;
            if (peTot[s2c] > maxPe) after += (peTot[s2c] - maxPe) * 12;
          }
          if (checkArtExcl && ((sub1 === S_ART) !== (sub2 === S_ART))) {
            if (artTot[s1c] > 1) after += (artTot[s1c] - 1) * 20;
            if (artTot[s2c] > 1) after += (artTot[s2c] - 1) * 20;
          }
        }

        for (var wk4 = 0; wk4 < 2; wk4++) {
          var s1d = wk4 * 35 + siA1, s2d = wk4 * 35 + siA2;
          daySubCnt[((ci * 2 + wk4) * 5 + d1) * S + sub2]--;
          daySubCnt[((ci * 2 + wk4) * 5 + d1) * S + sub1]++;
          daySubCnt[((ci * 2 + wk4) * 5 + d2) * S + sub1]--;
          daySubCnt[((ci * 2 + wk4) * 5 + d2) * S + sub2]++;
          if (t1 !== t2) {
            tBusy[s1d * T + t2]--; tBusy[s1d * T + t1]++;
            tBusy[s2d * T + t1]--; tBusy[s2d * T + t2]++;
          }
          if (sub1 === S_PE && sub2 !== S_PE) { peSame[s2d]--; peTot[s2d]--; peSame[s1d]++; peTot[s1d]++; }
          else if (sub2 === S_PE && sub1 !== S_PE) { peSame[s1d]--; peTot[s1d]--; peSame[s2d]++; peTot[s2d]++; }
          if (sub1 === S_ART && sub2 !== S_ART) { artTot[s2d]--; artTot[s1d]++; }
          else if (sub2 === S_ART && sub1 !== S_ART) { artTot[s1d]--; artTot[s2d]++; }
        }

        return after - before;
      }

      function applyCommonSwap(ci, d1, pr1, d2, pr2) {
        var siA1 = d1 * 7 + pr1, siA2 = d2 * 7 + pr2;
        var sub1 = gridSub[ci * 70 + siA1], sub2 = gridSub[ci * 70 + siA2];
        var t1 = gridT[ci * 70 + siA1], t2 = gridT[ci * 70 + siA2];
        for (var wk = 0; wk < 2; wk++) {
          var s1 = wk * 35 + siA1, s2 = wk * 35 + siA2;
          gridSub[ci * 70 + s1] = sub2; gridSub[ci * 70 + s2] = sub1;
          gridT[ci * 70 + s1] = t2; gridT[ci * 70 + s2] = t1;
          daySubCnt[((ci * 2 + wk) * 5 + d1) * S + sub1]--;
          daySubCnt[((ci * 2 + wk) * 5 + d1) * S + sub2]++;
          daySubCnt[((ci * 2 + wk) * 5 + d2) * S + sub2]--;
          daySubCnt[((ci * 2 + wk) * 5 + d2) * S + sub1]++;
          if (t1 !== t2) { tBusy[s1 * T + t1]--; tBusy[s1 * T + t2]++; tBusy[s2 * T + t2]--; tBusy[s2 * T + t1]++; }
          if (sub1 === S_PE && sub2 !== S_PE) { peSame[s1]--; peTot[s1]--; peSame[s2]++; peTot[s2]++; }
          else if (sub2 === S_PE && sub1 !== S_PE) { peSame[s2]--; peTot[s2]--; peSame[s1]++; peTot[s1]++; }
          if (sub1 === S_ART && sub2 !== S_ART) { artTot[s1]--; artTot[s2]++; }
          else if (sub2 === S_ART && sub1 !== S_ART) { artTot[s2]--; artTot[s1]++; }
        }
      }

      function evalSingleDelta(ci, wk, d1, pr1, d2, pr2) {
        var s1 = wk * 35 + d1 * 7 + pr1, s2 = wk * 35 + d2 * 7 + pr2;
        var sub1 = gridSub[ci * 70 + s1], sub2 = gridSub[ci * 70 + s2];
        var t1 = gridT[ci * 70 + s1], t2 = gridT[ci * 70 + s2];
        if (sub1 === sub2 && t1 === t2) return 0;

        var before = dayPenLocal(ci, wk, d1) + (d1 !== d2 ? dayPenLocal(ci, wk, d2) : 0);
        if (tUnavail[(d1 * 7 + pr1) * T + t1]) before += 25;
        if (tUnavail[(d2 * 7 + pr2) * T + t2]) before += 25;
        if (t1 !== t2) {
          if (tBusy[s1 * T + t1] > 1) before += (tBusy[s1 * T + t1] - 1) * 12;
          if (tBusy[s1 * T + t2] > 1) before += (tBusy[s1 * T + t2] - 1) * 12;
          if (tBusy[s2 * T + t2] > 1) before += (tBusy[s2 * T + t2] - 1) * 12;
          if (tBusy[s2 * T + t1] > 1) before += (tBusy[s2 * T + t1] - 1) * 12;
        }
        if ((sub1 === S_PE) !== (sub2 === S_PE)) {
          if (checkSamePe && peSame[s1] > 1) before += (peSame[s1] - 1) * 12;
          if (peTot[s1] > maxPe) before += (peTot[s1] - maxPe) * 12;
          if (checkSamePe && peSame[s2] > 1) before += (peSame[s2] - 1) * 12;
          if (peTot[s2] > maxPe) before += (peTot[s2] - maxPe) * 12;
        }
        if (checkArtExcl && ((sub1 === S_ART) !== (sub2 === S_ART))) {
          if (artTot[s1] > 1) before += (artTot[s1] - 1) * 20;
          if (artTot[s2] > 1) before += (artTot[s2] - 1) * 20;
        }

        daySubCnt[((ci * 2 + wk) * 5 + d1) * S + sub1]--; daySubCnt[((ci * 2 + wk) * 5 + d1) * S + sub2]++;
        daySubCnt[((ci * 2 + wk) * 5 + d2) * S + sub2]--; daySubCnt[((ci * 2 + wk) * 5 + d2) * S + sub1]++;
        if (t1 !== t2) { tBusy[s1 * T + t1]--; tBusy[s1 * T + t2]++; tBusy[s2 * T + t2]--; tBusy[s2 * T + t1]++; }
        if (sub1 === S_PE && sub2 !== S_PE) { peSame[s1]--; peTot[s1]--; peSame[s2]++; peTot[s2]++; }
        else if (sub2 === S_PE && sub1 !== S_PE) { peSame[s2]--; peTot[s2]--; peSame[s1]++; peTot[s1]++; }
        if (sub1 === S_ART && sub2 !== S_ART) { artTot[s1]--; artTot[s2]++; }
        else if (sub2 === S_ART && sub1 !== S_ART) { artTot[s2]--; artTot[s1]++; }

        var after = dayPenLocal(ci, wk, d1) + (d1 !== d2 ? dayPenLocal(ci, wk, d2) : 0);
        if (tUnavail[(d1 * 7 + pr1) * T + t2]) after += 25;
        if (tUnavail[(d2 * 7 + pr2) * T + t1]) after += 25;
        if (t1 !== t2) {
          if (tBusy[s1 * T + t1] > 1) after += (tBusy[s1 * T + t1] - 1) * 12;
          if (tBusy[s1 * T + t2] > 1) after += (tBusy[s1 * T + t2] - 1) * 12;
          if (tBusy[s2 * T + t2] > 1) after += (tBusy[s2 * T + t2] - 1) * 12;
          if (tBusy[s2 * T + t1] > 1) after += (tBusy[s2 * T + t1] - 1) * 12;
        }
        if ((sub1 === S_PE) !== (sub2 === S_PE)) {
          if (checkSamePe && peSame[s1] > 1) after += (peSame[s1] - 1) * 12;
          if (peTot[s1] > maxPe) after += (peTot[s1] - maxPe) * 12;
          if (checkSamePe && peSame[s2] > 1) after += (peSame[s2] - 1) * 12;
          if (peTot[s2] > maxPe) after += (peTot[s2] - maxPe) * 12;
        }
        if (checkArtExcl && ((sub1 === S_ART) !== (sub2 === S_ART))) {
          if (artTot[s1] > 1) after += (artTot[s1] - 1) * 20;
          if (artTot[s2] > 1) after += (artTot[s2] - 1) * 20;
        }

        daySubCnt[((ci * 2 + wk) * 5 + d1) * S + sub2]--; daySubCnt[((ci * 2 + wk) * 5 + d1) * S + sub1]++;
        daySubCnt[((ci * 2 + wk) * 5 + d2) * S + sub1]--; daySubCnt[((ci * 2 + wk) * 5 + d2) * S + sub2]++;
        if (t1 !== t2) { tBusy[s1 * T + t2]--; tBusy[s1 * T + t1]++; tBusy[s2 * T + t1]--; tBusy[s2 * T + t2]++; }
        if (sub1 === S_PE && sub2 !== S_PE) { peSame[s2]--; peTot[s2]--; peSame[s1]++; peTot[s1]++; }
        else if (sub2 === S_PE && sub1 !== S_PE) { peSame[s1]--; peTot[s1]--; peSame[s2]++; peTot[s2]++; }
        if (sub1 === S_ART && sub2 !== S_ART) { artTot[s2]--; artTot[s1]++; }
        else if (sub2 === S_ART && sub1 !== S_ART) { artTot[s1]--; artTot[s2]++; }

        return after - before;
      }

      function applySingleSwap(ci, wk, d1, pr1, d2, pr2) {
        var s1 = wk * 35 + d1 * 7 + pr1, s2 = wk * 35 + d2 * 7 + pr2;
        var sub1 = gridSub[ci * 70 + s1], sub2 = gridSub[ci * 70 + s2];
        var t1 = gridT[ci * 70 + s1], t2 = gridT[ci * 70 + s2];
        gridSub[ci * 70 + s1] = sub2; gridSub[ci * 70 + s2] = sub1;
        gridT[ci * 70 + s1] = t2; gridT[ci * 70 + s2] = t1;
        daySubCnt[((ci * 2 + wk) * 5 + d1) * S + sub1]--; daySubCnt[((ci * 2 + wk) * 5 + d1) * S + sub2]++;
        daySubCnt[((ci * 2 + wk) * 5 + d2) * S + sub2]--; daySubCnt[((ci * 2 + wk) * 5 + d2) * S + sub1]++;
        if (t1 !== t2) { tBusy[s1 * T + t1]--; tBusy[s1 * T + t2]++; tBusy[s2 * T + t2]--; tBusy[s2 * T + t1]++; }
        if (sub1 === S_PE && sub2 !== S_PE) { peSame[s1]--; peTot[s1]--; peSame[s2]++; peTot[s2]++; }
        else if (sub2 === S_PE && sub1 !== S_PE) { peSame[s2]--; peTot[s2]--; peSame[s1]++; peTot[s1]++; }
        if (sub1 === S_ART && sub2 !== S_ART) { artTot[s1]--; artTot[s2]++; }
        else if (sub2 === S_ART && sub1 !== S_ART) { artTot[s2]--; artTot[s1]++; }
      }

      // 全スワップ候補のフラットテーブル作成 (1循環で超高速チェック)
      var allMoveEntries = [];
      for (var ciM = 0; ciM < C; ciM++) {
        var spM = classSpec[ciM];
        for (var km1 = 0; km1 < spM.emptyBoth.length; km1++) allMoveEntries.push({ kind: 'C', ci: ciM, pos: spM.emptyBoth[km1] });
        if (spM.allSingleA.length >= 2) {
          for (var km2 = 0; km2 < spM.allSingleA.length; km2++) allMoveEntries.push({ kind: 'A', ci: ciM, pos: spM.allSingleA[km2] });
        }
        if (spM.allSingleB.length >= 2) {
          for (var km3 = 0; km3 < spM.allSingleB.length; km3++) allMoveEntries.push({ kind: 'B', ci: ciM, pos: spM.allSingleB[km3] });
        }
      }
      var M = allMoveEntries.length;

      var restartDeadline = Math.min(globalDeadline, Date.now() + (budgetMs >= 160 ? 35 : 28));
      var noImprove = 0;
      var scanCursor = 0;
      for (var step = 0; step < 15000 && curPen > 0; step++) {
        if ((step & 127) === 0 && Date.now() > restartDeadline) break;
        if (noImprove > 600 || M === 0) break;

        // ランダム位置から循環走査して最初の bad セルを見つける（O(1)平均）
        var pk = null;
        var startScan = (scanCursor + Math.floor(rng() * Math.min(5, M))) % M;
        for (var off = 0; off < M; off++) {
          var idxM = (startScan + off) % M;
          var ent = allMoveEntries[idxM];
          var ciB = ent.ci, pb = ent.pos;
          if (ent.kind === 'C') {
            var sA = pb.d * 7 + pb.pr, sB = 35 + sA;
            var tB = gridT[ciB * 70 + sA], subB = gridSub[ciB * 70 + sA];
            if (tBusy[sA * T + tB] > 1 || tBusy[sB * T + tB] > 1 || tUnavail[sA * T + tB] ||
                (subB === S_PE && ((checkSamePe && (peSame[sA] > 1 || peSame[sB] > 1)) || peTot[sA] > maxPe || peTot[sB] > maxPe)) ||
                (checkArtExcl && subB === S_ART && (artTot[sA] > 1 || artTot[sB] > 1)) ||
                dayPenLocal(ciB, 0, pb.d) > 0 || dayPenLocal(ciB, 1, pb.d) > 0) {
              pk = ent;
              scanCursor = (idxM + 1) % M;
              break;
            }
          } else if (ent.kind === 'A') {
            var sA1 = pb.d * 7 + pb.pr;
            var tA1 = gridT[ciB * 70 + sA1], subA1 = gridSub[ciB * 70 + sA1];
            if (tBusy[sA1 * T + tA1] > 1 || tUnavail[sA1 * T + tA1] ||
                (subA1 === S_PE && ((checkSamePe && peSame[sA1] > 1) || peTot[sA1] > maxPe)) ||
                dayPenLocal(ciB, 0, pb.d) > 0) {
              pk = ent;
              scanCursor = (idxM + 1) % M;
              break;
            }
          } else {
            var sB2 = 35 + pb.d * 7 + pb.pr;
            var tB2 = gridT[ciB * 70 + sB2], subB2 = gridSub[ciB * 70 + sB2];
            if (tBusy[sB2 * T + tB2] > 1 || tUnavail[(pb.d * 7 + pb.pr) * T + tB2] ||
                (subB2 === S_PE && ((checkSamePe && peSame[sB2] > 1) || peTot[sB2] > maxPe)) ||
                dayPenLocal(ciB, 1, pb.d) > 0) {
              pk = ent;
              scanCursor = (idxM + 1) % M;
              break;
            }
          }
        }
        if (!pk) break;

        var spPick = classSpec[pk.ci];
        var list = pk.kind === 'C' ? spPick.emptyBoth : (pk.kind === 'A' ? spPick.allSingleA : spPick.allSingleB);
        var bestD = 1e9, bestCands = [];
        for (var li = 0; li < list.length; li++) {
          var p2 = list[li];
          if (p2.d === pk.pos.d && p2.pr === pk.pos.pr) continue;
          var dlt = pk.kind === 'C'
            ? evalCommonDelta(pk.ci, pk.pos.d, pk.pos.pr, p2.d, p2.pr)
            : evalSingleDelta(pk.ci, pk.kind === 'A' ? 0 : 1, pk.pos.d, pk.pos.pr, p2.d, p2.pr);
          if (dlt < bestD) { bestD = dlt; bestCands = [p2]; }
          else if (dlt === bestD) bestCands.push(p2);
        }

        if (bestCands.length > 0 && (bestD < 0 || (bestD === 0 && rng() < 0.88))) {
          var chosen = bestCands[Math.floor(rng() * bestCands.length)];
          if (pk.kind === 'C') applyCommonSwap(pk.ci, pk.pos.d, pk.pos.pr, chosen.d, chosen.pr);
          else applySingleSwap(pk.ci, pk.kind === 'A' ? 0 : 1, pk.pos.d, pk.pos.pr, chosen.d, chosen.pr);
          curPen += bestD;
          if (bestD < 0) noImprove = 0; else noImprove++;
        } else {
          noImprove++;
          // 大キック（同じクラスまたはランダムに2組スワップして局所解脱出）
          if (list.length >= 2) {
            var rk = list[Math.floor(rng() * list.length)];
            if (rk.d !== pk.pos.d || rk.pr !== pk.pos.pr) {
              var rdlt = pk.kind === 'C'
                ? evalCommonDelta(pk.ci, pk.pos.d, pk.pos.pr, rk.d, rk.pr)
                : evalSingleDelta(pk.ci, pk.kind === 'A' ? 0 : 1, pk.pos.d, pk.pos.pr, rk.d, rk.pr);
              if (pk.kind === 'C') applyCommonSwap(pk.ci, pk.pos.d, pk.pos.pr, rk.d, rk.pr);
              else applySingleSwap(pk.ci, pk.kind === 'A' ? 0 : 1, pk.pos.d, pk.pos.pr, rk.d, rk.pr);
              curPen += rdlt;
            }
          }
        }
      }

      if (curPen === 0) {
        for (var ciF = 0; ciF < C; ciF++) {
          var spF = classSpec[ciF];
          for (var kf1 = 0; kf1 < spF.emptyBoth.length; kf1++) {
            var pf1 = spF.emptyBoth[kf1];
            var siF1 = pf1.d * 7 + pf1.pr;
            var sbF1 = subNames[gridSub[ciF * 70 + siF1]];
            var tF1 = tNames[gridT[ciF * 70 + siF1]];
            if (sbF1 === '__empty__') continue;
            placeSlot(plan, spF.cid, 'A', pf1.d, pf1.pr, sbF1, tF1, stage, undoAll);
            placeSlot(plan, spF.cid, 'B', pf1.d, pf1.pr, sbF1, tF1, stage, undoAll);
          }
          for (var kf2 = 0; kf2 < spF.allSingleA.length; kf2++) {
            var pf2 = spF.allSingleA[kf2];
            var siF2 = pf2.d * 7 + pf2.pr;
            if (subNames[gridSub[ciF * 70 + siF2]] === '__empty__') continue;
            placeSlot(plan, spF.cid, 'A', pf2.d, pf2.pr, subNames[gridSub[ciF * 70 + siF2]], tNames[gridT[ciF * 70 + siF2]], stage, undoAll);
          }
          for (var kf3 = 0; kf3 < spF.allSingleB.length; kf3++) {
            var pf3 = spF.allSingleB[kf3];
            var siF3 = 35 + pf3.d * 7 + pf3.pr;
            if (subNames[gridSub[ciF * 70 + siF3]] === '__empty__') continue;
            placeSlot(plan, spF.cid, 'B', pf3.d, pf3.pr, subNames[gridSub[ciF * 70 + siF3]], tNames[gridT[ciF * 70 + siF3]], stage, undoAll);
          }
        }
        return true;
      }
    }

    return false;
  }

  function solveStage5(ctx) {
    var undo = [];
    var b5 = gradeHasHomeroomUnavail(ctx.plan, 6) ? 180 : 110;
    if (!placeFixedAndDoublesForGrade(ctx, 6, 5, undo) || !solveGradeMinConflicts(ctx, 6, 5, undo, b5)) {
      rollbackUndo(ctx.plan, undo);
      return { ok: false, reason: '6年生の教科担任制・担任教科の配置に失敗しました。' };
    }
    return { ok: true };
  }

  function solveStage6(ctx) {
    var undo = [];
    var b6 = gradeHasHomeroomUnavail(ctx.plan, 5) ? 180 : 110;
    if (!placeFixedAndDoublesForGrade(ctx, 5, 6, undo) || !solveGradeMinConflicts(ctx, 5, 6, undo, b6)) {
      rollbackUndo(ctx.plan, undo);
      return { ok: false, reason: '5年生の教科担任制・担任教科の配置に失敗しました。' };
    }
    return { ok: true };
  }

  function solveStage7(ctx) {
    var undo = [];
    var grades = [4, 3, 2, 1];
    for (var i = 0; i < grades.length; i++) {
      var gr = grades[i];
      if ((ctx.plan.counts[gr] || 0) === 0) continue;
      if (!placeFixedAndDoublesForGrade(ctx, gr, 7, undo) || !solveGradeMinConflicts(ctx, gr, 7, undo, gr === 4 ? 85 : 45)) {
        rollbackUndo(ctx.plan, undo);
        return { ok: false, reason: gr + '年生の全教科配置に失敗しました（体育上限・図工室・教員重複条件を確認してください）。' };
      }
    }
    return { ok: true };
  }

  // =========================================================================
  // 8. クリア・マルチスタート実行 (solveStage / solveAll)
  // =========================================================================
  function clearUnlocked(rawPlan, fromStage) {
    var io = getIO();
    var plan = io.normalizePlan(rawPlan);
    var minStage = (fromStage == null) ? 1 : parseInt(fromStage, 10);

    for (var g = 1; g <= 6; g++) {
      for (var c = 1; c <= plan.counts[g]; c++) {
        var cid = g + '-' + c;
        var wks = ['A', 'B'];
        for (var wi = 0; wi < 2; wi++) {
          var wk = wks[wi];
          for (var d = 0; d < 5; d++) {
            for (var p = 1; p <= plan.periods[g][d]; p++) {
              var sl = plan.timetable[cid][wk][d][p];
              if (sl && !sl.locked && ((sl.stage == null ? 99 : sl.stage) >= minStage)) {
                delete plan.timetable[cid][wk][d][p];
              }
            }
          }
        }
      }
    }

    var keptExtras = [];
    for (var ei = 0; ei < plan.extraSlots.length; ei++) {
      var ex = plan.extraSlots[ei];
      if (ex.locked || ((ex.stage == null ? 99 : ex.stage) < minStage)) {
        keptExtras.push(ex);
      }
    }
    plan.extraSlots = keptExtras;
    plan.completedStages = (plan.completedStages || []).filter(function (s) { return s < minStage; });
    return plan;
  }

  function runSingleStage(ctx, stage) {
    if (stage === 1) return solveStage1(ctx);
    if (stage === 2) return solveStage2(ctx);
    if (stage === 3) return solveStage3(ctx);
    if (stage === 4) return solveStage4(ctx);
    if (stage === 5) return solveStage5(ctx);
    if (stage === 6) return solveStage6(ctx);
    if (stage === 7) return solveStage7(ctx);
    return { ok: false, reason: '不明なステージ番号です: ' + stage };
  }

  // =========================================================================
  // 事前診断: 数学的に配置不可能な条件を検出し、日本語で理由を返す
  //   blocking: 確実に不可能（クラス時数＞コマ数 など）→ 探索前に停止
  //   hints:    探索失敗時に併記する「主な原因（推定）」
  // =========================================================================
  function diagnoseInfeasibility(plan) {
    var blocking = [];
    var hints = [];
    var rules = plan.rules || {};
    var specName = {};
    var specShort = {};
    var specUnavail = {};
    for (var s = 0; s < (plan.specialists || []).length; s++) {
      var sp = plan.specialists[s];
      specName[sp.id] = sp.name || sp.id;
      specShort[sp.id] = !!sp.shortTime;
      specUnavail[sp.id] = {};
      for (var ui = 0; ui < (sp.unavailable || []).length; ui++) {
        specUnavail[sp.id][sp.unavailable[ui].day + '-' + sp.unavailable[ui].period] = true;
      }
    }
    function fmt(n) { return (Math.round(n * 10) / 10).toString(); }
    var hrKeysD = Object.keys(plan.homeroomUnavailable || {});
    for (var hk0 = 0; hk0 < hrKeysD.length; hk0++) {
      var hArrD = plan.homeroomUnavailable[hrKeysD[hk0]] || [];
      if (!specUnavail[hrKeysD[hk0]]) specUnavail[hrKeysD[hk0]] = {};
      for (var hu0 = 0; hu0 < hArrD.length; hu0++) {
        specUnavail[hrKeysD[hk0]][hArrD[hu0].day + '-' + hArrD[hu0].period] = true;
      }
    }
    function tName(id) {
      if (specName[id]) return specName[id];
      var m = /^(\d)-(\d+)$/.exec(id);
      if (m) return m[1] + '年' + m[2] + '組担任';
      return id;
    }
    var tLoad = {};      // 専科ごとの週時数
    var tMaxP = {};      // 専科ごとの曜日別最大校時
    var totalPe = 0, totalMusic34Room = 0, totalArt56 = 0, art56AllShort = true, art56Count = 0, art56DoubleCount = 0;
    var artDoubleClassesBySpec = {};
    var maxPeriodsDay = [0, 0, 0, 0, 0];
    for (var g = 1; g <= 6; g++) {
      for (var c = 1; c <= (plan.counts[g] || 0); c++) {
        var cid = g + '-' + c;
        var h = plan.hours[cid] || {};
        var a = plan.assignments[cid] || {};
        var per = plan.periods[g] || [5, 5, 5, 5, 5];
        var slots = 0;
        for (var d = 0; d < 5; d++) {
          slots += per[d];
          if (per[d] > maxPeriodsDay[d]) maxPeriodsDay[d] = per[d];
        }
        var sum = 0, homeroomHours = 0;
        var hk = Object.keys(h);
        for (var k = 0; k < hk.length; k++) {
          var subj = hk[k];
          var hv = Number(h[subj]) || 0;
          if (hv <= 0) continue;
          sum += hv;
          var tid = a[subj] || cid;
          if (subj === 'club') continue;
          if (tid === cid) {
            homeroomHours += hv;
          }
          {
            tLoad[tid] = (tLoad[tid] || 0) + hv;
            if (!tMaxP[tid]) tMaxP[tid] = [0, 0, 0, 0, 0];
            for (var d2 = 0; d2 < 5; d2++) {
              if (per[d2] > tMaxP[tid][d2]) tMaxP[tid][d2] = per[d2];
            }
          }
          if (subj === 'pe') totalPe += hv;
          if (subj === 'music' && g >= 3) totalMusic34Room += hv;
          if (subj === 'art') {
            if (hv >= 1.49) {
              if (!artDoubleClassesBySpec[tid]) artDoubleClassesBySpec[tid] = [];
              artDoubleClassesBySpec[tid].push(cid);
            }
            if (g >= 5) {
              totalArt56 += hv;
              art56Count++;
              if (hv >= 1.49) art56DoubleCount++;
              if (!specShort[tid]) art56AllShort = false;
            }
          }
        }
        if (sum > slots + 1e-9) {
          blocking.push(g + '年' + c + '組: 授業時数の合計（週' + fmt(sum) + 'h）が授業コマ数（週' + slots + 'コマ）を超えています。各教科の時数か、曜日ごとの校時数を見直してください。');
        }
        // 担任の出張・研修で抜ける枠
        var hrUn = (plan.homeroomUnavailable && plan.homeroomUnavailable[cid]) || [];
        var hrUnCnt = 0;
        for (var hu = 0; hu < hrUn.length; hu++) {
          if (hrUn[hu].period <= per[hrUn[hu].day]) hrUnCnt++;
        }
        if (hrUnCnt > 0 && homeroomHours > slots - hrUnCnt + 1e-9) {
          blocking.push(g + '年' + c + '組: 担任が抜ける枠（' + hrUnCnt + 'コマ）を除くと、担任が受け持つ時数（週' + fmt(homeroomHours) + 'h）が入りきりません（最大' + (slots - hrUnCnt) + 'コマ）。専科・交換授業を増やしてください。');
        }
      }
    }
    // 専科の持ち時数 & 短時間勤務の図工2時間続き枠上限
    var tIds = Object.keys(tLoad);
    for (var ti = 0; ti < tIds.length; ti++) {
      var t = tIds[ti];
      var cap = 0;
      for (var d3 = 0; d3 < 5; d3++) {
        for (var p3 = 1; p3 <= tMaxP[t][d3]; p3++) {
          if (specUnavail[t] && specUnavail[t][d3 + '-' + p3]) continue;
          if (specShort[t] && (p3 === 1 || p3 >= 5)) continue;
          cap++;
        }
      }
      if (tLoad[t] > cap + 1e-9) {
        var nm = tName(t);
        blocking.push('「' + nm + '」の持ち時数（週' + fmt(tLoad[t]) + 'h）が、勤務可能なコマ数（週' + cap + 'コマ' + (specShort[t] ? '・短時間勤務は2〜4校時のみ' : '') + '）を超えています。担当クラスを他の先生に分けてください。');
      }
      if (specShort[t] && artDoubleClassesBySpec[t] && artDoubleClassesBySpec[t].length > 0) {
        var shortArtDays = 0;
        for (var da = 0; da < 5; da++) {
          if ((tMaxP[t][da] || 0) >= 4 && !(specUnavail[t] && (specUnavail[t][da + '-3'] || specUnavail[t][da + '-4']))) {
            shortArtDays++;
          }
        }
        if (artDoubleClassesBySpec[t].length > shortArtDays) {
          blocking.push('短時間勤務（2〜4校時のみ）の図工担当「' + tName(t) + '」が ' + artDoubleClassesBySpec[t].length + '学級の2時間続き図工を受け持っていますが、3・4校時ペアを取れる日数は週' + shortArtDays + '日（最大' + shortArtDays + '学級）です。担当クラスを分けてください。');
        }
      }
    }
    var weekSlots = maxPeriodsDay[0] + maxPeriodsDay[1] + maxPeriodsDay[2] + maxPeriodsDay[3] + maxPeriodsDay[4];
    // 音楽室
    if (!rules.musicTwoRooms && totalMusic34Room > weekSlots + 1e-9) {
      blocking.push('音楽室が1室の設定で、3〜6年の音楽が合計週' + fmt(totalMusic34Room) + 'hあり、音楽室の使用可能コマ（週' + weekSlots + 'コマ）を超えます。「音楽室2室」を有効にするか、音楽の時数を見直してください。');
    }
    // 図工室（5・6年 専用）
    if (rules.artRoomMode === 'exclusive' && art56Count > 0) {
      var artCap = 0;
      var avail56Art34Days = 0;
      for (var d4 = 0; d4 < 5; d4++) {
        var p4Max = Math.max(plan.counts[5] > 0 ? (plan.periods[5][d4] || 0) : 0, plan.counts[6] > 0 ? (plan.periods[6][d4] || 0) : 0);
        if (p4Max >= 4) avail56Art34Days++;
        for (var p4 = 1; p4 <= maxPeriodsDay[d4]; p4++) {
          if (art56AllShort && (p4 === 1 || p4 >= 5)) continue;
          artCap++;
        }
      }
      if (art56AllShort && art56DoubleCount > avail56Art34Days) {
        blocking.push('図工室を5・6年で同時に使えない設定（専用）かつ5・6年の図工担当が全員短時間勤務（2〜4校時のみ）のため、2時間続き図工に使える[3・4校時]枠は週' + avail56Art34Days + '学級分しかなく、' + art56DoubleCount + '学級は入りきりません。図工室の設定を「同時使用可」にするか、通常勤務の教員へ分担してください。');
      } else if (totalArt56 > artCap + 1e-9) {
        blocking.push('図工室を5・6年で同時に使えない設定（専用）で、5・6年の図工が合計週' + fmt(totalArt56) + 'hあり、図工室のコマ（週' + artCap + 'コマ' + (art56AllShort ? '・短時間勤務の先生のため2〜4校時のみ' : '') + '）に入りきりません。図工室の設定を「同時使用可」にするか、担当を見直してください。');
      } else if (art56AllShort && totalArt56 > artCap * 0.8) {
        hints.push('5・6年の図工は短時間勤務の先生が担当しており、図工室の使用可能コマ（週' + artCap + 'コマ）に対して時数（週' + fmt(totalArt56) + 'h）がかなり詰まっています。');
      }
    }
    // 体育（同時実施上限：低学年は5校時制・高学年木6はクラブ等のため実際に体育を置ける枠数で判定）
    var peAvailSlots = 0;
    for (var dp0 = 0; dp0 < 5; dp0++) {
      for (var pp0 = 1; pp0 <= maxPeriodsDay[dp0]; pp0++) {
        var anyClassCanPe = false;
        for (var gp0 = 1; gp0 <= 6 && !anyClassCanPe; gp0++) {
          for (var cp0 = 1; cp0 <= (plan.counts[gp0] || 0); cp0++) {
            var cidp0 = gp0 + '-' + cp0;
            if (((plan.hours[cidp0] && plan.hours[cidp0].pe) || 0) <= 0) continue;
            if (pp0 > (plan.periods[gp0][dp0] || 0)) continue;
            if (gp0 >= 4 && dp0 === 3 && pp0 === 6 && ((plan.hours[cidp0] && plan.hours[cidp0].club) || 0) > 0) continue;
            anyClassCanPe = true;
            break;
          }
        }
        if (anyClassCanPe) peAvailSlots++;
      }
    }
    var maxPe = Number(rules.maxSimultaneousPe) || 0;
    if (maxPe > 0 && totalPe > maxPe * peAvailSlots + 1e-9) {
      blocking.push('体育の同時実施上限（' + maxPe + 'クラス）では、全校の体育（週' + fmt(totalPe) + 'h）が入りきりません（クラブ等を除く最大 ' + maxPe + '×' + peAvailSlots + '=' + (maxPe * peAvailSlots) + 'コマ）。上限を増やしてください。');
    } else if (maxPe > 0 && totalPe > maxPe * peAvailSlots * 0.9) {
      hints.push('体育の同時実施上限（' + maxPe + 'クラス）に対して全校の体育時数（週' + fmt(totalPe) + 'h）がほぼ上限いっぱいです（最大' + (maxPe * peAvailSlots) + 'コマ）。');
    }
    // 専科の詰まり具合（ヒント）
    for (var tj = 0; tj < tIds.length; tj++) {
      var t2 = tIds[tj];
      if (!specName[t2]) continue;
      var cap2 = 0;
      for (var d5 = 0; d5 < 5; d5++) {
        for (var p5 = 1; p5 <= tMaxP[t2][d5]; p5++) {
          if (specUnavail[t2] && specUnavail[t2][d5 + '-' + p5]) continue;
          if (specShort[t2] && (p5 === 1 || p5 >= 5)) continue;
          cap2++;
        }
      }
      if (tLoad[t2] <= cap2 && tLoad[t2] > cap2 * 0.9) {
        hints.push('「' + tName(t2) + '」の持ち時数（週' + fmt(tLoad[t2]) + 'h）が勤務可能コマ（週' + cap2 + 'コマ）のほぼ上限です。');
      }
    }
    // 同学年担任の同時不在 vs 外部専科人数（鳩の巣原理）
    var dNamesDiag = ['月', '火', '水', '木', '金'];
    for (var gd = 1; gd <= 6; gd++) {
      var nc = plan.counts[gd] || 0;
      if (nc < 2) continue;
      var extSetG = {};
      var surplusClsG = 0;
      var hasHrUnG = false;
      for (var cd = 1; cd <= nc; cd++) {
        var cidD = gd + '-' + cd;
        if (plan.homeroomUnavailable && plan.homeroomUnavailable[cidD] && plan.homeroomUnavailable[cidD].length > 0) hasHrUnG = true;
        var hD = plan.hours[cidD] || {};
        var aD = plan.assignments[cidD] || {};
        var perD = plan.periods[gd] || [5, 5, 5, 5, 5];
        var slotSumD = perD[0] + perD[1] + perD[2] + perD[3] + perD[4];
        var hSumD = 0;
        var hkD = Object.keys(hD);
        for (var kk = 0; kk < hkD.length; kk++) {
          var subD = hkD[kk];
          var hvD = Number(hD[subD]) || 0;
          if (hvD <= 0) continue;
          hSumD += hvD;
          if (subD === 'club') continue;
          var tidD = aD[subD] || cidD;
          if (!isGradeHomeroom(tidD, gd)) extSetG[tidD] = true;
        }
        if (slotSumD > hSumD + 1e-6) surplusClsG++;
      }
      if (!hasHrUnG) continue;
      var extListG = Object.keys(extSetG);
      for (var dd = 0; dd < 5; dd++) {
        var pMaxD = (plan.periods[gd] && plan.periods[gd][dd]) || 5;
        for (var pd = 1; pd <= pMaxD; pd++) {
          if (gd >= 4 && dd === 3 && pd === 6) {
            var allClubD = true;
            for (var cd2 = 1; cd2 <= nc; cd2++) {
              if (((plan.hours[gd + '-' + cd2] && plan.hours[gd + '-' + cd2].club) || 0) <= 0) { allClubD = false; break; }
            }
            if (allClubD) continue;
          }
          var unavailHrCnt = 0;
          for (var cd3 = 1; cd3 <= nc; cd3++) {
            var c3 = gd + '-' + cd3;
            if (specUnavail[c3] && specUnavail[c3][dd + '-' + pd]) unavailHrCnt++;
          }
          if (unavailHrCnt === 0) continue;
          var availExtCnt = 0;
          for (var eiD = 0; eiD < extListG.length; eiD++) {
            var et = extListG[eiD];
            if (specUnavail[et] && specUnavail[et][dd + '-' + pd]) continue;
            if (specShort[et] && (pd === 1 || pd >= 5)) continue;
            availExtCnt++;
          }
          if (unavailHrCnt > availExtCnt + surplusClsG) {
            blocking.push(gd + '年 ' + dNamesDiag[dd] + '曜' + pd + '校時: 担任 ' + unavailHrCnt + ' 名が同時不在ですが、この時間帯に ' + gd + ' 年へ入れる専科等は最大 ' + availExtCnt + ' 名のため配置できません。不在日時を分散するか専科を増やしてください。');
          }
        }
      }
    }
    return { ok: blocking.length === 0, blocking: blocking, hints: hints };
  }

  function solveStage(rawPlan, upToStage, options) {
    var io = getIO();
    options = options || {};
    var targetStage = Math.max(1, Math.min(7, parseInt(upToStage || 7, 10)));
    var seedBase = (options.seed !== undefined && options.seed !== null) ? Number(options.seed) : 1;
    var maxAttempts = options.maxAttempts || 60;
    var t0 = Date.now();

    var basePlan = io.normalizePlan(rawPlan);
    var hasAnyHrUnavail = false;
    for (var gh = 1; gh <= 6; gh++) {
      if (gradeHasHomeroomUnavail(basePlan, gh)) { hasAnyHrUnavail = true; break; }
    }
    var timeBudgetMs = options.timeBudgetMs || (hasAnyHrUnavail ? 6500 : 3000);
    var deadline = t0 + timeBudgetMs;

    var doneSet = {};
    for (var cs = 0; cs < basePlan.completedStages.length; cs++) {
      doneSet[basePlan.completedStages[cs]] = true;
    }
    var firstUnsolved = 1;
    while (firstUnsolved < targetStage && doneSet[firstUnsolved]) firstUnsolved++;

    var lastFailReason = '条件を満たす時間割が見つかりませんでした。';
    var lastFailStage = 0;

    var diag = diagnoseInfeasibility(basePlan);
    if (!diag.ok) {
      return {
        ok: false,
        plan: basePlan,
        completedStages: basePlan.completedStages.slice(),
        failedStage: firstUnsolved,
        reason: '入力条件のままでは時間割を作れません（事前チェック）。\n・' + diag.blocking.join('\n・'),
        diagnosis: diag,
        warnings: [],
        elapsedMs: Date.now() - t0
      };
    }

    for (var attempt = 0; attempt < maxAttempts; attempt++) {
      if (attempt > 0 && Date.now() >= deadline - 10) break;

      var startStage = options.preserveEarlierStages ? Math.min(firstUnsolved, targetStage) : ((attempt < 2) ? firstUnsolved : 1);
      var workPlan = clearUnlocked(basePlan, startStage);
      var rng = createRng(seedBase + attempt * 9973);
      var remainingMs = deadline - Date.now();
      var perAttemptBudget = (attempt === 0)
        ? Math.min(remainingMs, hasAnyHrUnavail ? 900 : 650)
        : Math.min(remainingMs, hasAnyHrUnavail ? 800 : 600);
      var ctx = buildContext(workPlan, rng, Date.now() + Math.max(40, perAttemptBudget));

      var allOk = true;
      for (var st = startStage; st <= targetStage; st++) {
        ctx.nodes = 0;
        var res = runSingleStage(ctx, st);
        if (!res.ok) {
          allOk = false;
          if (st >= lastFailStage) {
            lastFailStage = st;
            lastFailReason = res.reason || ('ステージ' + st + 'で配置に失敗しました。');
          }
          break;
        }
        if (workPlan.completedStages.indexOf(st) < 0) {
          workPlan.completedStages.push(st);
        }
      }

      if (allOk) {
        workPlan.completedStages.sort(function (a, b) { return a - b; });
        var warnings = [];
        if (targetStage >= 7) {
          var audit = auditPlan(workPlan);
          if (audit.summary.errors > 0) {
            if (targetStage >= lastFailStage) {
              lastFailStage = targetStage;
              lastFailReason = '検証でハード制約違反が検出されました。再試行します。';
            }
            continue;
          }
          for (var ci = 0; ci < audit.categories.length; ci++) {
            if (audit.categories[ci].status === 'warn') {
              warnings = warnings.concat(audit.categories[ci].items);
            }
          }
        }
        return {
          ok: true,
          plan: workPlan,
          completedStages: workPlan.completedStages.slice(),
          failedStage: null,
          reason: '',
          warnings: warnings,
          elapsedMs: Date.now() - t0
        };
      }
    }

    return {
      ok: false,
      plan: basePlan,
      completedStages: basePlan.completedStages.slice(),
      failedStage: lastFailStage || targetStage,
      reason: lastFailReason + (diag.hints.length ? '\n【主な原因（推定）】\n・' + diag.hints.join('\n・') : ''),
      diagnosis: diag,
      warnings: [],
      elapsedMs: Date.now() - t0
    };
  }

  function solveAll(plan, options) {
    return solveStage(plan, 7, options);
  }

  // =========================================================================
  // 9. 手動入れ替え検証 (canSwapSlots / swapSlots) & 総合監査 (auditPlan)
  // =========================================================================
  function swapSlots(rawPlan, cellA, cellB) {
    var io = getIO();
    var plan = io.normalizePlan(rawPlan);
    if (!cellA || !cellB) return plan;
    var cidA = cellA.grade + '-' + cellA.cls;
    var cidB = cellB.grade + '-' + cellB.cls;
    var slotA = (plan.timetable[cidA] && plan.timetable[cidA][cellA.week] && plan.timetable[cidA][cellA.week][cellA.day] && plan.timetable[cidA][cellA.week][cellA.day][cellA.period]) || null;
    var slotB = (plan.timetable[cidB] && plan.timetable[cidB][cellB.week] && plan.timetable[cidB][cellB.week][cellB.day] && plan.timetable[cidB][cellB.week][cellB.day][cellB.period]) || null;

    if (slotB) plan.timetable[cidA][cellA.week][cellA.day][cellA.period] = slotB;
    else delete plan.timetable[cidA][cellA.week][cellA.day][cellA.period];

    if (slotA) plan.timetable[cidB][cellB.week][cellB.day][cellB.period] = slotA;
    else delete plan.timetable[cidB][cellB.week][cellB.day][cellB.period];

    return plan;
  }

  function canSwapSlots(rawPlan, cellA, cellB) {
    var io = getIO();
    var plan = io.normalizePlan(rawPlan);
    var issues = [];

    if (!cellA || !cellB) {
      return { ok: false, issues: ['入れ替え対象のセルが正しく指定されていません。'] };
    }
    var cidA = cellA.grade + '-' + cellA.cls;
    var cidB = cellB.grade + '-' + cellB.cls;
    if (cidA !== cidB) {
      return { ok: false, issues: ['同じ学級内のコマ同士のみ入れ替えできます。'] };
    }
    if (cellA.week === cellB.week && cellA.day === cellB.day && cellA.period === cellB.period) {
      return { ok: true, issues: [] };
    }

    var pMaxA = (plan.periods[cellA.grade] && plan.periods[cellA.grade][cellA.day]) || 0;
    var pMaxB = (plan.periods[cellB.grade] && plan.periods[cellB.grade][cellB.day]) || 0;
    if (cellA.period < 1 || cellA.period > pMaxA || cellB.period < 1 || cellB.period > pMaxB) {
      return { ok: false, issues: ['授業時間外の校時とは入れ替えできません。'] };
    }

    var slotA = plan.timetable[cidA][cellA.week][cellA.day][cellA.period] || null;
    var slotB = plan.timetable[cidB][cellB.week][cellB.day][cellB.period] || null;
    if (slotA && slotA.locked) issues.push(io.DAYS[cellA.day] + cellA.period + '(' + cellA.week + ') はピン留めされているため移動できません。');
    if (slotB && slotB.locked) issues.push(io.DAYS[cellB.day] + cellB.period + '(' + cellB.week + ') はピン留めされているため移動できません。');
    if ((slotA && slotA.subject === 'club') || (slotB && slotB.subject === 'club')) {
      issues.push('木曜6校時のクラブ・委員会は移動できません。');
    }
    if (issues.length > 0) return { ok: false, issues: issues };

    var testPlan = swapSlots(plan, cellA, cellB);
    var ctx = buildContext(testPlan);

    // スワップ後の両セルについて制約を個別検証
    function checkMovedSlot(cell, slot) {
      if (!slot) return;
      var sLabel = getSubjectLabel(slot.subject);
      var tLabel = getTeacherLabel(testPlan, slot.teacherId);
      var posLabel = io.DAYS[cell.day] + cell.period + '(' + cell.week + '週)';

      if (isTeacherUnavailable(ctx, slot.teacherId, cell.day, cell.period)) {
        issues.push(posLabel + ' の「' + sLabel + '」担当（' + tLabel + '）は勤務不可時間です。');
      }
      if (!isTeacherFree(ctx, slot.teacherId, cell.week, cell.day, cell.period, cidA)) {
        issues.push(posLabel + ' で担当教員（' + tLabel + '）が他学級と重複します。');
      }
      // 特別教室チェック
      if (slot.subject === 'science' && cell.grade >= 5 && testPlan.rules.scienceNoOverlap56) {
        var sciList = countScienceAt(ctx, cell.week, cell.day, cell.period);
        if (sciList.length > 1) {
          issues.push(posLabel + ' で5・6年理科室が重複します。');
        }
      }
      if (slot.subject === 'home' && cell.grade >= 5 && testPlan.rules.homeNoOverlap56) {
        for (var g2 = 5; g2 <= 6; g2++) {
          for (var c2 = 1; c2 <= testPlan.counts[g2]; c2++) {
            var ocid2 = g2 + '-' + c2;
            if (ocid2 === cidA) continue;
            var osl2 = testPlan.timetable[ocid2][cell.week][cell.day][cell.period];
            if (osl2 && osl2.subject === 'home') {
              issues.push(posLabel + ' で家庭科室が「' + g2 + '年' + c2 + '組」と重複します。');
            }
          }
        }
      }
      if (slot.subject === 'music' && cell.grade >= 3) {
        var myRoom = getRoomForSubject(testPlan, cell.grade, 'music', slot.teacherId);
        for (var g3 = 3; g3 <= 6; g3++) {
          for (var c3 = 1; c3 <= testPlan.counts[g3]; c3++) {
            var ocid3 = g3 + '-' + c3;
            if (ocid3 === cidA) continue;
            var osl3 = testPlan.timetable[ocid3][cell.week][cell.day][cell.period];
            if (osl3 && osl3.subject === 'music') {
              var oRoom = getRoomForSubject(testPlan, g3, 'music', osl3.teacherId);
              if (!testPlan.rules.musicTwoRooms || oRoom === myRoom) {
                issues.push(posLabel + ' で音楽室が「' + g3 + '年' + c3 + '組」と重複します。');
              }
            }
          }
        }
      }
      if (slot.subject === 'art' && cell.grade >= 5 && testPlan.rules.artRoomMode === 'exclusive') {
        for (var g4 = 5; g4 <= 6; g4++) {
          for (var c4 = 1; c4 <= testPlan.counts[g4]; c4++) {
            var ocid4 = g4 + '-' + c4;
            if (ocid4 === cidA) continue;
            var osl4 = testPlan.timetable[ocid4][cell.week][cell.day][cell.period];
            if (osl4 && osl4.subject === 'art') {
              issues.push(posLabel + ' で5・6年の図工室が「' + ocid4 + '」と重複します。');
            }
          }
        }
      }
      if (slot.subject === 'pe') {
        var peCnt = 0;
        for (var i5 = 0; i5 < ctx.allClassIds.length; i5++) {
          var ocid5 = ctx.allClassIds[i5];
          var osl5 = testPlan.timetable[ocid5][cell.week][cell.day][cell.period];
          if (osl5 && osl5.subject === 'pe') {
            peCnt++;
            if (ocid5 !== cidA && testPlan.rules.sameGradePeNoOverlap && parseInt(ocid5.split('-')[0], 10) === cell.grade) {
              issues.push(posLabel + ' で同学年の体育が重なります（' + ocid5 + '）。');
            }
          }
        }
        if (peCnt > testPlan.rules.maxSimultaneousPe) {
          issues.push(posLabel + ' で体育の同時実施クラス数が上限(' + testPlan.rules.maxSimultaneousPe + ')を超えます。');
        }
      }
      // 日別制限
      if (slot.subject === 'math' && testPlan.rules.mathDailyMax1) {
        if ((testPlan.hours[cidA].math || 0) <= 5 && countSubjectInDay(testPlan, cidA, cell.week, cell.day, 'math') > 1) {
          issues.push(io.DAYS[cell.day] + '曜(' + cell.week + '週) に算数が1日2時間以上になります。');
        }
      }
      if ((slot.subject === 'jp' || slot.subject === 'writing') && testPlan.rules.jpWritingDailyMax1) {
        var tot = (testPlan.hours[cidA].jp || 0) + (testPlan.hours[cidA].writing || 0);
        var cur = countSubjectInDay(testPlan, cidA, cell.week, cell.day, 'jp') + countSubjectInDay(testPlan, cidA, cell.week, cell.day, 'writing');
        if (tot <= 5 && cur > 1) {
          issues.push(io.DAYS[cell.day] + '曜(' + cell.week + '週) に国語と書写が同日重複します。');
        } else if (tot > 5 && cur > 2) {
          issues.push(io.DAYS[cell.day] + '曜(' + cell.week + '週) に国語・書写が1日3時間以上になります。');
        }
      }
      // 2時間続きチェック（元が2hだったもの）
      if ((slot.subject === 'home' && cell.grade >= 5) ||
          (slot.subject === 'science' && cell.grade >= 5)) {
        var reqH = Number((testPlan.hours[cidA] && testPlan.hours[cidA][slot.subject]) || 0);
        if (reqH >= 1.5 && !hasDoubleBlockInWeek(testPlan, cidA, 'A', slot.subject) && !hasDoubleBlockInWeek(testPlan, cidA, 'B', slot.subject)) {
          issues.push('移動により「' + sLabel + '」の2時間続き（[1-2]/[3-4]/[5-6]）が解消されてしまいます。');
        }
      }
      if (slot.subject === 'art') {
        var reqA = Number((testPlan.hours[cidA] && testPlan.hours[cidA].art) || 0);
        if (reqA >= 1.5 && !hasDoubleBlockInWeek(testPlan, cidA, 'A', 'art') && !hasDoubleBlockInWeek(testPlan, cidA, 'B', 'art')) {
          issues.push('移動により「図工」の2時間続き（[1-2]/[3-4]/[5-6]）が解消されてしまいます。');
        }
      }
    }

    checkMovedSlot(cellA, slotB);
    checkMovedSlot(cellB, slotA);

    return { ok: issues.length === 0, issues: issues };
  }

  function auditPlan(rawPlan) {
    var io = getIO();
    var plan = io.normalizePlan(rawPlan);
    var ctx = buildContext(plan);
    var rules = plan.rules;

    var teacherErrs = [];
    var roomErrs = [];
    var roomWarns = [];
    var peErrs = [];
    var dailyErrs = [];
    var hoursErrs = [];
    var hoursWarns = [];
    var homeroomErrs = [];
    var homeroomWarns = [];

    var roomUsage = { A: {}, B: {} };
    var weeks = ['A', 'B'];

    // 5・6年理科合計時数・理科担当の稼働可能枠（和集合）確認
    var totalScience56 = 0;
    var sciTeachersAudit = {};
    for (var sg = 5; sg <= 6; sg++) {
      for (var sc = 1; sc <= plan.counts[sg]; sc++) {
        var scCid = sg + '-' + sc;
        var scReq = Number((plan.hours[scCid] && plan.hours[scCid].science) || 0);
        if (scReq > 0) {
          totalScience56 += scReq;
          sciTeachersAudit[(plan.assignments[scCid] && plan.assignments[scCid].science) || scCid] = true;
        }
      }
    }
    var sciTeacherAuditIds = Object.keys(sciTeachersAudit);
    var availSciSlots56 = 0;
    for (var sd = 0; sd < 5; sd++) {
      var sdMaxP = Math.max(plan.counts[5] > 0 ? plan.periods[5][sd] : 0, plan.counts[6] > 0 ? plan.periods[6][sd] : 0);
      for (var sp = 1; sp <= sdMaxP; sp++) {
        if (sd === 3 && sp === 6) continue;
        var anyFreeAudit = false;
        for (var sai = 0; sai < sciTeacherAuditIds.length; sai++) {
          if (!isTeacherUnavailable(ctx, sciTeacherAuditIds[sai], sd, sp)) {
            anyFreeAudit = true;
            break;
          }
        }
        if (anyFreeAudit) availSciSlots56++;
      }
    }
    var maxAllowedSciOverlap = Math.max(0, Math.round(totalScience56 - availSciSlots56));
    var actualSciSingleOverlap = 0;
    const scienceConflicts=new Map();
    for(const w of weeks){
      const total=plan.extraSlots.filter(e=>e.label==='特支' && (e.week===w||e.week==='AB')).length;
      if(total!==(plan.hasSpecialNeeds?2:0)) hoursErrs.push(w+'週の特別支援学級の合同音楽は'+total+'コマです。設定を確認し、段階2から作り直してください。');
    }

    for (var wi = 0; wi < 2; wi++) {
      var wk = weeks[wi];
      for (var d = 0; d < 5; d++) {
        roomUsage[wk][d] = {};
        for (var p = 1; p <= 6; p++) {
          var teacherHits = {};
          var sciClasses = [];
          var music1Classes = [];
          var music2Classes = [];
          var homeClasses = [];
          var artClasses = [];
          var art56Classes = [];
          var peClasses = [];
          var peByGrade = {};

          for (var ci = 0; ci < ctx.allClassIds.length; ci++) {
            var cid = ctx.allClassIds[ci];
            var g = parseInt(cid.split('-')[0], 10);
            if (p > plan.periods[g][d]) continue;
            var sl = plan.timetable[cid][wk][d][p];
            if (!sl) continue;

            const expectedTeacher=plan.assignments[cid][sl.subject]||cid;
            if(expectedTeacher!==sl.teacherId || (!ctx.specById[sl.teacherId] && !plan.timetable[sl.teacherId]))
              teacherErrs.push(cid+' '+wk+'週 '+io.DAYS[d]+p+'校時の担当が現在の設定と異なります。固定を確認して再編成してください。');
            // 不可枠チェック
            if (isTeacherUnavailable(ctx, sl.teacherId, d, p)) {
              teacherErrs.push(wk + '週 ' + io.DAYS[d] + p + ': ' + getTeacherLabel(plan, sl.teacherId) + ' が勤務不可枠に「' + cid + ' ' + getSubjectLabel(sl.subject) + '」で配置されています。');
            }

            if (!teacherHits[sl.teacherId]) teacherHits[sl.teacherId] = [];
            teacherHits[sl.teacherId].push(cid + ' ' + getSubjectLabel(sl.subject));

            if (sl.subject === 'science' && g >= 5) {
              sciClasses.push({ cid: cid, teacherId: sl.teacherId, isDouble: isPartOfScienceDouble(plan, cid, wk, d, p) });
            } else if (sl.subject === 'music' && g >= 3) {
              var mRoom = getRoomForSubject(plan, g, 'music', sl.teacherId);
              if (mRoom === 'music2') music2Classes.push(cid);
              else music1Classes.push(cid);
            } else if (sl.subject === 'home' && g >= 5) {
              homeClasses.push(cid);
            } else if (sl.subject === 'art') {
              artClasses.push(cid);
              if (g >= 5) art56Classes.push(cid);
            } else if (sl.subject === 'pe') {
              peClasses.push(cid);
              if (!peByGrade[g]) peByGrade[g] = [];
              peByGrade[g].push(cid);
            }
          }

          // extraSlots の教員重複・音楽室確認
          for (var ei = 0; ei < plan.extraSlots.length; ei++) {
            var ex = plan.extraSlots[ei];
            if (ex.week === wk && ex.day === d && ex.period === p) {
              if (!teacherHits[ex.teacherId]) teacherHits[ex.teacherId] = [];
              teacherHits[ex.teacherId].push(ex.label || '特支');
              if (ex.room === 'music2') music2Classes.push(ex.label || '特支');
              else if (ex.room === 'music1') music1Classes.push(ex.label || '特支');
            }
          }

          // 教員重複
          var tIds = Object.keys(teacherHits);
          for (var ti = 0; ti < tIds.length; ti++) {
            if (teacherHits[tIds[ti]].length > 1) {
              teacherErrs.push(wk + '週 ' + io.DAYS[d] + p + ': ' + getTeacherLabel(plan, tIds[ti]) + ' が同時重複（' + teacherHits[tIds[ti]].join(' / ') + '）。');
            }
          }

          // 理科室チェック（2時間続き同士の重複は厳禁、11学級以上での1h枠混在時のみ異なる教員間の最小重複を許容）
          if (rules.scienceNoOverlap56 && sciClasses.length > 1) {
            var dblCount = 0;
            var sameTeach = false;
            var tSeen = {};
            for (var si = 0; si < sciClasses.length; si++) {
              if (sciClasses[si].isDouble) dblCount++;
              if (tSeen[sciClasses[si].teacherId]) sameTeach = true;
              tSeen[sciClasses[si].teacherId] = true;
            }
            if (maxAllowedSciOverlap === 0 || dblCount > 1 || sameTeach || sciClasses.length > 2) {
              roomErrs.push(wk + '週 ' + io.DAYS[d] + p + ': 5・6年理科室が重複しています（' + sciClasses.map(function (x) { return x.cid; }).join(', ') + '）。');
            } else {
              actualSciSingleOverlap++;
              const key=io.DAYS[d]+p+'校時（'+sciClasses.map(x=>x.cid).join('・')+'）';
              scienceConflicts.set(key,(scienceConflicts.get(key)||'')+wk);
            }
          }

          // 音楽室チェック
          if (rules.musicTwoRooms) {
            if (music1Classes.length > 1) roomErrs.push(wk + '週 ' + io.DAYS[d] + p + ': 音楽室①が重複（' + music1Classes.join(', ') + '）。');
            if (music2Classes.length > 1) roomErrs.push(wk + '週 ' + io.DAYS[d] + p + ': 音楽室②が重複（' + music2Classes.join(', ') + '）。');
          } else if (music1Classes.length + music2Classes.length > 1) {
            roomErrs.push(wk + '週 ' + io.DAYS[d] + p + ': 音楽室（1室）が重複（' + music1Classes.concat(music2Classes).join(', ') + '）。');
          }

          // 家庭科室チェック
          if (rules.homeNoOverlap56 && homeClasses.length > 1) {
            roomErrs.push(wk + '週 ' + io.DAYS[d] + p + ': 5・6年家庭科室が重複（' + homeClasses.join(', ') + '）。');
          }

          // 図工室チェック（1室非重複モードは5・6年同士の重複をチェック）
          if (rules.artRoomMode === 'exclusive' && art56Classes.length > 1) {
            roomErrs.push(wk + '週 ' + io.DAYS[d] + p + ': 5・6年図工室（1室非重複モード）が重複（' + art56Classes.join(', ') + '）。');
          }

          // 体育チェック
          if (rules.sameGradePeNoOverlap) {
            var pGrs = Object.keys(peByGrade);
            for (var pgi = 0; pgi < pGrs.length; pgi++) {
              if (peByGrade[pGrs[pgi]].length > 1) {
                peErrs.push(wk + '週 ' + io.DAYS[d] + p + ': ' + pGrs[pgi] + '年の体育が同時間帯に重複（' + peByGrade[pGrs[pgi]].join(', ') + '）。');
              }
            }
          }
          if (peClasses.length > rules.maxSimultaneousPe) {
            peErrs.push(wk + '週 ' + io.DAYS[d] + p + ': 体育同時実施クラス数が上限 ' + rules.maxSimultaneousPe + ' を超過（' + peClasses.length + 'クラス）。');
          }

          roomUsage[wk][d][p] = {
            science: sciClasses.map(function (x) { return x.cid; }),
            music1: music1Classes,
            music2: music2Classes,
            home: homeClasses,
            art: artClasses,
            pe: peClasses
          };
        }
      }
    }

    if (actualSciSingleOverlap > maxAllowedSciOverlap * 2) {
      roomErrs.push('5・6年理科の1時間枠重複数が最小許容（' + maxAllowedSciOverlap + '枠分）を超えています。');
    } else if (actualSciSingleOverlap > 0) {
      roomWarns.push('理科室の調整が必要です。5・6年の理科は週'+totalScience56+'コマ、利用可能な時間帯は週'+availSciSlots56+'枠です。1室の場合は片方を別教室で行ってください。'+Array.from(scienceConflicts,([key,w])=>(w==='AB'?'両週':w+'週')+' '+key).join('、'));
    }

    // 日別配置・2時間続き・時数一致チェック
    var classStats = {};
    for (var ci2 = 0; ci2 < ctx.allClassIds.length; ci2++) {
      var cid2 = ctx.allClassIds[ci2];
      var g2 = parseInt(cid2.split('-')[0], 10);
      var reqHours = plan.hours[cid2] || {};
      var totalSlotsNeeded = 0;
      for (var d2 = 0; d2 < 5; d2++) totalSlotsNeeded += plan.periods[g2][d2];

      var cntA = 0;
      var cntB = 0;
      var bySubA = {};
      var bySubB = {};

      for (var d3 = 0; d3 < 5; d3++) {
        for (var p3 = 1; p3 <= plan.periods[g2][d3]; p3++) {
          var sA = plan.timetable[cid2].A[d3][p3];
          var sB = plan.timetable[cid2].B[d3][p3];
          if (sA) {
            cntA++;
            bySubA[sA.subject] = (bySubA[sA.subject] || 0) + 1;
          }
          if (sB) {
            cntB++;
            bySubB[sB.subject] = (bySubB[sB.subject] || 0) + 1;
          }
        }

        // 日別制限
        var wks2 = ['A', 'B'];
        for (var wi2 = 0; wi2 < 2; wi2++) {
          var w2 = wks2[wi2];
          if (rules.mathDailyMax1 && (reqHours.math || 0) <= 5 && countSubjectInDay(plan, cid2, w2, d3, 'math') > 1) {
            dailyErrs.push(cid2 + ' ' + w2 + '週 ' + io.DAYS[d3] + '曜: 算数が1日2時間以上あります。');
          }
          if (rules.jpWritingDailyMax1) {
            var jwTot = (reqHours.jp || 0) + (reqHours.writing || 0);
            var jwDay = countSubjectInDay(plan, cid2, w2, d3, 'jp') + countSubjectInDay(plan, cid2, w2, d3, 'writing');
            if (jwTot <= 5 && jwDay > 1) {
              dailyErrs.push(cid2 + ' ' + w2 + '週 ' + io.DAYS[d3] + '曜: 国語・書写が同日に複数回あります。');
            } else if (jwTot > 5 && jwDay > 2) {
              dailyErrs.push(cid2 + ' ' + w2 + '週 ' + io.DAYS[d3] + '曜: 国語・書写が1日3時間以上あります。');
            }
          }
          if ((reqHours.gs || 0) <= 2 && countSubjectInDay(plan, cid2, w2, d3, 'gs') > 1) {
            dailyErrs.push(cid2 + ' ' + w2 + '週 ' + io.DAYS[d3] + '曜: GSが同日に2時間あります。');
          }
        }
      }

      // 2時間続き検証
      if (g2 >= 5 && (reqHours.science || 0) >= 2 &&
          (!hasDoubleBlockInWeek(plan, cid2, 'A', 'science') || !hasDoubleBlockInWeek(plan, cid2, 'B', 'science'))) {
        dailyErrs.push(cid2 + ': 理科の2時間続き（[1-2]/[3-4]/[5-6]）が揃っていません。');
      }
      if (g2 >= 3 && (reqHours.science || 0) >= 2 && g2 <= 4 &&
          (!hasDoubleBlockInWeek(plan, cid2, 'A', 'science') || !hasDoubleBlockInWeek(plan, cid2, 'B', 'science'))) {
        dailyErrs.push(cid2 + ': 3・4年理科の2時間続き（[1-2]/[3-4]/[5-6]）が揃っていません。');
      }
      if (g2 >= 5 && (reqHours.home || 0) >= 1.5 &&
          !hasDoubleBlockInWeek(plan, cid2, 'A', 'home') && !hasDoubleBlockInWeek(plan, cid2, 'B', 'home')) {
        dailyErrs.push(cid2 + ': 家庭科の調理実習（2時間続き）がA週・B週ともにありません。');
      }
      if ((reqHours.art || 0) >= 1.5) {
        var hasArtA = hasDoubleBlockInWeek(plan, cid2, 'A', 'art');
        var hasArtB = hasDoubleBlockInWeek(plan, cid2, 'B', 'art');
        if ((reqHours.art >= 2 && (!hasArtA || !hasArtB)) || (reqHours.art >= 1.5 && !hasArtA && !hasArtB)) {
          dailyErrs.push(cid2 + ': 図工の2時間続き（[1-2]/[3-4]/[5-6]）がありません。');
        }
      }

      // 時数一致確認
      if (cntA !== totalSlotsNeeded || cntB !== totalSlotsNeeded) {
        var reqSum = 0;
        var rKeys = Object.keys(reqHours);
        for (var rk = 0; rk < rKeys.length; rk++) reqSum += Number(reqHours[rKeys[rk]]) || 0;
        if (reqSum < totalSlotsNeeded - 0.01 && Math.abs((cntA + cntB) / 2 - reqSum) <= 0.01) {
          hoursWarns.push(cid2 + ': 授業時数の合計（週' + reqSum + 'h）が校時数（' + totalSlotsNeeded + 'コマ）より少ないため、空きコマ（A週 ' + (totalSlotsNeeded - cntA) + ' / B週 ' + (totalSlotsNeeded - cntB) + '）があります。');
        } else {
          hoursErrs.push(cid2 + ': 配置時数（A週 ' + cntA + 'h / B週 ' + cntB + 'h）が基準枠（' + totalSlotsNeeded + 'h）と一致しません。');
        }
      }
      var avgBySub = {};
      var allSubs = {};
      var kReq = Object.keys(reqHours);
      for (var kr = 0; kr < kReq.length; kr++) allSubs[kReq[kr]] = true;
      var kA = Object.keys(bySubA);
      for (var ka = 0; ka < kA.length; ka++) allSubs[kA[ka]] = true;
      var kB = Object.keys(bySubB);
      for (var kb = 0; kb < kB.length; kb++) allSubs[kB[kb]] = true;
      var uSubs = Object.keys(allSubs);
      for (var us = 0; us < uSubs.length; us++) {
        var sbKey = uSubs[us];
        var expected = Number(reqHours[sbKey] || 0);
        var actualAvg = ((bySubA[sbKey] || 0) + (bySubB[sbKey] || 0)) / 2;
        avgBySub[sbKey] = actualAvg;
        if (Math.abs(expected - actualAvg) > 0.01) {
          hoursErrs.push(cid2 + ' 「' + getSubjectLabel(sbKey) + '」: 週平均 ' + actualAvg + 'h（基準 ' + expected + 'h）。');
        }
      }

      classStats[cid2] = {
        totalA: cntA,
        totalB: cntB,
        expectedTotal: totalSlotsNeeded,
        bySubjectAvg: avgBySub,
        expectedBySubject: reqHours
      };
    }

    // 担任持ち時数・自クラス担当チェック
    var wl = io.calcTeacherWorkloads(plan);
    for (var hi = 0; hi < wl.homerooms.length; hi++) {
      var hr = wl.homerooms[hi];
      if (!hr.selfClassOk) {
        var msg = hr.name + '（' + hr.id + '）に自クラスでの主要教科担当がありません。';
        if (rules.requireSelfClass) homeroomErrs.push(msg);
        else homeroomWarns.push(msg);
      }
    }

    function makeCat(id, title, errs, warns, okMsg) {
      var st = errs.length > 0 ? 'error' : (warns.length > 0 ? 'warn' : 'ok');
      var items = errs.length > 0 ? errs : (warns.length > 0 ? warns : [okMsg]);
      var countText = errs.length > 0 ? ('違反 ' + errs.length + '件') : (warns.length > 0 ? ('注記 ' + warns.length + '件') : '違反 0件');
      return { id: id, title: title, status: st, countText: countText, items: items };
    }

    var categories = [
      makeCat('teacher_conflict', '教員の重複・勤務不可・時短制限', teacherErrs, [], '全教員の重複・勤務不可違反はありません。'),
      makeCat('room_conflict', '特別教室の稼働・重複チェック', roomErrs, roomWarns, '理科室・音楽室①②・家庭科室・図工室はすべて条件内で稼働しています。'),
      makeCat('pe_limit', '体育の同時実施上限・同学年非重複', peErrs, [], '全コマで体育同時上限（最大' + rules.maxSimultaneousPe + 'クラス）および同学年非重複を満たしています。'),
      makeCat('daily_balance', '1日の配置バランス・2時間続き', dailyErrs, [], '算数1日1h・国語書写制限・2時間続き開始校時（1/3/5）をすべて満たしています。'),
      makeCat('hours_match', '各学級の週間時数・A/B週一致', hoursErrs, hoursWarns, '全学級のA週・B週とも週間時数が基準値と完全に一致しています。'),
      makeCat('homeroom_workload', '担任持ち時数・自クラス担当', homeroomErrs, homeroomWarns,
        '全担任が自クラス担当条件を満たしています（5年差:' + wl.gradeStats[5].diff + 'h / 6年差:' + wl.gradeStats[6].diff + 'h）。')
    ];

    var totalErrors = teacherErrs.length + roomErrs.length + peErrs.length + dailyErrs.length + hoursErrs.length + homeroomErrs.length;
    var totalWarns = roomWarns.length + hoursWarns.length + homeroomWarns.length;
    var passedCount = 0;
    for (var ci3 = 0; ci3 < categories.length; ci3++) {
      if (categories[ci3].status === 'ok') passedCount++;
    }

    return {
      summary: { errors: totalErrors, warnings: totalWarns, passed: passedCount },
      categories: categories,
      roomUsage: roomUsage,
      classStats: classStats
    };
  }

  return {
    STAGE_INFO: STAGE_INFO,
    solveStage: solveStage,
    solveAll: solveAll,
    clearUnlocked: clearUnlocked,
    canSwapSlots: canSwapSlots,
    swapSlots: swapSlots,
    auditPlan: auditPlan,
    diagnoseInfeasibility: diagnoseInfeasibility
  };
}));
