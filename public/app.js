const $ = id => document.getElementById(id);
const esc = value =>
  String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const SCOPES = [
  ['addons', 'add-ons'],
  ['library', 'library'],
  ['progress', 'continue watching'],
  ['watched', 'watched'],
  ['collections', 'lists'],
];
const KIND = { stremio: 'stremio', nuvio: 'nuvio' };

let state = { accounts: [], syncs: [], authRequired: false, authed: true };
let pendingProfiles = null;
let editingSync = null;
let openReports = new Set();
let sourceAddons = [];
let addonExcluded = new Set();
let addonRequest = 0;
let addonPickFailed = false;
const cinemetaStates = new Map();
const cinemetaLoading = new Set();

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && data.error === 'sign in first') showGate();
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function toast(message, bad = false) {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast show${bad ? ' bad' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.className = 'toast'), bad ? 6000 : 2600);
}

const normAddon = url =>
  String(url || '')
    .trim()
    .replace(/^stremio:\/\//i, 'https://')
    .replace(/\/+$/, '')
    .toLowerCase();

const ago = ts => {
  if (!ts) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

const countText = counts => {
  const parts = [];
  for (const [key, n] of Object.entries(counts || {})) if (n) parts.push(`${key} +${n}`);
  return parts.length ? parts.join(' · ') : 'nothing new';
};

// ---------- render ----------

function showGate() {
  $('gate').hidden = false;
  $('dash').hidden = true;
}

function render() {
  const gated = state.authRequired && !state.authed;
  $('gate').hidden = !gated;
  $('dash').hidden = gated;
  $('sign-out').hidden = !state.authRequired;
  $('led').className = `led${state.syncs.some(s => s.running) ? ' on' : ''}`;
  if (gated) return;

  renderAccounts();
  renderSyncs();
}

function renderAccounts() {
  const list = $('account-list');
  $('account-hint').textContent = state.accounts.length ? `${state.accounts.length} connected` : '';
  $('accounts-empty').hidden = state.accounts.length > 0;
  list.innerHTML = state.accounts
    .map(
      a => `<li class="account" data-id="${esc(a.id)}">
        <span class="badge">${esc(a.kind)}</span>
        <span class="account-grow">
          <span class="account-name">${esc(a.label)}</span>
          <span class="account-mail">${esc(
            a.profileIndex
              ? `${a.email} · profile ${a.profileName || a.profileIndex}${a.usesPrimaryAddons && a.profileIndex !== 1 ? ' · shared add-ons' : ''}`
              : a.label === a.email
                ? ''
                : a.email,
          )}</span>
        </span>
        ${a.kind === 'stremio' ? '<button class="mini" data-cinemeta aria-pressed="false" hidden>cinemeta</button>' : ''}
        <button class="x" data-remove title="remove">×</button>
      </li>`,
    )
    .join('');

  list.querySelectorAll('[data-cinemeta]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.closest('.account').dataset.id;
      const current = cinemetaStates.get(id);
      if (!current || !current.found) return;
      btn.disabled = true;
      try {
        const next = await api(`/api/accounts/${id}/cinemeta`, {
          method: 'POST',
          body: { disabled: !current.disabled },
        });
        cinemetaStates.set(id, next);
        paintCinemeta();
        toast(next.disabled ? 'cinemeta off' : 'cinemeta on');
      } catch (e) {
        toast(e.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  });
  for (const a of state.accounts) if (a.kind === 'stremio') loadCinemeta(a.id);
  paintCinemeta();

  list.querySelectorAll('[data-remove]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.closest('.account').dataset.id;
      const account = state.accounts.find(a => a.id === id);
      if (!confirm(`remove ${account?.label || 'account'}?`)) return;
      try {
        await api(`/api/accounts/${id}`, { method: 'DELETE' });
        await load();
        toast('removed');
      } catch (e) {
        toast(e.message, true);
      }
    });
  });
}

