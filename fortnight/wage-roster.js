'use strict';

const rosterRefreshInterval = 5 * 60 * 1000;

function rosterStorageKey(account) {
  return `${KEY}:humanforce:${account.id}`;
}

function initRoster(account) {
  if (account.roster) return;
  let url = '';
  try {
    url = localStorage.getItem(rosterStorageKey(account)) ?? '';
  } catch {
    // The tracker can still work when browser storage is blocked.
  }
  account.roster = { url, shifts: new Map(), message: '', busy: false, checkedAt: 0 };
}

function updateRosterStatus(account) {
  if (account !== trackerAccount) return;
  const { url, message, busy } = account.roster;
  $('rosterStatus').hidden = !url;
  $('rosterStatus').textContent = message;
  $('rosterMessage').textContent = message;
  $('refreshRoster').hidden = $('disconnectRoster').hidden = !url;
  $('refreshRoster').disabled = $('disconnectRoster').disabled = $('connectRoster').disabled = busy;
  $('connectRoster').textContent = url ? 'Replace link' : 'Connect';
  $('rosterLink').placeholder = url ? 'Paste a replacement link' : '';
}

async function refreshHumanforce(account, newUrl) {
  const roster = account?.roster;
  const url = newUrl ?? roster?.url;
  if (!account?.ready || !url || roster.busy) return;
  roster.busy = true;
  roster.checkedAt = Date.now();
  roster.message = 'Checking Humanforce roster…';
  updateRosterStatus(account);
  try {
    const { data: feed, error } = await cloud.functions.invoke('humanforce-roster', { body: { url } });
    if (error) {
      const details = await error.context?.json?.().catch(() => null);
      throw Error(details?.message ?? 'Could not refresh Humanforce. Check the connection and try again.');
    }
    const shifts = new Map();
    for (const { id, date, start, end } of feed.entries) {
      if (!isDate(date) || shifts.has(id)) continue;
      const timing = { start, end, breakMinutes: 0 };
      const hours = timedHours(timing);
      const rosterSlot = `${date}T${start}-${end}`;
      shifts.set(id, { id, date, type: 'paid', hours, visa: hours, timing, rosterSlot, draft: true });
    }
    if (account !== trackerAccount) return;
    if (newUrl) {
      try {
        localStorage.setItem(rosterStorageKey(account), newUrl);
      } catch {
        throw Error('This browser could not save the calendar link.');
      }
      roster.url = newUrl;
      $('rosterLink').value = '';
    }
    roster.shifts = shifts;
    roster.message = feed.skipped
      ? `Humanforce refreshed. ${feed.skipped} calendar ${feed.skipped === 1 ? 'entry was' : 'entries were'} skipped.`
      : `Humanforce checked at ${new Intl.DateTimeFormat('en-AU', { timeStyle: 'short' }).format(new Date())}.`;
    renderCalendar();
  } catch (error) {
    roster.message = error.message;
  } finally {
    roster.busy = false;
    updateRosterStatus(account);
  }
}

$('humanforceButton').onclick = () => {
  appMenu.open = false;
  appMenuToggle.focus();
  const account = trackerAccount;
  updateRosterStatus(account);
  $('humanforceDialog').showModal();
};

$('humanforceForm').onsubmit = (event) => {
  event.preventDefault();
  const url = $('rosterLink').value.trim();
  if (url) void refreshHumanforce(trackerAccount, url);
  else $('rosterMessage').textContent = 'Paste the calendar subscription link from the Work app.';
};
$('humanforceDialog').addEventListener('close', () => { $('rosterLink').value = ''; });
$('refreshRoster').onclick = () => void refreshHumanforce(trackerAccount);
$('disconnectRoster').onclick = () => {
  const account = trackerAccount;
  try {
    localStorage.removeItem(rosterStorageKey(account));
  } catch {
    $('rosterMessage').textContent = 'This browser could not remove the calendar link.';
    return;
  }
  account.roster = { url: '', shifts: new Map(), message: 'Humanforce disconnected.', busy: false, checkedAt: 0 };
  updateRosterStatus(account);
  renderCalendar();
};

document.addEventListener('visibilitychange', () => {
  const account = trackerAccount;
  if (!document.hidden && account?.roster && Date.now() - account.roster.checkedAt >= rosterRefreshInterval) {
    void refreshHumanforce(account);
  }
});
