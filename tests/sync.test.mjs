import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

globalThis.window = globalThis;
globalThis.document = { addEventListener() {}, getElementById() { return null; } };
vm.runInThisContext(readFileSync(new URL('../public/sync.js', import.meta.url), 'utf8'));
const {
  SyncError, ensure, merge, dayChanged, tomb, touch, canonical, sameData, gh, readGist,
  readActionsToken, saveActionsToken, runNotionSync, syncWithNotion,
  syncNow, changed, start,
} = globalThis.MacroSync;

const {
  collectLiveEntries,
  shouldTrashEntry,
  reconcileStaleLinks,
  reconcileNotionDeletedEntries,
  reconcileNotionDeletedKeyed,
  resolveFoodSpec,
  diffFoodEdit,
  diffEntryEdit,
  diffWeightEdit,
  detectTitleProp,
} = await import('../scripts/notion-sync.mjs');

// Load pure domain helpers directly from public/domain.js (no DOM/window required)
const domainSrc = readFileSync(new URL('../public/domain.js', import.meta.url), 'utf8');
const origWin = globalThis.window;
const origDoc = globalThis.document;
delete globalThis.window;
delete globalThis.document;
try {
  vm.runInThisContext(domainSrc, { filename: 'public/domain.js' });
} finally {
  globalThis.window = origWin;
  globalThis.document = origDoc;
}
const {
  r2,
  shiftDay,
  calc,
  weightRate,
  trendSeries,
  adaptiveTdee,
  isCheckinDue,
  checkinAdjustment,
  coachLine,
  validateBackup,
  mergeFoodRecord,
  canLogSimDelta,
  buildPresetFromEntries,
  presetTotals,
  cloneMealEntries,
} = globalThis.MacroDomain;

const base = () => ensure({ days: {}, foods: {}, weights: {}, profile: { targets: {} } });
const entry = (id, u, servings = 1) => ({ id, meal: 'lunch', name: 'Eggs', servings, per: { p: 12, c: 1, f: 10, kcal: 142 }, u });

test('meals logged on two devices the same day both survive', () => {
  const a = base(); a.days['2026-12-09'] = { date: '2026-12-09', entries: [entry('x', '2026-12-09T12:00:00Z')], done: {} };
  const b = base(); b.days['2026-12-09'] = { date: '2026-12-09', entries: [entry('y', '2026-12-09T18:00:00Z')], done: {} };
  assert.deepEqual(merge(a, b).days['2026-12-09'].entries.map((e) => e.id).sort(), ['x', 'y']);
});

test('the newest edit of an entry wins', () => {
  const a = base(); a.days.d = { date: 'd', entries: [entry('x', '2026-12-09T12:00:00Z', 1)], done: {} };
  const b = base(); b.days.d = { date: 'd', entries: [entry('x', '2026-12-09T13:00:00Z', 2)], done: {} };
  assert.equal(merge(a, b).days.d.entries[0].servings, 2);
  assert.equal(merge(b, a).days.d.entries[0].servings, 2);
});

test('a deleted entry stays deleted', () => {
  const a = base(); const before = { date: 'd', entries: [entry('x', '2026-12-09T12:00:00Z')], done: {} };
  a.days.d = before;
  const b = JSON.parse(JSON.stringify(a));
  dayChanged(b, 'd', before, { date: 'd', entries: [], done: {} });
  b.days.d = { date: 'd', entries: [], done: {} };
  assert.equal(merge(a, b).days.d.entries.length, 0);
  assert.equal(merge(b, a).days.d.entries.length, 0);
});

test('foods and weigh-ins: newest wins, deletions stick', () => {
  const a = base(); a.foods.oats = { name: 'Oats', per: { p: 10 } }; touch(a, 'foods', 'oats');
  const b = JSON.parse(JSON.stringify(a)); delete b.foods.oats; tomb(b, 'foods', 'oats');
  assert.equal(merge(a, b).foods.oats, undefined);
  const c = base(); c.weights['2026-12-09'] = { lb: 225 }; touch(c, 'weights', '2026-12-09');
  assert.equal(merge(c, base()).weights['2026-12-09'].lb, 225);
});

test('Notion links from either copy are kept', () => {
  const a = base(); a.meta.notion.entries.x = 'p1';
  const b = base(); b.meta.notion.foods.eggs = 'p2';
  const m = merge(a, b);
  assert.equal(m.meta.notion.entries.x, 'p1');
  assert.equal(m.meta.notion.foods.eggs, 'p2');
});

