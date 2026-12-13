import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

globalThis.window = globalThis;
globalThis.document = { addEventListener() {}, getElementById() { return null; } };
vm.runInThisContext(readFileSync(new URL('../public/sync.js', import.meta.url), 'utf8'));
const { SyncError, ensure, merge, dayChanged, tomb, touch, gh, readGist } = globalThis.MacroSync;

const {
  collectLiveEntries,
  shouldTrashEntry,
  reconcileStaleLinks,
  resolveFoodSpec,
} = await import('../scripts/notion-sync.mjs');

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
