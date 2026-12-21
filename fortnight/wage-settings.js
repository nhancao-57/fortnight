'use strict';

// Settings dialog
let settingsPageScroll = 0;
let pendingBackupImport;
let settingsBreaks;

// The break editor stages changes until the parent settings form is saved.
function setSettingsBreaks(breaks) {
  settingsBreaks = breaks;
  $('courseBreakCount').textContent = breaks.length;
}

function appendCourseBreakRow({ id, name, start = '', end = '' } = {}) {
  const row = $('courseBreakTemplate').content.firstElementChild.cloneNode(true);
  row.setAttribute('aria-label', name || 'Course break');
  const first = row.querySelector('[name="courseBreakStart"]');
  const last = row.querySelector('[name="courseBreakEnd"]');
  row.breakId = id;
  row.breakName = name;
  first.value = start;
  last.value = end;
  const updateEndMin = () => {
    last.min = first.value || first.min;
    if (last.type === 'text') updatePickerLabels(row);
  };
  first.addEventListener('input', updateEndMin);
  updateEndMin();
  row.querySelector('button').onclick = () => {
    const next = row.nextElementSibling?.querySelector('button');
    row.remove();
    (next ?? $('addCourseBreak')).focus();
  };
  $('courseBreakList').append(row);
  updatePickerLabels(row);
  return first;
}
$('courseBreaks').onclick = () => {
  $('courseBreakList').replaceChildren();
  for (const entry of settingsBreaks) appendCourseBreakRow(entry);
  showEditor($('courseBreakDialog'));
};
$('addCourseBreak').onclick = () => appendCourseBreakRow().focus();
$('courseBreakForm').onsubmit = (event) => {
  event.preventDefault();
  setSettingsBreaks(Array.from($('courseBreakList').children, (row) => ({
    id: row.breakId, name: row.breakName,
    start: row.querySelector('[name="courseBreakStart"]').value,
    end: row.querySelector('[name="courseBreakEnd"]').value
  })));
  $('courseBreakDialog').close();
};

function openSettings() {
  pendingBackupImport = undefined;
  const s = data.settings;
  $('anchor').value = s.anchor;
  $('compliance').checked = s.compliance;
  setSettingsBreaks(s.courseBreaks);
  $('bracketStatus').textContent = 'Set rates for each financial year to estimate your refund or tax owing.';
  renderJobs();
  $('settingsError').textContent = '';
  settingsPageScroll = window.scrollY;
  document.documentElement.style.setProperty('--settings-page-top', `${-settingsPageScroll}px`);
  showEditor($('settingsDialog'));
}
$('settingsDialog').addEventListener('close', () => {
  document.documentElement.style.removeProperty('--settings-page-top');
  window.scrollTo({ top: settingsPageScroll, behavior: 'instant' });
});
function calendarFocus(periodStart, week, currentDate) {
  const firstDay = add(periodStart, week === 2 ? 7 : 0);
  if (currentDate >= firstDay && currentDate <= add(firstDay, 6)) return currentDate;
  if (firstDay < firstTrackerDate) return firstTrackerDate;
  return firstDay > lastTrackerDate ? lastTrackerDate : firstDay;
}

$('settingsForm').onsubmit = (e) => {
  e.preventDefault();
  const settings = { ...data.settings, anchor: $('anchor').value, compliance: $('compliance').checked, courseBreaks: settingsBreaks };
  try {
    if (periodFor(settings.anchor) !== settings.anchor &&
        data.jobs.some(job => Object.keys(job.payDates).some(date => periodFor(date) === date)) &&
        !confirm('Changing the fortnight boundaries will stop matching saved pay dates. Reports will use each job’s scheduled payday until you enter matching dates. Continue?')) return;
    data = validate({ ...data, settings });
    const focus = calendarFocus(start, selectedWeek, today());
    persist();
    $('settingsDialog').close();
    showPeriod(focus);
  } catch (err) {
    $('settingsError').textContent = err.message;
  }
};