test('readGist throws SyncError on corrupt JSON or failed truncated raw_url fetch (no remote wipe)', async () => {
  const origFetch = globalThis.fetch;
  try {
    // 1. Corrupt JSON in gist file
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ files: { 'macros.json': { truncated: false, content: '{not-valid-json' } } }),
    });
    await assert.rejects(() => readGist('tok', 'gid1'), (err) => err instanceof SyncError);

    // 2. Non-object JSON in gist file
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ files: { 'macros.json': { truncated: false, content: '[]' } } }),
    });
    await assert.rejects(() => readGist('tok', 'gid1'), (err) => err instanceof SyncError);

    // 3. Truncated gist file whose raw_url returns HTTP 500
    globalThis.fetch = async (url) => {
      if (String(url).includes('/gists/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ files: { 'macros.json': { truncated: true, raw_url: 'https://gist.githubusercontent.com/raw/macros.json' } } }),
        };
      }
      return { ok: false, status: 500, text: async () => 'Server Error' };
    };
    await assert.rejects(() => readGist('tok', 'gid1'), (err) => err instanceof SyncError && err.status === 500);

    // 4. Truncated gist file whose raw_url succeeds
    globalThis.fetch = async (url) => {
      if (String(url).includes('/gists/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ files: { 'macros.json': { truncated: true, raw_url: 'https://gist.githubusercontent.com/raw/macros.json' } } }),
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ days: {}, foods: {}, weights: {} }) };
    };
    const okData = await readGist('tok', 'gid1');
    assert.deepEqual(okData, { days: {}, foods: {}, weights: {} });

    // 5. 404 on GET returns null, but 404 on PATCH throws SyncError
    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    assert.equal(await readGist('tok', 'missing'), null);
    await assert.rejects(() => gh('tok', '/gists/missing', { method: 'PATCH', body: '{}' }), (err) => err instanceof SyncError && err.status === 404);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('undo after delete with fresh uid survives merge cleanly across devices', () => {
  const a = base();
  const orig = entry('e1', '2026-12-09T12:00:00.000Z');
  const before = { date: '2026-12-09', entries: [orig], done: {} };
  a.days['2026-12-09'] = JSON.parse(JSON.stringify(before));

  // Device B deletes e1
  const b = JSON.parse(JSON.stringify(a));
  const afterDel = { date: '2026-12-09', entries: [], done: {} };
  dayChanged(b, '2026-12-09', before, afterDel);
  b.days['2026-12-09'] = afterDel;

  // Device B clicks Undo -> restored with fresh id e2
  const restored = { ...orig, id: 'e2', u: '2026-12-09T12:05:00.000Z' };
  const afterUndo = { date: '2026-12-09', entries: [restored], done: {} };
  dayChanged(b, '2026-12-09', afterDel, afterUndo);
  b.days['2026-12-09'] = afterUndo;

  // Merging A (still had e1) and B (deleted e1, added e2) keeps only e2
  const ab = merge(a, b);
  const ba = merge(b, a);
  assert.deepEqual(ab.days['2026-12-09'].entries.map((e) => e.id), ['e2']);
  assert.deepEqual(ba.days['2026-12-09'].entries.map((e) => e.id), ['e2']);
  assert.ok(ab.meta.deleted.entries.e1);
  assert.equal(ab.meta.deleted.entries.e2, undefined);
});

test('re-added entry with strictly newer timestamp than tombstone survives merge', () => {
  const a = base();
  a.meta.deleted.entries.e1 = '2026-12-09T12:00:00.000Z';
  const b = base();
  b.days['2026-12-09'] = { date: '2026-12-09', entries: [entry('e1', '2026-12-09T12:01:00.000Z')], done: {} };
  assert.deepEqual(merge(a, b).days['2026-12-09'].entries.map((e) => e.id), ['e1']);
  assert.deepEqual(merge(b, a).days['2026-12-09'].entries.map((e) => e.id), ['e1']);
});

test('merge prefers meta.notion from the side with newer notionSyncedAt while keeping non-conflicting links', () => {
  const a = base();
  a.meta.notionSyncedAt = '2026-12-09T10:00:00.000Z';
  a.meta.notion.entries.x = 'old-page';
  a.meta.notion.entrySv.x = 1;
  a.meta.notion.foods.oats = 'food-a';

  const b = base();
  b.meta.notionSyncedAt = '2026-12-09T12:00:00.000Z';
  b.meta.notion.entries.x = 'new-page';
  b.meta.notion.entrySv.x = 2;
  b.meta.notion.weights['2026-12-09'] = 'weight-b';

  const ab = merge(a, b);
  const ba = merge(b, a);
  for (const m of [ab, ba]) {
    assert.equal(m.meta.notionSyncedAt, '2026-12-09T12:00:00.000Z');
    assert.equal(m.meta.notion.entries.x, 'new-page');
    assert.equal(m.meta.notion.entrySv.x, 2);
    assert.equal(m.meta.notion.foods.oats, 'food-a');
    assert.equal(m.meta.notion.weights['2026-12-09'], 'weight-b');
  }
});

test('merge preserves independent per-meal done flags and respects newer uncheck', () => {
  const d = '2026-12-09';
  const a = base();
  a.days[d] = { date: d, entries: [], done: { breakfast: true } };
  a.meta.stamp.done[`${d}:breakfast`] = '2026-12-09T08:00:00.000Z';
  a.meta.stamp.days[d] = '2026-12-09T08:00:00.000Z';

  const b = base();
  b.days[d] = { date: d, entries: [], done: { dinner: true } };
  b.meta.stamp.done[`${d}:dinner`] = '2026-12-09T19:00:00.000Z';
  b.meta.stamp.days[d] = '2026-12-09T19:00:00.000Z';

  const ab = merge(a, b);
  assert.deepEqual(ab.days[d].done, { breakfast: true, dinner: true });

  // Now device B unchecks breakfast later
  const bUncheck = JSON.parse(JSON.stringify(ab));
  bUncheck.days[d].done.breakfast = false;
  bUncheck.meta.stamp.done[`${d}:breakfast`] = '2026-12-09T20:00:00.000Z';
  const finalM = merge(a, bUncheck);
  assert.deepEqual(finalM.days[d].done, { dinner: true });
});

test('notion-sync trash safety: live entries newer than tombstone are never trashed, deleted entries are trashed', () => {
  const days = {
    '2026-12-09': {
      date: '2026-12-09',
      entries: [
        entry('live-newer', '2026-12-09T13:00:00.000Z'),
        entry('stale-live', '2026-12-09T11:00:00.000Z'),
        entry('restored-new-id', '2026-12-09T13:05:00.000Z'),
      ],
      done: {},
    },
  };
  const deleted = {
    'live-newer': '2026-12-09T12:00:00.000Z',
    'stale-live': '2026-12-09T12:00:00.000Z',
    'gone-id': '2026-12-09T12:00:00.000Z',
  };
  const live = collectLiveEntries(days);

  assert.equal(shouldTrashEntry('live-newer', live, deleted), false);
  assert.equal(shouldTrashEntry('restored-new-id', live, deleted), false);
  assert.equal(shouldTrashEntry('gone-id', live, deleted), true);
  assert.equal(shouldTrashEntry('stale-live', live, deleted), true);
});

test('notion-sync reconcileStaleLinks prunes manually trashed Notion page IDs', () => {
  const entries = { e1: 'aaa111', e2: 'bbb-222', e3: 'ccc333' };
  const entrySv = { e1: 1, e2: 2, e3: 1.5 };
  const active = new Set(['aaa111', 'bbb222']);
  const pruned = reconcileStaleLinks(entries, active, entrySv);
  assert.equal(pruned, 1);
  assert.deepEqual(entries, { e1: 'aaa111', e2: 'bbb-222' });
  assert.deepEqual(entrySv, { e1: 1, e2: 2 });
});

