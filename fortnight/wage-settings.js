'use strict';

// Settings dialog
let settingsPageScroll = 0;
let pendingBackupImport;
function appendCourseBreakRow({ start = '', end = '' } = {}) {
  const row = $('courseBreakTemplate').content.firstElementChild.cloneNode(true);
  const first = row.querySelector('[name="courseBreakStart"]');
  const last = row.querySelector('[name="courseBreakEnd"]');
  first.value = start;
  last.value = end;
  const earliest = last.min;
  const updateEndMin = () => { last.min = first.value || earliest; };
  first.addEventListener('input', updateEndMin);
  updateEndMin();
  row.querySelector('button').onclick = () => {
    row.remove();
    $('addCourseBreak').focus();
  };
  $('courseBreakList').append(row);
  return first;
}
$('addCourseBreak').onclick = () => appendCourseBreakRow().focus();

function openSettings() {
  pendingBackupImport = undefined;
  const s = data.settings;
  $('anchor').value = s.anchor;
  $('compliance').checked = s.compliance;
  $('courseBreakList').replaceChildren();
  for (const entry of s.courseBreaks) appendCourseBreakRow(entry);
  renderJobs();
  $('settingsError').textContent = '';
  settingsPageScroll = window.scrollY;
  document.documentElement.style.setProperty('--settings-page-top', `${-settingsPageScroll}px`);
  $('settingsDialog').showModal();
  $('settingsForm').querySelector('.modal-body').scrollTop = 0;
}
$('settingsDialog').addEventListener('close', () => {
  document.documentElement.style.removeProperty('--settings-page-top');
  window.scrollTo({ top: settingsPageScroll, behavior: 'instant' });
});
$('settingsForm').onsubmit = (e) => {
  e.preventDefault();
  const courseBreaks = Array.from($('courseBreakList').children, (row) => ({
    start: row.querySelector('[name="courseBreakStart"]').value,
    end: row.querySelector('[name="courseBreakEnd"]').value
  }));
  const settings = { anchor: $('anchor').value, compliance: $('compliance').checked, courseBreaks };
  try {
    data = validate({ ...data, settings });
    const updatedStart = periodFor(start < firstTrackerDate ? firstTrackerDate : start);
    if (updatedStart !== start) selectedWeek = add(updatedStart, 7) > firstTrackerDate ? 1 : 2;
    start = updatedStart;
    persist();
    $('settingsDialog').close();
    render();
  } catch (err) {
    $('settingsError').textContent = err.message;
  }
};

// Job profiles
let editingJobId = null;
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
    const pay = node('span', 'small muted', `${money(job.weekday)}/h weekday`);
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
  for (const k of jobRateFields) $(k).value = job?.[k] ?? '';
  $('superRate').value = job?.superRate ?? 12;
  $('allowance').value = job?.allowance ?? 0;
  $('includeAllowance').checked = job?.includeAllowance ?? true;
  $('withholdingScale').value = job?.withholdingScale ?? (data.jobs.some((profile) => !profile.archived)
    ? '1'
    : defaultWithholdingScale);
  $('allowanceHelp').textContent = job?.id === originalJobId
    ? 'Included each fortnight while this job is active.'
    : 'Included in fortnights with a logged paid shift for this job.';
  $('removeJob').hidden = !job;
  $('jobError').textContent = '';
  $('jobDialog').showModal();
  $('jobForm').querySelector('.modal-body').scrollTop = 0;
}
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
$('jobForm').onsubmit = (event) => {
  event.preventDefault();
  const name = $('jobName').value.trim();
  if (!name) {
    $('jobError').textContent = 'Enter a job name.';
    $('jobName').focus();
    return;
  }
  const original = jobFor(editingJobId);
  const job = {
    id: original?.id ?? newId(),
    name,
    includeAllowance: $('includeAllowance').checked,
    withholdingScale: $('withholdingScale').value,
    rateOverrides: original?.rateOverrides ?? {}
  };
  for (const k of jobRateFields) job[k] = $(k).valueAsNumber;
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
$('export').onclick = () => {
  const blob = new Blob(
      [
        JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), ...data }, null, 2)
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
    const incoming = validate(JSON.parse(contents));
    if (confirm('Replace all saved settings and shifts with this backup?')) {
      data = incoming;
      persist();
      $('settingsDialog').close();
      showPeriod(today());
      toast('Backup restored.');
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
