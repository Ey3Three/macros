// Hourly sync from the Macro Log gist (macros.json) to the Nutrition Dashboard in Notion.
//  - Food Database: your Notion foods come into the app's library; foods you add or use in the app go to Notion.
//  - Body Metrics: weigh-ins go both ways.
//  - Daily Food Log: every meal entry from the app becomes a row (Date, Food, Servings); rows added in
//    Notion come into the app under Snacks; deleting an entry in the app moves its row to Notion Trash.
// Run by .github/workflows/notion-sync.yml. Locally: NOTION_TOKEN=… GIST_TOKEN=… node scripts/notion-sync.mjs [--dry-run]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

if (!globalThis.MacroSync) {
  globalThis.window = globalThis;
  globalThis.document = globalThis.document || { addEventListener() {}, getElementById() { return null; } };
  vm.runInThisContext(readFileSync(new URL('../public/sync.js', import.meta.url), 'utf8'));
}
const { ensure, merge } = globalThis.MacroSync;

const FOODS_DS = process.env.NOTION_FOODS_DS || process.env.FOODS_DS || '2f4da0eb-6b0e-80ac-9c12-000b7f1e5427';
const BODY_DS = process.env.NOTION_BODY_DS || process.env.BODY_DS || '2f4da0eb-6b0e-80c4-bbf0-000bc99df1ca';
const LOG_DS = process.env.NOTION_LOG_DS || process.env.LOG_DS || '2f4da0eb-6b0e-80b3-a6c1-000b08e43988';
const GIST_FILE = 'macros.json';
const DRY = process.argv.includes('--dry-run');
const NOTION_TOKEN = process.env.NOTION_TOKEN || '';
const GIST_TOKEN = process.env.GIST_TOKEN || '';
const plain = (id) => String(id || '').replace(/-/g, '');
const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'food';
const r1 = (n) => Math.round(n * 10) / 10;
const counts = { foodsIn: 0, foodsOut: 0, foodsUpdated: 0, weightsIn: 0, weightsOut: 0, weightsUpdated: 0, entriesIn: 0, entriesOut: 0, servingsUpdated: 0, trashed: 0 };

export function collectLiveEntries(days) {
  const live = new Map();
  for (const day of Object.values(days || {})) {
    for (const e of day?.entries || []) {
      if (!e || !e.id) continue;
      const prev = live.get(e.id);
      const u = e.u || '';
      if (prev === undefined || u > prev) live.set(e.id, u);
    }
  }
  return live;
}

export function shouldTrashEntry(eid, liveEntries, deletedEntries) {
  const delAt = deletedEntries?.[eid];
  if (!delAt) return false;
  if (!liveEntries.has(eid)) return true;
  const liveU = liveEntries.get(eid) || '';
  return !(liveU > delAt);
}

export function reconcileStaleLinks(linkMap, activePageIds, secondaryMap) {
  let pruned = 0;
  for (const [k, pid] of Object.entries(linkMap || {})) {
    if (!activePageIds.has(plain(pid))) {
      delete linkMap[k];
      if (secondaryMap) delete secondaryMap[k];
      pruned++;
    }
  }
  return pruned;
}

export function resolveFoodSpec(name, per, isQuick, knownFoods) {
  const baseId = slug(name);
  const p1 = r1(per?.p || 0);
  const c1 = r1(per?.c || 0);
  const f1 = r1(per?.f || 0);
  const matches = (existing) =>
    !!existing &&
    r1(existing.p || 0) === p1 &&
    r1(existing.c || 0) === c1 &&
    r1(existing.f || 0) === f1;

  const isGenericQuick = !!isQuick || baseId === 'quick-add' || baseId === 'simulated-add';
  if (!isGenericQuick) {
    return { id: baseId, name };
  }
  if (knownFoods?.has(baseId) && matches(knownFoods.get(baseId))) {
    return { id: baseId, name };
  }
  const qName = `${name} (${p1}P/${c1}C/${f1}F)`;
  return { id: slug(qName), name: qName };
}

