// Pure domain, calculation, validation, preset, and meal-cloning helpers for Macro Log.
// Zero DOM/window dependency: runs cleanly in browsers (<script src="./domain.js" defer>)
// and in Node tests (vm.runInThisContext / CommonJS).
(function () {
  'use strict';

  const PLAN = { kcal: 2600, p: 215, f: 80, c: 255 };
  const GOALS = {
    recomp: { offset: -250, band: [-0.5, 0.15], label: 'Recomp' },
    cut: { offset: -500, band: [-1.0, -0.5], label: 'Fat loss' },
    maintain: { offset: 0, band: [-0.2, 0.2], label: 'Maintain' },
    bulk: { offset: 250, band: [0.1, 0.3], label: 'Lean gain' }
  };
  const STEP_KCAL = 125;

  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));

  const pad = (n) => String(n).padStart(2, '0');
  const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (k) => {
    const [y, m, d] = String(k).split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  };
  const shiftDay = (k, n) => {
    const d = parse(k);
    d.setDate(d.getDate() + n);
    return key(d);
  };
  const addDays = shiftDay;
  const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
  const today = () => key(new Date());
  const fmtDay = (k) => parse(k).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const fmtShort = (k) => parse(k).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

  const num = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  };
  const r0 = (n) => Math.round(n);
  const r1 = (n) => Math.round(n * 10) / 10;
  const r2 = (n) => Math.round(n * 100) / 100;
  const isPlainObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const fmt = (n) => r0(n).toLocaleString('en-US');
  const kcalOf = (p, c, f) => p * 4 + c * 4 + f * 9;
  const slug = (s) =>
    String(s)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'food';
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function totals(e) {
    const sv = num(e?.servings);
    const per = e?.per || {};
    return {
      kcal: num(per.kcal) * sv,
      p: num(per.p) * sv,
      c: num(per.c) * sv,
      f: num(per.f) * sv
    };
  }

  function sum(list) {
    return (list || []).reduce(
      (a, e) => {
        const t = totals(e);
        a.kcal += t.kcal;
        a.p += t.p;
        a.c += t.c;
        a.f += t.f;
        return a;
      },
      { kcal: 0, p: 0, c: 0, f: 0 }
    );
  }

  function normalizeWeights(weights) {
    let entries;
    if (Array.isArray(weights)) {
      entries = weights;
    } else if (weights && typeof weights.entries === 'function') {
      entries = [...weights.entries()];
    } else if (isPlainObj(weights)) {
      entries = Object.entries(weights);
    } else {
      return [];
    }
    return entries
      .map(([d, v]) => [d, typeof v === 'number' ? v : num(v?.lb)])
      .filter(([, lb]) => typeof lb === 'number' && lb > 0)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }

  function trendSeries(weights) {
    const w = normalizeWeights(weights);
    let t = null;
    return w.map(([d, lb]) => {
      t = t == null ? lb : t + 0.25 * (lb - t);
      return { d, lb, t };
    });
  }

  function weightRate(weights, end, span) {
    const start = shiftDay(end, -span);
    const pts = normalizeWeights(weights).filter(([d]) => d > start && d <= end);
    if (pts.length < 3) return null;
    const xs = pts.map(([d]) => diffDays(start, d));
    const ys = pts.map((p) => p[1]);
    if (Math.max(...xs) - Math.min(...xs) < 7) return null;
    const mx = xs.reduce((a, b) => a + b) / xs.length;
    const my = ys.reduce((a, b) => a + b) / ys.length;
    let sxy = 0;
    let sxx = 0;
    xs.forEach((x, i) => {
      sxy += (x - mx) * (ys[i] - my);
      sxx += (x - mx) ** 2;
    });
    const slope = sxx ? sxy / sxx : 0;
    return { slope, avg: my, n: pts.length, pctWeek: ((slope * 7) / my) * 100 };
  }

  function getDayEntries(days, d) {
    if (!days) return [];
    const rec = typeof days.get === 'function' ? days.get(d) : days[d];
    return rec && Array.isArray(rec.entries) ? rec.entries : [];
  }

  function intake(days, end, span) {
    const ds = [];
    for (let i = 0; i < span; i++) {
      const d = shiftDay(end, -i);
      const t = sum(getDayEntries(days, d));
      if (t.kcal >= 800) ds.push(t);
    }
    const tot = ds.reduce(
      (a, t) => {
        a.kcal += t.kcal;
        a.p += t.p;
        a.c += t.c;
        a.f += t.f;
        return a;
      },
      { kcal: 0, p: 0, c: 0, f: 0 }
    );
    const n = ds.length || 1;
    return { days: ds.length, kcal: tot.kcal / n, p: tot.p / n, c: tot.c / n, f: tot.f / n };
  }

  function adaptiveTdee(weights, days, end) {
    const w = weightRate(weights, end, 21);
    const i = intake(days, end, 21);
    if (!w || i.days < 10) return null;
    return { tdee: i.kcal - w.slope * 3500, days: i.days };
  }

  function calc(c) {
    if (!c) return null;
    const weight = num(c.weight);
    const wKg = weight * 0.453592;
    const cm = (num(c.ft) * 12 + num(c.inch)) * 2.54;
    if (!c.sex || !num(c.age) || !cm || !weight) return null;
    const bmr = 10 * wKg + 6.25 * cm - 5 * num(c.age) + (c.sex === 'm' ? 5 : -161);
    const tdee = bmr * num(c.act);
    const goal = GOALS[c.goal] || GOALS.recomp;
    const kcal = Math.round((tdee + goal.offset) / 10) * 10;
    const p = Math.round((weight * (num(c.pro) || 1)) / 5) * 5;
    const f = Math.round((kcal * ((num(c.fat) || 27) / 100)) / 9);
    const cg = Math.max(0, Math.round((kcal - p * 4 - f * 9) / 4));
    return { bmr, tdee, kcal, p, f, c: cg };
  }

  function isCheckinDue(checkins, todayKey, hasWeightRate, loggedDays7) {
    const last = checkins && checkins.length ? checkins[checkins.length - 1].date : null;
    if (last && diffDays(last, todayKey) < 7) return false;
    return !!hasWeightRate && loggedDays7 >= 5;
  }

  function checkinAdjustment(t, delta) {
    if (!delta) return { kcal: t.kcal, c: t.c, delta: 0 };
    let nextKcal = Math.max(1500, t.kcal + delta);
    let effDelta = nextKcal - t.kcal;
    let nextC = r0(t.c + effDelta / 4);
    if (nextC < 50) {
      nextC = 50;
      effDelta = (nextC - t.c) * 4;
      nextKcal = Math.max(1500, t.kcal + effDelta);
      effDelta = nextKcal - t.kcal;
    }
    return { kcal: nextKcal, c: nextC, delta: effDelta };
  }

  function coachLine(tot, t) {
    if (!tot.kcal) return `Anchor your day with ${fmt(t.p)} g protein (~1 g/lb) to build muscle while keeping calories controlled.`;
    const pl = t.p - tot.p;
    const kl = t.kcal - tot.kcal;
    if (kl < -150) return 'Above daily kcal target. Stay consistent across the week—trends matter more than one day.';
    if (kl < 0) {
      return pl <= 0
        ? `Protein target met and ${fmt(-kl)} kcal over daily target—well within normal daily variance.`
        : `${fmt(-kl)} kcal over target with ${fmt(pl)} g protein still needed. Prioritize lean protein next time.`;
    }
    if (pl > 40 && kl < pl * 4 + 200) return `${fmt(kl)} kcal left with ${fmt(pl)} g protein still needed. Prioritize lean protein sources.`;
    if (pl <= 0) return 'Protein target met for the day. Balance remaining calories with carbs and fat.';
    return `${fmt(pl)} g protein and ${fmt(kl)} kcal remaining.`;
  }

  function validateBackup(parsed) {
    if (!isPlainObj(parsed)) throw new Error('Backup must be a JSON object.');
    const hasExpected = ['days', 'foods', 'weights', 'profile', 'presets'].some((k) => k in parsed);
    if (!hasExpected) throw new Error('Backup is missing expected Macro Log fields (days, foods, weights, or profile).');
    for (const k of ['days', 'foods', 'weights', 'presets', 'profile', 'meta']) {
      if (k in parsed && parsed[k] !== undefined && !isPlainObj(parsed[k])) {
        throw new Error(`Invalid "${k}" section in backup.`);
      }
    }
    if (parsed.days) {
      for (const [d, v] of Object.entries(parsed.days)) {
        if (!isPlainObj(v) || ('entries' in v && !Array.isArray(v.entries))) {
          throw new Error(`Invalid day record "${d}" in backup.`);
        }
      }
    }
    if (parsed.presets) {
      for (const [id, v] of Object.entries(parsed.presets)) {
        if (!isPlainObj(v) || ('items' in v && !Array.isArray(v.items))) {
          throw new Error(`Invalid preset record "${id}" in backup.`);
        }
      }
    }
    if (parsed.profile) {
      if ('targets' in parsed.profile && !isPlainObj(parsed.profile.targets)) throw new Error('Invalid profile.targets in backup.');
      if ('checkins' in parsed.profile && !Array.isArray(parsed.profile.checkins)) throw new Error('Invalid profile.checkins in backup.');
    }
  }

  function mergeFoodRecord(prev, name, per, bump = 0, dateKey = today(), overwrite = false) {
    if (prev && !overwrite) {
      return {
        ...prev,
        uses: (prev.uses || 0) + bump,
        lastUsed: dateKey
      };
    }
    return {
      name,
      per: { kcal: r1(per.kcal), p: r1(per.p), c: r1(per.c), f: r1(per.f) },
      uses: ((prev && prev.uses) || 0) + bump,
      lastUsed: dateKey,
      ...(prev && prev.notion ? { notion: prev.notion } : {})
    };
  }

  function canLogSimDelta(sim) {
    if (!sim) return false;
    const p = num(sim.p);
    const c = num(sim.c);
    const f = num(sim.f);
    return p >= 0 && c >= 0 && f >= 0 && kcalOf(p, c, f) > 0;
  }

  function buildPresetFromEntries(name, meal, entries, idFn = uid) {
    const cleanName = String(name || '').trim();
    if (!cleanName || !Array.isArray(entries) || !entries.length) return null;
    const items = entries
      .filter((e) => e && isPlainObj(e))
      .map((e) => {
        const p = r1(Math.max(0, num(e.per?.p)));
        const c = r1(Math.max(0, num(e.per?.c)));
        const f = r1(Math.max(0, num(e.per?.f)));
        const kcal = r1(Math.max(0, e.per?.kcal != null ? num(e.per.kcal) : kcalOf(p, c, f)));
        const servings = Math.max(0.01, r2(num(e.servings) || 1));
        const item = {
          name: String(e.name || 'Food').trim() || 'Food',
          servings,
          per: { p, c, f, kcal }
        };
        if (e.quick) item.quick = true;
        return item;
      });
    if (!items.length) return null;
    return {
      id: idFn(),
      name: cleanName,
      meal: meal || 'breakfast',
      items
    };
  }

  function presetTotals(preset) {
    return sum(preset?.items || []);
  }

  function cloneMealEntries(entries, targetMeal = null, idFn = uid) {
    if (!Array.isArray(entries) || !entries.length) return [];
    return entries
      .filter((e) => e && isPlainObj(e))
      .map((e) => {
        const p = num(e.per?.p);
        const c = num(e.per?.c);
        const f = num(e.per?.f);
        const kcal = e.per?.kcal != null ? num(e.per.kcal) : kcalOf(p, c, f);
        const cloned = {
          id: idFn(),
          meal: targetMeal || e.meal || 'snacks',
          name: String(e.name || 'Food'),
          servings: Math.max(0.01, r2(num(e.servings) || 1)),
          per: { p, c, f, kcal }
        };
        if (e.quick) cloned.quick = true;
        return cloned;
      });
  }

  const MacroDomain = {
    PLAN,
    GOALS,
    STEP_KCAL,
    r0,
    r1,
    r2,
    num,
    fmt,
    esc,
    slug,
    isPlainObj,
    kcalOf,
    uid,
    pad,
    key,
    parse,
    today,
    shiftDay,
    addDays,
    diffDays,
    fmtDay,
    fmtShort,
    totals,
    sum,
    normalizeWeights,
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
  };

  globalThis.MacroDomain = MacroDomain;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MacroDomain;
  }
})();