test('notion-sync resolveFoodSpec disambiguates differing Quick Add / Simulated Add macros', () => {
  const known = new Map([['quick-add', { p: 30, c: 20, f: 5 }]]);

  // Normal food keeps its normal slug
  assert.deepEqual(resolveFoodSpec('Chicken breast', { p: 52, c: 0, f: 6 }, false, known), {
    id: 'chicken-breast',
    name: 'Chicken breast',
  });

  // Matching Quick Add reuses existing slug
  assert.deepEqual(resolveFoodSpec('Quick add', { p: 30, c: 20, f: 5 }, true, known), {
    id: 'quick-add',
    name: 'Quick add',
  });

  // Differing Quick Add gets macro-qualified slug & name
  const diffQuick = resolveFoodSpec('Quick add', { p: 0, c: 50, f: 10 }, true, known);
  assert.equal(diffQuick.id, 'quick-add-0p-50c-10f');
  assert.equal(diffQuick.name, 'Quick add (0P/50C/10F)');

  // Differing Simulated Adds never collide
  const sim1 = resolveFoodSpec('Simulated add', { p: 25, c: 0, f: 0 }, true, known);
  const sim2 = resolveFoodSpec('Simulated add', { p: 0, c: 40, f: 5 }, true, known);
  assert.notEqual(sim1.id, sim2.id);
});

test('canonical equality ignores object key ordering and prevents redundant Gist PATCH writes', async () => {
  const a = ensure({
    profile: { targets: { kcal: 2600, p: 215, f: 80, c: 255 } },
    weights: { '2026-12-09': { lb: 218.5 } },
    foods: { oats: { name: 'Oats', per: { p: 10, c: 54, f: 6, kcal: 310 } } },
    days: { '2026-12-09': { date: '2026-12-09', entries: [entry('e1', '2026-12-09T12:00:00Z')], done: { lunch: true } } },
  });
  const b = {
    meta: {
      notionSyncedAt: undefined,
      notion: { entrySv: {}, entries: {}, weights: {}, foods: {} },
      deleted: { presets: {}, weights: {}, foods: {}, entries: {} },
      stamp: { done: {}, presets: {}, weights: {}, foods: {}, days: {} },
    },
    presets: {},
    days: { '2026-12-09': { done: { lunch: true }, entries: [{ u: '2026-12-09T12:00:00Z', per: { kcal: 142, f: 10, c: 1, p: 12 }, servings: 1, name: 'Eggs', meal: 'lunch', id: 'e1' }], date: '2026-12-09' } },
    foods: { oats: { per: { kcal: 310, f: 6, c: 54, p: 10 }, name: 'Oats' } },
    weights: { '2026-12-09': { lb: 218.5 } },
    profile: { targets: { c: 255, f: 80, p: 215, kcal: 2600 } },
  };
  assert.notEqual(JSON.stringify(a), JSON.stringify(b));
  assert.equal(canonical(a), canonical(b));
  assert.equal(sameData(a, b), true);

  const origFetch = globalThis.fetch;
  const origLS = globalThis.localStorage;
  const store = new Map([['macros.sync.v1', JSON.stringify({ token: 'tok', gistId: 'gid1' })]]);
  const calls = [];
  let applied = false;
  try {
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    };
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET' });
      if ((init.method || 'GET') === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'gid1', files: { 'macros.json': { truncated: false, content: JSON.stringify(b) } } }),
        };
      }
      throw new Error('Unexpected write method: ' + init.method);
    };
    start({ data: () => a, apply: () => { applied = true; } }, { immediate: false });
    await syncNow();
    assert.deepEqual(calls.map((c) => c.method), ['GET']);
    assert.equal(applied, false);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.localStorage = origLS;
  }
});

test('syncNow preserves local edits made while writeGist PATCH is in flight', async () => {
  const origFetch = globalThis.fetch;
  const origLS = globalThis.localStorage;
  const lsMap = new Map([['macros.sync.v1', JSON.stringify({ token: 'tok', gistId: 'gid2' })]]);

  let localData = base();
  localData.days['2026-12-09'] = {
    date: '2026-12-09',
    entries: [entry('local-1', '2026-12-09T10:00:00.000Z')],
    done: {},
  };
  const remoteData = base();
  remoteData.days['2026-12-09'] = {
    date: '2026-12-09',
    entries: [entry('remote-1', '2026-12-09T11:00:00.000Z')],
    done: {},
  };

  let releasePatch;
  let patchStarted;
  const patchStartedPromise = new Promise((r) => { patchStarted = r; });

  try {
    globalThis.localStorage = {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => { lsMap.set(k, String(v)); },
    };
    globalThis.fetch = async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      if (method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'gid2', files: { 'macros.json': { truncated: false, content: JSON.stringify(remoteData) } } }),
        };
      }
      if (method === 'PATCH') {
        patchStarted();
        await new Promise((r) => { releasePatch = r; });
        return { ok: true, status: 200, json: async () => ({ id: 'gid2' }) };
      }
      throw new Error('Unexpected method ' + method);
    };

    start({
      data: () => localData,
      apply: (next) => { localData = next; },
    }, { immediate: false });

    const syncPromise = syncNow();
    await patchStartedPromise;

    // Simulate a user logging another entry while writeGist PATCH is still awaiting!
    const before = JSON.parse(JSON.stringify(localData.days['2026-12-09']));
    const after = {
      ...before,
      entries: [...before.entries, entry('inflight-2', '2026-12-09T12:00:00.000Z')],
    };
    dayChanged(localData, '2026-12-09', before, after);
    localData.days['2026-12-09'] = after;
    changed();

    releasePatch();
    await syncPromise;

    const finalIds = localData.days['2026-12-09'].entries.map((e) => e.id).sort();
    assert.deepEqual(finalIds, ['inflight-2', 'local-1', 'remote-1']);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.localStorage = origLS;
  }
});

