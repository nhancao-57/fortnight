'use strict';

const cloudOrigin = 'https://hpmwothzhqgdevtrdviy.supabase.co';
const cloudPublishableKey = 'sb_publishable_TeHFWVzh52J7MMaMI-SW5w_gKeJqlu3';
const cloudTableName = 'fortnight_state';
const cloud = globalThis.supabase?.createClient(cloudOrigin, cloudPublishableKey, {
  auth: { detectSessionInUrl: false },
  global: { fetch: fetchCloudRequest }
});
const revisionPath = 'data->>_syncRevision';

async function fetchCloudRequest(input, init) {
  const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : null);
  if (typeof AbortSignal.timeout === 'function' && (!callerSignal || typeof AbortSignal.any === 'function')) {
    const timeout = AbortSignal.timeout(15000);
    init = { ...init, signal: callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout };
  }
  const response = await fetch(input, init);
  if ((response.status !== 400 && response.status !== 401) ||
      (typeof input !== 'string' && !(input instanceof URL)) ||
      !cloudPublishableKey.startsWith('sb_publishable_')) return response;

  const url = new URL(input);
  if (url.origin !== cloudOrigin || url.pathname !== `/rest/v1/${cloudTableName}` ||
      url.searchParams.has('apikey')) return response;
  const error = await response.clone().json().catch(() => null);
  if (error?.message !== 'No API key found in request') return response;

  // The gateway rejected the request before it could reach the table.
  // Retry with only the public project key in the URL and keep the session token in the header.
  url.searchParams.set('apikey', cloudPublishableKey);
  return fetch(url, { ...init, redirect: 'error' });
}

function cloudTable() {
  return cloud.from(cloudTableName);
}

function cloudRequestError(error, status) {
  return Object.assign(new Error(error.message), { code: error.code, status });
}

function saveFailureMessage(error) {
  const details = [];
  if (error?.status > 0) details.push(`HTTP ${error.status}`);
  if (typeof error?.code === 'string' && /^(?:[A-Z0-9]{5}|PGRST\d{3})$/.test(error.code)) {
    details.push(error.code);
  }
  if (error?.status === 0) details.push('network request failed');
  if (error?.message === 'No API key found in request') details.push('API key header missing');
  const suffix = details.length ? ` (${details.join(' · ')})` : '';
  return `Cloud save failed${suffix}. Unsynced edits are still in this tab.`;
}

async function readCloud(account) {
  const { data: row, error, status } = await cloudTable()
    .select('data')
    .eq('user_id', account.id)
    .maybeSingle();
  if (error) throw cloudRequestError(error, status);
  return row;
}

function rowRevision(row) {
  // An existing row without a revision can be loaded and upgraded on its next save.
  return row ? row.data._syncRevision ?? null : undefined;
}

function readLegacyData() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? validate(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function readDraft(account) {
  try {
    const draft = JSON.parse(sessionStorage.getItem(account.draftKey));
    if (!draft) return null;
    if (typeof draft.revision !== 'string' || !draft.revision ||
        (draft.baseRevision != null && (typeof draft.baseRevision !== 'string' || !draft.baseRevision))) return null;
    const attemptedRevisions = Array.isArray(draft.attemptedRevisions)
      ? draft.attemptedRevisions
      : [draft.attemptedRevision];
    return {
      revision: draft.revision,
      baseRevision: draft.baseRevision,
      data: validate(draft.data),
      attemptedRevisions: attemptedRevisions.filter((revision) => typeof revision === 'string' && revision)
    };
  } catch {
    return null;
  }
}

function storeDraft(account) {
  try {
    if (!account.pending) {
      sessionStorage.removeItem(account.draftKey);
      return;
    }
    sessionStorage.setItem(account.draftKey, JSON.stringify({
      ...account.pending,
      baseRevision: account.revision,
      attemptedRevisions: [...account.attemptedRevisions]
    }));
  } catch {
    // Saving still works when tab storage is unavailable. Keep the draft in memory.
  }
}

function showSaveStatus(account, message) {
  const needsAttention = Boolean(account.failed || account.conflict);
  $('saveState').textContent = message;
  $('saveState').classList.toggle('warn', needsAttention);
  appMenuToggle.classList.toggle('has-sync-warning', needsAttention);
  appMenuToggle.setAttribute('aria-label', needsAttention ? 'App menu, sync needs attention' : 'App menu');
  $('retrySave').hidden = !account.failed || account.conflict || account.saving;
  $('loadCloud').hidden = !account.conflict;
  if (needsAttention && !appMenu.open) toast('Sync needs attention. Open the app menu.');
}

function persist() {
  const account = trackerAccount;
  if (!account?.ready) return;
  account.pending = {
    data: structuredClone(data),
    revision: Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, '0')).join('')
  };
  storeDraft(account);
  void savePending(account);
}

async function writeCloud(account, draft) {
  const originalJob = draft.data.jobs.find((job) => job.id === originalJobId);
  const payload = {
    ...draft.data,
    // The existing database check still requires the legacy top-level map.
    rateOverrides: originalJob?.rateOverrides ?? {},
    _syncRevision: draft.revision
  };
  if (account.revision === undefined) {
    const { error, status } = await cloudTable().insert({ user_id: account.id, data: payload });
    if (!error) return true;
    if (error.code !== '23505') throw cloudRequestError(error, status);
  } else {
    let query = cloudTable().update({ data: payload }).eq('user_id', account.id);
    query = account.revision === null
      ? query.is(revisionPath, null)
      : query.eq(revisionPath, account.revision);
    const { data: row, error, status } = await query.select('user_id').maybeSingle();
    if (error) throw cloudRequestError(error, status);
    if (row) return true;
  }
  return false;
}

async function savePending(account) {
  if (!account?.pending || account.saving || account.conflict || account.signingOut || account !== trackerAccount) return;
  account.saving = true;
  account.failed = false;
  let failureMessage;
  $('signOut').disabled = true;
  showSaveStatus(account, 'Syncing…');
  try {
    while (account.pending && account === trackerAccount) {
      const attempt = account.pending;
      account.attemptedRevisions.add(attempt.revision);
      storeDraft(account);
      const saved = await writeCloud(account, attempt);
      if (account !== trackerAccount) return;
      // A previous request from this tab may have reached the server after the tab reloaded.
      const revision = saved ? attempt.revision : rowRevision(await readCloud(account));
      if (account !== trackerAccount) return;
      if (!account.attemptedRevisions.has(revision)) {
        account.conflict = true;
        break;
      }
      account.revision = revision;
      account.attemptedRevisions.clear();
      if (account.pending.revision === revision) account.pending = null;
      storeDraft(account);
    }
  } catch (error) {
    account.failed = true;
    failureMessage = saveFailureMessage(error);
  } finally {
    account.saving = false;
    const retry = account.retryWhenIdle && account.failed;
    account.retryWhenIdle = false;
    if (account === trackerAccount) {
      $('signOut').disabled = false;
      if (retry) void savePending(account);
      else {
        const message = account.conflict ? 'Cloud copy changed. Export local edits before loading it.'
          : failureMessage ?? 'Synced to server';
        showSaveStatus(account, message);
      }
    }
  }
}
