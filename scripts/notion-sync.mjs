// Hourly sync from the Macro Log gist (macros.json) to the Nutrition Dashboard in Notion.
//  - Food Database: your Notion foods come into the app's library; foods you add or use in the app go to Notion.
//  - Body Metrics: weigh-ins go both ways.
//  - Daily Food Log: every meal entry from the app becomes a row (Date, Food, Servings); rows added in
//    Notion come into the app under Snacks; deleting an entry in the app moves its row to Notion Trash.
// Run by .github/workflows/notion-sync.yml. Locally: NOTION_TOKEN=… GIST_TOKEN=… node scripts/notion-sync.mjs [--dry-run]
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

globalThis.window = globalThis;
globalThis.document = { addEventListener() {}, getElementById() { return null; } };
vm.runInThisContext(readFileSync(new URL('../public/sync.js', import.meta.url), 'utf8'));
const { ensure, merge } = globalThis.MacroSync;

const FOODS_DS = '2f4da0eb-6b0e-80ac-9c12-000b7f1e5427';
const BODY_DS = '2f4da0eb-6b0e-80c4-bbf0-000bc99df1ca';
const LOG_DS = '2f4da0eb-6b0e-80b3-a6c1-000b08e43988';
const GIST_FILE = 'macros.json';
const DRY = process.argv.includes('--dry-run');
const NOTION_TOKEN = process.env.NOTION_TOKEN || '';
const GIST_TOKEN = process.env.GIST_TOKEN || '';
const plain = (id) => String(id || '').replace(/-/g, '');
const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'food';
const r1 = (n) => Math.round(n * 10) / 10;
const counts = { foodsIn: 0, foodsOut: 0, weightsIn: 0, weightsOut: 0, entriesIn: 0, entriesOut: 0, servingsUpdated: 0, trashed: 0 };