async function loadCinemeta(accountId) {
  if (cinemetaStates.has(accountId) || cinemetaLoading.has(accountId)) return;
  cinemetaLoading.add(accountId);
  try {
    cinemetaStates.set(accountId, await api(`/api/accounts/${accountId}/cinemeta`));
  } catch {
    cinemetaStates.set(accountId, null);
  } finally {
    cinemetaLoading.delete(accountId);
  }
  paintCinemeta();
}

function paintCinemeta() {
  document.querySelectorAll('.account [data-cinemeta]').forEach(btn => {
    const id = btn.closest('.account').dataset.id;
    const state = cinemetaStates.get(id);
    if (state === undefined) return;
    if (!state || !state.found) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    btn.textContent = state.disabled ? 'cinemeta off' : 'cinemeta on';
    btn.setAttribute('aria-pressed', String(state.disabled));
  });
}

const intervalText = min => (!min ? 'manual' : min < 60 ? `every ${min} min` : min < 1440 ? `every ${min / 60} h` : `every ${min / 1440} d`);

function renderSyncs() {
  const list = $('sync-list');
  $('syncs-empty').hidden = state.syncs.length > 0;
  list.innerHTML = state.syncs
    .map(sync => {
      const src = sync.source;
      const scopes = SCOPES.map(
        ([key, label]) => `<span class="scope ${sync.scopes.includes(key) ? 'on' : 'off'}">${label}</span>`,
      ).join('');
      const last = sync.last;
      const failed = last && !last.ok;
      const targets = sync.targets
        .map(t => `<span class="tgt"><b>${esc(t.label)}</b>${t.kind === 'unknown' ? '' : ` · ${esc(t.kind)}`}</span>`)
        .join('');
      const report = renderReport(sync);
      return `<article class="sync ${sync.enabled ? '' : 'off'} ${failed ? 'failed' : ''}" data-id="${esc(sync.id)}">
        <div class="sync-top">
          <div class="route">
            <span class="src">${esc(src?.kind || '?')} · ${esc(src?.label || 'missing')}</span>
            <span class="arrow">→</span>
            ${targets}
          </div>
          <div class="sync-actions">
            <button class="btn ghost" data-run ${sync.running ? 'disabled' : ''}>${sync.running ? 'syncing' : 'sync now'}</button>
            <button class="btn ghost" data-edit>edit</button>
            <button class="x" data-del title="delete">×</button>
          </div>
        </div>
        <div class="sync-meta">
          <span class="scopes">${scopes}</span>
          ${sync.mirror ? '<span class="flag">mirror</span>' : ''}
          ${sync.addonExclude?.length ? `<span class="flag">−${sync.addonExclude.length} add-ons</span>` : ''}
          <span>${intervalText(sync.intervalMin)}</span>
          <span class="last" data-toggle>${last ? `${ago(last.finishedAt)} · ${last.ok ? 'ok' : 'failed'}` : 'never run'}</span>
        </div>
        ${report}
      </article>`;
    })
    .join('');

  list.querySelectorAll('.sync').forEach(card => {
    const id = card.dataset.id;
    const sync = state.syncs.find(s => s.id === id);
    card.querySelector('[data-run]').addEventListener('click', event => runSync(sync, event.currentTarget));
    card.querySelector('[data-edit]').addEventListener('click', () => openSyncDialog(sync));
    card.querySelector('[data-del]').addEventListener('click', async () => {
      if (!confirm('delete this sync?')) return;
      try {
        await api(`/api/syncs/${id}`, { method: 'DELETE' });
        await load();
        toast('deleted');
      } catch (e) {
        toast(e.message, true);
      }
    });
    const toggle = card.querySelector('[data-toggle]');
    toggle.addEventListener('click', () => {
      const report = card.querySelector('.report');
      if (!report) return;
      report.hidden = !report.hidden;
      if (report.hidden) openReports.delete(id);
      else openReports.add(id);
    });
    const report = card.querySelector('.report');
    if (report && !openReports.has(id)) report.hidden = true;
  });
}

