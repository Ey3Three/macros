(() => {
  'use strict';

  const {
    PLAN,
    GOALS,
    STEP_KCAL,
    esc,
    shiftDay,
    addDays,
    diffDays,
    today,
    fmtDay,
    fmtShort,
    num,
    r0,
    r1,
    r2,
    isPlainObj,
    fmt,
    kcalOf,
    slug,
    uid,
    totals,
    sum,
    trendSeries,
    weightRate,
    intake,
    adaptiveTdee,
    calc,
    isCheckinDue,
    checkinAdjustment,
    coachLine,
    validateBackup,
    mergeFoodRecord,
    canLogSimDelta,
    buildPresetFromEntries,
    presetTotals,
    cloneMealEntries
  } = globalThis.MacroDomain;

  // ---------- Constants & Seed Data ----------
  const MEALS = [
    { id: 'breakfast', label: 'Breakfast', icon: '<svg viewBox="0 0 24 24"><path d="M3 18h18M6 18a6 6 0 0 1 12 0M12 4v3M4.9 9.9l1.4 1.4M19.1 9.9l-1.4 1.4"/></svg>' },
    { id: 'lunch', label: 'Lunch', icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>' },
    { id: 'dinner', label: 'Dinner', icon: '<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>' },
    { id: 'snacks', label: 'Snacks', icon: '<svg viewBox="0 0 24 24"><path d="M12 7c-1-2-4-2.5-5.5-1S4 10 5 14s3.5 7 5 7c1 0 1.2-.6 2-.6s1 .6 2 .6c1.5 0 4-3 5-7s0-6.5-1.5-8S13 5 12 7z"/><path d="M12 7c0-2 1-3.5 3-4"/></svg>' }
  ];
  const MEAL_LABEL = Object.fromEntries(MEALS.map((m) => [m.id, m.label]));
  const STORAGE_KEY = 'recompLog.whiteBlackRed.v1';
  const CLIP_KEY = 'recompLog.wbr.clip';
  const TAB_KEY = 'recompLog.wbr.tab';
  const THEME_KEY = 'recompLog.wbr.theme';
  const CK = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>';

  const STARTER_FOODS = {
    'chicken-breast-cooked': { name: 'Chicken breast (cooked, 6 oz)', per: { p: 52, c: 0, f: 6, kcal: 262 }, uses: 6 },
    'greek-yogurt-plain-0': { name: 'Greek yogurt nonfat (1 cup)', per: { p: 23, c: 9, f: 0, kcal: 128 }, uses: 5 },
    'rolled-oats': { name: 'Rolled oats (1 cup dry)', per: { p: 10, c: 54, f: 6, kcal: 310 }, uses: 5 },
    'whey-isolate-scoop': { name: 'Whey isolate (1 scoop)', per: { p: 25, c: 2, f: 1, kcal: 117 }, uses: 5 },
    'jasmine-rice-cooked': { name: 'Jasmine rice (1 cup cooked)', per: { p: 4, c: 45, f: 0, kcal: 196 }, uses: 4 },
    'whole-eggs-large': { name: 'Whole eggs (2 large)', per: { p: 12, c: 1, f: 10, kcal: 142 }, uses: 4 },
    'wild-salmon-5oz': { name: 'Wild salmon (5 oz)', per: { p: 32, c: 0, f: 14, kcal: 254 }, uses: 3 }
  };

  // ---------- DOM & Storage Helpers ----------
  const $ = (id) => document.getElementById(id);
  const cssEsc = (s) =>
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(String(s))
      : String(s).replace(/["\\]/g, '\\$&');

  function showError(msg) {
    $('errText').textContent = msg;
    $('errBanner').hidden = false;
  }

  $('errDismiss').onclick = () => { $('errBanner').hidden = true; };
  window.addEventListener('error', (ev) => showError(ev.message || 'An unexpected error occurred.'));
  window.addEventListener('unhandledrejection', (ev) => showError(String(ev.reason?.message || ev.reason || 'An unexpected promise error occurred.')));

  function lsGet(k, fallback) {
    try {
      const raw = localStorage.getItem(k);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function lsSet(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch (err) {
      showError('Could not save data in browser storage: ' + (err.message || 'quota exceeded'));
    }
  }

  // ---------- Application State ----------
  function defaultMeal() {
    const h = new Date().getHours();
    return h < 11 ? 'breakfast' : h < 16 ? 'lunch' : h < 21 ? 'dinner' : 'snacks';
  }

  function defaultProfile() {
    return {
      targets: { ...PLAN },
      calc: { sex: '', age: '', ft: '', inch: '', weight: 218, act: '1.55', goal: 'recomp', pro: 1.0, fat: 27 },
      checkins: []
    };
  }

  const S = {
    days: new Map(),
    foods: new Map(),
    weights: new Map(),
    presets: new Map(),
    profile: null,
    date: today(),
    meal: defaultMeal(),
    mode: 'food',
    selected: new Set(),
    clip: lsGet(CLIP_KEY, null),
    tab: 'today',
    strength: 'up',
    wSpan: 0,
    kSpan: 28,
    sim: { p: 0, c: 0, f: 0 },
    lastDeleted: null
  };

  const prof = () => S.profile || defaultProfile();
  const T = () => prof().targets;

  const Store = {
    data: null,
    init() {
      const saved = lsGet(STORAGE_KEY, null);
      if (saved === null) {
        this.data = {
          days: {},
          foods: structuredClone(STARTER_FOODS),
          weights: {},
          presets: {},
          profile: defaultProfile(),
          meta: undefined
        };
        lsSet(STORAGE_KEY, this.data);
      } else {
        const def = defaultProfile();
        const sp = isPlainObj(saved.profile) ? saved.profile : {};
        this.data = {
          days: isPlainObj(saved.days) ? saved.days : {},
          foods: isPlainObj(saved.foods) ? saved.foods : {},
          weights: isPlainObj(saved.weights) ? saved.weights : {},
          presets: isPlainObj(saved.presets) ? saved.presets : {},
          profile: {
            ...def,
            ...sp,
            targets: { ...PLAN, ...(isPlainObj(sp.targets) ? sp.targets : {}) },
            calc: { ...def.calc, ...(isPlainObj(sp.calc) ? sp.calc : {}) },
            checkins: Array.isArray(sp.checkins) ? sp.checkins : []
          },
          meta: isPlainObj(saved.meta) ? saved.meta : undefined
        };
      }
      S.days = new Map(Object.entries(this.data.days));
      S.foods = new Map(Object.entries(this.data.foods));
      S.weights = new Map(Object.entries(this.data.weights).map(([d, v]) => [d, typeof v === 'number' ? v : v.lb]));
      S.presets = new Map(Object.entries(this.data.presets));
      S.profile = this.data.profile;
    },
    put(coll, id, val) {
      if (coll === 'days') {
        S.days.set(id, val);
        this.data.days[id] = val;
      } else if (coll === 'foods') {
        S.foods.set(id, val);
        this.data.foods[id] = val;
      } else if (coll === 'weights') {
        const lb = typeof val === 'number' ? val : val.lb;
        S.weights.set(id, lb);
        this.data.weights[id] = { lb };
      } else if (coll === 'presets') {
        S.presets.set(id, val);
        this.data.presets[id] = val;
      } else if (coll === 'meta' && id === 'profile') {
        S.profile = val;
        this.data.profile = val;
      }
      if (window.MacroSync) { MacroSync.touch(this.data, coll, id); MacroSync.changed(); }
      lsSet(STORAGE_KEY, this.data);
    },
    remove(coll, id) {
      if (coll === 'days') {
        S.days.delete(id);
        delete this.data.days[id];
      } else if (coll === 'foods') {
        S.foods.delete(id);
        delete this.data.foods[id];
      } else if (coll === 'weights') {
        S.weights.delete(id);
        delete this.data.weights[id];
      } else if (coll === 'presets') {
        S.presets.delete(id);
        delete this.data.presets[id];
      }
      if (window.MacroSync) { MacroSync.tomb(this.data, coll, id); MacroSync.changed(); }
      lsSet(STORAGE_KEY, this.data);
    },
    replaceAll(payload) {
      const def = defaultProfile();
      const p = isPlainObj(payload.profile) ? payload.profile : {};
      this.data = {
        days: isPlainObj(payload.days) ? payload.days : {},
        foods: isPlainObj(payload.foods) ? payload.foods : {},
        weights: isPlainObj(payload.weights) ? payload.weights : {},
        presets: isPlainObj(payload.presets) ? payload.presets : {},
        profile: {
          ...def,
          ...p,
          targets: { ...PLAN, ...(isPlainObj(p.targets) ? p.targets : {}) },
          calc: { ...def.calc, ...(isPlainObj(p.calc) ? p.calc : {}) },
          checkins: Array.isArray(p.checkins) ? p.checkins : []
        },
        meta: isPlainObj(payload.meta) ? payload.meta : undefined
      };
      if (window.MacroSync) MacroSync.ensure(this.data);
      lsSet(STORAGE_KEY, this.data);
      this.init();
    }
  };

  // ---------- Derived Metrics & Analytics ----------
  const day = (d) => S.days.get(d) || { date: d, entries: [], done: {} };
  const dayTotals = (d) => sum(day(d).entries || []);
  const allFoods = () => S.foods;

  function allWeights() {
    return [...S.weights.entries()]
      .filter(([, lb]) => typeof lb === 'number' && lb > 0)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }

  const latestWeight = () => {
    const w = allWeights();
    return w.length ? w[w.length - 1][1] : (num(prof().calc.weight) || 218);
  };

  const logged = (d) => dayTotals(d).kcal >= 800;

  function checkinDue() {
    const tDay = today();
    return isCheckinDue(
      prof().checkins || [],
      tDay,
      !!weightRate(S.weights, tDay, 14),
      intake(S.days, tDay, 7).days
    );
  }

  function analyze(strength) {
    const goal = GOALS[prof().calc.goal] || GOALS.recomp;
    const w = weightRate(S.weights, today(), 14);
    const i = intake(S.days, today(), 7);
    const t = T();
    const out = { w, i, goal, delta: 0, tone: 'hold', text: '' };
    if (!w) {
      out.text = 'Log at least 3 weigh-ins across a week so the weekly check-in can read your weight trend.';
      return out;
    }
    if (i.days < 5) {
      out.text = `Only ${i.days} of the last 7 days are logged (≥800 kcal). Log at least 5 days for a reliable weekly check-in.`;
      return out;
    }
    if (!t.kcal) {
      out.text = 'Set a daily calorie target on the Targets tab before running a weekly check-in.';
      return out;
    }
    if (Math.abs(i.kcal - t.kcal) / t.kcal > 0.1) {
      out.text = `You averaged ${fmt(i.kcal)} kcal vs. a ${fmt(t.kcal)} kcal target. Hold steady for another week before changing targets.`;
      return out;
    }
    const [lo, hi] = goal.band;
    const r = w.pctWeek;
    if (strength === 'down' || r < lo) {
      out.delta = STEP_KCAL;
      out.tone = 'up';
      out.text = strength === 'down' && r >= lo
        ? `Strength is dipping. Add ${STEP_KCAL} kcal from carbs to support training.`
        : `Weight is dropping ${Math.abs(r1(r))}%/wk (faster than ${lo} to ${hi}%). Add ${STEP_KCAL} kcal from carbs to protect muscle.`;
    } else if (r > hi) {
      out.delta = -STEP_KCAL;
      out.tone = 'down';
      out.text = `Weight is rising ${r1(r)}%/wk (above ${lo} to ${hi}%). Trim ${STEP_KCAL} kcal from carbs.`;
    } else if (prof().calc.goal === 'recomp' && strength === 'flat' && r > -0.1) {
      out.delta = -STEP_KCAL;
      out.tone = 'down';
      out.text = `Both weight and strength are flat. Trim ${STEP_KCAL} kcal from carbs and re-evaluate next week.`;
    } else {
      out.text = 'You are tracking inside your recomp target band. Keep your current targets.';
    }
    return out;
  }

  function recordCheckin(apply) {
    const a = analyze(S.strength);
    const p = structuredClone(prof());
    const t = p.targets;
    const adj = checkinAdjustment(t, a.delta);
    if (apply && adj.delta) {
      t.kcal = adj.kcal;
      t.c = adj.c;
    }
    p.checkins = [...(p.checkins || []), {
      date: today(),
      strength: S.strength,
      rate: a.w ? r1(a.w.pctWeek) : null,
      avgKcal: r0(a.i.kcal),
      delta: apply ? adj.delta : 0,
      kcal: t.kcal,
      note: a.text
    }].slice(-52);
    Store.put('meta', 'profile', p);
    toast(apply && adj.delta ? `Updated targets: ${fmt(t.kcal)} kcal, ${t.c} g carbs.` : 'Check-in saved.');
    renderAll();
  }

  // ---------- Food & Day Operations ----------
  function rememberFood(name, per, bump = 0, overwrite = false) {
    const id = slug(name);
    const prev = S.foods.get(id);
    const food = mergeFoodRecord(prev, name, per, bump, today(), overwrite);
    Store.put('foods', id, food);
    return id;
  }

  function suggestions(q) {
    const s = q.trim().toLowerCase();
    const list = [...allFoods().entries()].map(([id, f]) => ({ id, ...f }));
    const score = (f) => {
      const n = f.name.toLowerCase();
      const m = !s ? 1 : n.startsWith(s) ? 3 : n.split(/\s+/).some((w) => w.startsWith(s)) ? 2 : n.includes(s) ? 1 : 0;
      return m ? m * 1000 + (f.uses || 0) * 10 : 0;
    };
    return list.map((f) => [score(f), f]).filter((x) => x[0]).sort((a, b) => b[0] - a[0]).slice(0, 7).map((x) => x[1]);
  }

  function saveDay(d, next) {
    const after = { date: d, entries: (next.entries || []).map((e) => ({ ...e })), done: next.done || {} };
    if (window.MacroSync) MacroSync.dayChanged(Store.data, d, day(d), after);
    Store.put('days', d, after);
  }

  function addEntries(d, list) {
    const cur = day(d);
    saveDay(d, { ...cur, entries: [...(cur.entries || []), ...list] });
  }

  function addFoodEntry(meal, name, per, servings) {
    addEntries(S.date, [{ id: uid(), meal, name, servings, per: { ...per } }]);
    rememberFood(name, per, 1);
  }

  function removeAddedEntries(targetDate, addedIds) {
    const curDay = day(targetDate);
    saveDay(targetDate, {
      ...curDay,
      entries: (curDay.entries || []).filter((x) => !addedIds.has(x.id))
    });
    addedIds.forEach((id) => S.selected.delete(id));
    renderAll();
  }

  // ---------- Rendering ----------
  function renderAll() {
    renderHeader();
    renderDash();
    renderMealPick();
    renderLog();
    renderPresets();
    renderFrequent();
    renderCheckin();
    renderSelBar();
    renderClip();
    if (S.tab === 'progress') renderProgress();
    if (S.tab === 'targets') renderTargets();
    if (S.tab === 'foods') renderFoods();

    const badge = $('tab-today').querySelector('.badge');
    if (checkinDue() && S.tab !== 'today') {
      if (!badge) $('tab-today').insertAdjacentHTML('beforeend', '<span class="badge" aria-label="Check-in due"></span>');
    } else if (badge) {
      badge.remove();
    }
  }

  function renderHeader() {
    const t = today();
    $('dateLabel').textContent = S.date === t ? 'Today' : S.date === addDays(t, -1) ? 'Yesterday' : fmtDay(S.date);
    $('datePick').value = S.date;
    $('goToday').hidden = S.date === t;
  }

  function macroRow(cls, label, have, target, unit, mode) {
    const pct = target ? Math.min(100, (have / target) * 100) : 0;
    const left = target - have;
    let note;
    let nc = '';
    if (mode === 'avg') {
      note = `${r0((have / (target || 1)) * 100)}% of target`;
    } else if (cls === 'p') {
      note = left > 0 ? `${fmt(left)} ${unit} remaining` : 'Protein target reached';
      nc = left <= 0 ? 'hit' : '';
    } else if (left >= 0) {
      note = `${fmt(left)} ${unit} remaining`;
    } else {
      note = `${fmt(-left)} ${unit} over`;
      nc = have > target * 1.05 ? 'over' : '';
    }
    return `<div class="macro">
      <div class="row1">
        <span class="name"><span class="sw ${cls}"></span>${label}</span>
        <span class="val num">${fmt(have)}<small> / ${fmt(target)} ${unit}</small></span>
      </div>
      <div class="bar ${cls}" role="img" aria-label="${label} ${fmt(have)} of ${fmt(target)} ${unit}">
        <i style="width:${pct}%"></i>
      </div>
      <div class="left ${nc}">${note}</div>
    </div>`;
  }

  function renderDash() {
    const t = T();
    const actual = dayTotals(S.date);
    const simKcal = kcalOf(S.sim.p, S.sim.c, S.sim.f);
    const proj = {
      kcal: Math.max(0, actual.kcal + simKcal),
      p: Math.max(0, actual.p + S.sim.p),
      c: Math.max(0, actual.c + S.sim.c),
      f: Math.max(0, actual.f + S.sim.f)
    };
    const hasSim = S.sim.p !== 0 || S.sim.c !== 0 || S.sim.f !== 0;
    const left = t.kcal - proj.kcal;

    $('dashTitle').textContent = S.date === today() ? 'Remaining today' : 'Remaining · ' + fmtShort(S.date);
    $('dashSub').textContent = `${GOALS[prof().calc.goal]?.label || 'Recomp'} · ${fmt(t.kcal)} kcal target${hasSim ? ' (simulating)' : ''}`;
    $('kcalLeft').textContent = fmt(Math.abs(left));
    $('kcalLbl').textContent = left >= 0 ? 'kcal left' : 'kcal over';
    $('kcalOf').textContent = `${fmt(proj.kcal)} ${hasSim ? 'projected' : 'eaten'}`;
    $('ring').classList.toggle('over', left < 0);

    const circ = 326.73;
    const frac = Math.min(1, proj.kcal / (t.kcal || 1));
    const prog = $('ringProg');
    prog.style.strokeDashoffset = String(circ * (1 - frac));
    prog.setAttribute('stroke', left < 0 ? 'var(--red)' : 'var(--ink)');

    $('macroBars').innerHTML =
      macroRow('p', 'Protein', proj.p, t.p, 'g') +
      macroRow('c', 'Carbs', proj.c, t.c, 'g') +
      macroRow('f', 'Fat', proj.f, t.f, 'g');

    $('coach').textContent = coachLine(actual, t);
    renderDonut(proj);
    renderSimulator(actual, t);
  }

  function renderDonut(m) {
    $('donutInspect').textContent = 'Select a slice to inspect';
    const pKcal = Math.max(0, m.p * 4);
    const cKcal = Math.max(0, m.c * 4);
    const fKcal = Math.max(0, m.f * 9);
    const total = pKcal + cKcal + fKcal;
    const slot = $('donutSlot');
    if (!total) {
      slot.innerHTML = `<svg viewBox="0 0 100 100" width="104" height="104" aria-hidden="true">
        <circle cx="50" cy="50" r="34" fill="none" stroke="var(--track)" stroke-width="14" />
      </svg><div class="small muted">Log food or move a slider to view calorie split by macro.</div>`;
      return;
    }
    const slices = [
      { name: 'Protein', kcal: pKcal, grams: m.p, color: 'var(--red)' },
      { name: 'Carbs', kcal: cKcal, grams: m.c, color: 'var(--ink)' },
      { name: 'Fat', kcal: fKcal, grams: m.f, color: 'var(--silver)' }
    ];
    const circ = 2 * Math.PI * 34;
    let offset = 0;
    const circles = slices.map((s) => {
      const len = (s.kcal / total) * circ;
      const info = `${s.name}: ${fmt(s.grams)} g (${r0((s.kcal / total) * 100)}%, ${fmt(s.kcal)} kcal)`;
      const seg = s.kcal > 0
        ? `<circle class="donut-slice" tabindex="0" role="button" aria-label="${esc(info)}" data-slice="${esc(s.name)}" data-info="${esc(info)}" cx="50" cy="50" r="34" fill="none" stroke="${s.color}" stroke-width="14" stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 50 50)"/>`
        : '';
      offset += len;
      return seg;
    }).join('');

    slot.innerHTML = `
      <svg viewBox="0 0 100 100" width="104" height="104" role="img" aria-label="Macro calorie split donut">
        <circle cx="50" cy="50" r="34" fill="none" stroke="var(--track)" stroke-width="14" />
        ${circles}
      </svg>
      <div class="grid" style="gap:6px">
        ${slices.map((s) => `<div class="small" style="display:flex;justify-content:space-between;gap:8px">
          <span><span class="sw" style="background:${s.color};display:inline-block;margin-right:6px"></span>${s.name}</span>
          <span class="num"><b>${r0((s.kcal / total) * 100)}%</b> · ${fmt(s.grams)} g</span>
        </div>`).join('')}
      </div>
    `;
  }

  function renderSimulator(actual, t) {
    const fmtSigned = (v, unit) => `${v > 0 ? '+' : ''}${fmt(v)} ${unit}`;
    $('simP').value = S.sim.p;
    $('simC').value = S.sim.c;
    $('simF').value = S.sim.f;
    $('simPVal').textContent = fmtSigned(S.sim.p, 'g');
    $('simCVal').textContent = fmtSigned(S.sim.c, 'g');
    $('simFVal').textContent = fmtSigned(S.sim.f, 'g');
    const deltaKcal = kcalOf(S.sim.p, S.sim.c, S.sim.f);
    const projKcal = Math.max(0, actual.kcal + deltaKcal);
    const projLeft = t.kcal - projKcal;
    $('simSummary').innerHTML = `Delta: <b class="num">${fmtSigned(deltaKcal, 'kcal')}</b> · Projected total: <b class="num">${fmt(projKcal)} kcal</b> (${projLeft >= 0 ? `<span class="num">${fmt(projLeft)}</span> left` : `<span class="red-text num">${fmt(-projLeft)}</span> over`})`;
    const canLog = canLogSimDelta(S.sim);
    $('simLogBtn').disabled = !canLog;
    $('simLogBtn').title = canLog ? '' : 'Set non-negative macro deltas above 0 kcal to log';
  }

  function renderMealPick() {
    $('mealPick').innerHTML = MEALS.map((m) => `<button type="button" class="mealpick" role="radio" aria-checked="${S.meal === m.id}" tabindex="${S.meal === m.id ? 0 : -1}" data-meal="${m.id}">${m.icon}${m.label}</button>`).join('');
    $('addBtn').textContent = 'Add to ' + MEAL_LABEL[S.meal];
    $('presetsLab').textContent = `Saved presets · tap to add to ${MEAL_LABEL[S.meal]}`;
    $('freqLab').textContent = `Frequent foods · tap to add 1 serving to ${MEAL_LABEL[S.meal]}`;
  }

  function renderPresets() {
    const list = [...S.presets.entries()]
      .map(([id, p]) => ({ ...p, id }))
      .filter((p) => p && Array.isArray(p.items) && p.items.length)
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    $('presetsWrap').hidden = !list.length;
    $('presetsList').innerHTML = list.map((p) => {
      const t = presetTotals(p);
      return `<span class="preset-pill">
        <button type="button" class="preset-log" data-preset-log="${esc(p.id)}" title="Add ${p.items.length} item${p.items.length > 1 ? 's' : ''} to ${MEAL_LABEL[S.meal]}">+ ${esc(p.name)} <span class="pm num">· ${fmt(t.kcal)} kcal / ${fmt(t.p)}g P</span></button>
        <button type="button" class="preset-del" data-preset-del="${esc(p.id)}" aria-label="Delete preset ${esc(p.name)}" title="Delete preset">×</button>
      </span>`;
    }).join('');
  }

  function renderFrequent() {
    const list = [...allFoods().entries()]
      .map(([id, f]) => ({ id, ...f }))
      .sort((a, b) => (b.uses || 0) - (a.uses || 0) || a.name.localeCompare(b.name))
      .slice(0, 8);
    $('frequentWrap').hidden = !list.length;
    $('frequent').innerHTML = list.map((f) => `<button type="button" class="qf" data-food="${esc(f.id)}">${esc(f.name)}<span class="num">${fmt(f.per.kcal)}</span></button>`).join('');
  }

  function renderLog() {
    const d = day(S.date);
    const curEntries = d.entries || [];
    const yDate = shiftDay(S.date, -1);
    const yEntries = day(yDate).entries || [];
    $('logTitle').textContent = S.date === today() ? 'Today’s meals' : 'Meals · ' + fmtShort(S.date);

    let yBanner = '';
    if (!curEntries.length && yEntries.length) {
      const yTot = sum(yEntries);
      yBanner = `<div class="yday-banner">
        <span>Yesterday had <b>${yEntries.length} item${yEntries.length > 1 ? 's' : ''}</b> (<span class="num">${fmt(yTot.kcal)} kcal · ${fmt(yTot.p)}P</span>).</span>
        <button class="btn sm" type="button" data-copyyday="*">Copy yesterday’s meals</button>
      </div>`;
    }

    $('mealLog').innerHTML = yBanner + MEALS.map((m) => {
      const es = curEntries.filter((e) => e.meal === m.id);
      const yMeal = yEntries.filter((e) => e.meal === m.id);
      const t = sum(es);
      const isDone = !!(d.done || {})[m.id];
      return `<div class="meal">
        <div class="mhead">
          <button type="button" class="done" role="checkbox" aria-checked="${isDone}" data-done="${m.id}" aria-label="Mark ${m.label} complete">${CK}</button>
          <h3>${m.icon}${m.label}</h3>
          <span class="tot num">${es.length ? `${fmt(t.kcal)} kcal · ${fmt(t.p)}P ${fmt(t.c)}C ${fmt(t.f)}F` : ''}</span>
          <span class="mtools">
            ${yMeal.length ? `<button class="btn link" type="button" data-copyyday="${m.id}" title="Clone ${yMeal.length} item${yMeal.length > 1 ? 's' : ''} from yesterday’s ${m.label}">Copy yesterday</button>` : ''}
            ${es.length ? `<button class="btn link" type="button" data-savepreset="${m.id}">Save preset</button>` : ''}
            ${es.length ? `<button class="btn link" type="button" data-copymeal="${m.id}">Copy</button>` : ''}
            <button class="btn link" type="button" data-addto="${m.id}">Add</button>
          </span>
        </div>
        ${es.length ? `<ul class="entries">${es.map(entryRow).join('')}</ul>` : `<div class="emptym">Nothing logged yet.</div>`}
      </div>`;
    }).join('');
  }

  function entryRow(e) {
    const t = totals(e);
    const sel = S.selected.has(e.id);
    const eid = esc(e.id);
    return `<li class="entry ${sel ? 'sel' : ''}">
      <input type="checkbox" data-sel="${eid}" ${sel ? 'checked' : ''} aria-label="Select ${esc(e.name)}">
      <div class="nm">
        <div>${esc(e.name)}${e.quick ? '<span class="src">Quick</span>' : ''}</div>
        <div class="mm num">${fmt(t.p)}P · ${fmt(t.c)}C · ${fmt(t.f)}F</div>
      </div>
      <span class="step">
        <button type="button" data-serv="${eid}" data-by="-0.25" aria-label="Decrease servings">−</button>
        <span class="num">${r2(num(e.servings))}×</span>
        <button type="button" data-serv="${eid}" data-by="0.25" aria-label="Increase servings">+</button>
      </span>
      <span style="display:flex;align-items:center;gap:4px">
        <span class="kc num">${fmt(t.kcal)}</span>
        <button type="button" class="x" data-del="${eid}" aria-label="Delete ${esc(e.name)}">✕</button>
      </span>
    </li>`;
  }

  function renderSelBar() {
    const bar = $('selBar');
    const n = S.selected.size;
    bar.hidden = !n;
    if (!n) return;
    bar.innerHTML = `<b>${n} selected</b>
      <button class="btn sm" type="button" id="selCopy">Copy</button>
      <select id="selMove" aria-label="Move selected to meal">
        <option value="">Move to…</option>
        ${MEALS.map((m) => `<option value="${m.id}">${m.label}</option>`).join('')}
      </select>
      <button class="btn sm ghost" type="button" id="selDel">Delete</button>
      <button class="btn sm ghost" type="button" id="selClear">Clear</button>`;
  }

  function renderClip() {
    const c = S.clip;
    const slot = $('clipSlot');
    if (!c || !c.entries || !c.entries.length) {
      slot.innerHTML = '';
      return;
    }
    const t = sum(c.entries);
    slot.innerHTML = `<div class="clip">
      <span><b>Clipboard:</b> ${esc(c.label)} · ${c.entries.length} item${c.entries.length > 1 ? 's' : ''} · <span class="num">${fmt(t.kcal)} kcal</span></span>
      ${c.whole ? '' : `<select id="pasteMeal" aria-label="Paste destination meal">${MEALS.map((m) => `<option value="${m.id}" ${m.id === (c.meal || S.meal) ? 'selected' : ''}>${m.label}</option>`).join('')}</select>`}
      <button class="btn sm" type="button" id="pasteBtn">Paste to ${S.date === today() ? 'today' : fmtShort(S.date)}</button>
      <button class="btn link" type="button" id="clipClear">Clear</button>
    </div>`;
  }

  function renderFrom() {
    const d = $('fromDate').value;
    if (!d) { $('fromList').innerHTML = ''; return; }
    const es = day(d).entries || [];
    if (!es.length) {
      $('fromList').innerHTML = `<div class="small muted">Nothing logged on ${esc(fmtDay(d))}.</div>`;
      return;
    }
    $('fromList').innerHTML = MEALS.map((m) => {
      const list = es.filter((e) => e.meal === m.id);
      if (!list.length) return '';
      return `<div class="mrow"><span><b>${m.label}</b> <span class="muted small">${esc(list.map((e) => e.name).join(', '))}</span></span><button class="btn sm ghost" type="button" data-frommeal="${m.id}">Add · ${fmt(sum(list).kcal)}</button></div>`;
    }).join('') + `<div class="mrow"><span><b>Whole day</b> <span class="muted small num">${fmt(sum(es).kcal)} kcal</span></span><button class="btn sm" type="button" data-frommeal="*">Add whole day</button></div>`;
  }

  function renderCheckin() {
    const slot = $('checkinSlot');
    if (!checkinDue() || S.date !== today()) {
      slot.innerHTML = '';
      return;
    }
    const a = analyze(S.strength);
    const t = T();
    const adj = checkinAdjustment(t, a.delta);
    slot.innerHTML = `<div class="card checkin">
      <div class="card-head">
        <h2>Weekly check-in</h2>
        <span class="small muted">Trend-based target adjustment</span>
      </div>
      <div class="kv">
        <div><b class="num">${a.w ? (a.w.pctWeek > 0 ? '+' : '') + r1(a.w.pctWeek) + '%' : '—'}</b><span>14-day weight rate / wk</span></div>
        <div><b class="num">${a.i.days ? fmt(a.i.kcal) : '—'}</b><span>7-day avg kcal (${a.i.days}/7d)</span></div>
        <div><b class="num">${a.i.days ? fmt(a.i.p) + ' g' : '—'}</b><span>7-day avg protein (target ${fmt(t.p)} g)</span></div>
      </div>
      <div class="actions">
        <span class="lab">Strength</span>
        <div class="seg" role="group" aria-label="Strength trend">
          ${[['up', 'Climbing'], ['flat', 'Flat'], ['down', 'Dropping']].map(([v, l]) => `<button type="button" data-str="${v}" aria-pressed="${S.strength === v}">${l}</button>`).join('')}
        </div>
      </div>
      <p class="rec ${esc(a.tone)}">${esc(a.text)}</p>
      <div class="actions">
        ${adj.delta
          ? `<button class="btn" type="button" id="ciApply">${adj.delta > 0 ? 'Add' : 'Trim'} ${fmt(Math.abs(adj.delta))} kcal → ${fmt(adj.kcal)} kcal (${fmt(adj.c)} g carbs)</button><button class="btn ghost" type="button" id="ciKeep">Keep current targets</button>`
          : `<button class="btn" type="button" id="ciKeep">Save check-in</button>`}
      </div>
    </div>`;
  }

  // ---------- SVG Charts ----------
  function setTip(host, html, x, y) {
    let el = host.querySelector('.tip');
    if (!html) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.className = 'tip';
      host.appendChild(el);
    }
    el.innerHTML = html;
    const w = host.clientWidth;
    const half = (el.offsetWidth || 120) / 2;
    el.style.left = Math.max(half, Math.min(w - half, x)) + 'px';
    el.style.top = y + 'px';
  }

  function niceTicks(lo, hi, n) {
    const span = hi - lo || 1;
    const raw = span / n;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= raw) || mag * 10;
    const a = Math.floor(lo / step) * step;
    const b = Math.ceil(hi / step) * step;
    const out = [];
    for (let v = a; v <= b + step / 2; v += step) out.push(r1(v));
    return out;
  }

  function renderWeightChart() {
    const host = $('wChart');
    let data = trendSeries(S.weights);
    if (S.wSpan > 0) {
      const tDay = today();
      data = data.filter((p) => {
        const age = diffDays(p.d, tDay);
        return age >= 0 && age <= S.wSpan;
      });
    }
    document.querySelectorAll('[data-wspan]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.wspan) === S.wSpan)));

    if (data.length < 2) {
      host.innerHTML = `<div class="note">${data.length ? `One weigh-in logged (${r1(num(data[0].lb))} lb on ${esc(fmtShort(data[0].d))}). ` : ''}Log at least 2 weigh-ins to plot your weight and smoothed trend.</div>`;
      return;
    }

    const W = Math.max(300, host.clientWidth || 640);
    const H = 230;
    const m = { l: 44, r: 16, t: 14, b: 26 };
    const vals = data.flatMap((p) => [p.lb, p.t]);
    const ticks = niceTicks(Math.min(...vals) - 0.5, Math.max(...vals) + 0.5, 4);
    const y0 = ticks[0];
    const y1 = ticks[ticks.length - 1];
    const d0 = data[0].d;
    const span = Math.max(1, diffDays(d0, data[data.length - 1].d));
    const X = (d) => m.l + (diffDays(d0, d) / span) * (W - m.l - m.r);
    const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);
    const line = data.map((p, i) => `${i ? 'L' : 'M'}${X(p.d).toFixed(1)},${Y(p.t).toFixed(1)}`).join('');
    const xt = [data[0].d, data[Math.floor(data.length / 2)].d, data[data.length - 1].d].filter((v, i, a) => a.indexOf(v) === i);

    host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Body weight and trend chart">
      <g class="grid">${ticks.map((v) => `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/>`).join('')}</g>
      ${ticks.map((v) => `<text class="axis" x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join('')}
      ${xt.map((d, i) => `<text class="axis" x="${X(d)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === xt.length - 1 ? 'end' : 'middle'}">${fmtShort(d)}</text>`).join('')}
      <path d="${line}" fill="none" stroke="var(--ink)" stroke-width="2.2" stroke-linejoin="round"/>
      ${data.map((p) => `<circle cx="${X(p.d)}" cy="${Y(p.lb)}" r="4" fill="var(--red)" stroke="var(--surface)" stroke-width="2"/>`).join('')}
      <line id="wCross" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" stroke="var(--red)" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>
      <rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/>
    </svg>`;

    const svg = host.querySelector('svg');
    const cross = svg.querySelector('#wCross');
    svg.addEventListener('pointermove', (ev) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = ((ev.clientX - rect.left) * W) / rect.width;
      let best = data[0];
      data.forEach((p) => { if (Math.abs(X(p.d) - x) < Math.abs(X(best.d) - x)) best = p; });
      cross.setAttribute('x1', X(best.d));
      cross.setAttribute('x2', X(best.d));
      cross.setAttribute('visibility', 'visible');
      setTip(host, `<b>${esc(fmtDay(best.d))}</b><br>${r1(num(best.lb))} lb · trend ${r1(num(best.t))} lb`, (X(best.d) * rect.width) / W, (Y(best.lb) * rect.height) / H);
    });
    svg.addEventListener('pointerleave', () => {
      cross.setAttribute('visibility', 'hidden');
      setTip(host, null);
    });
  }

  function renderKcalChart() {
    const host = $('kChart');
    const t = T();
    const len = S.kSpan;
    document.querySelectorAll('[data-kspan]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.kspan) === len)));

    const days = [];
    for (let i = len - 1; i >= 0; i--) {
      const d = addDays(today(), -i);
      days.push({ d, ...dayTotals(d) });
    }

    if (!days.some((x) => x.kcal)) {
      host.innerHTML = '<div class="note">Log food to see daily calories compared against your target.</div>';
      return;
    }

    const W = Math.max(300, host.clientWidth || 640);
    const H = 220;
    const m = { l: 48, r: 12, t: 14, b: 26 };
    const ticks = niceTicks(0, Math.max(t.kcal * 1.12, ...days.map((x) => x.kcal)), 4);
    const y1 = ticks[ticks.length - 1];
    const bw = (W - m.l - m.r) / days.length;
    const Y = (v) => m.t + (1 - v / y1) * (H - m.t - m.b);
    const base = Y(0);

    const bars = days.map((x, i) => {
      if (!x.kcal) return '';
      const h = Math.max(2, base - Y(x.kcal));
      const w = Math.max(3, bw - 4);
      const r = Math.min(3, w / 2, h);
      const X = m.l + i * bw + 2;
      const fill = x.d === today() ? 'var(--red)' : 'var(--ink)';
      return `<path d="M${X},${base}v${-(h - r)}q0,${-r} ${r},${-r}h${Math.max(0, w - 2 * r)}q${r},0 ${r},${r}v${h - r}z" fill="${fill}" opacity="${x.d === today() ? 1 : 0.82}"/>`;
    }).join('');

    const xt = [...new Set([0, Math.floor((len - 1) / 2), len - 1])];

    host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily calorie chart">
      <g class="grid">${ticks.map((v) => `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/>`).join('')}</g>
      ${ticks.map((v) => `<text class="axis" x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${fmt(v)}</text>`).join('')}
      ${xt.map((i) => `<text class="axis" x="${m.l + i * bw + bw / 2}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === len - 1 ? 'end' : 'middle'}">${fmtShort(days[i].d)}</text>`).join('')}
      ${bars}
      <line x1="${m.l}" x2="${W - m.r}" y1="${Y(t.kcal)}" y2="${Y(t.kcal)}" stroke="var(--red)" stroke-width="1.6" stroke-dasharray="5 4"/>
      <text class="axis" x="${W - m.r}" y="${Y(t.kcal) - 5}" text-anchor="end" style="fill:var(--red);font-weight:600">Target ${fmt(t.kcal)}</text>
      <rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/>
    </svg>`;

    const svg = host.querySelector('svg');
    svg.addEventListener('pointermove', (ev) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = ((ev.clientX - rect.left) * W) / rect.width;
      const idx = Math.max(0, Math.min(len - 1, Math.floor((x - m.l) / bw)));
      const dd = days[idx];
      setTip(host, `<b>${esc(fmtDay(dd.d))}</b><br>${dd.kcal ? `${fmt(dd.kcal)} kcal · ${fmt(dd.p)}P ${fmt(dd.c)}C ${fmt(dd.f)}F` : 'No meals logged'}`, (m.l + idx * bw + bw / 2) * rect.width / W, Y(Math.max(dd.kcal, t.kcal * 0.35)) * rect.height / H);
    });
    svg.addEventListener('pointerleave', () => setTip(host, null));
  }

  function renderProgress() {
    const w = allWeights();
    const rate = weightRate(S.weights, today(), 14);
    const ad = adaptiveTdee(S.weights, S.days, today());
    $('wSub').textContent = w.length ? `Latest ${w[w.length - 1][1]} lb${rate ? ` · ${rate.pctWeek > 0 ? '+' : ''}${r1(rate.pctWeek)}%/wk` : ''}` : 'No weigh-ins yet';
    if (!$('wDate').value) $('wDate').value = today();
    renderWeightChart();
    renderKcalChart();

    const i7 = intake(S.days, today(), 7);
    const t = T();
    $('avgSub').textContent = i7.days ? `${i7.days} logged day${i7.days > 1 ? 's' : ''}` : 'No logged days yet';
    $('avgBars').innerHTML = i7.days
      ? macroRow('k', 'Calories', i7.kcal, t.kcal, 'kcal', 'avg') +
        macroRow('p', 'Protein', i7.p, t.p, 'g', 'avg') +
        macroRow('c', 'Carbs', i7.c, t.c, 'g', 'avg') +
        macroRow('f', 'Fat', i7.f, t.f, 'g', 'avg')
      : '<div class="note">Days with ≥800 kcal logged count toward averages.</div>';

    let logged14 = 0;
    let proHit = 0;
    let inRange = 0;
    let streak = 0;
    for (let i = 0; i < 14; i++) {
      const d = addDays(today(), -i);
      const x = dayTotals(d);
      if (x.kcal >= 800) {
        logged14++;
        if (x.p >= t.p * 0.9) proHit++;
        if (Math.abs(x.kcal - t.kcal) <= t.kcal * 0.08) inRange++;
      }
    }
    for (let i = logged(today()) ? 0 : 1; logged(addDays(today(), -i)); i++) streak++;

    $('habitStats').innerHTML = [
      [`${logged14}/14`, 'Days logged'],
      [`${streak}`, 'Day streak'],
      [logged14 ? `${r0((proHit / logged14) * 100)}%` : '—', 'Protein ≥ 90% target'],
      [logged14 ? `${r0((inRange / logged14) * 100)}%` : '—', 'Within ±8% kcal target'],
      [ad ? fmt(ad.tdee) : '—', ad ? `Measured TDEE (${ad.days}d)` : 'Measured TDEE needs 21d data']
    ].map(([b, s]) => `<div class="stat"><b class="num">${b}</b><span>${s}</span></div>`).join('');

    const tDay = today();
    const w14 = allWeights().filter(([d]) => {
      const age = diffDays(d, tDay);
      return age >= 0 && age < 14;
    }).length;
    $('checkinReadiness').textContent = `Check-in readiness: ${Math.min(3, w14)}/3 weigh-ins (14d) · ${Math.min(5, i7.days)}/5 logged days (7d). ${checkinDue() ? 'Check-in is ready on Today.' : 'Keep logging to unlock weekly check-in.'}`;
  }

  // ---------- Targets & Calculator ----------
  function readCalc() {
    return {
      sex: $('cSex').value,
      age: $('cAge').value,
      ft: $('cFt').value,
      inch: $('cIn').value,
      weight: num($('cW').value) || latestWeight(),
      act: $('cAct').value,
      goal: $('cGoal').value,
      pro: num($('cPro').value) || 1,
      fat: num($('cFat').value) || 27
    };
  }

  function renderCalcOut() {
    const r = calc(readCalc());
    const ad = adaptiveTdee(S.weights, S.days, today());
    $('applyCalc').disabled = !r;
    $('calcOut').innerHTML = r
      ? `<div class="kv">
          <div><b class="num">${fmt(r.bmr)}</b><span>BMR</span></div>
          <div><b class="num">${fmt(r.tdee)}</b><span>Est. TDEE</span></div>
          <div><b class="num">${fmt(r.kcal)}</b><span>Target kcal</span></div>
          <div><b class="num">${r.p} / ${r.f} / ${r.c}</b><span>P / F / C (g)</span></div>
        </div>${ad ? `<div class="note">Measured TDEE from logs &amp; weigh-ins: <b class="num">${fmt(ad.tdee)} kcal</b>.</div>` : ''}`
      : '<div class="note">Enter sex, age, and height to calculate personalized recomp targets.</div>';
  }

  function tCheck() {
    const k = num($('tK').value);
    const m = kcalOf(num($('tP').value), num($('tC').value), num($('tF').value));
    const pct = k ? m / k : 0;
    $('tSum').textContent = k ? `${r0((num($('tP').value) * 4 / k) * 100)}% P · ${r0((num($('tC').value) * 4 / k) * 100)}% C · ${r0((num($('tF').value) * 9 / k) * 100)}% F` : '';
    $('tCheck').textContent = Math.abs(pct - 1) > 0.03
      ? `Macros equal ${fmt(m)} kcal (${fmt(Math.abs(m - k))} kcal ${m > k ? 'above' : 'below'} calorie target).`
      : `Macros equal ${fmt(m)} kcal, matching target.`;
  }

  function syncTargetInputs(t) {
    $('tK').value = t.kcal;
    $('tP').value = t.p;
    $('tF').value = t.f;
    $('tC').value = t.c;
  }

  function renderTargets() {
    const p = prof();
    const t = p.targets;
    const c = p.calc;
    const active = document.activeElement;
    const editingTarget = active && active.matches('input, select') && active.closest('#tForm');
    const editingCalc = active && active.matches('input, select') && active.closest('#cForm');
    if (!editingTarget) {
      syncTargetInputs(t);
    }
    if (!editingCalc) {
      $('cSex').value = c.sex || '';
      $('cAge').value = c.age || '';
      $('cFt').value = c.ft || '';
      $('cIn').value = c.inch || '';
      $('cW').value = c.weight || latestWeight();
      $('cAct').value = c.act || '1.55';
      $('cGoal').value = c.goal || 'recomp';
      $('cPro').value = c.pro || 1;
      $('cFat').value = c.fat || 27;
    }
    tCheck();
    renderCalcOut();
    const cis = (p.checkins || []).slice().reverse();
    $('ciHist').innerHTML = cis.length
      ? cis.map((ci) => {
          const rate = ci.rate == null ? null : r1(num(ci.rate));
          const delta = r0(num(ci.delta));
          return `<li class="${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}"><b>${esc(fmtShort(ci.date))}</b> · ${rate == null ? 'no rate' : (rate > 0 ? '+' : '') + rate + '%/wk'} · strength ${esc(ci.strength)} · ${delta ? (delta > 0 ? '+' : '') + delta + ' kcal → ' + fmt(num(ci.kcal)) : 'kept'}<div class="small muted">${esc(ci.note)}</div></li>`;
        }).join('')
      : '<li class="muted">No weekly check-ins recorded yet.</li>';
  }

  // ---------- Food Library ----------
  function renderFoods() {
    const q = $('libQ').value.trim().toLowerCase();
    const list = [...allFoods().entries()]
      .map(([id, f]) => ({ id, ...f }))
      .filter((f) => !q || f.name.toLowerCase().includes(q))
      .sort((a, b) => (b.uses || 0) - (a.uses || 0) || a.name.localeCompare(b.name));

    $('libTable').innerHTML = `<thead><tr><th>Food</th><th class="n">kcal</th><th class="n">Protein</th><th class="n">Carbs</th><th class="n">Fat</th><th class="n">Uses</th><th></th></tr></thead><tbody>${
      list.length
        ? list.map((f) => `<tr>
            <td>${esc(f.name)}</td>
            <td class="n">${fmt(num(f.per?.kcal))}</td>
            ${['p', 'c', 'f'].map((k) => `<td class="n"><input type="number" min="0" step="any" value="${r1(num(f.per?.[k]))}" data-edit="${esc(f.id)}" data-k="${k}" aria-label="${esc(f.name)} ${k}"></td>`).join('')}
            <td class="n">${r0(num(f.uses))}×</td>
            <td class="n"><button class="x" type="button" data-forget="${esc(f.id)}" aria-label="Remove ${esc(f.name)}">✕</button></td>
          </tr>`).join('')
        : `<tr><td colspan="7" class="muted">${q ? 'No matching foods.' : 'Library is empty.'}</td></tr>`
    }</tbody>`;
  }

  // ---------- Add Form & Autocomplete ----------
  let kcalTouched = false;
  let suggIdx = -1;
  let suggList = [];

  function perFromForm() {
    const p = num($('fP').value);
    const c = num($('fC').value);
    const f = num($('fF').value);
    const k = kcalTouched && $('fK').value !== '' ? num($('fK').value) : kcalOf(p, c, f);
    return { p, c, f, kcal: k };
  }

  function updatePreview() {
    if (S.mode === 'quick') {
      const p = num($('qP').value);
      const c = num($('qC').value);
      const f = num($('qF').value);
      const k = $('qK').value !== '' ? num($('qK').value) : kcalOf(p, c, f);
      $('addPreview').textContent = k ? `Adds ${fmt(k)} kcal${p || c || f ? ` · ${fmt(p)}P ${fmt(c)}C ${fmt(f)}F` : ''}` : '';
      return;
    }
    const per = perFromForm();
    const s = num($('fServ').value) || 1;
    if (!kcalTouched) $('fK').placeholder = per.kcal ? fmt(per.kcal) : 'auto';
    $('addPreview').textContent = per.kcal ? `Adds ${fmt(per.kcal * s)} kcal · ${fmt(per.p * s)}P ${fmt(per.c * s)}C ${fmt(per.f * s)}F` : '';
  }

  function fillFood(f, keepOpen = false) {
    $('fName').value = f.name;
    $('fP').value = r1(f.per.p);
    $('fC').value = r1(f.per.c);
    $('fF').value = r1(f.per.f);
    const calcK = kcalOf(f.per.p, f.per.c, f.per.f);
    kcalTouched = Math.abs(calcK - f.per.kcal) > 5;
    $('fK').value = kcalTouched ? r0(f.per.kcal) : '';
    if (!keepOpen) closeSugg();
    updatePreview();
  }

  function openSugg() {
    suggList = suggestions($('fName').value);
    const box = $('sugg');
    if (!suggList.length || document.activeElement !== $('fName')) {
      closeSugg();
      return;
    }
    suggIdx = Math.min(suggIdx, suggList.length - 1);
    box.innerHTML = suggList.map((f, i) => `<div role="option" id="sg${i}" data-i="${i}" aria-selected="${i === suggIdx}"><span>${esc(f.name)}</span><span class="m num">${fmt(f.per.kcal)} kcal · ${r0(f.per.p)}P ${r0(f.per.c)}C ${r0(f.per.f)}F</span></div>`).join('');
    box.hidden = false;
    $('fName').setAttribute('aria-expanded', 'true');
    if (suggIdx >= 0 && suggIdx < suggList.length) {
      const optId = 'sg' + suggIdx;
      $('fName').setAttribute('aria-activedescendant', optId);
      $(optId)?.scrollIntoView({ block: 'nearest' });
    } else {
      $('fName').removeAttribute('aria-activedescendant');
    }
  }

  function closeSugg() {
    $('sugg').hidden = true;
    suggIdx = -1;
    $('fName').setAttribute('aria-expanded', 'false');
    $('fName').removeAttribute('aria-activedescendant');
  }

  function resetForm() {
    ['fName', 'fP', 'fC', 'fF', 'fK', 'qK', 'qP', 'qC', 'qF', 'qN'].forEach((id) => { $(id).value = ''; });
    $('fServ').value = 1;
    kcalTouched = false;
    $('fK').placeholder = 'auto';
    updatePreview();
  }

  function setMode(m) {
    S.mode = m;
    $('modeFood').setAttribute('aria-pressed', m === 'food');
    $('modeQuick').setAttribute('aria-pressed', m === 'quick');
    $('foodFields').hidden = m !== 'food';
    $('quickFields').hidden = m !== 'quick';
    updatePreview();
    (m === 'food' ? $('fName') : $('qK')).focus();
  }

  // ---------- Clipboard & Toast ----------
  function setClip(entries, label, meal, whole) {
    S.clip = {
      entries: entries.map((e) => ({ meal: e.meal, name: e.name, servings: e.servings, per: { ...e.per }, quick: e.quick || undefined })),
      label,
      meal,
      whole: !!whole
    };
    lsSet(CLIP_KEY, S.clip);
    renderClip();
    toast(`Copied ${label}.`);
  }

  function paste() {
    const c = S.clip;
    if (!c || !c.entries?.length) return;
    const into = c.whole ? null : ($('pasteMeal') ? $('pasteMeal').value : S.meal);
    const cloned = cloneMealEntries(c.entries, into, uid);
    addEntries(S.date, cloned);
    cloned.filter((e) => !e.quick).forEach((e) => rememberFood(e.name, e.per, 1));
    toast(`Pasted ${cloned.length} item${cloned.length > 1 ? 's' : ''}.`);
    renderAll();
  }

  let toastTimer;
  function toast(msg, undoAction) {
    const el = $('toast');
    el.innerHTML = `<span>${esc(msg)}</span>${undoAction ? '<button type="button" id="toastUndo">Undo</button>' : ''}`;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; S.lastDeleted = null; }, undoAction ? 5000 : 3200);
    if (undoAction) {
      $('toastUndo').onclick = () => {
        clearTimeout(toastTimer);
        el.hidden = true;
        undoAction();
      };
    }
  }

  // ---------- Event Listeners ----------
  let lastToday = today();
  function checkDateRollover() {
    const nowDay = today();
    if (nowDay === lastToday) return;
    const prevToday = lastToday;
    lastToday = nowDay;
    if (S.date === prevToday) {
      S.date = nowDay;
      S.selected.clear();
      S.sim = { p: 0, c: 0, f: 0 };
    }
    if ($('wDate') && (!$('wDate').value || $('wDate').value === prevToday)) {
      $('wDate').value = nowDay;
    }
    renderAll();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkDateRollover();
  });
  window.addEventListener('focus', checkDateRollover);

  function go(d) {
    S.date = d;
    S.selected.clear();
    S.sim = { p: 0, c: 0, f: 0 };
    renderAll();
  }

  $('prevDay').onclick = () => go(addDays(S.date, -1));
  $('nextDay').onclick = () => go(addDays(S.date, 1));
  $('goToday').onclick = () => go(today());
  $('datePickBtn').onclick = () => {
    const dp = $('datePick');
    if (typeof dp.showPicker === 'function') {
      try { dp.showPicker(); return; } catch { /* fallback below */ }
    }
    dp.focus();
    dp.click();
  };
  $('datePick').onchange = (e) => { if (e.target.value) go(e.target.value); };

  function applyTheme(theme) {
    if (theme === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#09090b' : '#f3f4f6');
    lsSet(THEME_KEY, theme);
  }

  $('themeBtn').onclick = () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    applyTheme(isDark ? 'light' : 'dark');
  };

  function setTab(t) {
    S.tab = t;
    lsSet(TAB_KEY, t);
    document.querySelectorAll('.tab').forEach((b) => {
      const sel = b.dataset.tab === t;
      b.setAttribute('aria-selected', String(sel));
      b.setAttribute('tabindex', sel ? '0' : '-1');
    });
    ['today', 'progress', 'targets', 'foods'].forEach((p) => { $('panel-' + p).hidden = p !== t; });
    renderAll();
  }

  const tabButtons = [...document.querySelectorAll('.tab')];
  tabButtons.forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });
  document.querySelector('.tabs').addEventListener('keydown', (e) => {
    const idx = tabButtons.indexOf(e.target.closest('.tab'));
    if (idx < 0) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabButtons.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabButtons.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const btn = tabButtons[nextIdx];
      setTab(btn.dataset.tab);
      btn.focus();
    }
  });

  $('mealPick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-meal]');
    if (b) { S.meal = b.dataset.meal; renderMealPick(); renderPresets(); renderClip(); }
  });

  $('mealPick').addEventListener('keydown', (e) => {
    const b = e.target.closest('[data-meal]');
    if (!b) return;
    const idx = MEALS.findIndex((m) => m.id === b.dataset.meal);
    if (idx < 0) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % MEALS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + MEALS.length) % MEALS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = MEALS.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      S.meal = MEALS[nextIdx].id;
      renderMealPick();
      renderPresets();
      renderClip();
      $('mealPick').querySelector(`[data-meal="${cssEsc(S.meal)}"]`)?.focus();
    }
  });

  $('modeFood').onclick = () => setMode('food');
  $('modeQuick').onclick = () => setMode('quick');

  ['fServ', 'fP', 'fC', 'fF', 'qK', 'qP', 'qC', 'qF'].forEach((id) => $(id).addEventListener('input', updatePreview));
  $('fK').addEventListener('input', () => { kcalTouched = $('fK').value !== ''; updatePreview(); });

  $('fName').addEventListener('input', () => {
    suggIdx = -1;
    openSugg();
    const typed = $('fName').value;
    const exactId = slug(typed);
    const exact = allFoods().get(exactId);
    if (exact && exact.name.toLowerCase() === typed.trim().toLowerCase() && !$('fP').value && !$('fC').value && !$('fF').value) {
      const hasOtherMatches = suggList.some((item) => item.id !== exactId);
      fillFood(exact, hasOtherMatches);
      $('fName').value = typed;
    }
  });

  $('fName').addEventListener('focus', openSugg);
  $('fName').addEventListener('blur', () => setTimeout(closeSugg, 150));
  $('fName').addEventListener('keydown', (e) => {
    if ($('sugg').hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); suggIdx = Math.min(suggList.length - 1, suggIdx + 1); openSugg(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); suggIdx = Math.max(-1, suggIdx - 1); openSugg(); }
    else if (e.key === 'Enter' && suggIdx >= 0) { e.preventDefault(); fillFood(suggList[suggIdx]); $('fServ').focus(); }
    else if (e.key === 'Escape') closeSugg();
  });

  $('sugg').addEventListener('pointerdown', (e) => {
    const o = e.target.closest('[data-i]');
    if (o) { e.preventDefault(); fillFood(suggList[+o.dataset.i]); $('fServ').focus(); }
  });

  $('addForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (S.mode === 'quick') {
      const p = num($('qP').value);
      const c = num($('qC').value);
      const f = num($('qF').value);
      const k = $('qK').value !== '' ? num($('qK').value) : kcalOf(p, c, f);
      if (!k && !p && !c && !f) { toast('Enter calories or macros first.'); return; }
      addEntries(S.date, [{ id: uid(), meal: S.meal, name: $('qN').value.trim() || 'Quick add', servings: 1, per: { kcal: r0(k), p, c, f }, quick: true }]);
      toast(`Added ${fmt(k)} kcal to ${MEAL_LABEL[S.meal]}.`);
    } else {
      const name = $('fName').value.trim();
      const per = perFromForm();
      const s = num($('fServ').value);
      if (!name) { toast('Enter a food name.'); $('fName').focus(); return; }
      if (!per.kcal) { toast('Enter macros or calories.'); return; }
      if (s <= 0) { toast('Servings must be greater than 0.'); return; }
      addFoodEntry(S.meal, name, per, s);
      toast(`Added ${name} to ${MEAL_LABEL[S.meal]}.`);
    }
    resetForm();
    renderAll();
  });

  $('presetsList').addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-preset-del]');
    if (delBtn) {
      const id = delBtn.dataset.presetDel;
      const gone = S.presets.get(id);
      if (!gone) return;
      const snapshot = structuredClone(gone);
      Store.remove('presets', id);
      renderAll();
      toast(`Deleted preset "${snapshot.name}".`, () => {
        Store.put('presets', snapshot.id || id, snapshot);
        renderAll();
      });
      return;
    }
    const logBtn = e.target.closest('[data-preset-log]');
    if (!logBtn) return;
    const preset = S.presets.get(logBtn.dataset.presetLog);
    if (!preset || !Array.isArray(preset.items) || !preset.items.length) return;
    const targetDate = S.date;
    const targetMeal = S.meal || preset.meal || 'snacks';
    const cloned = cloneMealEntries(preset.items, targetMeal, uid);
    if (!cloned.length) return;
    const addedIds = new Set(cloned.map((x) => x.id));
    addEntries(targetDate, cloned);
    cloned.filter((x) => !x.quick).forEach((x) => rememberFood(x.name, x.per, 1));
    renderAll();
    toast(`Logged "${preset.name}" to ${MEAL_LABEL[targetMeal]}.`, () => removeAddedEntries(targetDate, addedIds));
  });

  $('frequent').addEventListener('click', (e) => {
    const b = e.target.closest('[data-food]');
    if (!b) return;
    const f = allFoods().get(b.dataset.food);
    if (!f) return;
    addFoodEntry(S.meal, f.name, f.per, 1);
    toast(`Added ${f.name} to ${MEAL_LABEL[S.meal]}.`);
    renderAll();
  });

  ['simP', 'simC', 'simF'].forEach((id) => {
    $(id).addEventListener('input', () => {
      S.sim.p = num($('simP').value);
      S.sim.c = num($('simC').value);
      S.sim.f = num($('simF').value);
      renderDash();
    });
  });

  $('simReset').onclick = () => {
    S.sim = { p: 0, c: 0, f: 0 };
    renderDash();
  };

  $('simLogBtn').onclick = () => {
    if (!canLogSimDelta(S.sim)) {
      toast('Set non-negative macro deltas above 0 kcal to log.');
      return;
    }
    const p = S.sim.p;
    const c = S.sim.c;
    const f = S.sim.f;
    const kcal = r0(kcalOf(p, c, f));
    addEntries(S.date, [{ id: uid(), meal: S.meal, name: 'Simulated add', servings: 1, per: { kcal, p, c, f }, quick: true }]);
    S.sim = { p: 0, c: 0, f: 0 };
    toast(`Logged ${fmt(kcal)} kcal to ${MEAL_LABEL[S.meal]}.`);
    renderAll();
  };

  $('donutSlot').addEventListener('click', (e) => {
    const sl = e.target.closest('[data-slice]');
    if (sl) $('donutInspect').textContent = sl.dataset.info;
  });

  $('donutSlot').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const sl = e.target.closest('[data-slice]');
    if (sl) {
      e.preventDefault();
      $('donutInspect').textContent = sl.dataset.info;
    }
  });

  $('mealLog').addEventListener('click', (e) => {
    const t = e.target.closest('button, input');
    if (!t) return;
    const d = day(S.date);
    const entries = (d.entries || []).slice();

    if (t.dataset.done) {
      const mealId = t.dataset.done;
      saveDay(S.date, { ...d, done: { ...(d.done || {}), [mealId]: !(d.done || {})[mealId] } });
      renderAll();
      $('mealLog').querySelector(`[data-done="${cssEsc(mealId)}"]`)?.focus();
    } else if (t.dataset.sel) {
      const selId = t.dataset.sel;
      S.selected.has(selId) ? S.selected.delete(selId) : S.selected.add(selId);
      renderLog();
      renderSelBar();
      $('mealLog').querySelector(`[data-sel="${cssEsc(selId)}"]`)?.focus();
    } else if (t.dataset.serv) {
      const servId = t.dataset.serv;
      const byVal = t.dataset.by;
      const idx = entries.findIndex((x) => x.id === servId);
      if (idx < 0) return;
      entries[idx] = { ...entries[idx], servings: Math.max(0.25, r2(entries[idx].servings + num(byVal))) };
      saveDay(S.date, { ...d, entries });
      renderAll();
      $('mealLog').querySelector(`[data-serv="${cssEsc(servId)}"][data-by="${cssEsc(byVal)}"]`)?.focus();
    } else if (t.dataset.del) {
      const targetDate = S.date;
      const gone = entries.find((x) => x.id === t.dataset.del);
      const nextEntries = entries.filter((x) => x.id !== t.dataset.del);
      saveDay(targetDate, { ...d, entries: nextEntries });
      S.selected.delete(t.dataset.del);
      renderAll();
      if (gone) {
        toast(`Removed ${gone.name}.`, () => {
          const curDay = day(targetDate);
          const restored = { ...gone, id: uid(), u: new Date().toISOString() };
          saveDay(targetDate, { ...curDay, entries: [...(curDay.entries || []), restored] });
          renderAll();
        });
      }
    } else if (t.dataset.savepreset) {
      const mealId = t.dataset.savepreset;
      const mealEntries = entries.filter((x) => x.meal === mealId);
      if (!mealEntries.length) return;
      const rawName = window.prompt('Save meal as preset:', `My ${MEAL_LABEL[mealId] || 'Meal'}`);
      if (rawName === null) return;
      const preset = buildPresetFromEntries(rawName, mealId, mealEntries, uid);
      if (!preset) {
        toast('Enter a preset name.');
        return;
      }
      Store.put('presets', preset.id, preset);
      renderAll();
      toast(`Saved preset "${preset.name}" (${preset.items.length} item${preset.items.length > 1 ? 's' : ''}).`);
    } else if (t.dataset.copyyday) {
      const slot = t.dataset.copyyday;
      const yEntries = day(shiftDay(S.date, -1)).entries || [];
      const src = slot === '*' ? yEntries : yEntries.filter((x) => x.meal === slot);
      if (!src.length) {
        toast('Nothing logged yesterday for that meal.');
        return;
      }
      const targetDate = S.date;
      const cloned = cloneMealEntries(src, slot === '*' ? null : slot, uid);
      const addedIds = new Set(cloned.map((x) => x.id));
      addEntries(targetDate, cloned);
      cloned.filter((x) => !x.quick).forEach((x) => rememberFood(x.name, x.per, 1));
      renderAll();
      const label = slot === '*' ? 'yesterday’s meals' : `yesterday’s ${MEAL_LABEL[slot]}`;
      toast(`Copied ${label} (${cloned.length} item${cloned.length > 1 ? 's' : ''}).`, () => removeAddedEntries(targetDate, addedIds));
    } else if (t.dataset.copymeal) {
      setClip(entries.filter((x) => x.meal === t.dataset.copymeal), `${MEAL_LABEL[t.dataset.copymeal]} (${fmtShort(S.date)})`, t.dataset.copymeal, false);
    } else if (t.dataset.addto) {
      S.meal = t.dataset.addto;
      renderMealPick();
      renderPresets();
      renderClip();
      $('addCard').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      setTimeout(() => (S.mode === 'food' ? $('fName') : $('qK')).focus(), 200);
    }
  });

  $('copyDay').onclick = () => {
    const es = day(S.date).entries || [];
    if (!es.length) { toast('Nothing logged on this day.'); return; }
    setClip(es, `all of ${fmtDay(S.date)}`, null, true);
  };

  $('toggleFrom').onclick = () => {
    const panel = $('fromPanel');
    panel.hidden = !panel.hidden;
    $('toggleFrom').setAttribute('aria-expanded', !panel.hidden);
    if (!panel.hidden && !$('fromDate').value) $('fromDate').value = addDays(S.date, -1);
    renderFrom();
  };

  $('fromDate').onchange = renderFrom;
  $('fromYesterday').onclick = () => { $('fromDate').value = addDays(S.date, -1); renderFrom(); };

  $('fromList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-frommeal]');
    if (!b) return;
    const src = day($('fromDate').value).entries || [];
    const m = b.dataset.frommeal;
    const list = m === '*' ? src : src.filter((x) => x.meal === m);
    const cloned = cloneMealEntries(list, null, uid);
    addEntries(S.date, cloned);
    cloned.filter((x) => !x.quick).forEach((x) => rememberFood(x.name, x.per, 1));
    toast(`Added ${cloned.length} item${cloned.length > 1 ? 's' : ''}.`);
    renderAll();
  });

  $('clipSlot').addEventListener('click', (e) => {
    if (e.target.id === 'pasteBtn') paste();
    if (e.target.id === 'clipClear') { S.clip = null; lsSet(CLIP_KEY, null); renderClip(); }
  });

  $('selBar').addEventListener('click', (e) => {
    const d = day(S.date);
    const entries = d.entries || [];
    if (e.target.id === 'selCopy') {
      setClip(entries.filter((x) => S.selected.has(x.id)), `${S.selected.size} selected items`, null, false);
      S.selected.clear();
      renderAll();
    } else if (e.target.id === 'selDel') {
      const targetDate = S.date;
      const removed = entries.filter((x) => S.selected.has(x.id));
      if (!removed.length) return;
      saveDay(targetDate, { ...d, entries: entries.filter((x) => !S.selected.has(x.id)) });
      S.selected.clear();
      renderAll();
      toast(`Deleted ${removed.length} item${removed.length > 1 ? 's' : ''}.`, () => {
        const curDay = day(targetDate);
        const restored = removed.map((item) => ({ ...item, id: uid(), u: new Date().toISOString() }));
        saveDay(targetDate, { ...curDay, entries: [...(curDay.entries || []), ...restored] });
        renderAll();
      });
    } else if (e.target.id === 'selClear') {
      S.selected.clear();
      renderAll();
    }
  });

  $('selBar').addEventListener('change', (e) => {
    if (e.target.id !== 'selMove' || !e.target.value) return;
    const d = day(S.date);
    const to = e.target.value;
    saveDay(S.date, { ...d, entries: (d.entries || []).map((x) => (S.selected.has(x.id) ? { ...x, meal: to } : x)) });
    toast(`Moved ${S.selected.size} item${S.selected.size > 1 ? 's' : ''} to ${MEAL_LABEL[to]}.`);
    S.selected.clear();
    renderAll();
  });

  $('checkinSlot').addEventListener('click', (e) => {
    const s = e.target.closest('[data-str]');
    if (s) { S.strength = s.dataset.str; renderCheckin(); return; }
    if (e.target.id === 'ciApply') recordCheckin(true);
    if (e.target.id === 'ciKeep') recordCheckin(false);
  });

  document.querySelectorAll('[data-wspan]').forEach((b) => {
    b.onclick = () => { S.wSpan = Number(b.dataset.wspan); renderWeightChart(); };
  });

  document.querySelectorAll('[data-kspan]').forEach((b) => {
    b.onclick = () => { S.kSpan = Number(b.dataset.kspan); renderKcalChart(); };
  });

  $('wForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const d = $('wDate').value;
    const lb = r1(num($('wLb').value));
    if (!d || lb < 50 || lb > 700) { toast('Enter a valid date and weight (50–700 lb).'); return; }
    Store.put('weights', d, { lb });
    $('wLb').value = '';
    toast(`Saved weigh-in: ${lb} lb on ${fmtShort(d)}.`);
    renderAll();
  });

  ['tK', 'tP', 'tF', 'tC'].forEach((id) => $(id).addEventListener('input', tCheck));

  $('tForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = { kcal: r0(num($('tK').value)), p: r0(num($('tP').value)), f: r0(num($('tF').value)), c: r0(num($('tC').value)) };
    if (t.kcal < 1000) { toast('Calorie target must be at least 1,000 kcal.'); return; }
    Store.put('meta', 'profile', { ...structuredClone(prof()), targets: t });
    toast('Targets saved.');
    renderAll();
  });

  $('tReset').onclick = () => {
    const nextTargets = { ...PLAN };
    Store.put('meta', 'profile', { ...structuredClone(prof()), targets: nextTargets });
    syncTargetInputs(nextTargets);
    toast('Reset targets to recomp baseline (2,600 kcal · 215P · 255C · 80F).');
    renderAll();
  };

  ['cSex', 'cAge', 'cFt', 'cIn', 'cW', 'cAct', 'cGoal', 'cPro', 'cFat'].forEach((id) => $(id).addEventListener('input', renderCalcOut));

  $('cForm').addEventListener('change', () => {
    const c = readCalc();
    Store.put('meta', 'profile', { ...structuredClone(prof()), calc: { sex: c.sex, age: c.age, ft: c.ft, inch: c.inch, weight: c.weight, act: c.act, goal: c.goal, pro: c.pro, fat: c.fat } });
  });

  $('applyCalc').onclick = () => {
    const r = calc(readCalc());
    if (!r) return;
    const nextTargets = { kcal: r.kcal, p: r.p, f: r.f, c: r.c };
    Store.put('meta', 'profile', { ...structuredClone(prof()), targets: nextTargets });
    syncTargetInputs(nextTargets);
    toast(`Applied targets: ${fmt(r.kcal)} kcal · ${r.p}P · ${r.c}C · ${r.f}F.`);
    renderAll();
  };

  $('exportJson').onclick = () => {
    const blob = new Blob([JSON.stringify(Store.data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `recomp-log-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Exported JSON backup.');
  };

  $('importJsonBtn').onclick = () => $('importJsonInput').click();

  $('importJsonInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        validateBackup(parsed);
        Store.replaceAll(parsed);
        if (window.MacroSync) MacroSync.changed();
        toast('Imported JSON backup.');
        renderAll();
      } catch (err) {
        showError('Could not import JSON: ' + (err.message || 'invalid file'));
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  $('newFoodForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('nfName').value.trim();
    const p = num($('nfP').value);
    const c = num($('nfC').value);
    const f = num($('nfF').value);
    const kcal = kcalOf(p, c, f);
    if (!name) { toast('Enter a food name.'); $('nfName').focus(); return; }
    if (!kcal && !p && !c && !f) { toast('Enter protein, carbs, or fat.'); return; }
    rememberFood(name, { kcal: r0(kcal), p, c, f }, 0, true);
    ['nfName', 'nfP', 'nfC', 'nfF'].forEach((id) => { $(id).value = ''; });
    toast(`Saved ${name} to food library.`);
    renderAll();
  });

  $('libQ').addEventListener('input', renderFoods);

  $('libTable').addEventListener('change', (e) => {
    const inp = e.target.closest('[data-edit]');
    if (!inp) return;
    const f = allFoods().get(inp.dataset.edit);
    if (!f) return;
    const per = { ...f.per, [inp.dataset.k]: Math.max(0, num(inp.value)) };
    per.kcal = r0(kcalOf(per.p, per.c, per.f));
    Store.put('foods', inp.dataset.edit, { ...f, per });
    renderFoods();
    toast(`Updated ${f.name}.`);
  });

  $('libTable').addEventListener('click', (e) => {
    const b = e.target.closest('[data-forget]');
    if (!b) return;
    const f = S.foods.get(b.dataset.forget);
    Store.remove('foods', b.dataset.forget);
    renderAll();
    if (f) toast(`Removed ${f.name} from library.`);
  });

  if (typeof ResizeObserver !== 'undefined') {
    let lastWWidth = 0;
    let lastKWidth = 0;
    const ro = new ResizeObserver((entries) => {
      if (S.tab !== 'progress') return;
      for (const entry of entries) {
        const w = Math.round(entry.target.clientWidth);
        if (!w) continue;
        if (entry.target === $('wChart') && w !== lastWWidth) {
          lastWWidth = w;
          renderWeightChart();
        } else if (entry.target === $('kChart') && w !== lastKWidth) {
          lastKWidth = w;
          renderKcalChart();
        }
      }
    });
    ro.observe($('wChart'));
    ro.observe($('kChart'));
  }

  // ---------- Boot ----------
  applyTheme(lsGet(THEME_KEY, 'light'));
  Store.init();
  const hashTab = (location.hash || '').slice(1);
  const startTab = ['today', 'progress', 'targets', 'foods'].includes(hashTab) ? hashTab : lsGet(TAB_KEY, 'today');
  setTab(startTab);
  updatePreview();
  if (window.MacroSync) {
    MacroSync.ensure(Store.data);
    MacroSync.start({
      data: () => Store.data,
      apply: (merged) => { Store.replaceAll(merged); renderAll(); },
      toast,
    });
  }
})();