async function notion(path, method = 'GET', body) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch('https://api.notion.com/v1' + path, {
      method,
      headers: { Authorization: 'Bearer ' + NOTION_TOKEN, 'Notion-Version': '2025-09-03', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, (Number(res.headers.get('retry-after')) || 2 ** attempt) * 1000)); continue; }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const hint = res.status === 404 || res.status === 403 ? ' Connect the integration to the Nutrition Dashboard page in Notion (••• → Connections).' : '';
      throw new Error(`Notion ${method} ${path} failed (${res.status}): ${json.message || res.statusText}.${hint}`);
    }
    return json;
  }
  throw new Error(`Notion ${method} ${path} kept failing.`);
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
  const res = await fetch('https://api.github.com' + path, { ...init, headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + GIST_TOKEN, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
  if (res.status === 404) return null;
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
  return JSON.parse(f.truncated ? await (await fetch(f.raw_url)).text() : f.content);
}

async function main() {
  if (!NOTION_TOKEN || !GIST_TOKEN) throw new Error('Set NOTION_TOKEN and GIST_TOKEN.');
  const gistId = await findGist();
  if (!gistId) { console.log('No Macro Log data yet. Open the app and turn on sync first.'); return; }
  const data = ensure(await readGist(gistId));
  data.days = data.days || {}; data.foods = data.foods || {}; data.weights = data.weights || {};
  const N = data.meta.notion;
  const D = data.meta.deleted;

  // ----- Food Database -----
  const foodPages = await queryAll(FOODS_DS);
  const foodById = new Map();
  for (const p of foodPages) {
    const pid = plain(p.id);
    const name = text(p, 'Food Name') || text(p, 'Title');
    if (!name) continue;
    const id = slug(name);
    const per = { p: num(p, 'Protein (g)'), c: num(p, 'Carbs (g)'), f: num(p, 'Fat (g)') };
    per.kcal = num(p, 'Calories') || Math.round(per.p * 4 + per.c * 4 + per.f * 9);
    foodById.set(pid, { id, name, per });
    if (!N.foods[id]) N.foods[id] = pid;
    if (!data.foods[id] && !D.foods[id]) {
      data.foods[id] = { name, per, uses: 0, notion: true };
      data.meta.stamp.foods[id] = p.last_edited_time;
      counts.foodsIn++;
    }
  }
  const ensureFood = async (name, per) => {
    const id = slug(name);
    if (N.foods[id]) return N.foods[id];
    const page = await create(FOODS_DS, { Title: titleProp(name), 'Food Name': rt(name), 'Protein (g)': { number: r1(per.p || 0) }, 'Carbs (g)': { number: r1(per.c || 0) }, 'Fat (g)': { number: r1(per.f || 0) } });
    N.foods[id] = plain(page.id);
    counts.foodsOut++;
    return N.foods[id];
  };
  // Foods you added or used in the app (they carry a change stamp); the app's sample foods stay out.
  for (const [id, f] of Object.entries(data.foods)) {
    if (!N.foods[id] && data.meta.stamp.foods[id]) await ensureFood(f.name, f.per);
  }

  // ----- Body Metrics -----
  const bodyPages = await queryAll(BODY_DS);
  const mappedWeights = new Set(Object.values(N.weights));
  for (const p of bodyPages) {
    const pid = plain(p.id);
    const d = date(p, 'Date');
    const lb = num(p, 'Body Weight (lb)');
    if (!d || !lb || mappedWeights.has(pid)) continue;
    if (D.weights[d] && !N.weights[d]) { await trash(pid); continue; }
    N.weights[d] = N.weights[d] || pid;
    if (!data.weights[d] && !D.weights[d]) {
      data.weights[d] = { lb };
      data.meta.stamp.weights[d] = p.last_edited_time;
      counts.weightsIn++;
    }
  }
  for (const [d, w] of Object.entries(data.weights)) {
    if (N.weights[d]) continue;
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
  const knownEntryPages = new Set(Object.values(N.entries));
  for (const p of logPages) {
    const pid = plain(p.id);
    if (knownEntryPages.has(pid)) continue;
    const eid = 'n-' + pid;
    if (D.entries[eid]) { await trash(pid); continue; }
    const d = date(p, 'Date');
    const rel = (p.properties?.Food?.relation || []).map((r) => plain(r.id));
    const food = rel.map((x) => foodById.get(x)).find(Boolean);
    if (!d || !food) continue;
    const day = (data.days[d] = data.days[d] || { date: d, entries: [], done: {} });
    const servings = num(p, 'Servings') || 1;
    day.entries.push({ id: eid, meal: 'snacks', name: food.name, servings, per: food.per, u: p.last_edited_time });
    N.entries[eid] = pid;
    N.entrySv[eid] = servings;
    counts.entriesIn++;
  }
  for (const [d, day] of Object.entries(data.days)) {
    for (const e of day.entries || []) {
      if (!N.entries[e.id]) {
        const foodPid = await ensureFood(e.name, e.per);
        const page = await create(LOG_DS, { '': titleProp(e.name), Date: { date: { start: d } }, Food: { relation: [{ id: foodPid }] }, Servings: { number: e.servings } });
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
    if (N.entries[eid]) { await trash(N.entries[eid]); delete N.entries[eid]; delete N.entrySv[eid]; }
  }

  if (DRY) { console.log('Dry run, nothing written.', counts); return; }
  data.meta.notionSyncedAt = new Date().toISOString();
  // Keep anything the app saved while this ran, plus the Notion links made here.
  const fresh = (await readGist(gistId)) || data;
  const out = merge(fresh, data);
  out.meta.notion = { foods: { ...N.foods }, weights: { ...N.weights }, entries: { ...N.entries }, entrySv: { ...N.entrySv } };
  await gh(`/gists/${gistId}`, { method: 'PATCH', body: JSON.stringify({ files: { [GIST_FILE]: { content: JSON.stringify(out) } } }) });
  console.log('Done.', counts);
}

main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
