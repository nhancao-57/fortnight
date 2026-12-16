'use strict';

let trackerAccount;

async function loadAccount(account) {
  if (!account || account.loading || account !== trackerAccount) return;
  account.loading = true;
  $('accountStatus').textContent = 'Loading tracker…';
  $('accountError').textContent = '';
  $('retryLoad').hidden = true;
  try {
    const row = await readCloud(account);
    if (account !== trackerAccount) return;
    const cloudData = row ? validate(row.data) : null;
    const draft = readDraft(account);
    account.revision = rowRevision(row);
    account.attemptedRevisions = new Set();
    account.pending = null;
    account.conflict = false;
    account.failed = false;
    account.ready = true;

    if (draft && draft.revision !== account.revision) {
      account.pending = { data: draft.data, revision: draft.revision };
      const attemptedRevisions = new Set(draft.attemptedRevisions);
      account.conflict = draft.baseRevision !== account.revision && !attemptedRevisions.has(account.revision);
      // Keep the original base for a conflicting draft when further local edits are saved.
      if (account.conflict) account.revision = draft.baseRevision;
      if (draft.baseRevision === account.revision) account.attemptedRevisions = attemptedRevisions;
      data = draft.data;
    } else if (cloudData) {
      data = cloudData;
      storeDraft(account);
    } else {
      const legacy = readLegacyData();
      const importLegacy = legacy && confirm(
        'Copy the tracker data saved in this browser to the signed-in account? Choose Cancel to start with an empty tracker.'
      );
      data = importLegacy ? legacy : emptyTrackerData();
    }

    initRoster(account);
    showPeriod(today());
    $('accountScreen').hidden = true;
    $('tracker').hidden = false;
    if (account.conflict) {
      showSaveStatus(account, 'Cloud copy changed. Export local edits before loading it.');
    } else if (account.pending) {
      void savePending(account);
    } else if (!row) {
      persist();
    } else {
      showSaveStatus(account, 'Synced to server');
    }
    void refreshHumanforce(account);
  } catch (error) {
    if (account !== trackerAccount) return;
    account.ready = false;
    $('accountStatus').textContent = '';
    $('accountError').textContent = error?.code === 'PGRST205' || error?.code === '42P01'
      ? 'Fortnight could not find its table in Supabase. Check the database setup and retry.'
      : 'Could not load the tracker. Check the connection and retry.';
    $('retryLoad').hidden = false;
  } finally {
    account.loading = false;
  }
}

function applySession(session) {
  const id = session?.user?.id;
  if (trackerAccount !== undefined && trackerAccount?.id === id) return;
  trackerAccount = id ? { id, draftKey: `${KEY}:draft:${id}`, dismissedShiftReminders: new Map() } : null;

  appMenu.open = false;
  $('tracker').hidden = true;
  $('tracker').inert = false;
  $('accountScreen').hidden = false;
  $('loginForm').hidden = Boolean(id);
  $('exitAccount').hidden = !id;
  $('exitAccount').disabled = false;
  $('signOut').disabled = false;
  $('retryLoad').hidden = true;
  $('accountError').textContent = '';
  $('accountStatus').textContent = '';
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('toast').hidden = true;
  pendingBackupImport = undefined;
  data = emptyTrackerData();
  activeShift = null;
  activeDate = null;
  activeRosterDraft = null;
  showPeriod(today());
  if (trackerAccount) void loadAccount(trackerAccount);
}

async function signOut() {
  const account = trackerAccount;
  if (!account || account.saving || account.signingOut) return;
  if (account.pending && !confirm('Some edits are awaiting a cloud save. Sign out anyway?')) return;
  const button = account.ready ? $('signOut') : $('exitAccount');
  account.signingOut = true;
  button.disabled = true;
  $('tracker').inert = true;
  try {
    const { error } = await cloud.auth.signOut({ scope: 'local' });
    if (error) throw error;
    if (account === trackerAccount) applySession(null);
  } catch {
    if (account === trackerAccount) {
      if (account.ready) toast('Could not sign out. Please try again.');
      else $('accountError').textContent = 'Could not sign out. Please try again.';
    }
  } finally {
    account.signingOut = false;
    if (account === trackerAccount) {
      button.disabled = false;
      $('tracker').inert = false;
    }
  }
}

function setPasswordVisibility(visible) {
  $('loginPassword').type = visible ? 'text' : 'password';
  $('togglePassword').textContent = visible ? 'Hide' : 'Show';
  $('togglePassword').setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
}

$('togglePassword').onclick = () => setPasswordVisibility($('loginPassword').type === 'password');

$('loginForm').onsubmit = async (event) => {
  event.preventDefault();
  $('accountError').textContent = '';
  const button = $('loginButton');
  button.disabled = true;
  button.textContent = 'Signing in…';
  try {
    const { data: auth, error } = await cloud.auth.signInWithPassword({
      email: $('loginEmail').value.trim(),
      password: $('loginPassword').value
    });
    if (error) throw error;
    applySession(auth.session);
  } catch (error) {
    $('accountError').textContent = error.code === 'invalid_credentials'
      ? 'Check the email address and password.'
      : 'Could not sign in. Check the connection and try again.';
  } finally {
    $('loginPassword').value = '';
    setPasswordVisibility(false);
    button.textContent = 'Sign in';
    button.disabled = false;
  }
};

$('loadCloud').onclick = async () => {
  const account = trackerAccount;
  if (!confirm('Replace the edits in this tab with the cloud copy?')) return;
  $('tracker').inert = true;
  try {
    const row = await readCloud(account);
    if (account !== trackerAccount) return;
    data = row ? validate(row.data) : emptyTrackerData();
    account.revision = rowRevision(row);
    account.pending = null;
    account.attemptedRevisions.clear();
    account.conflict = false;
    storeDraft(account);
    showPeriod(today());
    showSaveStatus(account, row ? 'Synced to server' : 'No cloud save yet');
  } catch {
    toast('Could not load the cloud copy. Unsynced edits are still in this tab.');
  } finally {
    if (account === trackerAccount) {
      $('tracker').inert = false;
      if (appMenu.open) appMenuToggle.focus();
    }
  }
};

$('retryLoad').onclick = () => void loadAccount(trackerAccount);
$('retrySave').onclick = () => {
  appMenuToggle.focus();
  void savePending(trackerAccount);
};
$('signOut').onclick = signOut;
$('exitAccount').onclick = signOut;
window.addEventListener('online', () => {
  const account = trackerAccount;
  if (account?.saving) account.retryWhenIdle = true;
  else void savePending(account);
});
window.addEventListener('beforeunload', (event) => {
  if (!trackerAccount?.pending) return;
  event.preventDefault();
  event.returnValue = '';
});

if (cloud) {
  cloud.auth.onAuthStateChange((event, session) => {
    if (['INITIAL_SESSION', 'SIGNED_IN', 'SIGNED_OUT'].includes(event)) {
      setTimeout(() => applySession(session), 0);
    }
  });
} else {
  $('accountStatus').textContent = '';
  $('accountError').textContent = 'Could not load Supabase. Check the connection and reload.';
}