function renderReport(sync) {
  const last = sync.last;
  if (!last) return '';
  const lines = (last.targets || [])
    .map(t => {
      if (!t.ok) return `<div class="fail">${esc(t.label)} · ${esc(t.error || 'failed')}</div>`;
      const removed = Object.entries(t.removed || {}).filter(([, n]) => n).map(([k, n]) => `−${n} ${k}`);
      const notes = [countText(t.counts), ...removed, t.skipped?.length ? `${t.skipped.length} skipped` : ''].filter(Boolean).join(' · ');
      const skipped = (t.skipped || [])
        .slice(0, 6)
        .map(s => `  ${s.what}: ${s.reason}`)
        .join('\n');
      return `<div class="t"><div class="t-head">${esc(t.label)} · ${esc(notes)}</div>${skipped ? `<div class="t-body">${esc(skipped)}</div>` : ''}</div>`;
    })
    .join('');
  const error = last.error ? `<div class="fail">${esc(last.error)}</div>` : '';
  return `<div class="report" hidden>
    <div class="when">${new Date(last.finishedAt).toLocaleString()} · ${Math.round((last.finishedAt - last.startedAt) / 1000)}s</div>
    ${error}${lines}
  </div>`;
}

async function runSync(sync, button) {
  if (!sync) return;
  button.disabled = true;
  button.textContent = 'syncing';
  openReports.add(sync.id);
  try {
    const report = await api(`/api/syncs/${sync.id}/run`, { method: 'POST' });
    const failed = report.targets?.filter(t => !t.ok) || [];
    const copied = report.targets?.reduce((n, t) => n + Object.values(t.counts || {}).reduce((a, b) => a + b, 0), 0) || 0;
    toast(failed.length ? `${failed.length} target(s) failed` : copied ? `${copied} item(s) copied` : 'already in sync', !report.ok);
  } catch (e) {
    toast(e.message, true);
  }
  await load();
}

// ---------- account dialog ----------

const accountDialog = $('account-dialog');
const accountForm = $('account-form');

function setKindFields(useToken = !$('token-fields').hidden) {
  const kind = accountForm.querySelector('input[name=kind]:checked').value;
  $('cred-fields').hidden = kind === 'stremio' && useToken;
  $('token-fields').hidden = kind !== 'stremio' || !useToken;
  accountForm.email.required = !(kind === 'stremio' && useToken);
  accountForm.password.required = !(kind === 'stremio' && useToken);
  accountForm.token.required = kind === 'stremio' && useToken;
}

$('use-token').addEventListener('click', () => {
  setKindFields(true);
  $('token-fields').querySelector('input').focus();
});

$('use-password').addEventListener('click', () => {
  setKindFields(false);
});

accountForm.querySelectorAll('input[name=kind]').forEach(input => input.addEventListener('change', () => setKindFields()));

$('open-account').addEventListener('click', () => {
  accountForm.reset();
  pendingProfiles = null;
  $('profile-step').hidden = true;
  $('account-error').hidden = true;
  $('account-submit').textContent = 'add';
  $('token-fields').hidden = true;
  setKindFields(false);
  accountDialog.showModal();
});

accountForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (event.submitter?.value === 'cancel') return accountDialog.close();
  const form = new FormData(accountForm);
  const kind = form.get('kind');
  const payload = { kind, email: String(form.get('email') || '').trim(), password: String(form.get('password') || '') };
  if (kind === 'stremio' && !$('token-fields').hidden) payload.token = String(form.get('token') || '').trim();
  if (pendingProfiles) {
    const picked = [...$('profile-list').querySelectorAll('input:checked')].map(i => Number(i.value));
    if (!picked.length) return showFormError('account-error', 'pick at least one profile');
    payload.profileIndexes = picked;
  }
  $('account-submit').disabled = true;
  $('account-error').hidden = true;
  try {
    const result = await api('/api/accounts', { method: 'POST', body: payload });
    if (result.needsProfiles) {
      pendingProfiles = result;
      $('profile-list').innerHTML = result.profiles
        .map(
          (p, i) => `<label class="choice"><input type="checkbox" value="${p.index}" ${i === 0 ? 'checked' : ''}>
            <span class="who">${esc(p.name)} <small>profile ${p.index}${p.usesPrimaryAddons ? ' · uses main add-ons' : ''}</small></span></label>`,
        )
        .join('');
      $('profile-step').hidden = false;
      $('account-submit').textContent = 'add profiles';
      return;
    }
    accountDialog.close();
    await load();
    toast('account added');
  } catch (e) {
    showFormError('account-error', e.message);
  } finally {
    $('account-submit').disabled = false;
  }
});

