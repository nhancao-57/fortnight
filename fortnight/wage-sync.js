'use strict';

const cloudOrigin = 'https://hpmwothzhqgdevtrdviy.supabase.co';
const cloudPublishableKey = 'sb_publishable_TeHFWVzh52J7MMaMI-SW5w_gKeJqlu3';
// Do not start a session or restore saved credentials on an insecure HTTP page.
const cloud = globalThis.isSecureContext === false ? null : globalThis.supabase?.createClient(cloudOrigin, cloudPublishableKey, {
  auth: { detectSessionInUrl: false },
  global: { fetch: fetchCloudRequest }
});

async function fetchCloudRequest(input, init) {
  const request = input instanceof Request ? input : null;
  const url = new URL(request ? request.url : input);
  if (url.origin !== cloudOrigin || url.protocol !== 'https:' || url.username || url.password)
    throw Error('Unexpected cloud destination.');
  // Apply to auth, table, RPC and roster calls, including the very first request.
  init = { ...init, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' };
  const callerSignal = init.signal ?? request?.signal;
  if (typeof AbortSignal.timeout === 'function' && (!callerSignal || typeof AbortSignal.any === 'function')) {
    const timeout = AbortSignal.timeout(15000);
    init = { ...init, signal: callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout };
  }
  const response = await fetch(input, init);
  if ((response.status !== 400 && response.status !== 401) ||
      (typeof input !== 'string' && !(input instanceof URL)) ||
      !cloudPublishableKey.startsWith('sb_publishable_')) return response;

  if (![...trackerTables, 'financial_year_reports', 'financial_year_payments',
      'rpc/estimate_financial_year_tax']
      .some((t) => url.pathname === `/rest/v1/${t}`) ||
      url.searchParams.has('apikey')) return response;
  const error = await response.clone().json().catch(() => null);
  if (error?.message !== 'No API key found in request') return response;

  // The gateway rejected the request before it could reach the table.
  // Retry with only the public project key in the URL and keep the session token in the header.
  url.searchParams.set('apikey', cloudPublishableKey);
  return fetch(url, init);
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

async function readTable(account, table, year) {
  const rows = [];
  let expected;
  const order = {
    user_settings: ['user_id'], dismissed_roster_drafts: ['roster_event_id'],
    financial_year_reports: ['fy_start_year'], financial_year_payments: ['period_start', 'job_id']
  }[table] ?? ['id'];
  // Use the server count even when the project's row cap is below our page size.
  do {
    let query = cloud.from(table).select('*', { count: 'exact' }).eq('user_id', account.id);
    if (year != null) query = query.eq('fy_start_year', year);
    for (const column of order) query = query.order(column);
    const { data: page, count, error, status } = await query.range(rows.length, rows.length + 499);
    if (error) throw cloudRequestError(error, status);
    if (page.some(row => row.user_id !== account.id)) throw Error('Unexpected record owner.');
    if (expected !== undefined && count !== expected) throw Error('Tracker changed while loading.');
    expected = count;
    rows.push(...page);
    if (count == null ? page.length < 500 : rows.length === count) {
      rowMap(table, rows); // Reject repeated rows if an intervening edit moved a page boundary.
      return rows;
    }
    if (!page.length || rows.length > count) throw Error('Incomplete tracker response.');
  } while (true);
}

async function readCloud(account) {
  return Object.fromEntries(await Promise.all(trackerTables.map(async (t) => [t, await readTable(account, t)])));
}

function readDraft(account) {
  try {
    const draft = JSON.parse(sessionStorage.getItem(account.draftKey));
    if (draft?.base && !('tax_brackets' in draft.base)) {
      draft.base.tax_brackets = account.base.tax_brackets;
      draft.data.settings.taxBrackets = taxBracketsFromRows(account.base.tax_brackets);
    }
    // A draft from before pay dates were supported never edited those rows.
    if (draft?.base && !('job_pay_dates' in draft.base)) {
      draft.base.job_pay_dates = account.base.job_pay_dates;
      for (const job of draft.data.jobs) {
        job.payDates = Object.fromEntries(account.base.job_pay_dates
          .filter(row => row.job_id === job.id).map(row => [row.period_start, row.pay_date]));
      }
    }
    if (!draft || !trackerTables.every((t) => Array.isArray(draft.base?.[t]) &&
        draft.base[t].every((row) => row.user_id === account.id))) return null;
    // Like the cloud load, allow old conflicts while the user fixes them one by one.
    return { data: validate(draft.data, { allowExistingOverlaps: true }), base: draft.base };
  } catch {
    return null;
  }
}

function storeDraft(account) {
  try {
    if (!account.pending) sessionStorage.removeItem(account.draftKey);
    else sessionStorage.setItem(account.draftKey, JSON.stringify({ data: account.pending, base: account.base }));
  } catch {
    // Saving still works when tab storage is unavailable. Keep the draft in memory.
  }
}

function showSaveStatus(account, message) {
  const needsAttention = Boolean(account.failed || account.conflict);
  $('saveMessage').textContent = message;
  $('saveState').setAttribute('aria-busy', Boolean(account.saving));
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
  account.pending = structuredClone(data);
  storeDraft(account);
  if (account.conflict) {
    toast('Changes are local only. Open the app menu to resolve the sync conflict.');
    return;
  }
  void savePending(account);
}

// Compare only writable fields. Postgres returns seconds for TIME and generates
// hours, timestamps, versions and some UUIDs that are never part of an update.
function matchesRow(saved, wanted) {
  return Object.entries(wanted).every(([key, value]) => {
    const actual = key.endsWith('_time') && saved[key] ? saved[key].slice(0, 5) : saved[key];
    return actual === value;
  });
}

function rowMap(table, rows) {
  const map = new Map(rows.map((row) => [rowKey(table, row), row]));
  if (map.size !== rows.length) throw Error('Duplicate tracker record.');
  return map;
}

// If a response was lost, the server may already contain the attempted change.
// Never replay a stale draft over a different edit from another device.
function canResume(base, remote, wanted) {
  return trackerTables.every((table) => {
    const before = rowMap(table, base[table]);
    const after = rowMap(table, remote[table]);
    const target = rowMap(table, wanted[table]);
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(key), b = after.get(key), next = target.get(key);
      if (a && b && a.id === b.id && a.version === b.version && a.created_at === b.created_at) continue;
      if (b ? !next || !matchesRow(b, next) : next) return false;
    }
    return true;
  });
}

async function changeRow(account, table, prev, next) {
  let query;
  if (!prev) {
    query = cloud.from(table).insert(next);
  } else {
    query = (next ? cloud.from(table).update(next) : cloud.from(table).delete())
      .eq('user_id', account.id);
    if (prev.id) query = query.eq('id', prev.id);
    if (prev.version != null) query = query.eq('version', prev.version);
    if (table === 'dismissed_roster_drafts') {
      query = query.eq('source', prev.source).eq('roster_event_id', prev.roster_event_id);
    }
  }
  const { data: saved, error, status } = await query.select().maybeSingle();
  if (error?.code === '23P01' && table === 'shifts') {
    account.conflict = true;
    account.overlap = true;
    return;
  }
  if (error && !['23505', 'PGRST116'].includes(error.code)) throw cloudRequestError(error, status);
  if (!saved || error || saved.user_id !== account.id) {
    account.conflict = true;
    return;
  }
  const rows = account.base[table];
  if (prev) rows.splice(rows.indexOf(prev), 1);
  if (next) rows.push(saved);
  storeDraft(account);
}

function planChanges(base, wanted) {
  const changes = {};
  for (const table of trackerTables) {
    const before = rowMap(table, base[table]);
    const after = rowMap(table, wanted[table]);
    const remove = [], save = [];
    for (const [key, row] of before) if (!after.has(key)) remove.push([row, null]);
    for (const [key, row] of after) {
      const prev = before.get(key);
      if (!prev || !matchesRow(prev, row)) save.push([prev, row]);
    }
    changes[table] = { remove, save };
  }
  // Release old roster IDs before a restore. Save shifts before their overrides
  // so a rejected shift cannot change the rate for other shifts on that date.
  const steps = [
    ['shifts', 'remove'],
    ...['user_settings', 'jobs', 'job_pay_rates', 'shifts', 'rate_overrides', 'job_pay_dates',
      'course_breaks', 'dismissed_roster_drafts', 'tax_brackets'].map((table) => [table, 'save']),
    ...['rate_overrides', 'job_pay_dates', 'job_pay_rates', 'jobs', 'course_breaks', 'dismissed_roster_drafts',
      'tax_brackets']
      .map((table) => [table, 'remove'])
  ];
  return steps.flatMap(([table, action]) =>
    changes[table][action].map(([prev, next]) => ({ table, prev, next })));
}

async function writeCloud(account, model) {
  const wanted = toRows(account.id, model);
  let changes = planChanges(account.base, wanted);
  // An override-only edit also depends on the shift that opened the editor.
  // Check the starting state before any related writes, then keep per-row
  // version filters to catch races after this read.
  if (account.recheck || changes.length > 1 || ['rate_overrides', 'tax_brackets'].includes(changes[0]?.table)) {
    const remote = await readCloud(account);
    if (!canResume(account.base, remote, wanted)) {
      account.conflict = true;
      return;
    }
    account.base = remote;
    account.recheck = false;
    changes = planChanges(remote, wanted);
  }
  for (const { table, prev, next } of changes) {
    if (account !== trackerAccount || account.conflict) return;
    await changeRow(account, table, prev, next);
  }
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
      await writeCloud(account, attempt);
      if (account !== trackerAccount || account.conflict) break;
      if (account.pending === attempt) account.pending = null;
      storeDraft(account);
    }
  } catch (error) {
    account.failed = true;
    account.recheck = true;
    failureMessage = saveFailureMessage(error);
  } finally {
    account.saving = false;
    const retry = account.retryWhenIdle && account.failed;
    account.retryWhenIdle = false;
    if (account === trackerAccount) {
      $('signOut').disabled = false;
      if ($('reportsDialog').open) void loadReports();
      if (retry) void savePending(account);
      else {
        const message = account.overlap ? 'Another worked shift overlaps these times. Export local edits before loading the cloud copy.'
          : account.conflict ? 'Cloud copy changed. Export local edits before loading it.'
          : failureMessage ?? 'Synced to server';
        showSaveStatus(account, message);
      }
    }
  }
}