// Job profiles
let editingJobId = null;
const rateDate = date => fmt(date, { day: 'numeric', month: 'short', year: 'numeric' });
function renderJobs(message = '') {
  const list = $('jobList');
  list.replaceChildren();
  for (const job of data.jobs.filter((profile) => !profile.archived)) {
    const row = node('li', 'job-row');
    const button = node('button', 'job-row-button');
    button.type = 'button';
    button.setAttribute('aria-haspopup', 'dialog');
    button.onclick = () => openJob(job);
    const name = node('strong', 'job-row-name', job.name);
    const entry = rateAt(job, today()) ?? job.rates[0];
    const pay = node('span', 'small muted', entry
      ? money(entry.weekday) + '/h weekday · From ' + rateDate(entry.effectiveFrom)
      : 'Add a pay rate');
    const details = node('span', 'job-row-details');
    details.append(name, pay);
    button.append(details, node('span', 'chevron chevron-right'));
    row.append(button);
    list.append(row);
  }
  $('jobListStatus').textContent = message || (list.children.length ? '' : 'Add a job to track its pay.');
}
function openJob(job = null) {
  editingJobId = job?.id ?? null;
  $('jobTitle').textContent = job ? 'Edit job' : 'Add job';
  $('jobName').value = job?.name ?? '';
  $('jobStart').value = job?.startDate ?? today();
  $('jobEnd').value = job?.endDate ?? '';
  $('paydayDelayDays').value = job?.paydayDelayDays ?? 0;
  previewPayday();
  $('removeJob').hidden = !job;
  const rates = job?.rates ?? [];
  const selected = job && (rateAt(job, today()) ?? rates[0]);
  $('rateHistory').replaceChildren(...rates.slice().reverse().map((entry) => {
    const label = entry.effectiveFrom > today() ? 'Future' : entry === selected ? 'Current' : 'Past';
    return new Option(label + ' · ' + rateDate(entry.effectiveFrom) + ' · ' + money(entry.weekday) + '/h', entry.effectiveFrom);
  }), new Option('New rate', ''));
  $('rateHistoryField').hidden = !rates.length;
  showRate(selected?.effectiveFrom ?? '');
  showEditor($('jobDialog'));
}

function previewPayday() {
  const field = $('paydayDelayDays');
  $('paydayPreview').hidden = !field.validity.valid;
  if (!field.validity.valid) return;
  const payday = scheduledPayday(start, field.valueAsNumber);
  $('paydayExamplePeriod').textContent = 'Period · ' + range(start, add(start, 13));
  $('paydayExampleDate').textContent = 'Payday · ' + fmt(payday, {
    weekday: 'long', day: 'numeric', month: 'short', year: 'numeric'
  });
}
$('paydayDelayDays').oninput = previewPayday;

function showRate(date) {
  const job = jobFor(editingJobId);
  const adding = !date;
  const entry = adding ? (job && (rateAt(job, today()) ?? job.rates[0])) :
    job.rates.find((r) => r.effectiveFrom === date);
  $('rateHistory').value = date;
  $('effectiveFrom').value = date || (job?.rates.length ? '' : $('jobStart').value);
  $('rateHelp').textContent = adding
    ? 'Applies until the next rate starts.'
    : 'Edits affect past pay estimates. For a pay rise, add a new rate.';
  $('addRate').hidden = adding;
  $('removeRate').hidden = adding || job.rates.length < 2;
  $('saveJob').textContent = adding && job ? 'Save new rate' : 'Save job';
  for (const k of jobRateFields) $(k).value = entry?.[k] ?? '';
  $('superRate').value = entry?.superRate ?? 12;
  $('allowance').value = entry?.allowance ?? 0;
  $('allowanceMode').value = entry?.allowanceMode ?? 'worked_fortnight';
  $('includeAllowance').checked = entry?.includeAllowance ?? true;
  $('withholdingScale').value = entry?.withholdingScale ?? (data.jobs.some((j) => !j.archived)
    ? '1' : defaultWithholdingScale);
  updatePickerLabels($('jobForm'));
  $('jobError').textContent = '';
}