function showFormError(id, message) {
  const el = $(id);
  el.textContent = message;
  el.hidden = false;
}

// ---------- sync dialog ----------

const syncDialog = $('sync-dialog');
const syncForm = $('sync-form');

function accountOption(a) {
  const sub = a.profileIndex ? a.email : a.label === a.email ? '' : a.email;
  return `${esc(a.label)}${sub ? ` <small>${esc(sub)}</small>` : ''}`;
}

function fillSyncDialog(sync) {
  editingSync = sync;
  $('sync-title').textContent = sync ? 'edit sync' : 'sync';
  $('sync-submit').textContent = sync ? 'save' : 'create';
  $('sync-error').hidden = true;

  const accounts = state.accounts;
  const sourceId = sync?.sourceId || accounts[0]?.id;
  $('source-choices').innerHTML = accounts
    .map(
      a => `<label class="choice ${a.id === sourceId ? 'checked' : ''}" data-id="${esc(a.id)}">
        <input type="radio" name="source" value="${esc(a.id)}" ${a.id === sourceId ? 'checked' : ''}>
        <span class="kind">${esc(a.kind)}</span><span class="who">${accountOption(a)}</span></label>`,
    )
    .join('');
  $('target-choices').innerHTML = accounts
    .map(a => {
      const checked = sync?.targetIds.includes(a.id) ?? false;
      return `<label class="choice ${checked ? 'checked' : ''}" data-id="${esc(a.id)}">
        <input type="checkbox" name="target" value="${esc(a.id)}" ${checked ? 'checked' : ''}>
        <span class="kind">${esc(a.kind)}</span><span class="who">${accountOption(a)}</span></label>`;
    })
    .join('');

  const picked = sync?.scopes || ['addons', 'library', 'progress', 'watched'];
  $('scope-choices').innerHTML = SCOPES.map(
    ([key, label]) => `<button type="button" class="toggle" data-scope="${key}" aria-pressed="${picked.includes(key)}">${label}</button>`,
  ).join('');

  syncForm.mirror.checked = sync?.mirror ?? false;
  syncForm.intervalMin.value = String(sync?.intervalMin ?? 0);
  if (![...syncForm.intervalMin.options].some(o => o.value === String(sync?.intervalMin ?? 0)))
    syncForm.intervalMin.value = '0';

  syncDialog.showModal();
  syncDialog.querySelectorAll('.toggle').forEach(btn =>
    btn.addEventListener('click', () => {
      btn.setAttribute('aria-pressed', btn.getAttribute('aria-pressed') !== 'true');
      if (btn.dataset.scope === 'addons') $('addon-pick').hidden = btn.getAttribute('aria-pressed') !== 'true';
    }),
  );
  const refreshTargets = () => {
    const source = $('source-choices').querySelector('input:checked')?.value;
    $('target-choices')
      .querySelectorAll('.choice')
      .forEach(choice => {
        const input = choice.querySelector('input');
        const same = input.value === source;
        choice.classList.toggle('disabled', same);
        if (same) input.checked = false;
        input.disabled = same;
      });
  };
  $('source-choices').onchange = () => {
    refreshTargets();
    loadSourceAddons($('source-choices').querySelector('input:checked')?.value, []);
  };
  $('target-choices').onchange = event => {
    const label = event.target.closest('.choice');
    if (label) label.classList.toggle('checked', event.target.checked);
  };
  refreshTargets();
  $('addon-pick').hidden = !scopePressed('addons');
  loadSourceAddons(sourceId, sync?.addonExclude ?? []);

  if (!accounts.length) showFormError('sync-error', 'connect an account first');
}

