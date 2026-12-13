/* =========================================================
   年度当初の時間割づくり（自動編成版） アプリケーションロジック
   完全オフライン・単一HTMLバンドル対応（fetch不使用）
   ========================================================= */

(function () {
  'use strict';

  const STORAGE_KEY_PLAN = 'timetable_app_v2_plan';
  const STORAGE_KEY_UI = 'timetable_app_v2_ui';
  const MAX_UNDO = 30;

  const FALLBACK_SUBJECTS = [
    { id: 'jp', name: '国語', shortName: '国語' },
    { id: 'writing', name: '書写', shortName: '書写' },
    { id: 'social', name: '社会', shortName: '社会' },
    { id: 'math', name: '算数', shortName: '算数' },
    { id: 'science', name: '理科', shortName: '理科' },
    { id: 'life', name: '生活', shortName: '生活' },
    { id: 'music', name: '音楽', shortName: '音楽' },
    { id: 'art', name: '図工', shortName: '図工' },
    { id: 'home', name: '家庭科', shortName: '家庭' },
    { id: 'pe', name: '体育', shortName: '体育' },
    { id: 'ethics', name: '道徳', shortName: '道徳' },
    { id: 'activity', name: '学活', shortName: '学活' },
    { id: 'integrated', name: '総合・潤い', shortName: '総合' },
    { id: 'gs', name: 'GS', shortName: 'GS' },
    { id: 'jp_math', name: '国・算', shortName: '国・算' },
    { id: 'club', name: 'クラブ', shortName: 'クラブ' }
  ];

  const FALLBACK_DAYS = ['月', '火', '水', '木', '金'];

  const FALLBACK_STAGES = [
    { stage: 1, title: '理科', description: '5・6年の理科（2時間続き優先・非重複・不可枠回避）を配置します。' },
    { stage: 2, title: '音楽', description: '音楽室2室制・特支音楽・5/6年の片週家庭科相方を配置します。' },
    { stage: 3, title: '家庭科', description: '5・6年の家庭科（2時間続き・非重複）を配置します。' },
    { stage: 4, title: '図工・GS・書写', description: '図工2時間続き（時短対応）・GS週2・3/4年書写を配置します。' },
    { stage: 5, title: '6年生', description: '6年生の教科担任制と担任教科をすべて配置します。' },
    { stage: 6, title: '5年生', description: '5年生の教科担任制と担任教科をすべて配置します。' },
    { stage: 7, title: '4年・1〜3年', description: '4年生の教科担任制と1〜3年生の全授業を配置します。' }
  ];

  const DEFAULT_PERIODS = {
    1: [5, 5, 5, 5, 5],
    2: [5, 6, 5, 5, 5],
    3: [5, 6, 5, 5, 6],
    4: [6, 6, 6, 6, 6],
    5: [6, 6, 6, 6, 6],
    6: [6, 6, 6, 6, 6]
  };

  const GRADE_STANDARD_SUBJECTS = {
    1: ['jp', 'writing', 'math', 'life', 'music', 'art', 'pe', 'ethics', 'activity', 'gs'],
    2: ['jp', 'jp_math', 'writing', 'math', 'life', 'music', 'art', 'pe', 'ethics', 'activity', 'gs'],
    3: ['jp', 'writing', 'social', 'math', 'science', 'music', 'art', 'pe', 'ethics', 'activity', 'integrated', 'gs'],
    4: ['jp', 'writing', 'social', 'math', 'science', 'music', 'art', 'pe', 'ethics', 'activity', 'integrated', 'gs', 'club'],
    5: ['jp', 'writing', 'social', 'math', 'science', 'music', 'art', 'home', 'pe', 'ethics', 'activity', 'integrated', 'gs', 'club'],
    6: ['jp', 'writing', 'social', 'math', 'science', 'music', 'art', 'home', 'pe', 'ethics', 'activity', 'integrated', 'gs', 'club']
  };

  const state = {
    plan: null,
    currentStep: 1,
    s1Tab: 'basic',
    s1Grade: '6',
    showAllSubjects: false,
    unavailMode: 'specialists',
    selectedUnavailId: null,
    unavailClickTag: '不可',
    s2Grade: '6',
    s2Week: 'both',
    s3Tab: 'classes',
    s3Grade: 'all',
    s3Week: 'both',
    s3TeacherFilter: 'main',
    s3TeacherWeek: 'both',
    s3RoomWeek: 'A',
    s3AuditFilter: 'all',
    seed: 1,
    lastSolveMs: null,
    lastSolveResult: null,
    selectedSwap: null,
    swapMap: null,
    undoStack: [],
    noticesDismissed: false,
    confirmResolver: null
  };

  // ---------- 安全なAPIアクセス ----------
  function IO() {
    return window.TimetableIO || null;
  }

  function Solver() {
    return window.TimetableSolver || null;
  }

  function getSubjects() {
    const io = IO();
    return (io && Array.isArray(io.SUBJECTS) && io.SUBJECTS.length) ? io.SUBJECTS : FALLBACK_SUBJECTS;
  }

  function getSubjectInfo(id) {
    const list = getSubjects();
    return list.find(s => s.id === id) || { id: id || '', name: id || '未設定', shortName: id || '—' };
  }

  function getDays() {
    const io = IO();
    return (io && Array.isArray(io.DAYS) && io.DAYS.length === 5) ? io.DAYS : FALLBACK_DAYS;
  }

  function getStageInfos() {
    const sv = Solver();
    return (sv && Array.isArray(sv.STAGE_INFO) && sv.STAGE_INFO.length) ? sv.STAGE_INFO : FALLBACK_STAGES;
  }

  // ---------- 汎用ユーティリティ ----------
  function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clonePlan(plan) {
    return JSON.parse(JSON.stringify(plan));
  }

  function formatHours(num) {
    const n = Number(num) || 0;
    return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
  }

  function normalizeRoomId(roomVal) {
    if (!roomVal) return '';
    if (typeof roomVal === 'object') {
      if (roomVal.id) return String(roomVal.id);
      if (roomVal.name) roomVal = roomVal.name;
    }
    const s = String(roomVal);
    if (['classroom', 'science', 'music1', 'music2', 'art', 'home', 'pe', 'club'].includes(s)) return s;
    const io = IO();
    if (io && io.ROOMS) {
      for (const [k, v] of Object.entries(io.ROOMS)) {
        if (v === s || (v && (v.id === s || v.name === s))) return k;
      }
    }
    if (s.includes('理科')) return 'science';
    if (s.includes('音楽') && (s.includes('2') || s.includes('②'))) return 'music2';
    if (s.includes('音楽')) return 'music1';
    if (s.includes('図工')) return 'art';
    if (s.includes('家庭')) return 'home';
    if (s.includes('体育') || s.includes('校庭')) return 'pe';
    if (s.includes('クラブ')) return 'club';
    if (s.includes('教室')) return 'classroom';
    return s;
  }

  function getRoomShortLabel(roomVal) {
    const id = normalizeRoomId(roomVal);
    switch (id) {
      case 'science': return '理科室';
      case 'music1': return '音①';
      case 'music2': return '音②';
      case 'art': return '図工室';
      case 'home': return '家庭室';
      case 'pe': return '体/校';
      case 'club': return 'クラブ';
      case 'classroom': return '';
      default: return '';
    }
  }

  function getGradeCounts(plan) {
    const c = (plan && plan.counts) || {};
    return {
      1: Math.max(1, Number(c[1]) || 1),
      2: Math.max(1, Number(c[2]) || 1),
      3: Math.max(1, Number(c[3]) || 1),
      4: Math.max(1, Number(c[4]) || 1),
      5: Math.max(1, Number(c[5]) || 1),
      6: Math.max(1, Number(c[6]) || 1)
    };
  }

  function getClassKeys(plan, gradeFilter) {
    const counts = getGradeCounts(plan);
    const list = [];
    const grades = gradeFilter && gradeFilter !== 'all'
      ? [Number(gradeFilter)]
      : [6, 5, 4, 3, 2, 1];
    for (const g of grades) {
      const n = counts[g] || 0;
      for (let c = 1; c <= n; c++) {
        list.push({ grade: g, cls: c, key: `${g}-${c}` });
      }
    }
    return list;
  }

  function getGradePeriods(plan, grade) {
    const p = (plan && plan.periods && plan.periods[grade]) || DEFAULT_PERIODS[grade] || [6, 6, 6, 6, 6];
    return [0, 1, 2, 3, 4].map(d => {
      const v = Number(p[d]);
      return Number.isFinite(v) && v >= 1 && v <= 6 ? v : 6;
    });
  }

  function getSlot(plan, key, week, day, period) {
    return plan && plan.timetable && plan.timetable[key] && plan.timetable[key][week] &&
      plan.timetable[key][week][day] && plan.timetable[key][week][day][period] || null;
  }

  function safeNormalize(plan) {
    const io = IO();
    if (io && typeof io.normalizePlan === 'function') {
      return io.normalizePlan(plan);
    }
    return plan;
  }

  function safeCalcWorkloads(plan) {
    const io = IO();
    if (io && typeof io.calcTeacherWorkloads === 'function') {
      try {
        return io.calcTeacherWorkloads(plan);
      } catch (e) {
        console.warn('calcTeacherWorkloads error:', e);
      }
    }
    return { homerooms: [], specialists: [], gradeStats: {} };
  }

  function safeAuditPlan(plan) {
    const sv = Solver();
    if (sv && typeof sv.auditPlan === 'function') {
      try {
        return sv.auditPlan(plan);
      } catch (e) {
        console.warn('auditPlan error:', e);
      }
    }
    return {
      summary: { errors: 0, warnings: 0, passed: 0 },
      categories: []
    };
  }

  // ---------- 教員カタログ構築 ----------
  function getTeacherCatalog(plan) {
    const wl = safeCalcWorkloads(plan);
    const byId = {};
    const homeroomIdByClass = {};
    const homeroomsList = [];
    const specialistsList = [];

    if (Array.isArray(wl.homerooms)) {
      for (const hr of wl.homerooms) {
        if (!hr || !hr.id) continue;
        const cKey = `${hr.grade}-${hr.cls}`;
        homeroomIdByClass[cKey] = hr.id;
        const rawName = (plan.homeroomNames && plan.homeroomNames[cKey]) || hr.name || `${hr.grade}年${hr.cls}組担任`;
        const obj = {
          id: hr.id,
          grade: Number(hr.grade),
          cls: Number(hr.cls),
          classKey: cKey,
          name: rawName,
          roleLabel: `${hr.grade}年${hr.cls}組 担任`,
          type: 'homeroom',
          workload: hr
        };
        byId[hr.id] = obj;
        homeroomsList.push(obj);
      }
    }

    // 1〜6年の担任が wl.homerooms に一部含まれない場合に備えて補完
    const counts = getGradeCounts(plan);
    // 既存パターンを推定 (例: '5-1' vs 'hr_5-1')
    let idPrefix = '';
    const sampleHr = homeroomsList[0];
    if (sampleHr && sampleHr.id !== sampleHr.classKey) {
      const idx = sampleHr.id.indexOf(sampleHr.classKey);
      if (idx > 0) idPrefix = sampleHr.id.slice(0, idx);
    }

    for (let g = 1; g <= 6; g++) {
      for (let c = 1; c <= counts[g]; c++) {
        const cKey = `${g}-${c}`;
        if (!homeroomIdByClass[cKey]) {
          const guessedId = idPrefix + cKey;
          homeroomIdByClass[cKey] = guessedId;
          const rawName = (plan.homeroomNames && plan.homeroomNames[cKey]) || `${g}年${c}組担任`;
          const obj = {
            id: guessedId,
            grade: g,
            cls: c,
            classKey: cKey,
            name: rawName,
            roleLabel: `${g}年${c}組 担任`,
            type: 'homeroom',
            workload: null
          };
          byId[guessedId] = obj;
          homeroomsList.push(obj);
        }
      }
    }

    // 専科
    const specs = Array.isArray(plan.specialists) ? plan.specialists : [];
    const wlSpecs = Array.isArray(wl.specialists) ? wl.specialists : [];
    for (const sp of specs) {
      if (!sp || !sp.id) continue;
      const wlMatch = wlSpecs.find(x => x.id === sp.id) || null;
      const obj = {
        id: sp.id,
        name: sp.name || sp.id,
        roleLabel: sp.roleLabel || '専科',
        type: 'specialist',
        musicRoom: sp.musicRoom || null,
        shortTime: Boolean(sp.shortTime),
        unavailable: Array.isArray(sp.unavailable) ? sp.unavailable : [],
        unavailableLabel: sp.unavailableLabel || {},
        workload: wlMatch
      };
      byId[sp.id] = obj;
      specialistsList.push(obj);
    }

    homeroomsList.sort((a, b) => (b.grade - a.grade) || (a.cls - b.cls));

    return { byId, homeroomIdByClass, homeroomsList, specialistsList, workloads: wl };
  }

  function getTeacherShortLabel(teacherId, catalog) {
    if (!teacherId) return '';
    const t = catalog.byId[teacherId];
    if (!t) return String(teacherId);
    if (t.type === 'specialist') {
      return t.name || t.roleLabel || t.id;
    }
    const nm = (t.name || '').trim();
    if (!nm || nm === t.classKey || nm === `${t.grade}年${t.cls}組` || nm === `${t.grade}年${t.cls}組担任`) {
      return `${t.grade}-${t.cls}`;
    }
    if (nm.includes(`${t.grade}-${t.cls}`) || nm.includes(`${t.grade}年${t.cls}組`)) {
      return nm;
    }
    return `${t.grade}-${t.cls} ${nm}`;
  }

  // ---------- 勤務不可ヘルパー ----------
  function findUnavailIndex(list, day, period) {
    if (!Array.isArray(list)) return -1;
    return list.findIndex(u => Number(u.day) === Number(day) && Number(u.period) === Number(period));
  }

  function getUnavailLabel(labelMap, day, period) {
    if (!labelMap) return '';
    return labelMap[`${day}-${period}`] || labelMap[`${day}_${period}`] || labelMap[`${day},${period}`] || '';
  }

  function setUnavailLabel(labelMap, day, period, text) {
    if (!labelMap) return;
    delete labelMap[`${day}_${period}`];
    delete labelMap[`${day},${period}`];
    if (text && text !== '不可') {
      labelMap[`${day}-${period}`] = text;
    } else {
      delete labelMap[`${day}-${period}`];
    }
  }

  // ---------- 通知・ダイアログ・ビジー ----------
  function showToast(message, type) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type || ''}`;
    toast.innerHTML = `<span>${esc(message)}</span><button type="button" class="btn btn-ghost btn-xs" style="color:#fff;padding:0 4px;">✕</button>`;
    toast.querySelector('button').addEventListener('click', () => toast.remove());
    container.appendChild(toast);
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 4500);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  }

  function askConfirm(title, message, okLabel) {
    return new Promise(resolve => {
      state.confirmResolver = resolve;
      document.getElementById('modal-confirm-title').textContent = title || '確認';
      document.getElementById('modal-confirm-message').textContent = message;
      document.getElementById('btn-confirm-ok').textContent = okLabel || '実行する';
      openModal('modal-confirm');
    });
  }

  function resolveConfirm(result) {
    closeModal('modal-confirm');
    if (state.confirmResolver) {
      const fn = state.confirmResolver;
      state.confirmResolver = null;
      fn(result);
    }
  }

  function runWithBusy(text, fn) {
    const overlay = document.getElementById('busy-overlay');
    const txtEl = document.getElementById('busy-text');
    if (txtEl) txtEl.textContent = text || '処理しています...';
    if (overlay) overlay.classList.remove('hidden');

    return new Promise(resolve => {
      setTimeout(async () => {
        try {
          const res = await fn();
          resolve(res);
        } catch (err) {
          console.error(err);
          showToast(`エラーが発生しました: ${err && err.message ? err.message : String(err)}`, 'err');
          resolve(null);
        } finally {
          if (overlay) overlay.classList.add('hidden');
        }
      }, 24);
    });
  }

  // ---------- 自動保存 & Undo ----------
  function saveToStorage() {
    const statusEl = document.getElementById('autosave-status');
    const textEl = document.getElementById('autosave-text');
    try {
      if (state.plan) {
        state.plan.meta = state.plan.meta || {};
        state.plan.meta.updatedAt = new Date().toISOString();
        localStorage.setItem(STORAGE_KEY_PLAN, JSON.stringify(state.plan));
      }
      localStorage.setItem(STORAGE_KEY_UI, JSON.stringify({
        currentStep: state.currentStep,
        s1Tab: state.s1Tab,
        s1Grade: state.s1Grade,
        s2Grade: state.s2Grade,
        s2Week: state.s2Week,
        s3Tab: state.s3Tab,
        s3Grade: state.s3Grade,
        s3Week: state.s3Week,
        seed: state.seed
      }));
      if (statusEl && textEl) {
        statusEl.className = 'autosave-pill';
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        textEl.textContent = `自動保存済み ${hh}:${mm}`;
      }
    } catch (e) {
      if (statusEl && textEl) {
        statusEl.className = 'autosave-pill error';
        textEl.textContent = 'ブラウザ保存不可';
      }
    }
  }

  function pushUndoSnapshot() {
    if (!state.plan) return;
    state.undoStack.push(clonePlan(state.plan));
    if (state.undoStack.length > MAX_UNDO) {
      state.undoStack.shift();
    }
    updateUndoButton();
  }

  function performUndo() {
    if (!state.undoStack.length) return;
    state.plan = safeNormalize(state.undoStack.pop());
    state.selectedSwap = null;
    state.swapMap = null;
    saveToStorage();
    renderAll();
    updateUndoButton();
    showToast('直前の状態に戻しました', 'ok');
  }

  function updateUndoButton() {
    const btn = document.getElementById('btn-undo');
    if (!btn) return;
    const len = state.undoStack.length;
    btn.disabled = len === 0;
    btn.textContent = len > 0 ? `↩ 元に戻す (${len})` : '↩ 元に戻す';
  }

  // ---------- ヘッダー & ステップナビ更新 ----------
  function renderHeader() {
    const infoEl = document.getElementById('header-plan-info');
    if (!infoEl || !state.plan) return;
    const meta = state.plan.meta || {};
    const counts = getGradeCounts(state.plan);
    const totalClasses = Object.values(counts).reduce((a, b) => a + b, 0);
    const completed = Array.isArray(state.plan.completedStages) ? state.plan.completedStages.length : 0;
    infoEl.textContent = `${meta.year || '年度未設定'} / ${meta.school || '学校名未設定'} / ${meta.title || '時間割案'}（全${totalClasses}学級・編成 ${completed}/7段階）`;

    document.querySelectorAll('.step-tab').forEach(btn => {
      const s = Number(btn.dataset.step);
      btn.classList.toggle('active', s === state.currentStep);
      btn.classList.toggle('done', s === 2 && completed === 7);
    });

    document.querySelectorAll('.step-panel').forEach(panel => {
      panel.classList.toggle('active', panel.id === `step-${state.currentStep}`);
    });
  }

  function switchStep(step) {
    state.currentStep = step;
    state.selectedSwap = null;
    state.swapMap = null;
    renderHeader();
    if (step === 1) renderStep1();
    if (step === 2) renderStep2();
    if (step === 3) renderStep3();
    saveToStorage();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- ステップ① レンダリング ----------
  function renderStep1() {
    renderImportNotices();
    updateStep1Badges();

    document.querySelectorAll('#step1-tabs .subtab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.s1tab === state.s1Tab);
    });
    document.querySelectorAll('.s1-subpanel').forEach(p => {
      p.classList.toggle('active', p.id === `s1-panel-${state.s1Tab}`);
    });

    if (state.s1Tab === 'basic') renderStep1Basic();
    if (state.s1Tab === 'workloads') renderStep1Workloads();
    if (state.s1Tab === 'rules') renderStep1Rules();
  }

  function renderImportNotices() {
    const banner = document.getElementById('import-notices-banner');
    const list = document.getElementById('import-notices-list');
    const countEl = document.getElementById('import-notices-count');
    if (!banner || !list) return;

    const notices = (state.plan && Array.isArray(state.plan.importNotices)) ? state.plan.importNotices : [];
    if (!notices.length || state.noticesDismissed) {
      banner.classList.add('hidden');
      return;
    }
    banner.classList.remove('hidden');
    countEl.textContent = `${notices.length}件`;
    list.innerHTML = notices.map(n => `<li>${esc(n)}</li>`).join('');
  }

  function updateStep1Badges() {
    const counts = getGradeCounts(state.plan);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const bBasic = document.getElementById('badge-s1-basic');
    if (bBasic) {
      bBasic.textContent = `${total}学級`;
      bBasic.className = 'subtab-badge';
    }

    const wl = safeCalcWorkloads(state.plan);
    const bWl = document.getElementById('badge-s1-workloads');
    if (bWl) {
      const ngCount = (wl.homerooms || []).filter(h => h.selfClassOk === false).length;
      if (ngCount > 0) {
        bWl.textContent = `自クラス未担当 ${ngCount}`;
        bWl.className = 'subtab-badge err';
      } else if (wl.gradeStats && wl.gradeStats[6]) {
        const diff6 = wl.gradeStats[6].diff ?? 0;
        bWl.textContent = `6年差 ${formatHours(diff6)}h`;
        bWl.className = diff6 <= 1.5 ? 'subtab-badge ok' : 'subtab-badge warn';
      } else {
        bWl.textContent = '';
      }
    }

    const bRules = document.getElementById('badge-s1-rules');
    if (bRules) {
      const spCount = (state.plan.specialists || []).length;
      bRules.textContent = `専科${spCount}名`;
      bRules.className = 'subtab-badge';
    }
  }

  // --- Step1 (a) 基本設定 ---
  function renderStep1Basic() {
    const plan = state.plan;
    const meta = plan.meta || {};
    document.getElementById('meta-year').value = meta.year || '';
    document.getElementById('meta-school').value = meta.school || '';
    document.getElementById('meta-title').value = meta.title || '';
    document.getElementById('has-special-needs').checked = Boolean(plan.hasSpecialNeeds);

    const counts = getGradeCounts(plan);
    const countsGrid = document.getElementById('grade-counts-grid');
    countsGrid.innerHTML = [1, 2, 3, 4, 5, 6].map(g => `
      <label class="count-box">
        <span>${g}年</span>
        <input type="number" min="1" max="10" value="${counts[g]}" data-count-grade="${g}" class="num">
      </label>
    `).join('');

    countsGrid.querySelectorAll('input[data-count-grade]').forEach(inp => {
      inp.addEventListener('change', () => {
        const g = Number(inp.dataset.countGrade);
        const val = Math.max(1, Math.min(10, parseInt(inp.value, 10) || 1));
        inp.value = val;
        state.plan.counts[g] = val;
        state.plan = safeNormalize(state.plan);
        saveToStorage();
        renderHeader();
        updateStep1Badges();
        showToast(`${g}年生の学級数を ${val}組 に変更しました`, 'ok');
      });
    });

    // 曜日別校時数テーブル
    const days = getDays();
    const wrap = document.getElementById('periods-table-wrap');
    let html = `<table class="data-table"><thead><tr><th>学年</th>${days.map(d => `<th>${esc(d)}</th>`).join('')}<th>週枠計</th></tr></thead><tbody>`;
    for (let g = 1; g <= 6; g++) {
      const pArr = getGradePeriods(plan, g);
      const sum = pArr.reduce((a, b) => a + b, 0);
      html += `<tr><th>${g}年</th>`;
      for (let d = 0; d < 5; d++) {
        html += `<td><input type="number" min="4" max="6" value="${pArr[d]}" class="periods-input num" data-pgrade="${g}" data-pday="${d}"></td>`;
      }
      html += `<td class="num" id="periods-sum-${g}"><strong>${sum}</strong>コマ</td></tr>`;
    }
    html += `</tbody></table>`;
    wrap.innerHTML = html;

    wrap.querySelectorAll('input.periods-input').forEach(inp => {
      inp.addEventListener('change', () => {
        const g = Number(inp.dataset.pgrade);
        const d = Number(inp.dataset.pday);
        const val = Math.max(4, Math.min(6, parseInt(inp.value, 10) || 5));
        inp.value = val;
        state.plan.periods = state.plan.periods || {};
        if (!Array.isArray(state.plan.periods[g])) {
          state.plan.periods[g] = getGradePeriods(state.plan, g);
        }
        state.plan.periods[g][d] = val;
        const sum = state.plan.periods[g].reduce((a, b) => a + b, 0);
        const sumCell = document.getElementById(`periods-sum-${g}`);
        if (sumCell) sumCell.innerHTML = `<strong>${sum}</strong>コマ`;
        saveToStorage();
      });
    });
  }

  // --- Step1 (b) 教科担任と持ち時数 ---
  function renderStep1Workloads() {
    document.querySelectorAll('#s1-grade-pills .pill-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.grade === state.s1Grade);
    });
    document.getElementById('toggle-all-subjects').checked = state.showAllSubjects;

    const copyBtn = document.getElementById('btn-copy-cls1-hours');
    if (copyBtn) {
      copyBtn.classList.toggle('hidden', state.s1Grade === '1-3');
    }

    const titleEl = document.getElementById('workloads-matrix-title');
    if (titleEl) {
      titleEl.textContent = state.s1Grade === '1-3'
        ? '1〜3年生 教科担任と週時数'
        : `${state.s1Grade}年生 教科担任と週時数`;
    }

    const container = document.getElementById('workloads-matrix-container');
    const gradesToShow = state.s1Grade === '1-3' ? [3, 2, 1] : [Number(state.s1Grade)];
    const catalog = getTeacherCatalog(state.plan);

    let html = '';
    for (const g of gradesToShow) {
      html += renderGradeWorkloadMatrix(g, catalog);
    }
    container.innerHTML = html;

    // イベント紐付け（DOM再構築せずに集計のみ更新してフォーカス維持）
    container.querySelectorAll('input.homeroom-name-input').forEach(inp => {
      inp.addEventListener('input', () => {
        const cKey = inp.dataset.ckey;
        state.plan.homeroomNames = state.plan.homeroomNames || {};
        state.plan.homeroomNames[cKey] = inp.value;
        saveToStorage();
        renderWorkloadSummaryPanel();
      });
    });

    container.querySelectorAll('select.assign-select').forEach(sel => {
      sel.addEventListener('change', () => {
        const cKey = sel.dataset.ckey;
        const subj = sel.dataset.subj;
        state.plan.assignments = state.plan.assignments || {};
        state.plan.assignments[cKey] = state.plan.assignments[cKey] || {};
        state.plan.assignments[cKey][subj] = sel.value;
        saveToStorage();
        renderWorkloadSummaryPanel();
        updateStep1Badges();
      });
    });

    container.querySelectorAll('input.hours-input').forEach(inp => {
      inp.addEventListener('input', () => {
        const cKey = inp.dataset.ckey;
        const subj = inp.dataset.subj;
        const val = Math.max(0, parseFloat(inp.value) || 0);
        state.plan.hours = state.plan.hours || {};
        state.plan.hours[cKey] = state.plan.hours[cKey] || {};
        state.plan.hours[cKey][subj] = val;
        updateClassHourTotalCell(cKey);
        saveToStorage();
        renderWorkloadSummaryPanel();
        updateStep1Badges();
      });
    });

    renderWorkloadSummaryPanel();
  }

  function updateClassHourTotalCell(cKey) {
    const cell = document.getElementById(`class-total-${cKey}`);
    if (!cell) return;
    const hObj = (state.plan.hours && state.plan.hours[cKey]) || {};
    const sum = Object.values(hObj).reduce((acc, v) => acc + (Number(v) || 0), 0);
    cell.textContent = `${formatHours(sum)} 時間`;
  }

  function renderGradeWorkloadMatrix(grade, catalog) {
    const plan = state.plan;
    const counts = getGradeCounts(plan);
    const nCls = counts[grade];
    const allSubjects = getSubjects();
    const stdIds = GRADE_STANDARD_SUBJECTS[grade] || [];

    const visibleSubjects = state.showAllSubjects
      ? allSubjects
      : allSubjects.filter(sub => {
          if (stdIds.includes(sub.id)) return true;
          for (let c = 1; c <= nCls; c++) {
            const key = `${grade}-${c}`;
            if ((plan.hours && plan.hours[key] && Number(plan.hours[key][sub.id]) > 0) ||
                (plan.assignments && plan.assignments[key] && plan.assignments[key][sub.id])) {
              return true;
            }
          }
          return false;
        });

    const sameGradeHrs = catalog.homeroomsList.filter(h => h.grade === grade).sort((a, b) => a.cls - b.cls);
    const otherGradeHrs = catalog.homeroomsList.filter(h => h.grade !== grade);
    const specs = catalog.specialistsList;

    let html = `<div class="grade-subblock">`;
    if (state.s1Grade === '1-3') {
      html += `<h3 class="grade-subblock-title">${grade}年生（${nCls}学級）</h3>`;
    }
    html += `<table class="matrix-table"><thead><tr><th class="matrix-subj-col">教科</th>`;
    for (let c = 1; c <= nCls; c++) {
      const cKey = `${grade}-${c}`;
      const hrName = (plan.homeroomNames && plan.homeroomNames[cKey]) || '';
      html += `<th>
        <div class="class-col-header">
          <span class="class-col-title">${grade}年${c}組</span>
          <input type="text" class="homeroom-name-input" data-ckey="${cKey}" value="${esc(hrName)}" placeholder="担任名">
        </div>
      </th>`;
    }
    html += `</tr></thead><tbody>`;

    for (const sub of visibleSubjects) {
      html += `<tr><th class="matrix-subj-col"><span class="mini-tag subj-${esc(sub.id)}">${esc(sub.name)}</span></th>`;
      for (let c = 1; c <= nCls; c++) {
        const cKey = `${grade}-${c}`;
        const assigned = (plan.assignments && plan.assignments[cKey] && plan.assignments[cKey][sub.id]) || '';
        const hrs = (plan.hours && plan.hours[cKey] && plan.hours[cKey][sub.id] !== undefined)
          ? plan.hours[cKey][sub.id]
          : 0;

        html += `<td><div class="assign-cell-wrap">
          <select class="assign-select" data-ckey="${cKey}" data-subj="${esc(sub.id)}" aria-label="${grade}年${c}組 ${esc(sub.name)} 担当">
            ${buildTeacherOptionsHtml(assigned, sameGradeHrs, specs, otherGradeHrs, catalog)}
          </select>
          <input type="number" step="0.5" min="0" max="15" class="hours-input" data-ckey="${cKey}" data-subj="${esc(sub.id)}" value="${esc(hrs)}" aria-label="${grade}年${c}組 ${esc(sub.name)} 時数">
        </div></td>`;
      }
      html += `</tr>`;
    }

    html += `<tr class="matrix-total-row"><th class="matrix-subj-col">週合計時数</th>`;
    for (let c = 1; c <= nCls; c++) {
      const cKey = `${grade}-${c}`;
      const hObj = (plan.hours && plan.hours[cKey]) || {};
      const sum = Object.values(hObj).reduce((acc, v) => acc + (Number(v) || 0), 0);
      html += `<td id="class-total-${cKey}" class="num">${formatHours(sum)} 時間</td>`;
    }
    html += `</tr></tbody></table></div>`;
    return html;
  }

  function buildTeacherOptionsHtml(selectedId, sameGradeHrs, specs, otherGradeHrs, catalog) {
    let html = `<option value="">— 未設定 —</option>`;
    if (sameGradeHrs.length) {
      html += `<optgroup label="同学年担任">`;
      for (const h of sameGradeHrs) {
        const label = getTeacherShortLabel(h.id, catalog);
        html += `<option value="${esc(h.id)}"${selectedId === h.id ? ' selected' : ''}>${esc(label)}</option>`;
      }
      html += `</optgroup>`;
    }
    if (specs.length) {
      html += `<optgroup label="専科教員">`;
      for (const s of specs) {
        html += `<option value="${esc(s.id)}"${selectedId === s.id ? ' selected' : ''}>${esc(s.name)}（${esc(s.roleLabel)}）</option>`;
      }
      html += `</optgroup>`;
    }
    if (otherGradeHrs.length) {
      html += `<optgroup label="他学年担任">`;
      for (const h of otherGradeHrs) {
        const label = getTeacherShortLabel(h.id, catalog);
        html += `<option value="${esc(h.id)}"${selectedId === h.id ? ' selected' : ''}>${esc(label)}</option>`;
      }
      html += `</optgroup>`;
    }
    if (selectedId && !catalog.byId[selectedId]) {
      html += `<option value="${esc(selectedId)}" selected>${esc(selectedId)}</option>`;
    }
    return html;
  }

  function renderWorkloadSummaryPanel() {
    const panel = document.getElementById('workload-summary-panel');
    if (!panel) return;
    const wl = safeCalcWorkloads(state.plan);
    const gradeStats = wl.gradeStats || {};

    let html = `<div class="summary-card">
      <div class="summary-card-title">
        <span>📊 学年別 持ち時数バランス</span>
      </div>`;

    const statGrades = [6, 5, 4].filter(g => gradeStats[g]);
    if (statGrades.length === 0) {
      html += `<div class="text-muted text-sm">集計データがありません</div>`;
    } else {
      for (const g of statGrades) {
        const st = gradeStats[g];
        const diff = Number(st.diff) || 0;
        const cls = diff <= 1.5 ? 'pill-ok' : (diff <= 2.5 ? 'pill-warn' : 'pill-err');
        html += `<div class="stat-bar-row">
          <span><strong>${g}年担任</strong>（最小 ${formatHours(st.min)}h 〜 最大 ${formatHours(st.max)}h）</span>
          <span class="pill ${cls} num">差 ${formatHours(diff)}h</span>
        </div>`;
      }
    }
    html += `</div>`;

    // 表示中（または4〜6年）の担任一覧
    const activeGrades = state.s1Grade === '1-3' ? [3, 2, 1] : [Number(state.s1Grade)];
    const homerooms = (wl.homerooms || []).filter(h => activeGrades.includes(Number(h.grade)));
    const fallbackHrs = (wl.homerooms || []).filter(h => [6, 5, 4].includes(Number(h.grade)));
    const listToShow = homerooms.length ? homerooms : fallbackHrs;

    html += `<div class="summary-card">
      <div class="summary-card-title">
        <span>👩‍🏫 担任別の持ち時数・自クラス担当</span>
      </div>`;
    if (!listToShow.length) {
      html += `<div class="text-muted text-sm">この学年の担任集計はありません</div>`;
    } else {
      for (const h of listToShow) {
        const cKey = `${h.grade}-${h.cls}`;
        const dispName = (state.plan.homeroomNames && state.plan.homeroomNames[cKey]) || h.name || `${h.grade}年${h.cls}組`;
        const tags = Object.entries(h.bySubject || {})
          .filter(([, v]) => Number(v) > 0)
          .map(([sid, v]) => `<span class="mini-tag">${esc(getSubjectInfo(sid).shortName)} ${formatHours(v)}</span>`)
          .join('');
        const selfOk = h.selfClassOk !== false;
        const missingTxt = Array.isArray(h.missingSelfSubjects) && h.missingSelfSubjects.length
          ? `: ${h.missingSelfSubjects.map(s => getSubjectInfo(s).shortName).join('・')}`
          : '';
        html += `<div class="teacher-wl-item">
          <div class="teacher-wl-top">
            <span>${esc(h.grade)}-${esc(h.cls)} ${esc(dispName)}</span>
            <span class="num">${formatHours(h.total)} 時間</span>
          </div>
          <div style="margin-top:3px;">
            ${selfOk
              ? `<span class="self-check-ok">✓ 自クラス担当OK</span>`
              : `<span class="self-check-ng">⚠ 自クラス未担当${esc(missingTxt)}</span>`}
          </div>
          ${tags ? `<div class="teacher-wl-tags">${tags}</div>` : ''}
        </div>`;
      }
    }
    html += `</div>`;

    // 専科一覧
    const specs = wl.specialists || [];
    html += `<div class="summary-card">
      <div class="summary-card-title">
        <span>🎓 専科教員の持ち時数</span>
      </div>`;
    if (!specs.length) {
      html += `<div class="text-muted text-sm">専科教員が登録されていません</div>`;
    } else {
      for (const sp of specs) {
        const tags = Object.entries(sp.bySubject || {})
          .filter(([, v]) => Number(v) > 0)
          .map(([sid, v]) => `<span class="mini-tag">${esc(getSubjectInfo(sid).shortName)} ${formatHours(v)}</span>`)
          .join('');
        html += `<div class="teacher-wl-item">
          <div class="teacher-wl-top">
            <span>${esc(sp.name)} <small class="text-muted">(${esc(sp.roleLabel || '専科')})</small></span>
            <span class="num">${formatHours(sp.total)} 時間</span>
          </div>
          ${tags ? `<div class="teacher-wl-tags">${tags}</div>` : ''}
        </div>`;
      }
    }
    html += `</div>`;

    panel.innerHTML = html;
  }

  // --- Step1 (c) 専科・勤務不可・特別教室ルール ---
  function renderStep1Rules() {
    document.querySelectorAll('#unavail-mode-pills .pill-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.umode === state.unavailMode);
    });

    const addBtn = document.getElementById('btn-add-specialist');
    if (addBtn) addBtn.classList.toggle('hidden', state.unavailMode !== 'specialists');

    renderUnavailTeacherList();
    renderUnavailDetailEditor();
    renderRulesPanel();
  }

  function getUnavailCandidates() {
    if (state.unavailMode === 'specialists') {
      return (state.plan.specialists || []).map(sp => ({
        id: sp.id,
        name: sp.name || sp.id,
        sub: `${sp.roleLabel || '専科'}${sp.shortTime ? '・時短' : ''}`,
        count: Array.isArray(sp.unavailable) ? sp.unavailable.length : 0,
        kind: 'specialist',
        ref: sp
      }));
    }
    const counts = getGradeCounts(state.plan);
    const list = [];
    for (const g of [6, 5, 4]) {
      for (let c = 1; c <= counts[g]; c++) {
        const key = `${g}-${c}`;
        const arr = (state.plan.homeroomUnavailable && state.plan.homeroomUnavailable[key]) || [];
        const nm = (state.plan.homeroomNames && state.plan.homeroomNames[key]) || '';
        list.push({
          id: key,
          name: `${g}年${c}組 ${nm}`.trim(),
          sub: `${g}年担任`,
          count: arr.length,
          kind: 'homeroom',
          classKey: key
        });
      }
    }
    return list;
  }

  function renderUnavailTeacherList() {
    const listEl = document.getElementById('unavail-teacher-list');
    const items = getUnavailCandidates();

    if (!items.length) {
      listEl.innerHTML = `<div class="text-muted text-sm">該当する教員がいません</div>`;
      state.selectedUnavailId = null;
      return;
    }

    if (!state.selectedUnavailId || !items.some(i => i.id === state.selectedUnavailId)) {
      state.selectedUnavailId = items[0].id;
    }

    listEl.innerHTML = items.map(item => `
      <button type="button" class="teacher-select-item${item.id === state.selectedUnavailId ? ' active' : ''}" data-uid="${esc(item.id)}">
        <div>
          <div class="teacher-select-name">${esc(item.name)}</div>
          <div class="teacher-select-role">${esc(item.sub)}</div>
        </div>
        <span class="pill ${item.count > 0 ? 'pill-warn' : 'pill-info'} num">${item.count}コマ</span>
      </button>
    `).join('');

    listEl.querySelectorAll('.teacher-select-item').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedUnavailId = btn.dataset.uid;
        renderUnavailTeacherList();
        renderUnavailDetailEditor();
      });
    });
  }

  function renderUnavailDetailEditor() {
    const editor = document.getElementById('unavail-detail-editor');
    const items = getUnavailCandidates();
    const target = items.find(i => i.id === state.selectedUnavailId);
    if (!target) {
      editor.innerHTML = `<div class="text-muted">左の一覧から教員を選択してください。</div>`;
      return;
    }

    const days = getDays();
    const isSpec = target.kind === 'specialist';
    const sp = isSpec ? target.ref : null;
    if (isSpec) {
      sp.unavailable = sp.unavailable || [];
      sp.unavailableLabel = sp.unavailableLabel || {};
    } else {
      state.plan.homeroomUnavailable = state.plan.homeroomUnavailable || {};
      state.plan.homeroomUnavailable[target.classKey] = state.plan.homeroomUnavailable[target.classKey] || [];
    }

    const unavailList = isSpec ? sp.unavailable : state.plan.homeroomUnavailable[target.classKey];
    const labelMap = isSpec ? sp.unavailableLabel : {};

    let html = '';
    if (isSpec) {
      html += `
        <div class="form-grid-2 mb-12">
          <label class="field">
            <span class="field-label">表示名</span>
            <input type="text" class="input" id="spec-edit-name" value="${esc(sp.name || '')}">
          </label>
          <label class="field">
            <span class="field-label">担当教科・役割</span>
            <input type="text" class="input" id="spec-edit-role" value="${esc(sp.roleLabel || '')}">
          </label>
        </div>
        <div class="form-grid-2 mb-12">
          <label class="field">
            <span class="field-label">音楽室割当（音楽専科の場合）</span>
            <select class="select" id="spec-edit-musicroom">
              <option value=""${!sp.musicRoom ? ' selected' : ''}>指定なし</option>
              <option value="music1"${sp.musicRoom === 'music1' ? ' selected' : ''}>音楽室①</option>
              <option value="music2"${sp.musicRoom === 'music2' ? ' selected' : ''}>音楽室②</option>
            </select>
          </label>
          <div class="field" style="justify-content:flex-end;">
            <span class="field-label">ワンクリック設定</span>
            <button type="button" id="btn-toggle-shorttime" class="btn ${sp.shortTime ? 'btn-accent' : 'btn-outline'}">
              ⏰ 時短（1・5・6校時不可）: ${sp.shortTime ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>
      `;
    } else {
      html += `<div class="mb-12" style="display:flex;align-items:center;justify-content:space-between;">
        <strong>${esc(target.name)} の勤務不可・会議枠設定</strong>
      </div>`;
    }

    const quickTags = ['不可', '時短', '初任研', '研修', '出張'];
    html += `
      <div class="toolbar-row mb-8" style="background:#fff;padding:8px 10px;border:1px solid var(--border);border-radius:6px;">
        <div class="toolbar-left">
          <span class="text-sm"><strong>クリック時のラベル:</strong></span>
          <div class="pill-group" id="unavail-tag-pills">
            ${quickTags.map(tag => `<button type="button" class="pill-btn${state.unavailClickTag === tag ? ' active' : ''}" data-utag="${esc(tag)}">${esc(tag)}</button>`).join('')}
          </div>
        </div>
        <div class="toolbar-right">
          ${isSpec ? `<button type="button" class="btn btn-outline btn-xs" id="btn-preset-shoninken">初任研（月1〜4・水5）</button>` : ''}
          <button type="button" class="btn btn-ghost btn-xs" id="btn-clear-unavail">すべて勤務可に戻す</button>
          ${isSpec ? `<button type="button" class="btn btn-danger-outline btn-xs" id="btn-del-specialist">削除</button>` : ''}
        </div>
      </div>
    `;

    html += `<table class="unavail-grid-table"><thead><tr><th style="width:62px;">校時</th>`;
    for (const d of days) html += `<th>${esc(d)}</th>`;
    html += `</tr></thead><tbody>`;
    for (let p = 1; p <= 6; p++) {
      html += `<tr><th>${p}校時</th>`;
      for (let d = 0; d < 5; d++) {
        const isUnavail = findUnavailIndex(unavailList, d, p) !== -1;
        const lbl = isUnavail ? (getUnavailLabel(labelMap, d, p) || '不可') : '可';
        html += `<td>
          <button type="button" class="unavail-cell-btn${isUnavail ? ' is-unavail' : ''}" data-uday="${d}" data-uperiod="${p}">
            ${isUnavail ? `<span>✖ ${esc(lbl)}</span>` : `<span>可</span>`}
          </button>
        </td>`;
      }
      html += `</tr>`;
    }
    html += `</tbody></table>`;

    editor.innerHTML = html;

    if (isSpec) {
      document.getElementById('spec-edit-name').addEventListener('input', e => {
        sp.name = e.target.value;
        saveToStorage();
        renderUnavailTeacherList();
      });
      document.getElementById('spec-edit-role').addEventListener('input', e => {
        sp.roleLabel = e.target.value;
        saveToStorage();
        renderUnavailTeacherList();
      });
      document.getElementById('spec-edit-musicroom').addEventListener('change', e => {
        sp.musicRoom = e.target.value || null;
        saveToStorage();
      });
      document.getElementById('btn-toggle-shorttime').addEventListener('click', () => {
        sp.shortTime = !sp.shortTime;
        if (sp.shortTime) {
          for (let d = 0; d < 5; d++) {
            for (const p of [1, 5, 6]) {
              if (findUnavailIndex(sp.unavailable, d, p) === -1) {
                sp.unavailable.push({ day: d, period: p });
              }
              if (!getUnavailLabel(sp.unavailableLabel, d, p)) {
                setUnavailLabel(sp.unavailableLabel, d, p, '時短');
              }
            }
          }
          showToast(`${sp.name} に時短勤務（1・5・6校時不可）を設定しました`, 'ok');
        } else {
          sp.unavailable = sp.unavailable.filter(u => {
            if (![1, 5, 6].includes(Number(u.period))) return true;
            const lbl = getUnavailLabel(sp.unavailableLabel, u.day, u.period);
            if (!lbl || lbl === '時短') {
              setUnavailLabel(sp.unavailableLabel, u.day, u.period, '');
              return false;
            }
            return true;
          });
          showToast(`${sp.name} の時短勤務設定を解除しました`, 'ok');
        }
        saveToStorage();
        renderUnavailTeacherList();
        renderUnavailDetailEditor();
      });

      const shoninBtn = document.getElementById('btn-preset-shoninken');
      if (shoninBtn) {
        shoninBtn.addEventListener('click', () => {
          const slots = [
            { day: 0, period: 1 }, { day: 0, period: 2 },
            { day: 0, period: 3 }, { day: 0, period: 4 },
            { day: 2, period: 5 }
          ];
          for (const s of slots) {
            if (findUnavailIndex(sp.unavailable, s.day, s.period) === -1) {
              sp.unavailable.push({ day: s.day, period: s.period });
            }
            setUnavailLabel(sp.unavailableLabel, s.day, s.period, '初任研');
          }
          saveToStorage();
          renderUnavailTeacherList();
          renderUnavailDetailEditor();
          showToast('初任研の勤務不可枠（月1〜4・水5）を設定しました', 'ok');
        });
      }

      document.getElementById('btn-del-specialist').addEventListener('click', async () => {
        const ok = await askConfirm('専科の削除', `「${sp.name}」を一覧から削除しますか？`, '削除する');
        if (!ok) return;
        state.plan.specialists = state.plan.specialists.filter(x => x.id !== sp.id);
        state.selectedUnavailId = null;
        saveToStorage();
        renderUnavailTeacherList();
        renderUnavailDetailEditor();
        updateStep1Badges();
      });
    }

    editor.querySelectorAll('#unavail-tag-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.unavailClickTag = btn.dataset.utag;
        editor.querySelectorAll('#unavail-tag-pills .pill-btn').forEach(b => {
          b.classList.toggle('active', b === btn);
        });
      });
    });

    document.getElementById('btn-clear-unavail').addEventListener('click', () => {
      if (isSpec) {
        sp.unavailable = [];
        sp.unavailableLabel = {};
        sp.shortTime = false;
      } else {
        state.plan.homeroomUnavailable[target.classKey] = [];
      }
      saveToStorage();
      renderUnavailTeacherList();
      renderUnavailDetailEditor();
    });

    editor.querySelectorAll('.unavail-cell-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const d = Number(btn.dataset.uday);
        const p = Number(btn.dataset.uperiod);
        const idx = findUnavailIndex(unavailList, d, p);
        if (idx !== -1) {
          unavailList.splice(idx, 1);
          if (isSpec) setUnavailLabel(sp.unavailableLabel, d, p, '');
        } else {
          unavailList.push({ day: d, period: p });
          if (isSpec) setUnavailLabel(sp.unavailableLabel, d, p, state.unavailClickTag);
        }
        saveToStorage();
        renderUnavailTeacherList();
        renderUnavailDetailEditor();
      });
    });
  }

  function renderRulesPanel() {
    const body = document.getElementById('rules-panel-body');
    if (!body) return;
    const rules = state.plan.rules = state.plan.rules || {};
    const artMode = rules.artRoomMode || 'shared';

    const switches = [
      { key: 'scienceNoOverlap56', title: '5・6年 理科の非重複', desc: '5・6年生の理科が理科室や理科専科で重ならないようにします。' },
      { key: 'musicTwoRooms', title: '音楽室2室制（音楽室①・②）', desc: '音楽室①と音楽室②の2室を使って並列実施できるようにします。' },
      { key: 'homeNoOverlap56', title: '5・6年 家庭科の非重複', desc: '家庭科室の調理実習等が5・6年生間で重ならないようにします。' },
      { key: 'jpWritingDailyMax1', title: '国語＋書写は1日1時間まで', desc: '国語と書写が同じ日に重複して並ばないようにします。' },
      { key: 'mathDailyMax1', title: '算数は1日1時間まで', desc: '1日のうちに算数が2時間以上入らないようにします。' },
      { key: 'requireSelfClass', title: '担任は自クラスで1教科以上担当', desc: '教科担任制の学年でも担任が自クラスの授業を必ず受け持ちます。' },
      { key: 'sameGradePeNoOverlap', title: '同学年の体育は同時実施しない', desc: '同じ学年の2学級以上が同時に体育を行わないようにします。' }
    ];

    let html = `<div class="rules-grid">
      <div class="rule-box">
        <div class="rule-box-title">🎨 図工室の運用モード</div>
        <label class="radio-card${artMode === 'shared' ? ' selected' : ''}">
          <input type="radio" name="artRoomMode" value="shared"${artMode === 'shared' ? ' checked' : ''}>
          <div>
            <strong>月別共有・時短対応（推奨）</strong>
            <div class="text-sm text-muted">A/B週や時短勤務に合わせ、2学級同時での図工実施を柔軟に許可します。</div>
          </div>
        </label>
        <label class="radio-card${artMode === 'exclusive' ? ' selected' : ''}">
          <input type="radio" name="artRoomMode" value="exclusive"${artMode === 'exclusive' ? ' checked' : ''}>
          <div>
            <strong>1室完全非重複</strong>
            <div class="text-sm text-muted">図工室を常に1学級のみが使用するように厳格に制限します。</div>
          </div>
        </label>

        <div class="divider"></div>
        <label class="field">
          <span class="field-label">🏃 体育の同時実施 上限学級数</span>
          <div style="display:flex;align-items:center;gap:8px;">
            <input type="number" min="1" max="15" id="rule-max-pe" class="input" style="width:90px;" value="${Number(rules.maxSimultaneousPe) || 6}">
            <span class="text-sm text-muted">学級まで同時に実施可</span>
          </div>
        </label>
      </div>

      <div class="rule-box" style="display:flex;flex-direction:column;gap:12px;">
        <div class="rule-box-title">⚙️ その他の編成ルール</div>
        ${switches.map(sw => `
          <label class="switch-row">
            <input type="checkbox" data-rule-key="${sw.key}"${rules[sw.key] !== false ? ' checked' : ''}>
            <span class="switch-slider"></span>
            <span class="switch-label-group">
              <strong>${esc(sw.title)}</strong>
              <small>${esc(sw.desc)}</small>
            </span>
          </label>
        `).join('')}
      </div>
    </div>`;

    body.innerHTML = html;

    body.querySelectorAll('input[name="artRoomMode"]').forEach(r => {
      r.addEventListener('change', () => {
        state.plan.rules.artRoomMode = r.value;
        saveToStorage();
        renderRulesPanel();
      });
    });

    const maxPeEl = document.getElementById('rule-max-pe');
    if (maxPeEl) {
      maxPeEl.addEventListener('change', () => {
        state.plan.rules.maxSimultaneousPe = Math.max(1, Math.min(15, parseInt(maxPeEl.value, 10) || 6));
        maxPeEl.value = state.plan.rules.maxSimultaneousPe;
        saveToStorage();
      });
    }

    body.querySelectorAll('input[data-rule-key]').forEach(chk => {
      chk.addEventListener('change', () => {
        state.plan.rules[chk.dataset.ruleKey] = chk.checked;
        saveToStorage();
      });
    });
  }

  // ---------- ステップ② レンダリング & ソルバー ----------
  function renderStep2() {
    const plan = state.plan;
    const completed = Array.isArray(plan.completedStages) ? plan.completedStages : [];
    const stages = getStageInfos();

    // メタ表示
    const metaBadge = document.getElementById('solver-meta-badge');
    if (metaBadge) {
      const msTxt = state.lastSolveMs !== null ? ` / 前回処理時間: ${Math.round(state.lastSolveMs)}ms` : '';
      metaBadge.textContent = `試行パターン #${state.seed}${msTxt}`;
    }

    // 進行バッジ
    const progPill = document.getElementById('stage-progress-pill');
    if (progPill) {
      progPill.textContent = `${completed.length} / ${stages.length} 完了`;
      progPill.className = `pill ${completed.length === stages.length ? 'pill-ok' : 'pill-info'}`;
    }

    // 7段階カード
    const cardsGrid = document.getElementById('stage-cards-grid');
    const failedStage = state.lastSolveResult && !state.lastSolveResult.ok ? state.lastSolveResult.failedStage : null;
    cardsGrid.innerHTML = stages.map(st => {
      const isDone = completed.includes(st.stage);
      const isFail = failedStage === st.stage;
      const cls = isFail ? 'failed' : (isDone ? 'done' : '');
      const statusBadge = isFail
        ? `<span class="pill pill-err">⚠ 未完了</span>`
        : (isDone ? `<span class="pill pill-ok">✓ 完了</span>` : `<span class="pill">未実行</span>`);

      return `<div class="stage-card ${cls}">
        <div>
          <div class="stage-card-head">
            <span class="stage-num-badge">段階 ${st.stage}</span>
            ${statusBadge}
          </div>
          <h3 class="stage-card-title mt-8">${esc(st.title)}</h3>
          <p class="stage-card-desc mt-8">${esc(st.description)}</p>
        </div>
        <div class="stage-card-actions">
          <button type="button" class="btn btn-outline btn-xs" data-solve-upto="${st.stage}">ここまで作成</button>
          ${isDone ? `<button type="button" class="btn btn-ghost btn-xs" data-clear-from="${st.stage}">ここから解除</button>` : ''}
        </div>
      </div>`;
    }).join('');

    cardsGrid.querySelectorAll('button[data-solve-upto]').forEach(btn => {
      btn.addEventListener('click', () => handleSolveUpTo(Number(btn.dataset.solveUpto)));
    });
    cardsGrid.querySelectorAll('button[data-clear-from]').forEach(btn => {
      btn.addEventListener('click', () => handleClearFrom(Number(btn.dataset.clearFrom)));
    });

    renderStep2SummaryBanner(completed, stages.length);
    renderStep2Preview();
  }

  function renderStep2SummaryBanner(completed, totalStages) {
    const banner = document.getElementById('step2-summary-banner');
    if (!banner) return;
    const res = state.lastSolveResult;
    const audit = safeAuditPlan(state.plan);
    const errCount = (audit.summary && audit.summary.errors) || 0;
    const warnCount = (audit.summary && audit.summary.warnings) || 0;

    if (res && res.ok === false) {
      banner.innerHTML = `<div class="summary-banner error">
        <div>
          <strong>⚠️ 一部の条件で時間割を確定できませんでした（段階 ${esc(res.failedStage || '?')}）</strong>
          <div class="text-sm mt-8">${esc(res.reason || '条件が厳しすぎる可能性があります。ステップ①のルールや勤務不可、またはピン留めを見直してください。')}</div>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="btn-s2-goto-audit">詳細を確認</button>
      </div>`;
    } else if (completed.length === 0) {
      banner.innerHTML = `<div class="summary-banner idle">
        <div>
          <strong>まだ時間割が作成されていません</strong>
          <div class="text-sm">上の「✨ すべて自動で一気に作成」または「▶ 次の1ステップだけ作成」を押して作成を開始してください。</div>
        </div>
      </div>`;
    } else if (completed.length < totalStages) {
      banner.innerHTML = `<div class="summary-banner warn">
        <div>
          <strong>段階 ${completed.length} / ${totalStages} まで配置しました</strong>
          <div class="text-sm">「▶ 次の1ステップだけ作成」で次の段階に進むか、「✨ すべて自動で一気に作成」で残りを完成させられます。</div>
        </div>
      </div>`;
    } else if (errCount === 0 && warnCount === 0) {
      banner.innerHTML = `<div class="summary-banner ok">
        <div>
          <strong>🎉 すべての条件を満たしました！（エラー 0件・注意 0件）</strong>
          <div class="text-sm">7段階すべてが制約違反なしで完成しました。ピン留めやステップ③での最終確認・Excel出力へ進めます。</div>
        </div>
        <button type="button" class="btn btn-success btn-sm" id="btn-s2-goto-step3-inline">確認・Excel出力へ →</button>
      </div>`;
    } else if (errCount === 0) {
      banner.innerHTML = `<div class="summary-banner warn">
        <div>
          <strong>✅ ハード制約をすべて満たして完成しました（確認事項 ${warnCount}件）</strong>
          <div class="text-sm">重大な衝突はありませんが、確認事項があります。ステップ③の「自動チェック結果」で確認できます。</div>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="btn-s2-goto-audit">チェック結果を見る</button>
      </div>`;
    } else {
      banner.innerHTML = `<div class="summary-banner error">
        <div>
          <strong>⚠️ 時間割は配置されましたが、修正が必要な箇所が ${errCount}件あります</strong>
          <div class="text-sm">「🎲 別パターンで再作成」を試すか、ステップ③の「自動チェック結果」で詳細をご確認ください。</div>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="btn-s2-goto-audit">エラー詳細を見る</button>
      </div>`;
    }

    const gotoAudit = document.getElementById('btn-s2-goto-audit');
    if (gotoAudit) {
      gotoAudit.addEventListener('click', () => {
        state.s3Tab = 'audit';
        switchStep(3);
      });
    }
    const gotoS3 = document.getElementById('btn-s2-goto-step3-inline');
    if (gotoS3) {
      gotoS3.addEventListener('click', () => switchStep(3));
    }
  }

  function countPinnedSlots(plan) {
    let count = 0;
    const classes = getClassKeys(plan, 'all');
    for (const c of classes) {
      for (const w of ['A', 'B']) {
        for (let d = 0; d < 5; d++) {
          for (let p = 1; p <= 6; p++) {
            const sl = getSlot(plan, c.key, w, d, p);
            if (sl && sl.locked) count++;
          }
        }
      }
    }
    return count;
  }

  function renderStep2Preview() {
    document.querySelectorAll('#s2-grade-pills .pill-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.grade === state.s2Grade);
    });
    document.querySelectorAll('#s2-week-pills .pill-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.week === state.s2Week);
    });

    const pinBadge = document.getElementById('pin-count-badge');
    if (pinBadge) pinBadge.textContent = `📌 固定中: ${countPinnedSlots(state.plan)}コマ`;

    const container = document.getElementById('s2-preview-grid');
    const classes = getClassKeys(state.plan, state.s2Grade);
    const catalog = getTeacherCatalog(state.plan);

    container.innerHTML = `<div class="classes-grid">
      ${classes.map(c => renderClassTimetableCard(c, state.s2Week, catalog, { mode: 'preview' })).join('')}
    </div>`;

    container.querySelectorAll('.tt-slot[data-week]').forEach(el => {
      el.addEventListener('click', () => {
        const key = el.dataset.ckey;
        const week = el.dataset.week;
        const day = Number(el.dataset.day);
        const period = Number(el.dataset.period);
        const slot = getSlot(state.plan, key, week, day, period);
        if (!slot) return;
        slot.locked = !slot.locked;
        saveToStorage();
        renderStep2Preview();
      });
    });
  }

  // ---------- 共通：学級時間割カード描画 ----------
  function renderClassTimetableCard(clsObj, weekMode, catalog, opts) {
    const plan = state.plan;
    const { grade, cls, key } = clsObj;
    const days = getDays();
    const periods = getGradePeriods(plan, grade);
    const hrName = (plan.homeroomNames && plan.homeroomNames[key]) || '';
    const isSwapMode = opts && opts.mode === 'swap';

    // 週合計時数集計
    let sumA = 0;
    let sumB = 0;
    const subjActual = {};
    for (const w of ['A', 'B']) {
      for (let d = 0; d < 5; d++) {
        for (let p = 1; p <= periods[d]; p++) {
          const sl = getSlot(plan, key, w, d, p);
          if (sl && sl.subject) {
            if (w === 'A') sumA++; else sumB++;
            subjActual[sl.subject] = (subjActual[sl.subject] || 0) + 0.5;
          }
        }
      }
    }

    const targetHours = (plan.hours && plan.hours[key]) || {};
    let hasMismatch = false;
    const checkChips = [];
    for (const sub of getSubjects()) {
      const target = Number(targetHours[sub.id]) || 0;
      const actual = subjActual[sub.id] || 0;
      if (target > 0 || actual > 0) {
        const diff = Math.abs(target - actual) > 0.01;
        if (diff) hasMismatch = true;
        checkChips.push(`<span class="hour-check-chip${diff ? ' mismatch' : ''}">${esc(sub.shortName)} ${formatHours(actual)}/${formatHours(target)}</span>`);
      }
    }

    let html = `<div class="class-card">
      <div class="class-card-head">
        <div class="class-card-title">
          <span>${grade}年${cls}組</span>
          ${hrName ? `<span class="text-sm text-muted">（${esc(hrName)}）</span>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="pill pill-info num">A:${sumA}h / B:${sumB}h</span>
          ${checkChips.length
            ? `<span class="pill ${hasMismatch ? 'pill-warn' : 'pill-ok'}">${hasMismatch ? '⚠ 時数差あり' : '✓ 時数一致'}</span>`
            : ''}
        </div>
      </div>
      <table class="tt-table">
        <thead><tr><th class="tt-period-col">時</th>${days.map(d => `<th>${esc(d)}</th>`).join('')}</tr></thead>
        <tbody>`;

    const maxRows = Math.max(...periods);
    for (let p = 1; p <= maxRows; p++) {
      html += `<tr><th class="tt-period-col">${p}</th>`;
      for (let d = 0; d < 5; d++) {
        if (p > periods[d]) {
          html += `<td><div class="tt-cell-wrap"><div class="tt-slot is-inactive">—</div></div></td>`;
          continue;
        }
        const weeks = weekMode === 'both' ? ['A', 'B'] : [weekMode];
        html += `<td><div class="tt-cell-wrap">`;
        for (const w of weeks) {
          html += renderTimetableSlotHtml(grade, cls, key, w, d, p, weekMode === 'both', catalog, isSwapMode);
        }
        html += `</div></td>`;
      }
      html += `</tr>`;
    }

    html += `</tbody></table>`;

    if (opts && opts.showHoursCheck && checkChips.length) {
      html += `<div class="class-hours-check">${checkChips.join('')}</div>`;
    }

    html += `</div>`;
    return html;
  }

  function renderTimetableSlotHtml(grade, cls, key, week, day, period, showWeekTag, catalog, isSwapMode) {
    const sl = getSlot(state.plan, key, week, day, period);
    let extraCls = '';
    let tooltip = '';
    let swapDataAttr = '';

    if (isSwapMode && state.selectedSwap) {
      const sel = state.selectedSwap;
      if (sel.grade === grade && sel.cls === cls) {
        if (sel.week === week && sel.day === day && sel.period === period) {
          extraCls += ' swap-selected';
          tooltip = '選択中（もう一度クリックで解除）';
        } else if (state.swapMap) {
          const check = state.swapMap.get(`${week}-${day}-${period}`);
          if (check && check.ok) {
            extraCls += ' swap-valid';
            tooltip = 'クリックして入れ替え可能';
            swapDataAttr = `data-swap-ok="1"`;
          } else {
            const issues = (check && Array.isArray(check.issues) && check.issues.length)
              ? check.issues.join(' / ')
              : '制約に反するため入れ替えできません';
            extraCls += ' swap-invalid';
            tooltip = `入れ替え不可: ${issues}`;
            swapDataAttr = `data-swap-ok="0" data-swap-issues="${esc(issues)}"`;
          }
        }
      }
    }

    if (!sl || !sl.subject) {
      return `<div class="tt-slot is-empty${extraCls}" data-ckey="${key}" data-grade="${grade}" data-cls="${cls}" data-week="${week}" data-day="${day}" data-period="${period}" ${swapDataAttr} title="${esc(tooltip || '空きコマ')}">
        ${showWeekTag ? `<span class="tt-week-tag">${week}</span>` : ''}
        <span>空き</span>
      </div>`;
    }

    const sub = getSubjectInfo(sl.subject);
    const tLabel = getTeacherShortLabel(sl.teacherId, catalog);
    const rLabel = getRoomShortLabel(sl.room);
    const lockedCls = sl.locked ? ' is-locked' : '';
    const pinTitle = sl.locked ? 'ピン留め中（クリックで解除）' : 'クリックしてピン留め';

    return `<div class="tt-slot subj-${esc(sl.subject)}${lockedCls}${extraCls}" data-ckey="${key}" data-grade="${grade}" data-cls="${cls}" data-week="${week}" data-day="${day}" data-period="${period}" ${swapDataAttr} title="${esc(tooltip || `${sub.name} / ${tLabel}${rLabel ? ' / ' + rLabel : ''}`)}">
      <div class="tt-slot-top">
        <span class="tt-subj">${showWeekTag ? `<span class="tt-week-tag">${week}</span> ` : ''}${esc(sub.shortName)}</span>
        <button type="button" class="tt-pin-btn" data-pin-action="1" title="${pinTitle}" aria-label="${pinTitle}">${sl.locked ? '📌' : '📍'}</button>
      </div>
      <div class="tt-meta">
        <span class="tt-teacher">${esc(tLabel)}</span>
        ${rLabel ? `<span>${esc(rLabel)}</span>` : ''}
      </div>
    </div>`;
  }

  // ---------- ソルバー操作 ----------
  function handleSolveAll(reroll) {
    const sv = Solver();
    if (!sv) {
      showToast('編成エンジンがまだ読み込まれていません', 'err');
      return;
    }
    if (reroll) state.seed += 1;

    runWithBusy(reroll ? '別パターンの時間割を作成しています...' : '7段階を順番どおり自動作成しています...', () => {
      pushUndoSnapshot();
      const res = sv.solveAll(clonePlan(state.plan), { seed: state.seed, preserveLocked: true });
      if (res && res.plan) {
        state.plan = safeNormalize(res.plan);
      }
      state.lastSolveMs = res && res.elapsedMs !== undefined ? res.elapsedMs : null;
      state.lastSolveResult = res || null;
      saveToStorage();
      renderHeader();
      renderStep2();
      if (res && res.ok) {
        showToast(`時間割の作成が完了しました（${Math.round(res.elapsedMs || 0)}ms）`, 'ok');
      } else {
        showToast((res && res.reason) || '一部配置できないコマがありました', 'warn');
      }
    });
  }

  function handleSolveNext() {
    const sv = Solver();
    if (!sv) return;
    const completed = Array.isArray(state.plan.completedStages) ? state.plan.completedStages : [];
    const nextStage = [1, 2, 3, 4, 5, 6, 7].find(s => !completed.includes(s));
    if (!nextStage) {
      showToast('すでに7段階すべて完了しています。「別パターンで再作成」も試せます。', 'ok');
      return;
    }
    handleSolveUpTo(nextStage);
  }

  function handleSolveUpTo(upToStage) {
    const sv = Solver();
    if (!sv) return;
    runWithBusy(`段階 ${upToStage} まで時間割を作成しています...`, () => {
      pushUndoSnapshot();
      const res = sv.solveStage(clonePlan(state.plan), upToStage, { seed: state.seed, preserveLocked: true });
      if (res && res.plan) {
        state.plan = safeNormalize(res.plan);
      }
      state.lastSolveMs = res && res.elapsedMs !== undefined ? res.elapsedMs : null;
      state.lastSolveResult = res || null;
      saveToStorage();
      renderHeader();
      renderStep2();
      if (res && res.ok) {
        showToast(`段階 ${upToStage} まで作成しました`, 'ok');
      } else {
        showToast((res && res.reason) || `段階 ${upToStage} で配置できないコマがありました`, 'warn');
      }
    });
  }

  async function handleClearFrom(fromStage) {
    const sv = Solver();
    if (!sv) return;
    const msg = fromStage === 1
      ? '📌 ピン留め（固定）以外のすべての授業配置をリセットしますか？'
      : `段階 ${fromStage} 以降の（ピン留めされていない）授業配置を解除しますか？`;
    const ok = await askConfirm('配置の解除', msg, '解除する');
    if (!ok) return;

    pushUndoSnapshot();
    state.plan = safeNormalize(sv.clearUnlocked(clonePlan(state.plan), fromStage));
    state.lastSolveResult = null;
    saveToStorage();
    renderHeader();
    renderStep2();
    showToast('ピン留め以外の配置を解除しました', 'ok');
  }

  async function handleUnpinAll() {
    const cnt = countPinnedSlots(state.plan);
    if (!cnt) {
      showToast('現在ピン留めされているコマはありません', 'warn');
      return;
    }
    const ok = await askConfirm('ピン留めの全解除', `固定中の ${cnt}コマ のピン留めをすべて解除しますか？`, '全解除する');
    if (!ok) return;
    pushUndoSnapshot();
    for (const c of getClassKeys(state.plan, 'all')) {
      for (const w of ['A', 'B']) {
        for (let d = 0; d < 5; d++) {
          for (let p = 1; p <= 6; p++) {
            const sl = getSlot(state.plan, c.key, w, d, p);
            if (sl) sl.locked = false;
          }
        }
      }
    }
    saveToStorage();
    renderAll();
    showToast('すべてのピン留めを解除しました', 'ok');
  }

  // ---------- ステップ③ レンダリング ----------
  function renderStep3() {
    document.querySelectorAll('#step3-tabs .subtab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.s3tab === state.s3Tab);
    });
    document.querySelectorAll('.s3-subpanel').forEach(p => {
      p.classList.toggle('active', p.id === `s3-panel-${state.s3Tab}`);
    });

    updateStep3AuditBadges();
    updateUndoButton();

    if (state.s3Tab === 'classes') renderStep3Classes();
    if (state.s3Tab === 'teachers') renderStep3Teachers();
    if (state.s3Tab === 'rooms') renderStep3Rooms();
    if (state.s3Tab === 'audit') renderStep3Audit();
  }

  function updateStep3AuditBadges() {
    const audit = safeAuditPlan(state.plan);
    const s = audit.summary || { errors: 0, warnings: 0, passed: 0 };
    const pillEl = document.getElementById('step3-audit-pill');
    if (pillEl) {
      if (s.errors > 0) {
        pillEl.innerHTML = `<span class="pill pill-err">❌ エラー ${s.errors}件 / 注意 ${s.warnings}件</span>`;
      } else if (s.warnings > 0) {
        pillEl.innerHTML = `<span class="pill pill-warn">⚠️ 注意 ${s.warnings}件（エラー0）</span>`;
      } else {
        pillEl.innerHTML = `<span class="pill pill-ok">✅ チェック合格（問題なし）</span>`;
      }
    }

    const badge = document.getElementById('badge-s3-audit');
    if (badge) {
      if (s.errors > 0) {
        badge.textContent = `${s.errors}件`;
        badge.className = 'subtab-badge err';
      } else if (s.warnings > 0) {
        badge.textContent = `${s.warnings}件`;
        badge.className = 'subtab-badge warn';
      } else {
        badge.textContent = 'OK';
        badge.className = 'subtab-badge ok';
      }
    }
  }

  // --- Step3 Tab1: 学級別一覧 & 入れ替え ---
  function computeSwapMap(plan, cellA) {
    const sv = Solver();
    const map = new Map();
    if (!sv || typeof sv.canSwapSlots !== 'function') return map;
    const periods = getGradePeriods(plan, cellA.grade);

    for (const w of ['A', 'B']) {
      for (let d = 0; d < 5; d++) {
        for (let p = 1; p <= periods[d]; p++) {
          if (w === cellA.week && d === cellA.day && p === cellA.period) continue;
          const cellB = { grade: cellA.grade, cls: cellA.cls, week: w, day: d, period: p };
          let res;
          try {
            res = sv.canSwapSlots(plan, cellA, cellB);
          } catch (e) {
            res = { ok: false, issues: ['判定中にエラーが発生しました'] };
          }
          map.set(`${w}-${d}-${p}`, res || { ok: false, issues: [] });
        }
      }
    }
    return map;
  }

  function renderSwapStatusBar() {
    const bar = document.getElementById('swap-status-bar');
    if (!bar) return;
    if (!state.selectedSwap) {
      bar.className = 'swap-status-bar mt-10';
      bar.innerHTML = `<span>💡 <strong>授業の入れ替え：</strong> 入れ替えたいセルをクリックして選択すると、同じ学級内で入れ替え可能な場所が<strong style="color:#059669;">緑枠</strong>、問題がある場所が<strong style="color:#dc2626;">赤枠</strong>で表示されます。</span>`;
      return;
    }

    const sel = state.selectedSwap;
    const days = getDays();
    const sl = getSlot(state.plan, `${sel.grade}-${sel.cls}`, sel.week, sel.day, sel.period);
    const subjName = sl && sl.subject ? getSubjectInfo(sl.subject).name : '空き';

    bar.className = 'swap-status-bar selecting mt-10';
    bar.innerHTML = `
      <div>
        <strong>選択中：${sel.grade}年${sel.cls}組 ${sel.week}週 ${days[sel.day]}曜${sel.period}校時（${esc(subjName)}）</strong>
        <span id="swap-hover-info" class="text-sm" style="margin-left:10px;">緑枠をクリックで入替 / 赤枠にカーソルを合わせると理由を表示</span>
      </div>
      <button type="button" id="btn-cancel-swap" class="btn btn-outline btn-xs">選択解除</button>
    `;
    document.getElementById('btn-cancel-swap').addEventListener('click', () => {
      state.selectedSwap = null;
      state.swapMap = null;
      renderStep3Classes();
    });
  }

  function renderStep3Classes() {
    document.querySelectorAll('#s3-grade-pills .pill-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.grade === state.s3Grade);
    });
    document.querySelectorAll('#s3-week-pills .pill-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.week === state.s3Week);
    });

    if (state.selectedSwap && !state.swapMap) {
      state.swapMap = computeSwapMap(state.plan, state.selectedSwap);
    }
    renderSwapStatusBar();

    const container = document.getElementById('s3-classes-container');
    const classes = getClassKeys(state.plan, state.s3Grade);
    const catalog = getTeacherCatalog(state.plan);

    container.innerHTML = `<div class="classes-grid">
      ${classes.map(c => renderClassTimetableCard(c, state.s3Week, catalog, { mode: 'swap', showHoursCheck: true })).join('')}
    </div>`;

    // ピンボタンクリック
    container.querySelectorAll('button[data-pin-action]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const slotEl = btn.closest('.tt-slot');
        if (!slotEl) return;
        const key = slotEl.dataset.ckey;
        const week = slotEl.dataset.week;
        const day = Number(slotEl.dataset.day);
        const period = Number(slotEl.dataset.period);
        const sl = getSlot(state.plan, key, week, day, period);
        if (!sl) return;
        sl.locked = !sl.locked;
        if (state.selectedSwap) {
          state.swapMap = computeSwapMap(state.plan, state.selectedSwap);
        }
        saveToStorage();
        renderStep3Classes();
      });
    });

    // セルクリック（入れ替え選択・実行）
    container.querySelectorAll('.tt-slot[data-week]').forEach(el => {
      el.addEventListener('click', () => {
        const cell = {
          grade: Number(el.dataset.grade),
          cls: Number(el.dataset.cls),
          week: el.dataset.week,
          day: Number(el.dataset.day),
          period: Number(el.dataset.period)
        };

        if (!state.selectedSwap) {
          state.selectedSwap = cell;
          state.swapMap = computeSwapMap(state.plan, cell);
          renderStep3Classes();
          return;
        }

        const sel = state.selectedSwap;
        // 同じセルなら解除
        if (sel.grade === cell.grade && sel.cls === cell.cls &&
            sel.week === cell.week && sel.day === cell.day && sel.period === cell.period) {
          state.selectedSwap = null;
          state.swapMap = null;
          renderStep3Classes();
          return;
        }

        // 別学級なら選択切替
        if (sel.grade !== cell.grade || sel.cls !== cell.cls) {
          state.selectedSwap = cell;
          state.swapMap = computeSwapMap(state.plan, cell);
          renderStep3Classes();
          return;
        }

        // 同学級内での入れ替え判定
        const check = state.swapMap
          ? state.swapMap.get(`${cell.week}-${cell.day}-${cell.period}`)
          : Solver().canSwapSlots(state.plan, sel, cell);

        if (check && check.ok) {
          pushUndoSnapshot();
          state.plan = safeNormalize(Solver().swapSlots(clonePlan(state.plan), sel, cell));
          state.selectedSwap = null;
          state.swapMap = null;
          saveToStorage();
          renderStep3();
          showToast('授業を入れ替えました', 'ok');
        } else {
          const issues = (check && check.issues && check.issues.length) ? check.issues.join(' / ') : '制約に反するため入れ替えできません';
          showToast(`入れ替え不可: ${issues}`, 'warn');
        }
      });

      el.addEventListener('mouseenter', () => {
        if (!state.selectedSwap) return;
        const infoEl = document.getElementById('swap-hover-info');
        if (!infoEl) return;
        if (el.dataset.swapOk === '1') {
          infoEl.innerHTML = `<span style="color:#059669;font-weight:700;">✓ クリックするとここへ入れ替えできます</span>`;
        } else if (el.dataset.swapOk === '0') {
          infoEl.innerHTML = `<span style="color:#dc2626;font-weight:700;">✕ 入れ替え不可理由：${esc(el.dataset.swapIssues || '')}</span>`;
        }
      });
    });
  }

  // --- Step3 Tab2: 教員別時間割 ---
  function renderStep3Teachers() {
    document.querySelectorAll('#s3-teacher-filter-pills .pill-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tfilter === state.s3TeacherFilter);
    });
    document.querySelectorAll('#s3-teacher-week-pills .pill-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.week === state.s3TeacherWeek);
    });

    const plan = state.plan;
    const catalog = getTeacherCatalog(plan);
    const days = getDays();

    // 全授業を教員別に収集
    const schedule = {};
    const ensureCell = (tid, w, d, p) => {
      if (!schedule[tid]) schedule[tid] = { A: {}, B: {} };
      if (!schedule[tid][w][d]) schedule[tid][w][d] = {};
      if (!schedule[tid][w][d][p]) schedule[tid][w][d][p] = [];
      return schedule[tid][w][d][p];
    };

    for (const c of getClassKeys(plan, 'all')) {
      const periods = getGradePeriods(plan, c.grade);
      for (const w of ['A', 'B']) {
        for (let d = 0; d < 5; d++) {
          for (let p = 1; p <= periods[d]; p++) {
            const sl = getSlot(plan, c.key, w, d, p);
            if (!sl || !sl.subject) continue;
            const tid = sl.teacherId || catalog.homeroomIdByClass[c.key];
            if (!tid) continue;
            ensureCell(tid, w, d, p).push({
              classLabel: `${c.grade}-${c.cls}`,
              subject: sl.subject,
              subjectShort: getSubjectInfo(sl.subject).shortName,
              roomShort: getRoomShortLabel(sl.room)
            });
          }
        }
      }
    }

    // extraSlots（特支音楽など）
    if (Array.isArray(plan.extraSlots)) {
      for (const ex of plan.extraSlots) {
        if (!ex || !ex.teacherId) continue;
        const exWeeks = ex.week === 'AB' ? ['A', 'B'] : [ex.week || 'A'];
        for (const ew of exWeeks) {
          ensureCell(ex.teacherId, ew, Number(ex.day), Number(ex.period)).push({
            classLabel: ex.label || '特支',
            subject: 'extra',
            subjectShort: '',
            roomShort: getRoomShortLabel(ex.room)
          });
        }
      }
    }

    // 表示教員を抽出
    let teachers = [];
    const specs = catalog.specialistsList;
    const hrs = catalog.homeroomsList;
    if (state.s3TeacherFilter === 'main') {
      teachers = [...hrs.filter(h => h.grade === 6 || h.grade === 5), ...specs];
    } else if (state.s3TeacherFilter === 'upper') {
      teachers = [...hrs.filter(h => h.grade >= 4), ...specs];
    } else if (state.s3TeacherFilter === 'specialists') {
      teachers = [...specs];
    } else if (state.s3TeacherFilter === 'homerooms56') {
      teachers = [...hrs.filter(h => h.grade === 6 || h.grade === 5)];
    } else {
      teachers = [...hrs, ...specs];
    }

    const container = document.getElementById('s3-teachers-container');
    if (!teachers.length) {
      container.innerHTML = `<div class="card card-body text-muted">該当する教員がいません</div>`;
      return;
    }

    const weeks = state.s3TeacherWeek === 'both' ? ['A', 'B'] : [state.s3TeacherWeek];

    container.innerHTML = `<div class="teacher-cards-grid">
      ${teachers.map(t => {
        const unavailList = t.type === 'specialist'
          ? (t.unavailable || [])
          : ((plan.homeroomUnavailable && plan.homeroomUnavailable[t.classKey]) || []);
        const labelMap = t.type === 'specialist' ? (t.unavailableLabel || {}) : {};

        let countA = 0;
        let countB = 0;
        for (let d = 0; d < 5; d++) {
          for (let p = 1; p <= 6; p++) {
            countA += ((schedule[t.id] && schedule[t.id].A[d] && schedule[t.id].A[d][p]) || []).length;
            countB += ((schedule[t.id] && schedule[t.id].B[d] && schedule[t.id].B[d][p]) || []).length;
          }
        }
        const avg = (countA + countB) / 2;

        let card = `<div class="class-card">
          <div class="class-card-head">
            <div class="class-card-title">
              <span>${esc(t.name)}</span>
              <span class="mini-tag">${esc(t.roleLabel || '')}</span>
              ${t.musicRoom ? `<span class="pill pill-info">${t.musicRoom === 'music1' ? '音楽室①' : '音楽室②'}</span>` : ''}
            </div>
            <span class="pill pill-info num">A:${countA}h / B:${countB}h（平均 ${formatHours(avg)}h）</span>
          </div>
          <table class="tt-table">
            <thead><tr><th class="tt-period-col">時</th>${days.map(d => `<th>${esc(d)}</th>`).join('')}</tr></thead>
            <tbody>`;

        for (let p = 1; p <= 6; p++) {
          card += `<tr><th class="tt-period-col">${p}</th>`;
          for (let d = 0; d < 5; d++) {
            const isUnavail = findUnavailIndex(unavailList, d, p) !== -1;
            const uLabel = getUnavailLabel(labelMap, d, p) || '不可';

            card += `<td><div class="tt-cell-wrap">`;
            if (isUnavail) {
              // もし不可枠に誤って授業が入っていないかチェック
              const hasAny = weeks.some(w => ((schedule[t.id] && schedule[t.id][w][d] && schedule[t.id][w][d][p]) || []).length > 0);
              if (!hasAny) {
                card += `<div class="teacher-unavail-cell" style="flex:1;display:flex;align-items:center;justify-content:center;">✖ ${esc(uLabel)}</div>`;
                card += `</div></td>`;
                continue;
              }
            }

            for (const w of weeks) {
              const entries = (schedule[t.id] && schedule[t.id][w][d] && schedule[t.id][w][d][p]) || [];
              const conflict = entries.length > 1 || (isUnavail && entries.length > 0);
              if (!entries.length) {
                card += `<div class="tt-slot is-empty" style="cursor:default;">${weeks.length > 1 ? `<span class="tt-week-tag">${w}</span> ` : ''}—</div>`;
              } else {
                const first = entries[0];
                const text = entries.map(e => `${e.classLabel} ${e.subjectShort}`.trim()).join(' / ');
                card += `<div class="tt-slot subj-${esc(first.subject)}${conflict ? ' conflict-ring' : ''}" style="cursor:default;">
                  <div class="tt-subj">${weeks.length > 1 ? `<span class="tt-week-tag">${w}</span> ` : ''}${esc(text)}</div>
                  ${conflict ? `<div class="tt-meta"><strong>⚠ 重複・不可</strong></div>` : (first.roomShort ? `<div class="tt-meta"><span>${esc(first.roomShort)}</span></div>` : '')}
                </div>`;
              }
            }
            card += `</div></td>`;
          }
          card += `</tr>`;
        }
        card += `</tbody></table></div>`;
        return card;
      }).join('')}
    </div>`;
  }

  // --- Step3 Tab3: 特別教室・体育の稼働表 ---
  function renderStep3Rooms() {
    document.querySelectorAll('#s3-room-week-pills .pill-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.week === state.s3RoomWeek);
    });

    const plan = state.plan;
    const week = state.s3RoomWeek;
    const days = getDays();
    const catalog = getTeacherCatalog(plan);
    const rules = plan.rules || {};
    const maxPe = Number(rules.maxSimultaneousPe) || 6;
    const artShared = (rules.artRoomMode || 'shared') === 'shared';

    const roomDefs = [
      { id: 'science', title: '🔬 理科室', desc: rules.scienceNoOverlap56 !== false ? '5・6年非重複設定' : '重複許可' },
      { id: 'music1', title: '🎵 音楽室①', desc: '音楽室①の稼働状況' },
      { id: 'music2', title: '🎶 音楽室②', desc: rules.musicTwoRooms !== false ? '2室制（音楽室②）' : '音楽室②（未使用設定）' },
      { id: 'home', title: '🍳 家庭科室', desc: rules.homeNoOverlap56 !== false ? '5・6年非重複設定' : '重複許可' },
      { id: 'art', title: '🎨 図工室', desc: artShared ? '月別共有・時短対応モード' : '1室完全非重複モード' },
      { id: 'pe', title: `🏃 体育（同時実施 上限${maxPe}学級）`, desc: rules.sameGradePeNoOverlap !== false ? '同学年の同時実施なし' : '同学年同時可' }
    ];

    // 稼働データ集計
    const usage = {};
    for (const r of roomDefs) {
      usage[r.id] = {};
      for (let d = 0; d < 5; d++) {
        usage[r.id][d] = {};
        for (let p = 1; p <= 6; p++) usage[r.id][d][p] = [];
      }
    }

    for (const c of getClassKeys(plan, 'all')) {
      const periods = getGradePeriods(plan, c.grade);
      for (let d = 0; d < 5; d++) {
        for (let p = 1; p <= periods[d]; p++) {
          const sl = getSlot(plan, c.key, week, d, p);
          if (!sl || !sl.subject) continue;
          let rId = normalizeRoomId(sl.room);
          if (!rId) {
            if (sl.subject === 'pe') rId = 'pe';
            else if (sl.subject === 'home') rId = 'home';
            else if (sl.subject === 'art') rId = 'art';
            else if (sl.subject === 'science' && c.grade >= 5) rId = 'science';
            else if (sl.subject === 'music') rId = 'music1';
          }
          const tName = getTeacherShortLabel(sl.teacherId, catalog);
          if (usage[rId]) {
            usage[rId][d][p].push({
              grade: c.grade,
              cls: c.cls,
              classLabel: `${c.grade}-${c.cls}`,
              subjectShort: getSubjectInfo(sl.subject).shortName,
              teacherId: sl.teacherId,
              teacherName: tName
            });
          }
          if (sl.subject === 'pe' && rId !== 'pe') {
            usage.pe[d][p].push({
              grade: c.grade,
              cls: c.cls,
              classLabel: `${c.grade}-${c.cls}`,
              subjectShort: '体育',
              teacherId: sl.teacherId,
              teacherName: tName
            });
          }
        }
      }
    }

    // extraSlots（特支音楽など）を音楽室へ反映
    if (Array.isArray(plan.extraSlots)) {
      for (const ex of plan.extraSlots) {
        if (!ex) continue;
        const ew = ex.week || 'A';
        if (ew !== week && ew !== 'AB') continue;
        const t = catalog.byId[ex.teacherId];
        const mRoom = normalizeRoomId(ex.room) || (t && t.musicRoom) || 'music1';
        const ed = Number(ex.day);
        const ep = Number(ex.period);
        if (usage[mRoom] && usage[mRoom][ed] && usage[mRoom][ed][ep]) {
          usage[mRoom][ed][ep].push({
            grade: 0,
            cls: 0,
            classLabel: ex.label || '特支',
            subjectShort: '音楽',
            teacherId: ex.teacherId,
            teacherName: t ? t.name : ''
          });
        }
      }
    }

    let conflictTotal = 0;
    const cardsHtml = roomDefs.map(r => {
      let tableHtml = `<table class="tt-table">
        <thead><tr><th class="tt-period-col">時</th>${days.map(d => `<th>${esc(d)}</th>`).join('')}</tr></thead>
        <tbody>`;
      for (let p = 1; p <= 6; p++) {
        tableHtml += `<tr><th class="tt-period-col">${p}</th>`;
        for (let d = 0; d < 5; d++) {
          const list = usage[r.id][d][p];
          if (!list.length) {
            tableHtml += `<td class="room-cell free">—</td>`;
            continue;
          }

          if (r.id === 'pe') {
            const grades = list.map(x => x.grade).filter(g => g > 0);
            const hasSameGrade = rules.sameGradePeNoOverlap !== false && (new Set(grades).size !== grades.length);
            const overCap = list.length > maxPe;
            const isErr = overCap || hasSameGrade;
            if (isErr) conflictTotal++;
            const cls = isErr ? 'conflict' : (list.length >= maxPe ? 'shared-warn' : 'occupied');
            tableHtml += `<td class="room-cell ${cls}">
              <div class="num"><strong>${list.length}組</strong> / ${maxPe}</div>
              <div style="font-size:10.5px;">${esc(list.map(x => x.classLabel).join(', '))}</div>
              ${overCap ? `<div style="font-size:10px;">⚠ 上限超過</div>` : ''}
              ${hasSameGrade ? `<div style="font-size:10px;">⚠ 同学年重複</div>` : ''}
            </td>`;
          } else {
            const isArtSharedOk = r.id === 'art' && artShared && list.length === 2 &&
              (!list[0].teacherId || list[0].teacherId !== list[1].teacherId);
            const isErr = list.length > 1 && !isArtSharedOk;
            if (isErr) conflictTotal++;
            const cls = isErr ? 'conflict' : (isArtSharedOk ? 'shared-warn' : 'occupied');
            tableHtml += `<td class="room-cell ${cls}">
              ${list.map(x => `<div><strong>${esc(x.classLabel)}</strong> <span style="font-size:10px;">${esc(x.teacherName)}</span></div>`).join('')}
              ${isErr ? `<div style="font-size:10px;">⚠ 重複</div>` : ''}
              ${isArtSharedOk ? `<div style="font-size:10px;">月別共有</div>` : ''}
            </td>`;
          }
        }
        tableHtml += `</tr>`;
      }
      tableHtml += `</tbody></table>`;

      return `<div class="class-card">
        <div class="class-card-head">
          <div class="class-card-title">${esc(r.title)}</div>
          <span class="text-sm text-muted">${esc(r.desc)}</span>
        </div>
        ${tableHtml}
      </div>`;
    }).join('');

    const sumEl = document.getElementById('room-week-summary');
    if (sumEl) {
      sumEl.textContent = conflictTotal > 0
        ? `${week}週で要確認の重複が ${conflictTotal}箇所あります`
        : `${week}週の特別教室・体育の重複はありません`;
    }

    document.getElementById('s3-rooms-container').innerHTML = `<div class="rooms-grid">${cardsHtml}</div>`;
  }

  // --- Step3 Tab4: 自動チェック結果 ---
  function renderStep3Audit() {
    const audit = safeAuditPlan(state.plan);
    const categories = Array.isArray(audit.categories) ? audit.categories : [];
    const summary = audit.summary || { errors: 0, warnings: 0, passed: 0 };
    const passedCount = summary.passed !== undefined
      ? summary.passed
      : (summary.ok !== undefined ? summary.ok : categories.filter(c => c.status === 'ok').length);

    const filtered = state.s3AuditFilter === 'all'
      ? categories
      : categories.filter(c => c.status === state.s3AuditFilter);

    const statusIcon = st => st === 'error' ? '❌' : (st === 'warn' ? '⚠️' : '✅');
    const statusLabel = st => st === 'error' ? '要修正' : (st === 'warn' ? '要注意' : '合格');
    const pillCls = st => st === 'error' ? 'pill-err' : (st === 'warn' ? 'pill-warn' : 'pill-ok');

    let html = `
      <div class="audit-kpi-grid">
        <div class="audit-kpi err">
          <div>
            <div class="text-sm text-muted">❌ 要修正（エラー）</div>
            <div class="audit-kpi-val num">${summary.errors || 0} <span style="font-size:13px;font-weight:600;">件</span></div>
          </div>
        </div>
        <div class="audit-kpi warn">
          <div>
            <div class="text-sm text-muted">⚠️ 要確認（注意）</div>
            <div class="audit-kpi-val num">${summary.warnings || 0} <span style="font-size:13px;font-weight:600;">件</span></div>
          </div>
        </div>
        <div class="audit-kpi ok">
          <div>
            <div class="text-sm text-muted">✅ クリア（合格項目）</div>
            <div class="audit-kpi-val num">${passedCount} <span style="font-size:13px;font-weight:600;">項目</span></div>
          </div>
        </div>
      </div>

      <div class="card card-compact mb-12">
        <div class="toolbar-row">
          <div class="pill-group" id="s3-audit-filter-pills">
            <button type="button" class="pill-btn${state.s3AuditFilter === 'all' ? ' active' : ''}" data-af="all">すべて (${categories.length})</button>
            <button type="button" class="pill-btn${state.s3AuditFilter === 'error' ? ' active' : ''}" data-af="error">❌ エラーのみ</button>
            <button type="button" class="pill-btn${state.s3AuditFilter === 'warn' ? ' active' : ''}" data-af="warn">⚠️ 注意のみ</button>
            <button type="button" class="pill-btn${state.s3AuditFilter === 'ok' ? ' active' : ''}" data-af="ok">✅ クリアのみ</button>
          </div>
        </div>
      </div>

      <div class="audit-list">
        ${filtered.length ? filtered.map(cat => {
          const items = Array.isArray(cat.items) ? cat.items : (Array.isArray(cat.details) ? cat.details : (Array.isArray(cat.messages) ? cat.messages : []));
          return `
          <div class="audit-card status-${esc(cat.status || 'ok')}">
            <div class="audit-card-head">
              <div class="audit-card-title">
                <span>${statusIcon(cat.status)}</span>
                <span>${esc(cat.title)}</span>
              </div>
              <span class="pill ${pillCls(cat.status)}">${esc(cat.countText || statusLabel(cat.status))}</span>
            </div>
            ${items.length
              ? `<ul class="audit-items">${items.map(it => `<li>${esc(it)}</li>`).join('')}</ul>`
              : ''}
          </div>
        `;
        }).join('') : `<div class="card card-body text-muted">該当するチェック項目はありません。</div>`}
      </div>
    `;

    const container = document.getElementById('s3-audit-container');
    container.innerHTML = html;

    container.querySelectorAll('#s3-audit-filter-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s3AuditFilter = btn.dataset.af;
        renderStep3Audit();
      });
    });
  }

  // ---------- ファイル入出力 ----------
  function downloadBytes(bytes, filename, mimeType) {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1000);
  }

  async function handleImportXlsxFile(file) {
    if (!file) return;
    const io = IO();
    if (!io || typeof io.importWorkloadXlsx !== 'function') {
      showToast('Excel読み込みモジュールが見つかりません', 'err');
      return;
    }
    await runWithBusy(`「${file.name}」を読み込んでいます...`, async () => {
      const buf = await file.arrayBuffer();
      const res = await io.importWorkloadXlsx(buf);
      if (!res || !res.plan) {
        throw new Error('持ち授業数データの解析に失敗しました');
      }
      pushUndoSnapshot();
      state.plan = safeNormalize(res.plan);
      if (Array.isArray(res.notices) && res.notices.length) {
        state.plan.importNotices = res.notices;
      }
      state.noticesDismissed = false;
      state.lastSolveResult = null;
      state.selectedSwap = null;
      state.swapMap = null;
      state.s1Tab = 'workloads';
      saveToStorage();
      renderAll();
      showToast(`「${file.name}」を読み込みました`, 'ok');
    });
  }

  async function handleExportXlsx(type) {
    const io = IO();
    if (!io) return;
    const fnMap = {
      original: io.exportOriginalTimetableXlsx,
      standard: io.exportStandardTimetableXlsx,
      workload: io.exportWorkloadXlsx
    };
    const fn = fnMap[type];
    if (typeof fn !== 'function') {
      showToast('Excel出力機能が利用できません', 'err');
      return;
    }
    await runWithBusy('Excelファイルを生成しています...', async () => {
      const res = await Promise.resolve(fn(state.plan));
      if (!res || !res.blobBytes) {
        throw new Error('Excelデータの生成に失敗しました');
      }
      downloadBytes(
        res.blobBytes,
        res.filename || '時間割出力.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      showToast(res.message || `${res.filename} をダウンロードしました`, res.usedFallback ? 'warn' : 'ok');
    });
  }

  function handleExportJson() {
    if (!state.plan) return;
    const json = JSON.stringify(state.plan, null, 2);
    const bytes = new TextEncoder().encode(json);
    const title = (state.plan.meta && state.plan.meta.title) || '時間割作業データ';
    const d = new Date();
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    downloadBytes(bytes, `${title}_${ymd}.json`, 'application/json');
    showToast('作業データ（.json）を保存しました', 'ok');
  }

  async function handleImportJsonFile(file) {
    if (!file) return;
    try {
      const txt = await file.text();
      const parsed = JSON.parse(txt);
      if (!parsed || typeof parsed !== 'object' || !parsed.counts) {
        throw new Error('有効な時間割作業データ(.json)ではありません');
      }
      pushUndoSnapshot();
      state.plan = safeNormalize(parsed);
      state.noticesDismissed = false;
      state.selectedSwap = null;
      state.swapMap = null;
      state.lastSolveResult = null;
      saveToStorage();
      renderAll();
      showToast(`作業データ「${file.name}」を読み込みました`, 'ok');
    } catch (e) {
      showToast(`JSON読み込みエラー: ${e.message || e}`, 'err');
    }
  }

  // ---------- 全体再描画 ----------
  function renderAll() {
    renderHeader();
    if (state.currentStep === 1) renderStep1();
    if (state.currentStep === 2) renderStep2();
    if (state.currentStep === 3) renderStep3();
  }

  // ---------- イベント登録 ----------
  function bindEvents() {
    // ステップ切替
    document.querySelectorAll('.step-tab').forEach(btn => {
      btn.addEventListener('click', () => switchStep(Number(btn.dataset.step)));
    });
    document.getElementById('btn-goto-step2').addEventListener('click', () => switchStep(2));
    document.getElementById('btn-back-step1').addEventListener('click', () => switchStep(1));
    document.getElementById('btn-goto-step3').addEventListener('click', () => switchStep(3));
    document.getElementById('btn-back-step2').addEventListener('click', () => switchStep(2));

    // ヘッダー作業データ入出力 & ヘルプ
    document.getElementById('btn-export-json').addEventListener('click', handleExportJson);
    document.getElementById('btn-export-json-step3').addEventListener('click', handleExportJson);

    const jsonInput = document.getElementById('input-import-json');
    document.getElementById('btn-import-json').addEventListener('click', () => jsonInput.click());
    jsonInput.addEventListener('change', e => {
      if (e.target.files && e.target.files[0]) {
        handleImportJsonFile(e.target.files[0]);
      }
      e.target.value = '';
    });

    document.getElementById('btn-help').addEventListener('click', () => openModal('modal-help'));

    // モーダル閉じる
    document.querySelectorAll('[data-close-modal]').forEach(btn => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach(bd => {
      bd.addEventListener('click', e => {
        if (e.target === bd) {
          if (bd.id === 'modal-confirm') resolveConfirm(false);
          else bd.classList.add('hidden');
        }
      });
    });

    document.getElementById('btn-confirm-ok').addEventListener('click', () => resolveConfirm(true));
    document.getElementById('btn-confirm-cancel').addEventListener('click', () => resolveConfirm(false));
    document.getElementById('btn-confirm-cancel-x').addEventListener('click', () => resolveConfirm(false));

    // Step1 Excelドロップゾーン
    const dropzone = document.getElementById('xlsx-dropzone');
    const xlsxInput = document.getElementById('input-import-xlsx');
    dropzone.addEventListener('click', () => xlsxInput.click());
    dropzone.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        xlsxInput.click();
      }
    });
    dropzone.addEventListener('dragover', e => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', e => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleImportXlsxFile(file);
    });
    xlsxInput.addEventListener('change', e => {
      if (e.target.files && e.target.files[0]) {
        handleImportXlsxFile(e.target.files[0]);
      }
      e.target.value = '';
    });

    // R8データ読み込み
    document.getElementById('btn-load-r8').addEventListener('click', async () => {
      const io = IO();
      if (!io || typeof io.createR8PresetPlan !== 'function') {
        showToast('R8プリセット生成機能が利用できません', 'err');
        return;
      }
      const hasTimetable = (state.plan && state.plan.completedStages && state.plan.completedStages.length > 0);
      if (hasTimetable) {
        const ok = await askConfirm('R8実データの読み込み', '現在の作業内容をR8実データ（持ち授業数・専科条件）で初期化しますか？', '読み込む');
        if (!ok) return;
      }
      pushUndoSnapshot();
      state.plan = safeNormalize(io.createR8PresetPlan());
      state.noticesDismissed = false;
      state.lastSolveResult = null;
      state.selectedSwap = null;
      state.swapMap = null;
      state.s1Tab = 'workloads';
      saveToStorage();
      renderAll();
      showToast('R8実データを読み込みました！', 'ok');
    });

    // 新規作成モーダル
    document.getElementById('btn-open-new-plan').addEventListener('click', () => openModal('modal-new-plan'));
    document.getElementById('btn-create-blank-confirm').addEventListener('click', () => {
      const io = IO();
      if (!io || typeof io.createBlankPlan !== 'function') {
        showToast('新規作成機能が利用できません', 'err');
        return;
      }
      const counts = {};
      document.querySelectorAll('#new-counts-grid input[data-new-grade]').forEach(inp => {
        counts[Number(inp.dataset.newGrade)] = Math.max(1, Math.min(10, parseInt(inp.value, 10) || 1));
      });
      const opts = {
        year: document.getElementById('new-year').value.trim() || '令和8年度',
        school: document.getElementById('new-school').value.trim() || '〇〇小学校',
        title: document.getElementById('new-title').value.trim() || '新規時間割案',
        counts,
        hasSpecialNeeds: document.getElementById('new-has-special').checked
      };
      pushUndoSnapshot();
      state.plan = safeNormalize(io.createBlankPlan(opts));
      state.noticesDismissed = false;
      state.lastSolveResult = null;
      state.selectedSwap = null;
      state.swapMap = null;
      state.s1Tab = 'basic';
      closeModal('modal-new-plan');
      saveToStorage();
      renderAll();
      showToast('新しい時間割プランを作成しました', 'ok');
    });

    // 読み込みメモ閉じる
    document.getElementById('btn-dismiss-notices').addEventListener('click', () => {
      state.noticesDismissed = true;
      renderImportNotices();
    });

    // Step1 サブタブ
    document.querySelectorAll('#step1-tabs .subtab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s1Tab = btn.dataset.s1tab;
        renderStep1();
        saveToStorage();
      });
    });

    // Step1 (a) 基本設定インプット（再描画なし・入力フォーカス保持）
    ['meta-year', 'meta-school', 'meta-title'].forEach(id => {
      document.getElementById(id).addEventListener('input', e => {
        const key = id.replace('meta-', '');
        state.plan.meta = state.plan.meta || {};
        state.plan.meta[key] = e.target.value;
        saveToStorage();
        renderHeader();
      });
    });
    document.getElementById('has-special-needs').addEventListener('change', e => {
      state.plan.hasSpecialNeeds = e.target.checked;
      saveToStorage();
    });

    // Step1 (b) 学年フィルタ & 全教科トグル & コピー
    document.querySelectorAll('#s1-grade-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s1Grade = btn.dataset.grade;
        renderStep1Workloads();
        saveToStorage();
      });
    });
    document.getElementById('toggle-all-subjects').addEventListener('change', e => {
      state.showAllSubjects = e.target.checked;
      renderStep1Workloads();
    });
    document.getElementById('btn-copy-cls1-hours').addEventListener('click', () => {
      if (state.s1Grade === '1-3') return;
      const g = Number(state.s1Grade);
      const nCls = getGradeCounts(state.plan)[g];
      const src = (state.plan.hours && state.plan.hours[`${g}-1`]) || {};
      for (let c = 2; c <= nCls; c++) {
        state.plan.hours[`${g}-${c}`] = Object.assign({}, src);
      }
      saveToStorage();
      renderStep1Workloads();
      showToast(`${g}年1組の週時数を他の組へコピーしました`, 'ok');
    });

    // Step1 (c) 勤務不可モード & 専科追加
    document.querySelectorAll('#unavail-mode-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.unavailMode = btn.dataset.umode;
        state.selectedUnavailId = null;
        renderStep1Rules();
      });
    });
    document.getElementById('btn-add-specialist').addEventListener('click', () => {
      state.plan.specialists = state.plan.specialists || [];
      const newId = `spec_${Date.now()}`;
      state.plan.specialists.push({
        id: newId,
        name: `専科${state.plan.specialists.length + 1}`,
        roleLabel: '専科',
        musicRoom: null,
        shortTime: false,
        unavailable: [],
        unavailableLabel: {}
      });
      state.selectedUnavailId = newId;
      saveToStorage();
      renderStep1Rules();
      updateStep1Badges();
    });

    // Step2 ソルバーボタン & プレビューフィルタ
    document.getElementById('btn-solve-all').addEventListener('click', () => handleSolveAll(false));
    document.getElementById('btn-solve-reroll').addEventListener('click', () => handleSolveAll(true));
    document.getElementById('btn-solve-next').addEventListener('click', handleSolveNext);
    document.getElementById('btn-clear-unlocked').addEventListener('click', () => handleClearFrom(1));
    document.getElementById('btn-unpin-all-s2').addEventListener('click', handleUnpinAll);
    document.getElementById('btn-unpin-all-s3').addEventListener('click', handleUnpinAll);

    document.querySelectorAll('#s2-grade-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s2Grade = btn.dataset.grade;
        renderStep2Preview();
        saveToStorage();
      });
    });
    document.querySelectorAll('#s2-week-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s2Week = btn.dataset.week;
        renderStep2Preview();
        saveToStorage();
      });
    });

    // Step3 エクスポート & タブ & フィルタ
    document.getElementById('btn-export-original').addEventListener('click', () => handleExportXlsx('original'));
    document.getElementById('btn-export-standard').addEventListener('click', () => handleExportXlsx('standard'));
    document.getElementById('btn-export-workload').addEventListener('click', () => handleExportXlsx('workload'));
    document.getElementById('btn-undo').addEventListener('click', performUndo);

    document.querySelectorAll('#step3-tabs .subtab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s3Tab = btn.dataset.s3tab;
        state.selectedSwap = null;
        state.swapMap = null;
        renderStep3();
        saveToStorage();
      });
    });

    document.querySelectorAll('#s3-grade-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s3Grade = btn.dataset.grade;
        state.selectedSwap = null;
        state.swapMap = null;
        renderStep3Classes();
        saveToStorage();
      });
    });
    document.querySelectorAll('#s3-week-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s3Week = btn.dataset.week;
        state.selectedSwap = null;
        state.swapMap = null;
        renderStep3Classes();
        saveToStorage();
      });
    });

    document.querySelectorAll('#s3-teacher-filter-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s3TeacherFilter = btn.dataset.tfilter;
        renderStep3Teachers();
      });
    });
    document.querySelectorAll('#s3-teacher-week-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s3TeacherWeek = btn.dataset.week;
        renderStep3Teachers();
      });
    });

    document.querySelectorAll('#s3-room-week-pills .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.s3RoomWeek = btn.dataset.week;
        renderStep3Rooms();
      });
    });

    // キーボードショートカット (Ctrl+Z で元に戻す / Esc で選択解除・モーダル閉じ)
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (state.selectedSwap) {
          state.selectedSwap = null;
          state.swapMap = null;
          if (state.currentStep === 3 && state.s3Tab === 'classes') renderStep3Classes();
        }
        closeModal('modal-new-plan');
        closeModal('modal-help');
        resolveConfirm(false);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        const tag = document.activeElement && document.activeElement.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && state.undoStack.length > 0) {
          e.preventDefault();
          performUndo();
        }
      }
    });
  }

  // ---------- 起動初期化 ----------
  function init() {
    try {
      const savedUi = localStorage.getItem(STORAGE_KEY_UI);
      if (savedUi) {
        const ui = JSON.parse(savedUi);
        if (ui && typeof ui === 'object') {
          if ([1, 2, 3].includes(ui.currentStep)) state.currentStep = ui.currentStep;
          if (ui.s1Tab) state.s1Tab = ui.s1Tab;
          if (ui.s1Grade) state.s1Grade = ui.s1Grade;
          if (ui.s2Grade) state.s2Grade = ui.s2Grade;
          if (ui.s2Week) state.s2Week = ui.s2Week;
          if (ui.s3Tab) state.s3Tab = ui.s3Tab;
          if (ui.s3Grade) state.s3Grade = ui.s3Grade;
          if (ui.s3Week) state.s3Week = ui.s3Week;
          if (Number.isFinite(ui.seed)) state.seed = ui.seed;
        }
      }

      const savedPlan = localStorage.getItem(STORAGE_KEY_PLAN);
      if (savedPlan) {
        const parsed = JSON.parse(savedPlan);
        if (parsed && parsed.counts) {
          state.plan = safeNormalize(parsed);
        }
      }
    } catch (e) {
      console.warn('localStorage load failed:', e);
    }

    if (!state.plan) {
      const io = IO();
      if (io && typeof io.createR8PresetPlan === 'function') {
        state.plan = safeNormalize(io.createR8PresetPlan());
      } else if (io && typeof io.createBlankPlan === 'function') {
        state.plan = safeNormalize(io.createBlankPlan({
          year: '令和8年度',
          school: '〇〇小学校',
          title: '年度当初 時間割案',
          counts: { 1: 4, 2: 4, 3: 5, 4: 5, 5: 5, 6: 5 },
          hasSpecialNeeds: true
        }));
      } else {
        state.plan = {
          meta: { year: '令和8年度', school: '〇〇小学校', title: '時間割案' },
          counts: { 1: 4, 2: 4, 3: 5, 4: 5, 5: 5, 6: 5 },
          hasSpecialNeeds: true,
          specialists: [],
          homeroomNames: {},
          homeroomUnavailable: {},
          assignments: {},
          hours: {},
          rules: {
            scienceNoOverlap56: true,
            musicTwoRooms: true,
            homeNoOverlap56: true,
            artRoomMode: 'shared',
            jpWritingDailyMax1: true,
            mathDailyMax1: true,
            requireSelfClass: true,
            maxSimultaneousPe: 6,
            sameGradePeNoOverlap: true
          },
          timetable: {},
          extraSlots: [],
          completedStages: [],
          importNotices: []
        };
      }
    }

    bindEvents();
    renderAll();
    saveToStorage();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
