'use strict';

let activeShift = null;
let activeDate = null;
let activeRosterDraft = null;
let activeRosterUpdate = null;

function openShift(d, x = null, rosterUpdate = null) {
  activeDate = d;
  activeShift = x?.id || null;
  activeRosterDraft = x?.draft ? x : null;
  activeRosterUpdate = rosterUpdate;
  const scheduled = Boolean(x?.draft || x?.scheduled);
  const latest = x?.scheduled && trackerAccount?.roster?.shifts.get(x.id);
  const rosterChanged = latest && latest.rosterSlot !== x.rosterSlot;
  $('shiftTitle').textContent = x?.draft ? 'Review Humanforce shift' : x ? 'Edit shift' : 'Add shift';
  $('logRosterShiftField').hidden = !scheduled;
  $('logRosterShift').checked = false;
  $('rosterShiftNote').hidden = !scheduled;
  $('useRosterUpdate').hidden = !rosterChanged;
  $('rosterShiftNote').textContent = rosterChanged
    ? `Humanforce now shows ${latest.date}, ${latest.timing.start}–${latest.timing.end}. Saving keeps the date above unless the roster update is applied.`
    : 'Check actual times and the unpaid break before logging this shift as worked.';
  $('shiftDate').textContent = fmt(d, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
  $('shiftJobLabel').textContent = x?.draft || x?.rosterSlot ? 'Assign to' : 'Job';
  const select = $('shiftType');
  const available = data.jobs.filter((job) => (!job.archived && employed(job, d)) || job.id === x?.jobId);
  const prompt = new Option('Choose a job', '');
  prompt.disabled = true;
  select.replaceChildren(
    prompt,
    ...available.map((job) => new Option(job.archived ? `${job.name} (removed)` : job.name, job.id)),
    new Option('Other work – visa hours only', 'other')
  );
  select.value = x?.jobId ?? (x?.type === 'other' ? 'other' : available.length === 1 ? available[0].id : '');
  if (!available.length) select.value = 'other';
  loadShiftRate();
  $('shiftHours').value = x?.hours ?? '';
  $('useShiftTimes').checked = Boolean(x?.timing);
  $('shiftStart').value = x?.timing?.start ?? '';
  $('shiftEnd').value = x?.timing?.end ?? '';
  $('shiftBreak').value = x?.timing?.breakMinutes ?? 0;
  $('visaHours').value = x && x.type === 'paid' && x.visa !== x.hours ? x.visa : '';
  // Applying updated roster times keeps the note currently being edited.
  if (!rosterUpdate) $('shiftNotes').value = x?.notes ?? '';
  $('deleteShift').hidden = !x;
  $('deleteShift').textContent = x?.draft ? 'Remove draft' : 'Remove shift';
  $('shiftError').textContent = '';
  shiftPreview();
  showEditor($('shiftDialog'));
  if (!compactScreen.matches) $(x?.timing ? 'shiftStart' : 'shiftHours').focus();
}
$('useRosterUpdate').onclick = () => {
  const saved = data.shifts.find((shift) => shift.id === activeShift);
  const latest = trackerAccount?.roster?.shifts.get(activeShift);
  if (!saved?.scheduled || !latest) {
    $('shiftError').textContent = 'The roster changed again. Reopen the shift to review it.';
    return;
  }
  const job = jobFor($('shiftType').value);
  const other = $('shiftType').value === 'other';
  const timing = { ...latest.timing, breakMinutes: Number($('shiftBreak').value) };
  // Keep the original event and database IDs. Apply the new slot only on save.
  openShift(latest.date, {
    ...saved, date: latest.date, rosterSlot: latest.rosterSlot, timing,
    type: other ? 'other' : 'paid', jobId: job && employed(job, latest.date) ? job.id : undefined,
    hours: latest.hours, visa: latest.hours
  }, latest);
};
function loadShiftRate() {
  const job = jobFor($('shiftType').value);
  const exceptionRate = job?.rateOverrides[activeDate];
  $('useExceptionRate').checked = exceptionRate !== undefined;
  $('exceptionRate').value = exceptionRate ?? '';
}
function readShiftTiming() {
  return {
    start: $('shiftStart').value,
    end: $('shiftEnd').value,
    breakMinutes: Number($('shiftBreak').value)
  };
}
function overlapMessage(shift) {
  const other = conflictingShift(shift, data.shifts);
  if (!other) return '';
  const name = jobFor(other.jobId)?.name ?? 'Other work';
  return `This overlaps a worked shift for ${name} on ${spanLabel(other)}. Check the times.`;
}
function shiftVisaHours(hours) {
  const override = $('visaHours');
  return override.disabled || override.value === '' ? hours : override.valueAsNumber;
}
function rosterDraftChanged() {
  const source = activeRosterDraft ?? activeRosterUpdate;
  return source && trackerAccount?.roster?.shifts.get(activeShift)?.rosterSlot !== source.rosterSlot;
}
function previewCompliance(hours, scheduled) {
  const preview = $('shiftCompliance');
  const manual = $('shiftHours');
  const empty = !activeShift && !manual.disabled && manual.validity.valueMissing && !manual.validity.badInput;
  const validHours = manual.disabled ? hours > 0 && $('shiftBreak').validity.valid : manual.validity.valid;
  preview.hidden = !data.settings.compliance || (!empty && !validHours) ||
    (!$('visaHours').disabled && !$('visaHours').validity.valid);
  if (preview.hidden) return;
  if (rosterDraftChanged()) {
    preview.classList.add('risk-text');
    preview.textContent = 'The roster changed. Reopen the latest draft to check the shift hours.';
    return;
  }

  const proposal = empty ? null : {
    id: activeShift, date: activeDate, visa: shiftVisaHours(hours), scheduled, hours,
    timing: manual.disabled ? readShiftTiming() : null
  };
  const { worst, review, warnings, mixedRisk } = visaSummary(visaWindows(activeDate, activeDate, { proposal }));
  const parts = [];
  if (worst) {
    parts.push(`Visa forecast · ${visaHoursText(worst.hours)} of ${visaLimit} h`);
    if (!review || worst.hours > visaLimit) parts.push(visaBalance(worst.hours));
    parts.push(range(worst.start, worst.end));
  }
  if (review) parts.push(...warnings);
  else if (!worst) parts.push('This shift falls within a scheduled course break.');
  preview.classList.toggle('risk-text', worst?.hours > visaLimit || mixedRisk);
  preview.textContent = parts.join(' · ');
}
function shiftPreview(preserveError = false) {
  const job = jobFor($('shiftType').value);
  const paid = Boolean(job);
  const useTimes = $('useShiftTimes').checked;
  const scheduled = !$('logRosterShiftField').hidden && !$('logRosterShift').checked;
  const showPayFields = paid && !scheduled;
  const useExceptionRate = showPayFields && $('useExceptionRate').checked;
  const exceptionRate = $('exceptionRate');
  const hoursLabel = $('shiftType').value === 'other' ? 'Visa-counted hours' : 'Payable hours';
  $('hoursLabel').textContent = `${hoursLabel} (decimal)`;
  $('exceptionRateToggle').hidden = !showPayFields;
  $('useExceptionRate').disabled = !showPayFields;
  $('exceptionRateField').hidden = !useExceptionRate;
  exceptionRate.disabled = !useExceptionRate;
  $('visaOverrideField').hidden = !showPayFields;
  $('visaHours').disabled = !showPayFields;
  $('manualHoursField').hidden = useTimes;
  $('shiftHours').disabled = useTimes;
  $('shiftTiming').hidden = !useTimes;
  $('shiftTiming').disabled = !useTimes;
  if (!preserveError) $('shiftError').textContent = '';

  let hours = Number($('shiftHours').value);
  let calculated = '';
  if (useTimes) {
    hours = 0;
    const timing = readShiftTiming();
    if (timing.start && timing.end) {
      try {
        hours = timedHours(timing);
        calculated = `${hoursLabel}: ${hrs(hours)}`;
      } catch (err) {
        calculated = err.message;
      }
    }
  }
  $('calculatedHours').textContent = calculated;
  const overlap = useTimes && hours > 0 && !scheduled
    ? overlapMessage({ id: activeShift, date: activeDate, timing: readShiftTiming() }) : '';
  $('saveShift').disabled = Boolean(overlap);
  if (overlap) $('shiftError').textContent = overlap;
  previewCompliance(hours, scheduled);
  $('saveShift').textContent = scheduled ? 'Save scheduled shift' : 'Save shift';
  if (paid && !scheduled && !rateAt(job, activeDate)) {
    $('shiftEstimate').textContent = 'Add a pay rate covering this date in Settings → Jobs.';
  } else if (!$('shiftType').value) {
    $('shiftEstimate').textContent = 'Choose a job for this shift.';
  } else if (scheduled) {
    $('shiftEstimate').textContent = data.settings.compliance
      ? 'Included in the visa forecast. Only worked shifts count towards pay.'
      : 'Visa check paused. Only worked shifts count towards pay.';
  } else if (paid) {
    if (useExceptionRate && !exceptionRate.validity.valid) {
      $('shiftEstimate').textContent = 'Enter an exception rate to see estimated earnings.';
      return;
    }
    const hourlyRate = useExceptionRate ? exceptionRate.valueAsNumber : rateAt(job, activeDate)[kind(activeDate)];
    const estimate = hours > 0
      ? ` · Estimated shift earnings: ${money(round(hours * hourlyRate))}`
      : '';
    $('shiftEstimate').textContent = `Rate: ${money(hourlyRate)}/h${estimate}`;
  } else {
    $('shiftEstimate').textContent = $('shiftType').options.length > 2 ? 'Counts toward visa hours only.'
      : 'Visa hours only. For paid work, add a job covering this date in Settings → Jobs.';
  }
}
$('shiftType').addEventListener('input', () => {
  loadShiftRate();
  shiftPreview();
});
for (const k of [
  'shiftHours', 'visaHours', 'useShiftTimes', 'shiftStart', 'shiftEnd', 'shiftBreak',
  'useExceptionRate', 'exceptionRate', 'logRosterShift'
])
  $(k).addEventListener('input', () => shiftPreview());
$('shiftForm').onsubmit = (e) => {
  e.preventDefault();
  try {
    if (rosterDraftChanged()) {
      throw Error('The roster changed. Close this draft and review the latest shift.');
    }
    const original = data.shifts.find((x) => x.id === activeShift);
    const rosterSlot = activeRosterUpdate?.rosterSlot ?? original?.rosterSlot ?? activeRosterDraft?.rosterSlot;
    const scheduled = !$('logRosterShiftField').hidden && !$('logRosterShift').checked;
    const job = jobFor($('shiftType').value);
    const type = job ? 'paid' : 'other';
    const timing = $('useShiftTimes').checked ? readShiftTiming() : null;
    const hours = timing ? timedHours(timing) : Number($('shiftHours').value);
    const visa = shiftVisaHours(hours);
    const notes = $('shiftNotes').value;
    const id = activeShift || newId();
    const shift = {
      id, date: activeDate, type, hours, visa, dbId: original?.dbId,
      ...(notes.trim() && { notes }),
      ...(job && { jobId: job.id }),
      ...(timing && { timing }),
      ...(rosterSlot && { rosterSlot }),
      ...(scheduled && { scheduled: true })
    };
    let jobs = data.jobs;
    if (job && !scheduled) {
      const rateOverrides = { ...job.rateOverrides };
      if ($('useExceptionRate').checked) rateOverrides[activeDate] = $('exceptionRate').valueAsNumber;
      else delete rateOverrides[activeDate];
      jobs = jobs.map((profile) => profile.id === job.id ? { ...job, rateOverrides } : profile);
    }
    // Only compare the edited shift so older overlaps can be fixed one at a time.
    const overlap = overlapMessage(shift);
    if (overlap) throw Error(overlap);
    const updated = validate({
      ...data,
      jobs,
      shifts: [...data.shifts.filter((x) => x.id !== id), shift]
    }, { allowExistingOverlaps: true });
    // Equal durations can be legitimate split shifts. Ask when either entry
    // lacks clock times and we cannot determine whether the intervals overlap.
    if (possibleDuplicate(shift, data.shifts) && !confirm(
      `A shift of ${hrs(hours)} is already logged for this work on ${activeDate}. Save another shift of the same length?`
    )) return;
    data = updated;
    persist();
    $('shiftDialog').close();
    if (activeRosterUpdate) showPeriod(activeDate);
    else render();
  } catch (err) {
    $('shiftError').textContent = err.message.replace('in backup', '');
  }
};
function removeShift(id, draft = false) {
  if (draft) {
    if (data.dismissedRosterDrafts?.includes(id) || data.shifts.some((x) => x.id === id)) return;
    if (!confirm('Remove this draft from Fortnight and hide it from future refreshes?')) return;
    data.dismissedRosterDrafts = [...(data.dismissedRosterDrafts ?? []), id];
  } else {
    if (!confirm('Remove this shift?')) return;
    data.shifts = data.shifts.filter((x) => x.id !== id);
  }
  persist();
  if ($('shiftDialog').open) $('shiftDialog').close();
  render();
}
$('deleteShift').onclick = () => removeShift(activeShift, Boolean(activeRosterDraft));