test('domain helpers: isCheckinDue requires both weight trend AND >=5 logged days plus 7-day spacing', () => {
  assert.equal(isCheckinDue([], '2026-12-10', true, 5), true);
  assert.equal(isCheckinDue([], '2026-12-10', false, 6), false);
  assert.equal(isCheckinDue([], '2026-12-10', true, 4), false);
  assert.equal(isCheckinDue([{ date: '2026-12-05' }], '2026-12-10', true, 7), false);
  assert.equal(isCheckinDue([{ date: '2026-12-03' }], '2026-12-10', true, 5), true);
});

test('domain helpers: checkinAdjustment enforces 1500 kcal and 50 g carb floors', () => {
  assert.deepEqual(checkinAdjustment({ kcal: 2600, c: 255 }, -125), { kcal: 2475, c: 224, delta: -125 });
  assert.deepEqual(checkinAdjustment({ kcal: 2600, c: 255 }, 0), { kcal: 2600, c: 255, delta: 0 });
  // Calorie floor at 1500
  assert.deepEqual(checkinAdjustment({ kcal: 1550, c: 120 }, -125), { kcal: 1500, c: 108, delta: -50 });
  assert.deepEqual(checkinAdjustment({ kcal: 1500, c: 120 }, -125), { kcal: 1500, c: 120, delta: 0 });
  // Carb floor at 50g keeps effDelta consistent with carb reduction
  assert.deepEqual(checkinAdjustment({ kcal: 2200, c: 60 }, -125), { kcal: 2160, c: 50, delta: -40 });
  assert.deepEqual(checkinAdjustment({ kcal: 2200, c: 50 }, -125), { kcal: 2200, c: 50, delta: 0 });
});

test('domain helpers: coachLine handles zero intake, slightly over, far over, and remaining', () => {
  const target = { kcal: 2600, p: 215 };
  assert.match(coachLine({ kcal: 0, p: 0 }, target), /215 g protein/);
  assert.match(coachLine({ kcal: 2800, p: 220 }, target), /Above daily kcal target/);
  assert.match(coachLine({ kcal: 2680, p: 220 }, target), /Protein target met and 80 kcal over/);
  assert.match(coachLine({ kcal: 2680, p: 180 }, target), /80 kcal over target with 35 g protein still needed/);
  assert.match(coachLine({ kcal: 2300, p: 150 }, target), /300 kcal left with 65 g protein still needed/);
  assert.match(coachLine({ kcal: 2000, p: 220 }, target), /Protein target met for the day/);
  assert.match(coachLine({ kcal: 1500, p: 120 }, target), /95 g protein and 1,100 kcal remaining/);
});

test('domain helpers: r2 quarter stepping avoids floating point drift', () => {
  assert.equal(r2(0.25 + 0.25), 0.5);
  assert.equal(r2(1.25 - 0.25), 1);
  assert.equal(r2(0.1 + 0.2), 0.3);
  assert.equal(r2(0.75 + 0.25), 1);
  assert.equal(r2(1.3333), 1.33);
});

test('domain helpers: validateBackup rejects arrays, primitives, and malformed sections', () => {
  assert.throws(() => validateBackup(null), /JSON object/);
  assert.throws(() => validateBackup([]), /JSON object/);
  assert.throws(() => validateBackup('hello'), /JSON object/);
  assert.throws(() => validateBackup(42), /JSON object/);
  assert.throws(() => validateBackup({ unrelated: true }), /missing expected/);
  assert.throws(() => validateBackup({ days: [] }), /Invalid "days"/);
  assert.throws(() => validateBackup({ days: { '2026-12-09': { entries: 'bad' } } }), /Invalid day record/);
  assert.throws(() => validateBackup({ profile: { targets: [] } }), /Invalid profile\.targets/);
  assert.throws(() => validateBackup({ profile: { checkins: {} } }), /Invalid profile\.checkins/);
  assert.doesNotThrow(() => validateBackup({ days: { '2026-12-09': { entries: [] } }, foods: {}, weights: {}, profile: { targets: {}, checkins: [] } }));
});

test('domain helpers: mergeFoodRecord preserves master macros on meal log and updates only on explicit overwrite', () => {
  const existing = { name: 'Chicken breast', per: { kcal: 262, p: 52, c: 0, f: 6 }, uses: 4, notion: true };
  const afterLog = mergeFoodRecord(existing, 'Chicken breast', { kcal: 400, p: 70, c: 10, f: 10 }, 1, '2026-12-10', false);
  assert.deepEqual(afterLog.per, existing.per);
  assert.equal(afterLog.uses, 5);
  assert.equal(afterLog.notion, true);
  assert.equal(afterLog.lastUsed, '2026-12-10');

  const afterEdit = mergeFoodRecord(existing, 'Chicken breast', { kcal: 300, p: 60, c: 0, f: 6.7 }, 0, '2026-12-10', true);
  assert.deepEqual(afterEdit.per, { kcal: 300, p: 60, c: 0, f: 6.7 });
  assert.equal(afterEdit.uses, 4);
  assert.equal(afterEdit.notion, true);

  const created = mergeFoodRecord(undefined, 'New food', { kcal: 150, p: 20, c: 10, f: 3 }, 1, '2026-12-10', false);
  assert.equal(created.name, 'New food');
  assert.equal(created.uses, 1);
  assert.deepEqual(created.per, { kcal: 150, p: 20, c: 10, f: 3 });
});

test('domain helpers: canLogSimDelta guards against zero, net-negative, or mixed-sign simulator deltas', () => {
  assert.equal(canLogSimDelta({ p: 0, c: 0, f: 0 }), false);
  assert.equal(canLogSimDelta({ p: -10, c: 0, f: 0 }), false);
  assert.equal(canLogSimDelta({ p: 5, c: -50, f: 0 }), false);
  assert.equal(canLogSimDelta({ p: 50, c: -10, f: 0 }), false);
  assert.equal(canLogSimDelta({ p: 25, c: 0, f: 0 }), true);
  assert.equal(canLogSimDelta({ p: 0, c: 30, f: 5 }), true);
});