const scopePressed = key => !!$('scope-choices').querySelector(`.toggle[data-scope="${key}"][aria-pressed="true"]`);

async function loadSourceAddons(sourceId, excluded) {
  const box = $('addon-pick-list');
  const seq = ++addonRequest;
  sourceAddons = [];
  addonPickFailed = false;
  addonExcluded = new Set((excluded || []).map(normAddon));
  if (!sourceId) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = '<p class="hint">loading…</p>';
  try {
    const data = await api(`/api/accounts/${sourceId}/addons`);
    if (seq !== addonRequest) return;
    sourceAddons = (data.addons || []).slice().sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    renderAddonPick();
  } catch (e) {
    if (seq !== addonRequest) return;
    addonPickFailed = true;
    box.innerHTML = `<p class="hint">${esc(e.message)}</p>`;
  }
}

function renderAddonPick() {
  const box = $('addon-pick-list');
  if (!sourceAddons.length) {
    box.innerHTML = '<p class="hint">no add-ons on this account</p>';
    return;
  }
  box.innerHTML = sourceAddons
    .map(
      a => `<label class="check"><input type="checkbox" data-url="${esc(a.manifestUrl)}" ${
        addonExcluded.has(normAddon(a.manifestUrl)) ? '' : 'checked'
      }><span>${esc(a.name || a.manifestUrl)}</span></label>`,
    )
    .join('');
}

$('open-sync').addEventListener('click', () => {
  if (!state.accounts.length) return toast('connect an account first', true);
  fillSyncDialog(null);
});

function openSyncDialog(sync) {
  fillSyncDialog(sync);
}

syncForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (event.submitter?.value === 'cancel') return syncDialog.close();
  const source = $('source-choices').querySelector('input:checked')?.value;
  const targets = [...$('target-choices').querySelectorAll('input:checked')].map(i => i.value);
  const scopes = [...$('scope-choices').querySelectorAll('.toggle[aria-pressed="true"]')].map(b => b.dataset.scope);
  if (!source) return showFormError('sync-error', 'pick a source');
  if (!targets.length) return showFormError('sync-error', 'pick at least one target');
  if (!scopes.length) return showFormError('sync-error', 'pick at least one thing to copy');
  const picked = [...$('addon-pick-list').querySelectorAll('input[data-url]')];
  const addonExclude = picked.filter(i => !i.checked).map(i => i.dataset.url);
  const payload = {
    sourceId: source,
    targetIds: targets,
    scopes,
    addonExclude: scopes.includes('addons') && !addonPickFailed ? addonExclude : (editingSync?.addonExclude ?? []),
    mirror: syncForm.mirror.checked,
    intervalMin: Number(syncForm.intervalMin.value),
    enabled: true,
  };
  $('sync-submit').disabled = true;
  try {
    if (editingSync) await api(`/api/syncs/${editingSync.id}`, { method: 'PATCH', body: payload });
    else await api('/api/syncs', { method: 'POST', body: payload });
    syncDialog.close();
    await load();
    toast(editingSync ? 'saved' : 'sync created');
  } catch (e) {
    showFormError('sync-error', e.message);
  } finally {
    $('sync-submit').disabled = false;
  }
});

// ---------- boot ----------

$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const password = new FormData(event.target).get('password');
  try {
    await api('/api/login', { method: 'POST', body: { password } });
    await load();
  } catch (e) {
    toast(e.message, true);
  }
});

$('sign-out').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  await load();
});

async function load() {
  try {
    const data = await api('/api/state');
    state = data;
    render();
  } catch (e) {
    toast(e.message, true);
  }
}

load();
setInterval(() => {
  if (document.hidden) return;
  load();
}, 15000);