export function diffFoodEdit(localFood, localStamp, notionFood, notionSyncedAt) {
  if (!localFood || !notionFood) return null;
  const lp = r1(localFood.per?.p || 0);
  const lc = r1(localFood.per?.c || 0);
  const lf = r1(localFood.per?.f || 0);
  const np = r1(notionFood.per?.p || 0);
  const nc = r1(notionFood.per?.c || 0);
  const nf = r1(notionFood.per?.f || 0);
  if (lp === np && lc === nc && lf === nf) return null;
  const localEdited = localStamp || '';
  const notionEdited = notionFood.lastEdited || '';
  if (notionEdited && notionEdited > localEdited && (!notionSyncedAt || notionEdited > notionSyncedAt)) {
    const kcal = notionFood.per?.kcal || Math.round(np * 4 + nc * 4 + nf * 9);
    return { direction: 'toLocal', per: { p: np, c: nc, f: nf, kcal } };
  }
  if (localEdited && (!notionSyncedAt || localEdited > notionSyncedAt || !notionEdited || localEdited > notionEdited)) {
    return { direction: 'toNotion', per: { p: lp, c: lc, f: lf } };
  }
  if (notionEdited && (!localEdited || notionEdited > localEdited)) {
    const kcal = notionFood.per?.kcal || Math.round(np * 4 + nc * 4 + nf * 9);
    return { direction: 'toLocal', per: { p: np, c: nc, f: nf, kcal } };
  }
  return null;
}

export function diffWeightEdit(localWeight, localStamp, notionWeight, notionSyncedAt) {
  if (localWeight == null || !notionWeight) return null;
  const localLb = r1(typeof localWeight === 'number' ? localWeight : localWeight.lb || 0);
  const notionLb = r1(notionWeight.lb || 0);
  if (!localLb || !notionLb || localLb === notionLb) return null;
  const localEdited = localStamp || '';
  const notionEdited = notionWeight.lastEdited || '';
  if (notionEdited && notionEdited > localEdited && (!notionSyncedAt || notionEdited > notionSyncedAt)) {
    return { direction: 'toLocal', lb: notionLb };
  }
  if (localEdited && (!notionSyncedAt || localEdited > notionSyncedAt || !notionEdited || localEdited > notionEdited)) {
    return { direction: 'toNotion', lb: localLb };
  }
  if (notionEdited && (!localEdited || notionEdited > localEdited)) {
    return { direction: 'toLocal', lb: notionLb };
  }
  return null;
}

export function detectTitleProp(pages, fallback = '') {
  for (const p of pages || []) {
    const props = p?.properties;
    if (!props || typeof props !== 'object') continue;
    for (const [name, prop] of Object.entries(props)) {
      if (prop && prop.type === 'title') return name;
    }
  }
  return fallback;
}