$('jobStart').oninput = () => {
  if (!editingJobId) {
    $('effectiveFrom').value = $('jobStart').value;
    updatePickerLabels($('jobForm'));
  }
};
$('rateHistory').onchange = () => showRate($('rateHistory').value);
$('addRate').onclick = () => {
  showRate('');
  $('effectiveFrom').focus();
};
$('removeRate').onclick = () => {
  const job = jobFor(editingJobId);
  const date = $('rateHistory').value;
  if (!confirm('Remove the rate from ' + date + '? Affected shifts will use the previous rate.')) return;
  try {
    const rates = job.rates.filter((r) => r.effectiveFrom !== date);
    saveJobs(data.jobs.map((j) => j === job ? { ...job, rates } : j), 'Rate removed.', job.id);
  } catch (error) {
    $('jobError').textContent = error.message;
  }
};
function saveJobs(jobs, message, focusId) {
  data = validate({ ...data, jobs });
  persist();
  $('jobDialog').close();
  renderJobs(message);
  const index = data.jobs.filter((job) => !job.archived).findIndex((job) => job.id === focusId);
  ($('jobList').children[index]?.firstElementChild ?? $('addJob')).focus();
  render();
}
$('addJob').onclick = () => openJob();
$('firstJob').onclick = () => {
  openSettings();
  openJob();
};
$('jobForm').onsubmit = (event) => {
  event.preventDefault();
  const name = $('jobName').value.trim();
  if (!name) {
    $('jobError').textContent = 'Enter a job name.';
    $('jobName').focus();
    return;
  }
  const original = jobFor(editingJobId);
  const entry = {
    effectiveFrom: $('effectiveFrom').value, allowanceMode: $('allowanceMode').value,
    includeAllowance: $('includeAllowance').checked, withholdingScale: $('withholdingScale').value
  };
  for (const k of jobRateFields) entry[k] = $(k).valueAsNumber;
  const rates = (original?.rates ?? []).filter((r) => r.effectiveFrom !== $('rateHistory').value);
  const job = {
    id: original?.id ?? newId(), name, startDate: $('jobStart').value, endDate: $('jobEnd').value || null,
    paydayDelayDays: $('paydayDelayDays').valueAsNumber,
    rates: [...rates, entry], rateOverrides: original?.rateOverrides ?? {}, payDates: original?.payDates ?? {}
  };
  try {
    const jobs = original ? data.jobs.map((profile) => profile.id === job.id ? job : profile) : [...data.jobs, job];
    saveJobs(jobs, `${name} saved.`, job.id);
  } catch (error) {
    $('jobError').textContent = error.message;
  }
};
$('removeJob').onclick = () => {
  const job = jobFor(editingJobId);
  if (!job) return;
  const hasShifts = data.shifts.some((shift) => shift.jobId === job.id);
  const message = hasShifts ? ' Its saved shifts and rates will be kept.' : '';
  if (!confirm(`Remove “${job.name}” from the job list?${message}`)) return;
  const jobs = hasShifts
    ? data.jobs.map((profile) => profile.id === job.id ? { ...profile, archived: true } : profile)
    : data.jobs.filter((profile) => profile.id !== job.id);
  saveJobs(jobs, `${job.name} removed.`);
};

// Backup and printing
function prepareRestore(contents) {
  const backup = JSON.parse(contents);
  const incoming = validate(backup);
  if (!('taxBrackets' in backup.settings)) incoming.settings.taxBrackets = data.settings.taxBrackets;
  // Backups are portable. UUIDs from another account can already exist in
  // Supabase. Keep local IDs for known records and remap unfamiliar ones.
  const localJobs = new Set(data.jobs.map((job) => job.id));
  const localShifts = new Set(data.shifts.map((x) => x.dbId ?? x.id));
  const localBreaks = new Set(data.settings.courseBreaks.map((b) => b.id));
  const jobIds = new Map();
  for (const job of incoming.jobs) {
    const id = job.id;
    if (!localJobs.has(id)) job.id = newId();
    jobIds.set(id, job.id);
  }
  for (const x of incoming.shifts) {
    if (x.jobId) x.jobId = jobIds.get(x.jobId);
    if (x.rosterSlot) {
      if (!localShifts.has(x.dbId)) x.dbId = newId();
    } else if (!localShifts.has(x.id)) x.id = newId();
  }
  for (const b of incoming.settings.courseBreaks) if (!localBreaks.has(b.id)) b.id = newId();
  return incoming;
}

$('export').onclick = () => {
  const blob = new Blob(
      [
        JSON.stringify({ version: 3, exportedAt: new Date().toISOString(), ...data }, null, 2)
      ],
      { type: 'application/json' }
    ),
    url = URL.createObjectURL(blob),
    a = node('a');
  a.href = url;
  a.download = 'fortnight-backup-' + today() + '.json';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('import').onclick = () => $('importFile').click();
$('importFile').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const account = trackerAccount;
  pendingBackupImport = f;
  $('settingsError').textContent = '';
  const isCurrent = () => pendingBackupImport === f && $('settingsDialog').open &&
    account === trackerAccount && account?.ready && !account.signingOut;
  try {
    if (f.size > 10 * 1024 * 1024) throw Error('Backup exceeds 10 MB.');
    const contents = await f.text();
    if (!isCurrent()) return;
    const incoming = prepareRestore(contents);
    if (account.pending || account.saving) throw Error('Wait for pending edits to sync before restoring a backup.');
    if (confirm('Replace all saved settings and shifts with this backup?')) {
      account.recheck = true;
      data = incoming;
      persist();
      $('settingsDialog').close();
      showPeriod(today());
      toast('Backup loaded. Keep this tab open until sync finishes.');
    }
  } catch (err) {
    if (isCurrent()) $('settingsError').textContent = err.message;
  } finally {
    if (pendingBackupImport === f) pendingBackupImport = undefined;
  }
};
$('print').onclick = () => {
  $('settingsDialog').close();
  window.print();
};
