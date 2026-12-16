'use strict';

const rosterRefreshInterval = 5 * 60 * 1000;
const rosterClock = new Intl.DateTimeFormat('en-AU', {
  timeZone: trackerTimeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

function visibleRosterDrafts() {
  const roster = trackerAccount?.roster;
  if (!roster) return [];
  const hiddenDraftIds = new Set(data.dismissedRosterDrafts);
  for (const shift of data.shifts) hiddenDraftIds.add(shift.id);
  return [...roster.shifts.values()].filter((shift) => !hiddenDraftIds.has(shift.id));
}

function scheduledShiftEnd(shift, latest) {
  const source = latest && latest.rosterSlot !== shift.rosterSlot ? latest : shift;
  const { date, timing, rosterSlot } = source;
  const start = timing?.start ?? rosterSlot.slice(11, 16);
  const end = timing?.end ?? rosterSlot.slice(17);
  return `${end < start ? add(date, 1) : date}T${end}`;
}

function renderShiftReminder(drafts = visibleRosterDrafts()) {
  const reminder = $('shiftReminder');
  const account = trackerAccount;
  const message = $('shiftReminderMessage');
  if (!account?.ready) {
    reminder.hidden = true;
    message.textContent = '';
    return;
  }

  const parts = Object.fromEntries(rosterClock.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  const now = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  const dismissed = account.dismissedShiftReminders;
  const pending = [...data.shifts.filter((shift) => shift.scheduled), ...drafts]
    .map((shift) => ({ shift, end: scheduledShiftEnd(shift, account.roster?.shifts.get(shift.id)) }))
    .filter(({ shift, end }) => end <= now && dismissed.get(shift.id) !== end)
    .sort((a, b) => b.end.localeCompare(a.end));
  const next = pending[0];
  reminder.hidden = !next;
  if (!next) {
    message.textContent = '';
    return;
  }

  const { shift } = next;
  const date = fmt(next.end.slice(0, 10), { weekday: 'short', day: 'numeric', month: 'short' });
  const summary = pending.length === 1
    ? `Confirm your hours for the shift that ended ${date} at ${next.end.slice(11)}.`
    : `Confirm your hours for ${pending.length} shifts. The latest ended ${date} at ${next.end.slice(11)}.`;
  if (message.textContent !== summary) message.textContent = summary;
  $('reviewShiftReminder').onclick = () => openShift(shift.date, shift);
  $('dismissShiftReminder').onclick = () => {
    for (const { shift, end } of pending) dismissed.set(shift.id, end);
    renderShiftReminder();
  };
}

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
  if (document.hidden) return;
  renderShiftReminder();
  const account = trackerAccount;
  if (account?.roster && Date.now() - account.roster.checkedAt >= rosterRefreshInterval) {
    void refreshHumanforce(account);
  }
});

setInterval(() => {
  if (!document.hidden) renderShiftReminder();
}, 30 * 1000);