async function notion(path, method = 'GET', body) {
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    let res;
    try {
      res = await fetch('https://api.notion.com/v1' + path, {
        method,
        headers: { Authorization: 'Bearer ' + NOTION_TOKEN, 'Notion-Version': '2025-09-03', 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      lastErr = err;
      if (attempt < 4) {
        await new Promise((r) => setTimeout(r, (2 ** attempt) * 1000));
        continue;
      }
      throw new Error(`Notion ${method} ${path} network error: ${err?.message || err}`);
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt < 4) {
        await new Promise((r) => setTimeout(r, (Number(res.headers.get('retry-after')) || 2 ** attempt) * 1000));
        continue;
      }
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const hint = res.status === 404 || res.status === 403 ? ' Connect the integration to the Nutrition Dashboard page in Notion (••• → Connections).' : '';
      throw new Error(`Notion ${method} ${path} failed (${res.status}): ${json.message || res.statusText}.${hint}`);
    }
    return json;
  }
  throw lastErr || new Error(`Notion ${method} ${path} kept failing.`);
}
async function queryAll(ds) {
  const out = [];
  let cursor;
  do {
    const res = await notion(`/data_sources/${ds}/query`, 'POST', { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    out.push(...res.results.filter((p) => !p.in_trash));
    cursor = res.has_more ? res.next_cursor : undefined;
  } while (cursor);
  return out;
}
const text = (p, name) => { const v = p.properties?.[name]; return v ? (v.title || v.rich_text || []).map((t) => t.plain_text).join('').trim() : ''; };
const num = (p, name) => { const v = p.properties?.[name]; if (!v) return 0; if (v.type === 'formula') return v.formula?.number || 0; return v.number || 0; };
const date = (p, name) => (p.properties?.[name]?.date?.start || '').slice(0, 10);
const titleProp = (s) => ({ title: [{ type: 'text', text: { content: String(s).slice(0, 1900) } }] });
const rt = (s) => ({ rich_text: [{ type: 'text', text: { content: String(s).slice(0, 1900) } }] });
async function create(ds, properties) { return DRY ? { id: 'dry-' + Math.random() } : notion('/pages', 'POST', { parent: { type: 'data_source_id', data_source_id: ds }, properties }); }
async function trash(pid) { if (!DRY) await notion(`/pages/${pid}`, 'PATCH', { in_trash: true }); counts.trashed++; }

// ---------- gist ----------
async function gh(path, init = {}) {
  const method = (init.method || 'GET').toUpperCase();
  const res = await fetch('https://api.github.com' + path, {
    ...init,
    signal: AbortSignal.timeout(15000),
    headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + GIST_TOKEN, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (res.status === 404 && method === 'GET') return null;
  if (!res.ok) throw new Error('GitHub returned ' + res.status);
  return res.json();
}
async function findGist() {
  for (let page = 1; page <= 10; page++) {
    const gists = await gh(`/gists?per_page=100&page=${page}`);
    if (!gists?.length) return undefined;
    const hit = gists.find((g) => g.files?.[GIST_FILE]);
    if (hit) return hit.id;
  }
}
async function readGist(id) {
  const g = await gh(`/gists/${id}`);
  const f = g?.files?.[GIST_FILE];
  if (!f) return null;
  let content;
  if (f.truncated) {
    const rawRes = await fetch(f.raw_url, { signal: AbortSignal.timeout(15000) });
    if (!rawRes.ok) throw new Error(`Failed to fetch truncated gist file (${rawRes.status}).`);
    content = await rawRes.text();
  } else {
    content = f.content;
  }
  const parsed = JSON.parse(content);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Gist macros.json is not a JSON object.');
  }
  return parsed;
}

async function main() {
  if (!NOTION_TOKEN || !GIST_TOKEN) throw new Error('Set NOTION_TOKEN and GIST_TOKEN.');
  const gistId = await findGist();
  if (!gistId) { console.log('No Macro Log data yet. Open the app and turn on sync first.'); return; }
  const rawStore = await readGist(gistId);
  if (!rawStore) { console.log('Gist has no macros.json yet.'); return; }
  const data = ensure(rawStore);
  data.days = data.days || {}; data.foods = data.foods || {}; data.weights = data.weights || {};
  const N = data.meta.notion;
  const D = data.meta.deleted;

  // ----- Food Database -----
  const foodPages = await queryAll(FOODS_DS);
  reconcileStaleLinks(N.foods, new Set(foodPages.map((p) => plain(p.id))));
  const foodById = new Map();
  const foodMacrosBySlug = new Map();
  for (const p of foodPages) {
    const pid = plain(p.id);
    const name = text(p, 'Food Name') || text(p, 'Title');
    if (!name) continue;
    const id = slug(name);
    const per = { p: num(p, 'Protein (g)'), c: num(p, 'Carbs (g)'), f: num(p, 'Fat (g)') };
    per.kcal = num(p, 'Calories') || Math.round(per.p * 4 + per.c * 4 + per.f * 9);
    foodById.set(pid, { id, name, per, lastEdited: p.last_edited_time });
    if (!foodMacrosBySlug.has(id)) foodMacrosBySlug.set(id, per);
    if (!N.foods[id]) N.foods[id] = pid;
    if (!data.foods[id] && !D.foods[id]) {
      data.foods[id] = { name, per, uses: 0, notion: true };
      data.meta.stamp.foods[id] = p.last_edited_time;
      counts.foodsIn++;
    }
  }
  const ensureFood = async (name, per, isQuick = false) => {
    const spec = resolveFoodSpec(name, per, isQuick, foodMacrosBySlug);
    if (N.foods[spec.id]) return N.foods[spec.id];
    const p1 = r1(per?.p || 0);
    const c1 = r1(per?.c || 0);
    const f1 = r1(per?.f || 0);
    const page = await create(FOODS_DS, { Title: titleProp(spec.name), 'Food Name': rt(spec.name), 'Protein (g)': { number: p1 }, 'Carbs (g)': { number: c1 }, 'Fat (g)': { number: f1 } });
    N.foods[spec.id] = plain(page.id);
    foodMacrosBySlug.set(spec.id, { p: p1, c: c1, f: f1 });
    counts.foodsOut++;
    return N.foods[spec.id];
  };
  // Foods you added or edited in the app (they carry a change stamp); the app's sample foods stay out.
  for (const [id, f] of Object.entries(data.foods)) {
    if (N.foods[id]) {
      const nf = foodById.get(plain(N.foods[id]));
      const edit = diffFoodEdit(f, data.meta.stamp.foods[id], nf, data.meta.notionSyncedAt);
      if (edit?.direction === 'toNotion') {
        if (!DRY) {
          await notion(`/pages/${N.foods[id]}`, 'PATCH', {
            properties: {
              'Protein (g)': { number: edit.per.p },
              'Carbs (g)': { number: edit.per.c },
              'Fat (g)': { number: edit.per.f },
            },
          });
        }
        foodMacrosBySlug.set(id, edit.per);
        counts.foodsUpdated++;
      } else if (edit?.direction === 'toLocal') {
        data.foods[id] = { ...f, per: edit.per };
        data.meta.stamp.foods[id] = nf.lastEdited;
        counts.foodsIn++;
      }
    } else if (data.meta.stamp.foods[id]) {
      await ensureFood(f.name, f.per, false);
    }
  }

  // ----- Body Metrics -----
  const bodyPages = await queryAll(BODY_DS);
  reconcileStaleLinks(N.weights, new Set(bodyPages.map((p) => plain(p.id))));
  const mappedWeights = new Set(Object.values(N.weights));
  const bodyByPid = new Map();
  for (const p of bodyPages) {
    const pid = plain(p.id);
    const d = date(p, 'Date');
    const lb = num(p, 'Body Weight (lb)');
    if (!d || !lb) continue;
    bodyByPid.set(pid, { d, lb, lastEdited: p.last_edited_time });
    if (mappedWeights.has(pid)) continue;
    if (D.weights[d] && !N.weights[d]) { await trash(pid); continue; }
    N.weights[d] = N.weights[d] || pid;
    if (!data.weights[d] && !D.weights[d]) {
      data.weights[d] = { lb };
      data.meta.stamp.weights[d] = p.last_edited_time;
      counts.weightsIn++;
    }
  }
  for (const [d, w] of Object.entries(data.weights)) {
    if (N.weights[d]) {
      const nw = bodyByPid.get(plain(N.weights[d]));
      const edit = diffWeightEdit(w, data.meta.stamp.weights[d], nw, data.meta.notionSyncedAt);
      if (edit?.direction === 'toNotion') {
        if (!DRY) {
          await notion(`/pages/${N.weights[d]}`, 'PATCH', {
            properties: { 'Body Weight (lb)': { number: edit.lb } },
          });
        }
        counts.weightsUpdated++;
      } else if (edit?.direction === 'toLocal') {
        data.weights[d] = { lb: edit.lb };
        data.meta.stamp.weights[d] = nw.lastEdited;
        counts.weightsIn++;
      }
      continue;
    }
    const lb = typeof w === 'number' ? w : w.lb;
    const page = await create(BODY_DS, { Title: titleProp(`Weigh-in ${d}`), Date: { date: { start: d } }, 'Body Weight (lb)': { number: lb } });
    N.weights[d] = plain(page.id);
    counts.weightsOut++;
  }
  for (const d of Object.keys(D.weights)) {
    if (N.weights[d] && !data.weights[d]) { await trash(N.weights[d]); delete N.weights[d]; }
  }

  // ----- Daily Food Log -----
  const logPages = await queryAll(LOG_DS);
  const logTitleProp = detectTitleProp(logPages, '');
  reconcileStaleLinks(N.entries, new Set(logPages.map((p) => plain(p.id))), N.entrySv);
  const liveEntries = collectLiveEntries(data.days);
  const knownEntryPages = new Set(Object.values(N.entries));
  for (const p of logPages) {
    const pid = plain(p.id);
    if (knownEntryPages.has(pid)) continue;
    const eid = 'n-' + pid;
    if (shouldTrashEntry(eid, liveEntries, D.entries)) { await trash(pid); continue; }
    if (liveEntries.has(eid)) {
      N.entries[eid] = pid;
      N.entrySv[eid] = num(p, 'Servings') || 1;
      continue;
    }
    const d = date(p, 'Date');
    const rel = (p.properties?.Food?.relation || []).map((r) => plain(r.id));
    const food = rel.map((x) => foodById.get(x)).find(Boolean);
    if (!d || !food) continue;
    const day = (data.days[d] = data.days[d] || { date: d, entries: [], done: {} });
    const servings = num(p, 'Servings') || 1;
    day.entries.push({ id: eid, meal: 'snacks', name: food.name, servings, per: food.per, u: p.last_edited_time });
    liveEntries.set(eid, p.last_edited_time || '');
    N.entries[eid] = pid;
    N.entrySv[eid] = servings;
    counts.entriesIn++;
  }
  for (const [d, day] of Object.entries(data.days)) {
    for (const e of day.entries || []) {
      if (shouldTrashEntry(e.id, liveEntries, D.entries)) continue;
      if (!N.entries[e.id]) {
        const foodPid = await ensureFood(e.name, e.per, !!e.quick);
        const page = await create(LOG_DS, { [logTitleProp]: titleProp(e.name), Date: { date: { start: d } }, Food: { relation: [{ id: foodPid }] }, Servings: { number: e.servings } });
        N.entries[e.id] = plain(page.id);
        N.entrySv[e.id] = e.servings;
        counts.entriesOut++;
      } else if (N.entrySv[e.id] !== e.servings) {
        if (!DRY) await notion(`/pages/${N.entries[e.id]}`, 'PATCH', { properties: { Servings: { number: e.servings } } });
        N.entrySv[e.id] = e.servings;
        counts.servingsUpdated++;
      }
    }
  }
  for (const eid of Object.keys(D.entries)) {
    if (N.entries[eid] && shouldTrashEntry(eid, liveEntries, D.entries)) {
      await trash(N.entries[eid]);
      delete N.entries[eid];
      delete N.entrySv[eid];
    }
  }

  if (DRY) { console.log('Dry run, nothing written.', counts); return; }
  data.meta.notionSyncedAt = new Date().toISOString();
  // Keep anything the app saved while this ran, plus the Notion links made here.
  const fresh = await readGist(gistId);
  const out = fresh ? merge(fresh, data) : data;
  out.meta.notion = { foods: { ...N.foods }, weights: { ...N.weights }, entries: { ...N.entries }, entrySv: { ...N.entrySv } };
  await gh(`/gists/${gistId}`, { method: 'PATCH', body: JSON.stringify({ files: { [GIST_FILE]: { content: JSON.stringify(out) } } }) });
  console.log('Done.', counts);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
}