test('notion-sync diffFoodEdit and diffWeightEdit propagate newer edits and skip identical values', () => {
  const syncedAt = '2026-12-10T10:00:00.000Z';

  // Identical macros -> no edit even if local stamp is newer (e.g., uses bump)
  assert.equal(
    diffFoodEdit(
      { per: { p: 52, c: 0, f: 6 } },
      '2026-12-10T12:00:00.000Z',
      { per: { p: 52, c: 0, f: 6 }, lastEdited: '2026-12-09T10:00:00.000Z' },
      syncedAt,
    ),
    null,
  );

  // Local macro edit newer than notionSyncedAt -> propagate to Notion
  assert.deepEqual(
    diffFoodEdit(
      { per: { p: 55, c: 2, f: 5 } },
      '2026-12-10T12:00:00.000Z',
      { per: { p: 52, c: 0, f: 6 }, lastEdited: '2026-12-09T10:00:00.000Z' },
      syncedAt,
    ),
    { direction: 'toNotion', per: { p: 55, c: 2, f: 5 } },
  );

  // Notion macro edit newer than both local and syncedAt -> propagate to local
  assert.deepEqual(
    diffFoodEdit(
      { per: { p: 52, c: 0, f: 6 } },
      '2026-12-09T10:00:00.000Z',
      { per: { p: 48, c: 1, f: 4, kcal: 232 }, lastEdited: '2026-12-10T11:00:00.000Z' },
      syncedAt,
    ),
    { direction: 'toLocal', per: { p: 48, c: 1, f: 4, kcal: 232 } },
  );

  // Unedited starter food (no local stamp) does not overwrite Notion
  assert.deepEqual(
    diffFoodEdit(
      { per: { p: 52, c: 0, f: 6 } },
      undefined,
      { per: { p: 50, c: 0, f: 5, kcal: 245 }, lastEdited: '2026-12-08T10:00:00.000Z' },
      syncedAt,
    ),
    { direction: 'toLocal', per: { p: 50, c: 0, f: 5, kcal: 245 } },
  );

  // Weigh-in edit propagation
  assert.equal(diffWeightEdit({ lb: 218.4 }, '2026-12-10T12:00:00.000Z', { lb: 218.4, lastEdited: '2026-12-09T10:00:00.000Z' }, syncedAt), null);
  assert.deepEqual(
    diffWeightEdit({ lb: 217.6 }, '2026-12-10T12:00:00.000Z', { lb: 218.4, lastEdited: '2026-12-09T10:00:00.000Z' }, syncedAt),
    { direction: 'toNotion', lb: 217.6 },
  );
  assert.deepEqual(
    diffWeightEdit({ lb: 218.4 }, '2026-12-09T10:00:00.000Z', { lb: 216.9, lastEdited: '2026-12-10T11:30:00.000Z' }, syncedAt),
    { direction: 'toLocal', lb: 216.9 },
  );
});

test('notion-sync detectTitleProp discovers Daily Food Log title property dynamically', () => {
  assert.equal(detectTitleProp([]), '');
  assert.equal(detectTitleProp([{ properties: { Date: { type: 'date' }, Meal: { type: 'title' } } }]), 'Meal');
  assert.equal(detectTitleProp([{ properties: { '': { type: 'title' }, Servings: { type: 'number' } } }]), '');
  assert.equal(detectTitleProp([{ properties: { Date: { type: 'date' } } }], 'Title'), 'Title');
});

test('presets merge: concurrent presets survive, newest edit wins, deletions stick, legacy payloads supported', () => {
  const pA = { id: 'p1', name: 'Oats & Whey', meal: 'breakfast', items: [{ name: 'Oats', servings: 1, per: { p: 10, c: 54, f: 6, kcal: 310 } }] };
  const pB = { id: 'p2', name: 'Chicken Bowl', meal: 'lunch', items: [{ name: 'Chicken', servings: 1, per: { p: 52, c: 0, f: 6, kcal: 262 } }] };

  // Concurrent creation on two devices
  const a = base();
  a.presets.p1 = pA;
  a.meta.stamp.presets.p1 = '2026-12-10T08:00:00.000Z';

  const b = base();
  b.presets.p2 = pB;
  b.meta.stamp.presets.p2 = '2026-12-10T12:00:00.000Z';

  const ab = merge(a, b);
  const ba = merge(b, a);
  assert.deepEqual(Object.keys(ab.presets).sort(), ['p1', 'p2']);
  assert.deepEqual(Object.keys(ba.presets).sort(), ['p1', 'p2']);

  // Newest edit wins
  const edited = JSON.parse(JSON.stringify(ab));
  edited.presets.p1 = { ...pA, name: 'Power Oats' };
  edited.meta.stamp.presets.p1 = '2026-12-10T15:00:00.000Z';
  assert.equal(merge(ab, edited).presets.p1.name, 'Power Oats');
  assert.equal(merge(edited, ab).presets.p1.name, 'Power Oats');

  // Deleted preset stays deleted
  const deletedCopy = JSON.parse(JSON.stringify(edited));
  delete deletedCopy.presets.p2;
  tomb(deletedCopy, 'presets', 'p2');
  assert.equal(merge(edited, deletedCopy).presets.p2, undefined);
  assert.equal(merge(deletedCopy, edited).presets.p2, undefined);

  // Backwards compatibility with legacy payload missing presets completely
  const legacy = { days: {}, foods: {}, weights: {}, profile: { targets: {} } };
  const mergedLegacy = merge(a, legacy);
  assert.equal(mergedLegacy.presets.p1.name, 'Oats & Whey');
});

