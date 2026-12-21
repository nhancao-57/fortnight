'use strict';

let trackerAccount;

async function loadAccount(account) {
  if (!account || account.loading || account !== trackerAccount) return;
  account.loading = true;
  $('accountStatus').textContent = 'Loading tracker…';
  $('accountError').textContent = '';
  $('retryLoad').hidden = true;
  try {
    const rows = await readCloud(account);
    if (account !== trackerAccount) return;
    account.base = rows;
    const draft = readDraft(account);
    account.pending = draft?.data ?? null;
    account.conflict = Boolean(draft && !canResume(draft.base, rows, toRows(account.id, draft.data)));
    if (account.conflict) account.base = draft.base;
    account.failed = false;
    data = draft?.data ?? fromRows(rows);
    account.ready = true;

    initRoster(account);
    showPeriod(today());
    $('accountScreen').hidden = true;
    $('tracker').hidden = false;
    if (account.conflict) {
      showSaveStatus(account, 'Cloud copy changed. Export local edits before loading it.');
    } else if (account.pending) {
      void savePending(account);
    } else if (!rows.user_settings.length) {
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
      ? 'Fortnight could not find the tracker tables in Supabase. Check the database setup and retry.'
      : 'Could not load the tracker. Check the connection and retry.';
    $('retryLoad').hidden = false;
  } finally {
    account.loading = false;
  }
}

function applySession(session) {
  const id = session?.user?.id;
  if (trackerAccount !== undefined && trackerAccount?.id === id) return;
  const previousAccount = trackerAccount;
  if (trackerAccount) {
    forgetRosterLink(trackerAccount);
    $('rosterLink').value = '';
    $('loginEmail').value = '';
    $('loginPassword').value = '';
    setPasswordVisibility(false);
  }
  trackerAccount = id ? { id, draftKey: `${KEY}:relational-draft:${id}`, dismissedShiftReminders: new Map() } : null;

  appMenu.open = false;
  $('earningsForecast').open = false;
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
  editorClosed();
  releaseMenuRoute();
  editorRoutes.length = 0;
  $('toast').hidden = true;
  pendingBackupImport = undefined;
  data = emptyTrackerData();
  activeShift = null;
  activeDate = null;
  $('shiftNotes').value = '';
  activeRosterDraft = null;
  activeRosterUpdate = null;
  // Clear the previous account's UI, but skip building a hidden calendar on startup.
  if (previousAccount) showPeriod(today());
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
  $('passwordAction').textContent = visible ? 'Hide' : 'Show';
  $('togglePassword').setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
}

$('togglePassword').onclick = () => setPasswordVisibility($('loginPassword').type === 'password');

$('loginEmail').addEventListener('keydown', (event) => {
  if (compactScreen.matches && event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    $('loginPassword').focus();
  }
});

$('loginForm').onsubmit = async (event) => {
  event.preventDefault();
  $('accountError').textContent = '';
  const button = $('loginButton');
  button.disabled = true;
  button.textContent = 'Signing in…';
  $('accountStatus').textContent = button.textContent;
  try {
    const { data: auth, error } = await cloud.auth.signInWithPassword({
      email: $('loginEmail').value.trim(),
      password: $('loginPassword').value
    });
    if (error) throw error;
    applySession(auth.session);
  } catch (error) {
    $('accountStatus').textContent = '';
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
    const rows = await readCloud(account);
    if (account !== trackerAccount) return;
    data = fromRows(rows);
    account.base = rows;
    account.pending = null;
    account.failed = false;
    account.overlap = false;
    account.recheck = false;
    account.conflict = false;
    storeDraft(account);
    showPeriod(today());
    showSaveStatus(account, 'Synced to server');
  } catch {
    toast('Could not load the cloud copy. Unsynced edits are still in this tab.');
  } finally {
    if (account === trackerAccount) {
      $('tracker').inert = false;
      if (appMenu.open) appMenuToggle.focus({ preventScroll: true });
    }
  }
};

$('retryLoad').onclick = () => void loadAccount(trackerAccount);
$('retrySave').onclick = () => {
  appMenuToggle.focus({ preventScroll: true });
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
  if (!trackerAccount?.pending && !editorStack.some(hasUnsavedEdits)) return;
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
  $('accountError').textContent = globalThis.isSecureContext === false
    ? 'Open Fortnight over HTTPS to sign in securely.'
    : 'Could not load Supabase. Check the connection and reload.';
}
