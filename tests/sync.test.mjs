import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

globalThis.window = globalThis;
globalThis.document = { addEventListener() {}, getElementById() { return null; } };
vm.runInThisContext(readFileSync(new URL('../public/sync.js', import.meta.url), 'utf8'));
const { ensure, merge, dayChanged, tomb, touch } = globalThis.MacroSync;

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