test('domain helpers: buildPresetFromEntries and presetTotals clone items cleanly without mutating sources', () => {
  const srcEntries = [
    { id: 'e1', meal: 'breakfast', name: 'Oats', servings: 1.5, per: { p: 10, c: 54, f: 6, kcal: 310 }, u: '2026-12-10T08:00:00Z' },
    { id: 'e2', meal: 'breakfast', name: 'Whey', servings: 1, per: { p: 25, c: 2, f: 1, kcal: 117 } },
  ];
  const preset = buildPresetFromEntries('  Morning Fuel  ', 'breakfast', srcEntries, () => 'preset-1');
  assert.equal(preset.id, 'preset-1');
  assert.equal(preset.name, 'Morning Fuel');
  assert.equal(preset.meal, 'breakfast');
  assert.equal(preset.items.length, 2);
  assert.equal(preset.items[0].servings, 1.5);
  assert.equal(preset.items[0].id, undefined);
  assert.equal(preset.items[0].u, undefined);

  // Mutating preset must not mutate source entries
  preset.items[0].per.p = 999;
  assert.equal(srcEntries[0].per.p, 10);

  // Restore and check totals
  preset.items[0].per.p = 10;
  const tot = presetTotals(preset);
  assert.equal(tot.kcal, 310 * 1.5 + 117);
  assert.equal(tot.p, 10 * 1.5 + 25);

  // Invalid inputs return null
  assert.equal(buildPresetFromEntries('   ', 'breakfast', srcEntries), null);
  assert.equal(buildPresetFromEntries('Empty', 'breakfast', []), null);

  // Backup validation accepts valid presets and rejects invalid presets
  assert.doesNotThrow(() => validateBackup({ days: {}, presets: { 'preset-1': preset } }));
  assert.throws(() => validateBackup({ days: {}, presets: [] }), /Invalid "presets"/);
  assert.throws(() => validateBackup({ days: {}, presets: { bad: { items: 'nope' } } }), /Invalid preset record/);
});

test('domain helpers: cloneMealEntries generates fresh IDs, preserves macros/servings, and isolates source objects', () => {
  const src = [
    { id: 'old-1', meal: 'breakfast', name: 'Eggs', servings: 2, per: { p: 12, c: 1, f: 10, kcal: 142 }, u: '2026-12-09T08:00:00Z' },
    { id: 'old-2', meal: 'lunch', name: 'Shake', servings: 1, per: { p: 25, c: 2, f: 1, kcal: 117 }, quick: true },
  ];
  let seq = 0;
  const nextId = () => `fresh-${++seq}`;

  // Whole-day clone preserves each entry's original meal
  const whole = cloneMealEntries(src, null, nextId);
  assert.deepEqual(whole.map((e) => e.id), ['fresh-1', 'fresh-2']);
  assert.deepEqual(whole.map((e) => e.meal), ['breakfast', 'lunch']);
  assert.equal(whole[0].servings, 2);
  assert.equal(whole[0].u, undefined);
  assert.equal(whole[1].quick, true);

  // Mutating cloned entry does not affect source
  whole[0].per.kcal = 9999;
  whole[0].servings = 5;
  assert.equal(src[0].per.kcal, 142);
  assert.equal(src[0].servings, 2);

  // Target meal override redirects all cloned items
  const targeted = cloneMealEntries(src, 'dinner', nextId);
  assert.deepEqual(targeted.map((e) => e.meal), ['dinner', 'dinner']);
  assert.deepEqual(targeted.map((e) => e.id), ['fresh-3', 'fresh-4']);
});

test('domain helpers: pure calc, trendSeries, weightRate, and adaptiveTdee work without DOM', () => {
  assert.equal(shiftDay('2026-12-10', -1), '2026-12-09');
  const plan = calc({ sex: 'm', age: 30, ft: 6, inch: 0, weight: 200, act: '1.55', goal: 'recomp', pro: 1, fat: 27 });
  assert.ok(plan && plan.kcal > 2000 && plan.p === 200);

  const weights = new Map([
    ['2026-12-01', 210],
    ['2026-12-05', 209.5],
    ['2026-12-10', 209],
  ]);
  const series = trendSeries(weights);
  assert.equal(series.length, 3);
  assert.equal(series[0].t, 210);
  assert.ok(series[2].t < 210);

  const rate = weightRate(weights, '2026-12-10', 14);
  assert.ok(rate && rate.slope < 0 && rate.n === 3);

  const days = {};
  for (let i = 0; i < 12; i++) {
    const d = shiftDay('2026-12-10', -i);
    days[d] = { date: d, entries: [{ meal: 'lunch', name: 'Meal', servings: 1, per: { p: 180, c: 200, f: 70, kcal: 2150 } }] };
  }
  const tdee = adaptiveTdee(weights, days, '2026-12-10');
  assert.ok(tdee && tdee.days === 12 && tdee.tdee > 2150);
});

test('public/index.html has zero inline scripts, external static assets, and strict script-src self CSP', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

  // External stylesheet & zero inline <style> blocks
  assert.match(html, /<link\s+rel="stylesheet"\s+href="\.\/styles\.css"\s*>/i);
  assert.equal(/<style\b/i.test(html), false, 'index.html should not contain inline <style> blocks');

  // External deferred scripts & zero inline <script> blocks
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 3, 'index.html should load exactly 3 external scripts');
  const srcs = scripts.map((m) => {
    assert.equal(m[2].trim(), '', 'inline script body must be empty');
    const srcMatch = m[1].match(/\bsrc="([^"]+)"/i);
    assert.ok(srcMatch, 'every <script> tag must have a src attribute');
    assert.match(m[1], /\bdefer\b/i, 'every <script> tag should use defer');
    return srcMatch[1];
  });
  assert.deepEqual(srcs, ['./domain.js', './sync.js', './app.js']);

  // Strict CSP with script-src 'self' and no unsafe-inline/unsafe-eval for scripts
  const cspMatch = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*>/i);
  assert.ok(cspMatch, 'index.html must include a Content-Security-Policy meta tag');
  const csp = cspMatch[1];
  assert.match(csp, /default-src\s+'self'/i);
  const scriptSrcMatch = csp.match(/script-src\s+([^;]+)/i);
  assert.ok(scriptSrcMatch, 'CSP must define script-src');
  assert.equal(scriptSrcMatch[1].trim(), "'self'");
  assert.match(csp, /object-src\s+'none'/i);
  assert.match(html, /id="syncBtn"/);
  assert.match(html, /id="notionSyncBar"/);
});

