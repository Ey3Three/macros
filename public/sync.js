// Macro Log sync: keeps the log the same on phone and laptop through one
// private GitHub gist (macros.json). The hourly GitHub Action
// (scripts/notion-sync.mjs) copies it into the Nutrition Dashboard in Notion.
// Merge rules: newest change wins per food, weigh-in and meal entry; deletions stick.
(function () {
  'use strict';
  const GIST_FILE = 'macros.json';
  const SETTINGS_KEY = 'macros.sync.v1';
  const ACTIONS_KEY = 'macros.actions.v1';
  const SHARED_ACTIONS_KEY = 'ey3three.actions.v1';
  const FOCUS_ACTIONS_KEY = 'focus.actions.v1';
  const WORKFLOW_PATH = '/repos/Ey3Three/macros/actions/workflows/notion-sync.yml';
  const API = 'https://api.github.com';
  const now = () => new Date().toISOString();
  const later = (a, b) => (a || '') > (b || '');

  function canonical(val) {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) {
      return '[' + val.map((v) => (v === undefined || typeof v === 'function' || typeof v === 'symbol' ? 'null' : canonical(v))).join(',') + ']';
    }
    const keys = Object.keys(val).sort();
    const parts = [];
    for (const k of keys) {
      const v = val[k];
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      parts.push(JSON.stringify(k) + ':' + canonical(v));
    }
    return '{' + parts.join(',') + '}';
  }

  const sameData = (a, b) => canonical(a) === canonical(b);

  class SyncError extends Error {
    constructor(message, status) {
      super(message);
      this.name = 'SyncError';
      this.status = status;
    }
  }

  function ensure(data) {
    data.presets = data.presets || {};
    data.meta = data.meta || {};
    const m = data.meta;
    m.stamp = m.stamp || {};
    ['days', 'foods', 'weights', 'presets', 'done'].forEach((k) => { m.stamp[k] = m.stamp[k] || {}; });
    m.deleted = m.deleted || {};
    ['entries', 'foods', 'weights', 'presets'].forEach((k) => { m.deleted[k] = m.deleted[k] || {}; });
    m.notion = m.notion || {};
    ['foods', 'weights', 'entries', 'entrySv'].forEach((k) => { m.notion[k] = m.notion[k] || {}; });
    return data;
  }

  function touch(data, coll, id) {
    ensure(data);
    const t = now();
    if (coll === 'meta' && id === 'profile') data.meta.stamp.profile = t;
    else if (data.meta.stamp[coll]) {
      data.meta.stamp[coll][id] = t;
      if (coll === 'foods' || coll === 'weights' || coll === 'presets') delete data.meta.deleted[coll][id];
    }
  }

  function tomb(data, coll, id) {
    ensure(data);
    if (coll === 'foods' || coll === 'weights' || coll === 'presets') data.meta.deleted[coll][id] = now();
    if (coll === 'days') data.meta.stamp.days[id] = now();
  }

  /** Called by saveDay with the day before and after: stamps changed entries, records removed ones. */
  function dayChanged(data, date, before, after) {
    ensure(data);
    const t = now();
    const old = new Map((before.entries || []).map((e) => [e.id, JSON.stringify({ ...e, u: undefined })]));
    (after.entries || []).forEach((e) => {
      if (old.get(e.id) !== JSON.stringify({ ...e, u: undefined })) e.u = t;
    });
    const keep = new Set((after.entries || []).map((e) => e.id));
    (before.entries || []).forEach((e) => { if (!keep.has(e.id)) data.meta.deleted.entries[e.id] = t; });
    const bDone = before.done || {};
    const aDone = after.done || {};
    new Set([...Object.keys(bDone), ...Object.keys(aDone)]).forEach((m) => {
      if (!!bDone[m] !== !!aDone[m]) data.meta.stamp.done[date + ':' + m] = t;
    });
    data.meta.stamp.days[date] = t;
  }

  function mergeMax(a, b) {
    const out = { ...a };
    Object.entries(b || {}).forEach(([k, v]) => { if (later(v, out[k])) out[k] = v; });
    return out;
  }

  function merge(A, B) {
    const a = ensure(JSON.parse(JSON.stringify(A)));
    const b = ensure(JSON.parse(JSON.stringify(B)));
    const deleted = {
      entries: mergeMax(a.meta.deleted.entries, b.meta.deleted.entries),
      foods: mergeMax(a.meta.deleted.foods, b.meta.deleted.foods),
      weights: mergeMax(a.meta.deleted.weights, b.meta.deleted.weights),
      presets: mergeMax(a.meta.deleted.presets, b.meta.deleted.presets),
    };
    const stamp = {
      days: mergeMax(a.meta.stamp.days, b.meta.stamp.days),
      foods: mergeMax(a.meta.stamp.foods, b.meta.stamp.foods),
      weights: mergeMax(a.meta.stamp.weights, b.meta.stamp.weights),
      presets: mergeMax(a.meta.stamp.presets, b.meta.stamp.presets),
      done: mergeMax(a.meta.stamp.done, b.meta.stamp.done),
      profile: later(b.meta.stamp.profile, a.meta.stamp.profile) ? b.meta.stamp.profile : a.meta.stamp.profile,
    };
    const keyed = (coll) => {
      const out = {};
      new Set([...Object.keys(a[coll] || {}), ...Object.keys(b[coll] || {})]).forEach((k) => {
        const sa = a.meta.stamp[coll][k];
        const sb = b.meta.stamp[coll][k];
        const win = !(k in (a[coll] || {})) ? b[coll][k] : !(k in (b[coll] || {})) ? a[coll][k] : later(sb, sa) ? b[coll][k] : a[coll][k];
        const del = deleted[coll][k];
        if (win !== undefined && !(del && !later(stamp[coll][k], del))) out[k] = win;
      });
      return out;
    };
    const days = {};
    new Set([...Object.keys(a.days || {}), ...Object.keys(b.days || {})]).forEach((d) => {
      const da = (a.days || {})[d] || { date: d, entries: [], done: {} };
      const db = (b.days || {})[d] || { date: d, entries: [], done: {} };
      const byId = new Map();
      [...(da.entries || []), ...(db.entries || [])].forEach((e) => {
        if (deleted.entries[e.id] && !later(e.u, deleted.entries[e.id])) return;
        const have = byId.get(e.id);
        if (!have || later(e.u, have.u)) byId.set(e.id, e);
      });
      const done = {};
      const daDone = da.done || {};
      const dbDone = db.done || {};
      new Set([...Object.keys(daDone), ...Object.keys(dbDone)]).forEach((m) => {
        const dk = d + ':' + m;
        const sa = a.meta.stamp.done[dk];
        const sb = b.meta.stamp.done[dk];
        let val;
        if (sa || sb) {
          val = later(sb, sa) ? !!dbDone[m] : !!daDone[m];
        } else {
          const hasA = m in daDone;
          const hasB = m in dbDone;
          if (hasA && !hasB) val = !!daDone[m];
          else if (hasB && !hasA) val = !!dbDone[m];
          else val = later(b.meta.stamp.days[d], a.meta.stamp.days[d]) ? !!dbDone[m] : !!daDone[m];
        }
        if (val) done[m] = true;
      });
      days[d] = { date: d, entries: [...byId.values()], done };
    });
    const bNewerNotion = later(b.meta.notionSyncedAt, a.meta.notionSyncedAt);
    const notion = {};
    ['foods', 'weights', 'entries', 'entrySv'].forEach((k) => {
      notion[k] = bNewerNotion
        ? { ...a.meta.notion[k], ...b.meta.notion[k] }
        : { ...b.meta.notion[k], ...a.meta.notion[k] };
    });
    return {
      days,
      foods: keyed('foods'),
      weights: keyed('weights'),
      presets: keyed('presets'),
      profile: later(b.meta.stamp.profile, a.meta.stamp.profile) ? b.profile : a.profile || b.profile,
      meta: { stamp, deleted, notion, notionSyncedAt: bNewerNotion ? b.meta.notionSyncedAt : a.meta.notionSyncedAt },
    };
  }

  // ---------- GitHub gist ----------
  function fetchOpts(init = {}) {
    const opts = { cache: 'no-store', ...init };
    if (!opts.signal && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      opts.signal = AbortSignal.timeout(15000);
    }
    return opts;
  }

  async function gh(token, path, init = {}) {
    const method = (init.method || 'GET').toUpperCase();
    const res = await fetch(API + path, fetchOpts({
      ...init,
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'X-GitHub-Api-Version': '2022-11-28', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    }));
    if (res.status === 401) throw new SyncError('GitHub rejected the token.', 401);
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) throw new SyncError('GitHub returned ' + res.status + '.', res.status);
    if (res.status === 204) return null;
    return res.json();
  }

  function parseStoredToken(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed);
        return typeof obj?.token === 'string' ? obj.token.trim() : '';
      } catch {
        return '';
      }
    }
    return trimmed;
  }

  function readActionsToken() {
    try {
      for (const key of [ACTIONS_KEY, SHARED_ACTIONS_KEY, FOCUS_ACTIONS_KEY]) {
        const tok = parseStoredToken(localStorage.getItem(key));
        if (tok) return tok;
      }
    } catch { /* ignore */ }
    return '';
  }

  function saveActionsToken(token) {
    const trimmed = String(token || '').trim();
    try {
      if (trimmed) {
        localStorage.setItem(ACTIONS_KEY, trimmed);
        localStorage.setItem(SHARED_ACTIONS_KEY, trimmed);
      } else {
        localStorage.removeItem(ACTIONS_KEY);
        localStorage.removeItem(SHARED_ACTIONS_KEY);
      }
    } catch { /* ignore */ }
  }

  async function actionsReq(token, path, init = {}) {
    const res = await fetch(API + path, fetchOpts({
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + token,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    }));
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      throw new SyncError('Actions token needs "Actions: Read and write" for Ey3Three/macros (or all 4 repos).', res.status);
    }
    if (!res.ok) {
      throw new SyncError('GitHub Actions returned ' + res.status + '.', res.status);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  async function runNotionSync(actionsToken, onStatus, opts = {}) {
    const token = String(actionsToken || '').trim();
    if (!token) {
      throw new SyncError('Missing GitHub Actions token.', 401);
    }
    const pollIntervalMs = opts.pollIntervalMs ?? 3000;
    const timeoutMs = opts.timeoutMs ?? 120000;
    const runsPath = WORKFLOW_PATH + '/runs?event=workflow_dispatch&per_page=5';

    // Record latest existing workflow_dispatch run ID before dispatching (avoids clock-skew bugs).
    const before = await actionsReq(token, runsPath, { method: 'GET' });
    const beforeRuns = Array.isArray(before?.workflow_runs) ? before.workflow_runs : [];
    const prevId = beforeRuns.reduce((max, r) => Math.max(max, Number(r?.id) || 0), 0);

    if (onStatus) onStatus('Syncing Notion…');
    await actionsReq(token, WORKFLOW_PATH + '/dispatches', {
      method: 'POST',
      body: JSON.stringify({ ref: 'main' }),
    });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
      let data;
      try {
        data = await actionsReq(token, runsPath, { method: 'GET' });
      } catch (err) {
        if (err && (err.status === 401 || err.status === 403 || err.status === 404)) throw err;
        continue;
      }
      const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
      const match = runs.find((r) => (Number(r?.id) || 0) > prevId);
      if (match) {
        if (match.status === 'completed') {
          return match.conclusion === 'success';
        }
        if (onStatus) {
          onStatus(match.status === 'in_progress' ? 'Syncing Notion…' : 'Syncing Notion…');
        }
      }
    }
    throw new SyncError('Notion sync timed out. Check GitHub Actions.', 408);
  }
  async function findGist(token) {
    for (let page = 1; page <= 10; page++) {
      const gists = await gh(token, '/gists?per_page=100&page=' + page);
      if (!gists || !gists.length) return undefined;
      const hit = gists.find((g) => g.files && g.files[GIST_FILE]);
      if (hit) return hit.id;
    }
    return undefined;
  }
  async function readGist(token, id) {
    const g = await gh(token, '/gists/' + id);
    if (!g) return null;
    const f = g.files && g.files[GIST_FILE];
    if (!f) return null;
    let text;
    if (f.truncated) {
      const rawRes = await fetch(f.raw_url, fetchOpts());
      if (!rawRes.ok) throw new SyncError('Failed to fetch full gist file (' + rawRes.status + ').', rawRes.status);
      text = await rawRes.text();
    } else {
      text = f.content;
    }
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new SyncError('Remote gist file is not a valid JSON object.');
      }
      return parsed;
    } catch (err) {
      if (err instanceof SyncError) throw err;
      throw new SyncError('Remote gist file contains invalid JSON.');
    }
  }
  async function writeGist(token, id, data) {
    const files = { [GIST_FILE]: { content: JSON.stringify(data) } };
    if (id) { await gh(token, '/gists/' + id, { method: 'PATCH', body: JSON.stringify({ files }) }); return id; }
    const c = await gh(token, '/gists', { method: 'POST', body: JSON.stringify({ description: 'Macro Log (private, synced by the app)', public: false, files }) });
    return c.id;
  }

  // ---------- settings and saved tokens ----------
  const settings = () => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch { return {}; } };
  const saveSettings = (s) => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* ignore */ } };

  async function savedToken() {
    try {
      const j = JSON.parse(localStorage.getItem('yogaJourney.sync.v1') || '{}');
      if (j.token) return j.token;
      const f = JSON.parse(localStorage.getItem('focus.sync.v1') || '{}');
      if (f.token) return f.token;
    } catch { /* ignore */ }
    try {
      const dbs = indexedDB.databases ? await indexedDB.databases() : [];
      if (!dbs.some((d) => d.name === 'study')) return null;
      return await new Promise((resolve) => {
        const req = indexedDB.open('study');
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          const db = req.result;
          try {
            const g = db.transaction('kv', 'readonly').objectStore('kv').get('settings');
            g.onsuccess = () => { db.close(); resolve((g.result && g.result.gistToken) || null); };
            g.onerror = () => { db.close(); resolve(null); };
          } catch { db.close(); resolve(null); }
        };
      });
    } catch { return null; }
  }

  // ---------- runtime ----------
  let app = null;
  let busy = false;
  let notionBusy = false;
  let timer = null;
  let last = 0;
  let rev = 0;
  let pendingSync = false;

  function chip(text, ok) {
    const el = document.getElementById('storeChip');
    if (!el) return;
    el.classList.toggle('ok', !!ok);
    el.lastElementChild.textContent = text;
  }

  function showToast(msg) {
    if (app && typeof app.toast === 'function') {
      app.toast(msg);
      return;
    }
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    setTimeout(() => { el.hidden = true; }, 3200);
  }

  function setSyncBtnState(isBusy, label) {
    const btn = document.getElementById('syncBtn');
    if (btn) {
      btn.disabled = !!isBusy;
      btn.classList.toggle('syncing', !!isBusy);
      btn.textContent = label || (isBusy ? 'Syncing…' : 'Sync');
    }
    const targetBtn = document.getElementById('syncNotionBtn');
    if (targetBtn) {
      targetBtn.disabled = !!isBusy;
      targetBtn.textContent = isBusy ? 'Syncing Notion…' : 'Sync with Notion';
    }
  }

  function closeNotionSyncBar() {
    const bar = document.getElementById('notionSyncBar');
    if (!bar) return;
    bar.hidden = true;
    bar.innerHTML = '';
  }

  function openNotionSyncBar(errorMsg) {
    const bar = document.getElementById('notionSyncBar');
    if (!bar) return;
    const hasExisting = !!readActionsToken();
    bar.innerHTML =
      '<div class="sync-bar-head"><span class="eyebrow">Notion Two-Way Sync</span></div>' +
      (errorMsg ? '<div class="sync-bar-err" id="syncBarErr"></div>' : '') +
      '<p class="sync-bar-hint">Needs a fine-grained token with <b>Actions: Read and write</b> for <b>Ey3Three/macros</b> (tip: select focus, macros, Tracker &amp; study so one token works everywhere). <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">Create token ↗</a></p>' +
      '<div class="sync-bar-row">' +
      '<input type="password" id="actionsTokIn" autocomplete="off" placeholder="GitHub fine-grained token (Actions: Read &amp; write)" aria-label="GitHub Actions token">' +
      '<button class="btn sm" type="button" id="actionsTokSave">Save</button>' +
      '<button class="btn sm ghost" type="button" id="actionsTokCancel">Cancel</button>' +
      (hasExisting ? '<button class="btn link" type="button" id="actionsTokClear">Clear saved token</button>' : '') +
      '</div>';
    if (errorMsg) {
      const errEl = document.getElementById('syncBarErr');
      if (errEl) errEl.textContent = errorMsg;
    }
    bar.hidden = false;
    const input = document.getElementById('actionsTokIn');
    const saveBtn = document.getElementById('actionsTokSave');
    const cancelBtn = document.getElementById('actionsTokCancel');
    const clearBtn = document.getElementById('actionsTokClear');
    const doSave = () => {
      const val = String(input?.value || '').trim();
      if (!val) return;
      saveActionsToken(val);
      closeNotionSyncBar();
      renderSetup();
      syncWithNotion();
    };
    if (saveBtn) saveBtn.onclick = doSave;
    if (cancelBtn) cancelBtn.onclick = closeNotionSyncBar;
    if (clearBtn) {
      clearBtn.onclick = () => {
        saveActionsToken('');
        closeNotionSyncBar();
        renderSetup();
        showToast('Cleared saved Actions token.');
      };
    }
    if (input) {
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); doSave(); }
        if (ev.key === 'Escape') { ev.preventDefault(); closeNotionSyncBar(); }
      });
      input.focus();
    }
  }

  async function syncWithNotion() {
    if (notionBusy) return false;
    setSyncBtnState(true, 'Syncing…');
    try {
      await syncNow();
      const actionsToken = readActionsToken();
      if (!actionsToken) {
        setSyncBtnState(false, 'Sync');
        openNotionSyncBar();
        return false;
      }
      notionBusy = true;
      closeNotionSyncBar();
      chip('Syncing Notion…', false);
      setSyncBtnState(true, 'Syncing Notion…');
      const ok = await runNotionSync(actionsToken, (st) => chip(st, false));
      if (!ok) {
        chip('Notion sync failed', false);
        showToast('Notion sync did not succeed. Check GitHub Actions.');
        return false;
      }
      await syncNow();
      if (settings().token) {
        chip('Synced', true);
        showToast('Synced with Notion');
      } else {
        showToast('Notion synced · Add a Gist token on Targets to pull changes here.');
      }
      return true;
    } catch (err) {
      if (err && (err.status === 401 || err.status === 403 || err.status === 404)) {
        chip('Actions token needed', false);
        openNotionSyncBar(err.message);
      } else {
        chip('Notion sync error', false);
        showToast(err && err.message ? err.message : 'Notion sync failed.');
      }
      return false;
    } finally {
      notionBusy = false;
      setSyncBtnState(false, 'Sync');
    }
  }

  async function syncNow() {
    clearTimeout(timer);
    timer = null;
    const s = settings();
    if (!app) return;
    if (!s.token) { chip('This device only', false); return; }
    if (busy) { pendingSync = true; return; }
    busy = true;
    pendingSync = false;
    chip('Syncing…', false);
    try {
      let id = s.gistId;
      let remote = id ? await readGist(s.token, id) : null;
      if (!remote) { id = await findGist(s.token); remote = id ? await readGist(s.token, id) : null; }
      const snapRev = rev;
      const local = ensure(JSON.parse(JSON.stringify(app.data())));
      const merged = remote ? merge(local, remote) : local;
      if (!remote || !sameData(merged, remote)) id = await writeGist(s.token, id, merged);
      saveSettings({ ...settings(), gistId: id, lastSync: now() });
      if (rev !== snapRev) {
        const latestLocal = ensure(JSON.parse(JSON.stringify(app.data())));
        const remerged = merge(latestLocal, merged);
        if (!sameData(remerged, latestLocal)) app.apply(remerged);
        pendingSync = true;
      } else if (!sameData(merged, local)) {
        app.apply(merged);
      }
      last = Date.now();
      chip('Synced', true);
    } catch (err) {
      if (err && (err.status === 401 || err.status === 403)) {
        chip('Token rejected · check Sync', false);
      } else {
        chip('Saved here · sync later', false);
      }
    } finally {
      busy = false;
      if (pendingSync) {
        pendingSync = false;
        schedule();
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(syncNow, 2000);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function changed() {
    rev++;
    schedule();
  }

  function renderSetup() {
    const slot = document.getElementById('syncSetup');
    if (!slot) return;
    const s = settings();
    const hasActions = !!readActionsToken();
    if (s.token) {
      slot.innerHTML =
        '<p class="small muted" style="margin:0 0 8px">Syncing between devices through a private GitHub gist. Two-way Notion sync runs hourly or on demand via the Sync button.</p>' +
        '<div class="actions">' +
        '<button class="btn sm" type="button" id="syncNotionBtn">Sync with Notion</button>' +
        '<button class="btn sm ghost" type="button" id="syncNowBtn">Sync Gist</button>' +
        '<button class="btn link" type="button" id="actionsTokBtn">' + (hasActions ? 'Change Actions token' : 'Set Actions token') + '</button>' +
        '<button class="btn link" type="button" id="syncOff">Stop syncing on this device</button>' +
        '</div>';
      document.getElementById('syncNotionBtn').onclick = syncWithNotion;
      document.getElementById('syncNowBtn').onclick = syncNow;
      document.getElementById('actionsTokBtn').onclick = () => openNotionSyncBar();
      document.getElementById('syncOff').onclick = () => { saveSettings({}); renderSetup(); chip('This device only', false); };
      return;
    }
    slot.innerHTML = '<p class="small muted" style="margin:0 0 8px">Paste a GitHub token that has only the gist scope. It stays on this device.</p><div class="actions"><input type="password" id="tokIn" autocomplete="off" placeholder="GitHub token" style="width:220px" aria-label="GitHub token"><button class="btn sm" type="button" id="tokSave">Save</button><span id="tokFound"></span></div>';
    const save = (t) => {
      const trimmed = String(t || '').trim();
      if (!trimmed) return;
      saveSettings({ token: trimmed });
      renderSetup();
      syncNow();
    };
    document.getElementById('tokSave').onclick = () => save(document.getElementById('tokIn').value);
    savedToken().then((t) => {
      if (!t) return;
      const f = document.getElementById('tokFound');
      if (!f) return;
      f.innerHTML = '<button class="btn link" type="button">Use the token saved on this device</button>';
      f.firstChild.onclick = () => save(t);
    });
  }

  let listenersBound = false;

  window.MacroSync = {
    SyncError, ensure, touch, tomb, dayChanged, merge, canonical, sameData, gh, readGist,
    readActionsToken, saveActionsToken, runNotionSync, syncWithNotion,
    syncNow,
    changed,
    start(hooks, opts = {}) {
      clearTimeout(timer);
      timer = null;
      app = hooks;
      renderSetup();
      const headerSyncBtn = document.getElementById('syncBtn');
      if (headerSyncBtn) headerSyncBtn.onclick = syncWithNotion;
      if (opts.immediate !== false) syncNow();
      if (!listenersBound) {
        listenersBound = true;
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && Date.now() - last > 60000) syncNow();
          });
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('online', syncNow);
        }
      }
    },
  };

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