test('notion-sync diffEntryEdit handles Notion edits (servings/date/food), local edits, and identical rows', () => {
  const syncedAt = '2026-12-10T10:00:00.000Z';
  const baseEntry = {
    id: 'e1',
    meal: 'lunch',
    name: 'Chicken breast',
    servings: 1,
    per: { p: 52, c: 0, f: 6, kcal: 262 },
    u: '2026-12-10T09:00:00.000Z',
  };
  const notionSame = {
    pid: 'p1',
    d: '2026-12-10',
    foodPid: 'f1',
    food: { id: 'chicken-breast', name: 'Chicken breast', per: { p: 52, c: 0, f: 6, kcal: 262 } },
    servings: 1,
    lastEdited: '2026-12-10T09:00:00.000Z',
  };

  // Identical -> null
  assert.equal(diffEntryEdit(baseEntry, '2026-12-10', notionSame, 1, syncedAt), null);

  // Quick-add with macro-qualified Notion food name & identical macros/servings/date -> null
  const quickEntry = {
    id: 'q1',
    meal: 'snacks',
    name: 'Quick add',
    servings: 1,
    quick: true,
    per: { p: 30, c: 20, f: 5, kcal: 245 },
    u: '2026-12-10T09:00:00.000Z',
  };
  const quickNotion = {
    pid: 'pq1',
    d: '2026-12-10',
    foodPid: 'fq1',
    food: { id: 'quick-add-30p-20c-5f', name: 'Quick add (30P/20C/5F)', per: { p: 30, c: 20, f: 5, kcal: 245 } },
    servings: 1,
    lastEdited: '2026-12-10T09:00:00.000Z',
  };
  assert.equal(diffEntryEdit(quickEntry, '2026-12-10', quickNotion, 1, syncedAt), null);

  // Notion servings edit newer than local and syncedAt -> toLocal
  const notionServingsEdit = { ...notionSame, servings: 2.5, lastEdited: '2026-12-10T11:00:00.000Z' };
  assert.deepEqual(diffEntryEdit(baseEntry, '2026-12-10', notionServingsEdit, 1, syncedAt), {
    direction: 'toLocal',
    date: '2026-12-10',
    servings: 2.5,
    name: 'Chicken breast',
    per: { p: 52, c: 0, f: 6, kcal: 262 },
    u: '2026-12-10T11:00:00.000Z',
  });

  // Notion date & food change -> toLocal
  const notionDateFoodEdit = {
    ...notionSame,
    d: '2026-12-11',
    food: { id: 'wild-salmon', name: 'Wild salmon', per: { p: 32, c: 0, f: 14, kcal: 254 } },
    lastEdited: '2026-12-10T11:15:00.000Z',
  };
  assert.deepEqual(diffEntryEdit(baseEntry, '2026-12-10', notionDateFoodEdit, 1, syncedAt), {
    direction: 'toLocal',
    date: '2026-12-11',
    servings: 1,
    name: 'Wild salmon',
    per: { p: 32, c: 0, f: 14, kcal: 254 },
    u: '2026-12-10T11:15:00.000Z',
  });

  // Local servings unchanged since last sync & not edited after syncedAt -> still pulls Notion diff toLocal
  const notionOlderStampDiff = { ...notionSame, servings: 1.5, lastEdited: '2026-12-10T08:30:00.000Z' };
  assert.equal(diffEntryEdit(baseEntry, '2026-12-10', notionOlderStampDiff, 1, syncedAt)?.direction, 'toLocal');

  // Local edit after syncedAt & newer than Notion -> toNotion
  const localEdited = { ...baseEntry, servings: 2, u: '2026-12-10T12:00:00.000Z' };
  assert.deepEqual(diffEntryEdit(localEdited, '2026-12-10', notionSame, 1, syncedAt), {
    direction: 'toNotion',
    servings: 2,
    date: '2026-12-10',
    name: 'Chicken breast',
    per: { p: 52, c: 0, f: 6, kcal: 262 },
  });
});

test('notion-sync diffFoodEdit detects food renames when Notion is newer', () => {
  const syncedAt = '2026-12-10T10:00:00.000Z';
  const edit = diffFoodEdit(
    { name: 'Chicken', per: { p: 52, c: 0, f: 6 } },
    '2026-12-10T09:00:00.000Z',
    { name: 'Grilled Chicken', per: { p: 52, c: 0, f: 6, kcal: 262 }, lastEdited: '2026-12-10T11:00:00.000Z' },
    syncedAt,
  );
  assert.deepEqual(edit, {
    direction: 'toLocal',
    per: { p: 52, c: 0, f: 6, kcal: 262 },
    name: 'Grilled Chicken',
  });
});

test('notion-sync reconcileNotionDeletedEntries deletes trashed Notion rows locally and preserves newer local edits', () => {
  const data = base();
  data.meta.notionSyncedAt = '2026-12-10T10:00:00.000Z';
  data.days['2026-12-10'] = {
    date: '2026-12-10',
    entries: [
      entry('keep-active', '2026-12-10T09:00:00.000Z', 1),
      entry('trashed-in-notion', '2026-12-10T09:00:00.000Z', 1),
      entry('edited-locally-after-sync', '2026-12-10T11:00:00.000Z', 2),
    ],
    done: {},
  };
  data.meta.notion.entries = {
    'keep-active': 'aaa-111',
    'trashed-in-notion': 'bbb-222',
    'edited-locally-after-sync': 'ccc-333',
  };
  data.meta.notion.entrySv = {
    'keep-active': 1,
    'trashed-in-notion': 1,
    'edited-locally-after-sync': 1,
  };

  const nowIso = '2026-12-10T12:00:00.000Z';
  const res = reconcileNotionDeletedEntries(data, new Set(['aaa111']), nowIso);

  assert.deepEqual(res, { deleted: 1, pruned: 1 });
  assert.deepEqual(
    data.days['2026-12-10'].entries.map((e) => e.id).sort(),
    ['edited-locally-after-sync', 'keep-active'],
  );
  assert.equal(data.meta.deleted.entries['trashed-in-notion'], nowIso);
  assert.equal(data.meta.deleted.entries['edited-locally-after-sync'], undefined);
  assert.deepEqual(data.meta.notion.entries, { 'keep-active': 'aaa-111' });
  assert.deepEqual(data.meta.notion.entrySv, { 'keep-active': 1 });
});

test('notion-sync reconcileNotionDeletedKeyed deletes trashed Notion weights/foods locally and preserves newer local edits', () => {
  const data = base();
  data.meta.notionSyncedAt = '2026-12-10T10:00:00.000Z';
  const nowIso = '2026-12-10T12:00:00.000Z';

  // Weights
  data.weights = {
    '2026-12-08': { lb: 219.0 },
    '2026-12-09': { lb: 218.5 },
    '2026-12-10': { lb: 218.0 },
  };
  data.meta.stamp.weights = {
    '2026-12-08': '2026-12-08T08:00:00.000Z',
    '2026-12-09': '2026-12-09T08:00:00.000Z',
    '2026-12-10': '2026-12-10T11:30:00.000Z',
  };
  data.meta.notion.weights = {
    '2026-12-08': 'w1',
    '2026-12-09': 'w2',
    '2026-12-10': 'w3',
  };

  const wRes = reconcileNotionDeletedKeyed(data, 'weights', new Set(['w1']), nowIso);
  assert.deepEqual(wRes, { deleted: 1, pruned: 1 });
  assert.deepEqual(Object.keys(data.weights).sort(), ['2026-12-08', '2026-12-10']);
  assert.equal(data.meta.deleted.weights['2026-12-09'], nowIso);
  assert.equal(data.meta.deleted.weights['2026-12-10'], undefined);
  assert.deepEqual(data.meta.notion.weights, { '2026-12-08': 'w1' });

  // Foods
  data.foods = {
    oats: { name: 'Oats', per: { p: 10, c: 54, f: 6, kcal: 310 } },
    rice: { name: 'Rice', per: { p: 4, c: 45, f: 0, kcal: 196 } },
    eggs: { name: 'Eggs', per: { p: 12, c: 1, f: 10, kcal: 142 } },
  };
  data.meta.stamp.foods = {
    oats: '2026-12-09T08:00:00.000Z',
    rice: '2026-12-09T08:00:00.000Z',
    eggs: '2026-12-10T11:45:00.000Z',
  };
  data.meta.notion.foods = { oats: 'f1', rice: 'f2', eggs: 'f3' };

  const fRes = reconcileNotionDeletedKeyed(data, 'foods', new Set(['f1']), nowIso);
  assert.deepEqual(fRes, { deleted: 1, pruned: 1 });
  assert.deepEqual(Object.keys(data.foods).sort(), ['eggs', 'oats']);
  assert.equal(data.meta.deleted.foods.rice, nowIso);
  assert.equal(data.meta.deleted.foods.eggs, undefined);
  assert.deepEqual(data.meta.notion.foods, { oats: 'f1' });
});

test('runNotionSync records prior run ID before dispatch, polls until completion, and surfaces clear 403/404 scope errors', async () => {
  const origFetch = globalThis.fetch;
  const origLS = globalThis.localStorage;
  const ls = new Map();
  globalThis.localStorage = {
    getItem: (k) => (ls.has(k) ? ls.get(k) : null),
    setItem: (k, v) => { ls.set(k, String(v)); },
    removeItem: (k) => { ls.delete(k); },
  };

  try {
    // Token fallback & shared save
    ls.set('focus.actions.v1', 'tok-from-focus');
    assert.equal(readActionsToken(), 'tok-from-focus');
    ls.set('ey3three.actions.v1', 'tok-shared');
    assert.equal(readActionsToken(), 'tok-shared');
    saveActionsToken('tok-macros');
    assert.equal(ls.get('macros.actions.v1'), 'tok-macros');
    assert.equal(ls.get('ey3three.actions.v1'), 'tok-macros');
    assert.equal(readActionsToken(), 'tok-macros');

    // Happy path: GET prev runs -> POST dispatch -> poll in_progress -> poll completed/success
    const trace = [];
    let pollCount = 0;
    const statuses = [];
    globalThis.fetch = async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      trace.push({ method, url: String(url), body: init.body });
      if (method === 'GET' && String(url).includes('/runs?event=workflow_dispatch')) {
        pollCount++;
        if (pollCount === 1) {
          return { ok: true, status: 200, json: async () => ({ workflow_runs: [{ id: 500, status: 'completed', conclusion: 'success' }] }) };
        }
        if (pollCount === 2) {
          return { ok: true, status: 200, json: async () => ({ workflow_runs: [{ id: 501, status: 'in_progress', conclusion: null }, { id: 500, status: 'completed', conclusion: 'success' }] }) };
        }
        return { ok: true, status: 200, json: async () => ({ workflow_runs: [{ id: 501, status: 'completed', conclusion: 'success' }, { id: 500, status: 'completed', conclusion: 'success' }] }) };
      }
      if (method === 'POST' && String(url).endsWith('/notion-sync.yml/dispatches')) {
        return { ok: true, status: 204, json: async () => { throw new Error('no body on 204'); } };
      }
      throw new Error('Unexpected request: ' + method + ' ' + url);
    };

    const ok = await runNotionSync('tok-macros', (s) => statuses.push(s), { pollIntervalMs: 1, timeoutMs: 2000 });
    assert.equal(ok, true);
    assert.equal(trace[0].method, 'GET');
    assert.equal(trace[1].method, 'POST');
    assert.equal(trace[1].body, JSON.stringify({ ref: 'main' }));
    assert.equal(trace[2].method, 'GET');
    assert.equal(trace[3].method, 'GET');
    assert.ok(statuses.length >= 1);

    // 403 and 404 surface clear scope SyncError
    for (const status of [403, 404]) {
      globalThis.fetch = async () => ({ ok: false, status, json: async () => ({}) });
      await assert.rejects(
        () => runNotionSync('bad-scope-tok', null, { pollIntervalMs: 1, timeoutMs: 500 }),
        (err) =>
          err instanceof SyncError &&
          err.status === status &&
          /Actions: Read and write/i.test(err.message) &&
          /Ey3Three\/macros/.test(err.message),
      );
    }
  } finally {
    globalThis.fetch = origFetch;
    globalThis.localStorage = origLS;
  }
});
