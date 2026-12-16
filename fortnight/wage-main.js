'use strict';

const $ = (id) => document.getElementById(id);
const KEY = 'fortnight-wage-tracker-v1';
const DAY = 86400000;
const visaLimit = 48;
const trackerTimeZone = 'Australia/Melbourne';
const firstTrackerDate = '1900-01-01';
const lastTrackerDate = '2099-12-31';
const mobileLayout = matchMedia(
  'screen and (max-width: 700px), screen and (hover: none) and (pointer: coarse)'
);
const originalJobId = 'original-job';
const originalJobName = 'IELTS Operations Assistant';
const jobRateFields = ['weekday', 'saturday', 'sunday', 'superRate', 'allowance'];
const newId = () => globalThis.crypto?.randomUUID?.() ||
  Date.now().toString(36) + Math.random().toString(36);

// Calendar dates and display formatting
const dateNumber = (s) => Date.parse(s + 'T00:00:00Z') / DAY;
const dateISO = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const add = (s, n) => dateISO(dateNumber(s) + n);
const dow = (s) => new Date(dateNumber(s) * DAY).getUTCDay();
const monday = (s) => add(s, -((dow(s) + 6) % 7));
const today = () => {
  const p = new Intl.DateTimeFormat('en-AU', {
    timeZone: trackerTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const v = (k) => p.find((x) => x.type === k).value;
  return `${v('year')}-${v('month')}-${v('day')}`;
};
const fmt = (s, opts) =>
  new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', ...opts }).format(
    new Date(dateNumber(s) * DAY)
  );
const range = (a, b) =>
  `${fmt(a, { day: 'numeric', month: 'short', ...(a.slice(0, 4) !== b.slice(0, 4) ? { year: 'numeric' } : {}) })} – ${fmt(b, { day: 'numeric', month: 'short', year: 'numeric' })}`;
const money = (n) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(n);
const round = (n) => Math.round((n + Math.abs(n) * Number.EPSILON) * 100) / 100;
const hrs = (n) => round(n).toLocaleString('en-AU', { maximumFractionDigits: 2 }) + ' h';

// Tracker state and backup validation
function emptyTrackerData() {
  return {
    settings: { anchor: monday(today()), compliance: true, courseBreaks: [] },
    jobs: [{
      id: originalJobId,
      name: originalJobName,
      weekday: 34.44,
      saturday: 39.27,
      sunday: 47.39,
      superRate: 12,
      allowance: 33.58,
      includeAllowance: true,
      withholdingScale: defaultWithholdingScale,
      rateOverrides: {}
    }],
    shifts: [],
    dismissedRosterDrafts: []
  };
}
let data = emptyTrackerData();
let start;
let selectedWeek = 1;
let activeShift = null;
let activeDate = null;
let activeRosterDraft = null;
let toastTimer;
const isDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  s >= firstTrackerDate &&
  s <= lastTrackerDate &&
  Number.isFinite(dateNumber(s)) &&
  dateISO(dateNumber(s)) === s;
const clockTime = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

function isRosterSlot(slot) {
  return typeof slot === 'string' && slot.length === 22 && slot[10] === 'T' && slot[16] === '-' &&
    isDate(slot.slice(0, 10)) && clockTime.test(slot.slice(11, 16)) && clockTime.test(slot.slice(17)) &&
    slot.slice(11, 16) !== slot.slice(17);
}

function clockMinutes(time) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}
function timedMinutes({ start, end, breakMinutes }) {
  if (
    typeof start !== 'string' ||
    typeof end !== 'string' ||
    !clockTime.test(start) ||
    !clockTime.test(end)
  ) {
    throw Error('Enter a start and end time.');
  }
  if (start === end) throw Error('Start and end times must differ.');

  const duration = (clockMinutes(end) - clockMinutes(start) + 1440) % 1440;
  if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes >= duration) {
    throw Error('Enter a break in whole minutes shorter than the shift.');
  }
  return duration - breakMinutes;
}
function timedHours(timing) {
  return round(timedMinutes(timing) / 60);
}

function validateJob(job) {
  if (!job || typeof job.id !== 'string' || !job.id || job.id === 'other' ||
      typeof job.name !== 'string' || !job.name.trim() || job.name.length > 80 ||
      (job.archived !== undefined && job.archived !== true))
    throw Error('Invalid job profile.');
  for (const k of jobRateFields)
    if (
      !Number.isFinite(job[k]) ||
      job[k] < 0 ||
      job[k] > (k === 'superRate' ? 100 : 10000)
    )
      throw Error('Invalid setting: ' + k);
  if (typeof job.includeAllowance !== 'boolean') throw Error('Invalid allowance setting.');
  const { withholdingScale = defaultWithholdingScale, rateOverrides = {} } = job;
  if (!isWithholdingScale(withholdingScale)) throw Error('Invalid PAYG withholding scale.');
  if (!rateOverrides || typeof rateOverrides !== 'object' || Array.isArray(rateOverrides))
    throw Error('Invalid exception pay rates in backup.');
  for (const [date, rate] of Object.entries(rateOverrides)) {
    if (!isDate(date) || !Number.isFinite(rate) || rate < 0 || rate > 10000 || round(rate) !== rate)
      throw Error('Invalid exception pay rate in backup.');
  }
  const { id, name, weekday, saturday, sunday, superRate, allowance, includeAllowance, archived } = job;
  return {
    id, name: name.trim(), weekday, saturday, sunday, superRate, allowance, includeAllowance,
    withholdingScale, rateOverrides: { ...rateOverrides }, ...(archived && { archived })
  };
}

function validate(obj) {
  if (!obj || typeof obj !== 'object' || !obj.settings || !Array.isArray(obj.shifts))
    throw Error('Invalid tracker backup.');
  const { anchor, compliance, courseBreaks = [] } = obj.settings;
  if (!isDate(anchor)) throw Error('Invalid payroll anchor.');
  if (typeof compliance !== 'boolean') throw Error('Invalid compliance setting.');
  if (!Array.isArray(courseBreaks) || courseBreaks.some((entry) =>
    !isDate(entry?.start) || !isDate(entry?.end) || entry.start > entry.end
  )) throw Error('Enter valid course break dates with the last day on or after the first day.');
  const legacy = obj.jobs === undefined;
  const profiles = legacy
    ? [{ ...obj.settings, id: originalJobId, name: originalJobName, rateOverrides: obj.rateOverrides }]
    : obj.jobs;
  if (!Array.isArray(profiles)) throw Error('Invalid job profiles.');
  const jobs = profiles.map(validateJob);
  const jobIds = new Set(jobs.map((job) => job.id));
  if (jobIds.size !== jobs.length) throw Error('Duplicate job profiles.');
  const { dismissedRosterDrafts = [] } = obj;
  if (!Array.isArray(dismissedRosterDrafts) || dismissedRosterDrafts.some((id) => typeof id !== 'string' || !id))
    throw Error('Invalid dismissed Humanforce drafts in backup.');
  const shifts = legacy
    ? obj.shifts.map((x) => x?.type === 'paid' ? { ...x, jobId: originalJobId } : x)
    : obj.shifts;
  let ids = new Set(),
    totals = new Map();
  for (const x of shifts) {
    if (
      !x ||
      typeof x.id !== 'string' ||
      !x.id ||
      ids.has(x.id) ||
      !isDate(x.date) ||
      !['paid', 'other'].includes(x.type) ||
      (x.type === 'paid' && !jobIds.has(x.jobId)) ||
      typeof x.hours !== 'number' ||
      !Number.isFinite(x.hours) ||
      x.hours <= 0 ||
      x.hours > 24 ||
      typeof x.visa !== 'number' ||
      !Number.isFinite(x.visa) ||
      x.visa < 0 ||
      x.visa > 24 ||
      (x.type === 'other' && x.visa !== x.hours) ||
      (x.scheduled !== undefined && x.scheduled !== true) ||
      (x.rosterSlot !== undefined && !isRosterSlot(x.rosterSlot)) ||
      (x.scheduled && !x.rosterSlot)
    )
      throw Error('Invalid shift in backup.');
    if (x.timing !== undefined && (!x.timing || timedHours(x.timing) !== x.hours))
      throw Error('Shift times do not match saved hours in backup.');
    ids.add(x.id);
    if (x.scheduled) continue;
    const t = totals.get(x.date) || [0, 0];
    t[0] += x.type === 'paid' ? x.hours : 0;
    t[1] += x.visa;
    if (round(t[0]) > 24 || round(t[1]) > 24) throw Error('Daily hours exceed 24 in backup.');
    totals.set(x.date, t);
  }
  return {
    settings: {
      anchor,
      compliance,
      courseBreaks: courseBreaks.map(({ start, end }) => ({ start, end }))
        .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))
    },
    jobs,
    dismissedRosterDrafts: [...new Set(dismissedRosterDrafts)],
    shifts: shifts.map((x) => ({
      id: x.id,
      date: x.date,
      type: x.type,
      hours: x.hours,
      visa: x.visa,
      ...(x.type === 'paid' && { jobId: x.jobId }),
      ...(x.rosterSlot && { rosterSlot: x.rosterSlot }),
      ...(x.scheduled && { scheduled: true }),
      ...(x.timing && {
        timing: {
          start: x.timing.start,
          end: x.timing.end,
          breakMinutes: x.timing.breakMinutes
        }
      })
    }))
  };
}

function toast(msg) {
  const e = $('toast');
  e.textContent = msg;
  e.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (e.hidden = true), 3500);
}

// Payroll calculations and overlapping visa fortnights
function periodFor(d) {
  const a = data.settings.anchor;
  return add(a, Math.floor((dateNumber(d) - dateNumber(a)) / 14) * 14);
}
function kind(d) {
  return dow(d) === 0 ? 'sunday' : dow(d) === 6 ? 'saturday' : 'weekday';
}
function jobFor(id) {
  return data.jobs.find((job) => job.id === id);
}
function rate(date, job) {
  return job.rateOverrides[date] ?? job[kind(date)];
}
function inRange(a, b, shifts = data.shifts) {
  return shifts.filter((x) => x.date >= a && x.date <= b);
}
function sum(arr, fn) {
  return round(arr.reduce((n, x) => n + fn(x), 0));
}
function calculate(periodStart) {
  const periodEnd = add(periodStart, 13);
  const shifts = inRange(periodStart, periodEnd).filter((x) => !x.scheduled);
  const paid = shifts.filter((shift) => shift.type === 'paid');
  const jobPay = [];
  for (const job of data.jobs) {
    const jobShifts = paid.filter((shift) => shift.jobId === job.id);
    const originalActive = job.id === originalJobId && !job.archived;
    if (jobShifts.length || originalActive) jobPay.push(calculateJob(job, jobShifts, periodEnd));
  }
  const gross = sum(jobPay, (pay) => pay.gross);
  const withholding = jobPay.some((pay) => pay.withholding === null)
    ? null
    : sum(jobPay, (pay) => pay.withholding);

  return {
    periodEnd,
    paid,
    jobPay,
    gross,
    withholding,
    takeHome: withholding === null ? null : round(gross - withholding),
    superGross: sum(jobPay, (pay) => pay.superGross),
    hours: sum(paid, (x) => x.hours),
    visa: visaTotals(periodStart, periodEnd, data.shifts).worked
  };
}
function calculateJob(job, paid, periodEnd) {
  const groups = {};
  const exceptionHours = new Map();

  for (const shift of paid) {
    if (job.rateOverrides[shift.date] !== undefined)
      exceptionHours.set(shift.date, (exceptionHours.get(shift.date) ?? 0) + shift.hours);
  }

  for (const dayType of ['weekday', 'saturday', 'sunday']) {
    const hours = sum(
      paid.filter((shift) => !exceptionHours.has(shift.date) && kind(shift.date) === dayType),
      (shift) => shift.hours
    );
    groups[dayType] = { hours, amount: round(hours * job[dayType]) };
  }

  const exceptions = [...exceptionHours.keys()].sort().map((date) => {
    const hours = round(exceptionHours.get(date));
    return { date, hours, amount: round(hours * rate(date, job)) };
  });
  const wages = sum([...Object.values(groups), ...exceptions], (group) => group.amount);
  const gross = round(wages + job.allowance);
  const withholding = fortnightlyWithholding(gross, periodEnd, job.withholdingScale);
  const superAllowance = job.includeAllowance ? job.allowance : 0;
  const superGross = round(((wages + superAllowance) * job.superRate) / 100);

  return { job, groups, exceptions, gross, withholding, superGross, hours: sum(paid, (x) => x.hours) };
}
// Payroll stores hundredths of an hour. Keep the original minutes for visa checks
// unless a different visa total was entered. Decimal overrides can include partial minutes.
const visaTime = (minutes) => Number((minutes / 60).toFixed(8));
const eveningClock = new Intl.DateTimeFormat('en-AU', {
  timeZone: trackerTimeZone, hour: '2-digit', hourCycle: 'h23'
});
function clockChange(date, from, to) {
  if (from >= 180 || to < 120) return false;
  const evening = dateNumber(date) * DAY + DAY / 2;
  return eveningClock.format(evening) !== eveningClock.format(evening - DAY);
}
function overnight(timing) {
  return timing && timing.end < timing.start && timing.end !== '00:00';
}
function visaTotals(start, end, shifts, breakDates = new Set()) {
  const totals = { worked: 0, scheduled: 0, draft: 0 };
  const previous = add(start, -1);
  let onBreak = 0, uncertain = false, clockChanged = false;
  for (const { date, timing, visa, hours, scheduled, draft } of shifts) {
    if (date < previous || date > end || (date === previous && !overnight(timing))) continue;
    const minutes = timing && visa === hours ? timedMinutes(timing) : visa * 60;
    if (!minutes) continue;
    let counted = minutes;
    let breakMinutes = breakDates.has(date) ? minutes : 0;
    if (timing) {
      const from = clockMinutes(timing.start), to = clockMinutes(timing.end);
      if (date >= start) clockChanged ||= clockChange(date, from, to > from ? to : 1440);
      if (overnight(timing)) {
        const next = add(date, 1);
        const first = 1440 - from;
        const split = date === previous || date === end || breakDates.has(date) !== breakDates.has(next);
        // Break timing and visa overrides have no timestamp. At an edge, show the
        // most that could fall inside this window and flag the split for review.
        if (split && minutes !== first + to) uncertain = true;
        const before = Math.min(minutes, first);
        const after = Math.min(minutes, to);
        if (date === previous) counted = minutes > first + to ? minutes : after;
        if (date === end) counted = minutes > first + to ? minutes : before;
        if (next <= end) clockChanged ||= clockChange(next, 0, to);
        if (date === previous) breakMinutes = breakDates.has(next) ? counted : 0;
        else if (date === end) breakMinutes = breakDates.has(date) ? counted : 0;
        else if (breakDates.has(date) !== breakDates.has(next)) {
          breakMinutes = breakDates.has(date) ? minutes - after : minutes - before;
        }
      }
    }
    totals[draft ? 'draft' : scheduled ? 'scheduled' : 'worked'] += counted;
    onBreak += breakMinutes;
  }
  const { worked, scheduled, draft } = totals;
  return {
    hours: visaTime(worked + scheduled + draft),
    worked: visaTime(worked), scheduled: visaTime(scheduled), draft: visaTime(draft),
    breakHours: visaTime(onBreak), uncertain, clockChanged
  };
}
function visaWindows(a, b, { drafts = visibleRosterDrafts(), proposal } = {}) {
  const windows = [];
  const { courseBreaks } = data.settings;
  // Visible drafts already exclude dismissed and saved roster IDs. An edit replaces either source.
  let shifts = [...data.shifts, ...drafts];
  if (proposal) shifts = [...shifts.filter((x) => x.id !== proposal.id), proposal];
  // A Sunday night shift can also affect the fortnight starting the next day.
  if (dow(b) === 0 && shifts.some((x) => x.date === b && overnight(x.timing))) b = add(b, 1);
  for (let d = add(monday(a), -7); d <= b; d = add(d, 7)) {
    const end = add(d, 13);
    if (end < a) continue;
    const breakDates = new Set();
    for (let date = d; date <= end; date = add(date, 1)) {
      if (courseBreaks.some((entry) => entry.start <= date && date <= entry.end)) breakDates.add(date);
    }
    const totals = visaTotals(d, end, shifts, breakDates);
    const session = breakDates.size === 0 ? 'in-session' : breakDates.size === 14 ? 'break' : 'mixed';
    windows.push({ start: d, end, ...totals, session });
  }
  return windows;
}
function visaSummary(windows) {
  const busiest = (session) => windows.filter((w) => w.session === session).reduce(
    (busiest, fortnight) => !busiest || fortnight.hours > busiest.hours ? fortnight : busiest,
    null
  );
  const worst = busiest('in-session');
  const mixed = busiest('mixed');
  const warnings = [];
  const roster = trackerAccount?.roster;
  if (roster?.warning) warnings.push(roster.warning);
  const first = add(windows[0].start, -1), last = windows.at(-1).end;
  const relevant = (shift) => shift.date >= first && shift.date <= last;
  if (data.shifts.some((shift) => {
    const latest = shift.scheduled && roster?.shifts.get(shift.id);
    return latest && latest.rosterSlot !== shift.rosterSlot && (relevant(shift) || relevant(latest));
  })) warnings.push('Humanforce changed a scheduled shift. Check the saved times and date before taking more work.');
  if (windows.some((w) => w.uncertain)) warnings.push('Check overnight hours. The split uses the highest possible hours on each side of the boundary.');
  if (windows.some((w) => w.clockChanged)) warnings.push('Check actual hours across the daylight saving change. Times use the local clock.');
  if (mixed) {
    warnings.push(`Course break overlap · ${range(mixed.start, mixed.end)} · ${visaHoursText(mixed.hours)} including break dates. Review before taking more work.`);
  }
  return {
    worst, warnings, review: warnings.length > 0,
    mixedRisk: mixed?.hours > visaLimit,
    workedOver: windows.find((w) => w.session === 'in-session' && !w.uncertain && !w.clockChanged && w.worked > visaLimit)
  };
}
function visaHoursText(hours) {
  // Show minutes when rounding to hundredths would change a timed duration.
  if (Math.abs(round(hours) - hours) > 1e-8) {
    const minutes = Math.round(hours * 60);
    if (Math.abs(minutes / 60 - hours) < 1e-8) {
      return `${minutes >= 60 ? Math.floor(minutes / 60) + ' h ' : ''}${minutes % 60} min`;
    }
    if (round(hours) === visaLimit) return hours > visaLimit ? `>${visaLimit} h` : `<${visaLimit} h`;
  }
  return hrs(hours);
}
function visaBalance(hours) {
  const difference = Math.abs(hours - visaLimit);
  // Never round spare time up or an excess down when mixing decimal and timed shifts.
  const minutes = difference * 60;
  const whole = hours > visaLimit ? Math.ceil(minutes - 1e-6) : Math.floor(minutes + 1e-6);
  const amount = difference && minutes < 1 - 1e-6 ? '<1 min' : visaHoursText(whole / 60);
  return `${amount} ${hours > visaLimit ? 'over limit' : 'remaining'}`;
}
function visaBreakdown({ worked, scheduled, draft }) {
  const parts = [`${visaHoursText(worked)} worked`];
  if (scheduled) parts.push(`${visaHoursText(scheduled)} scheduled`);
  if (draft) parts.push(`${visaHoursText(draft)} in drafts`);
  return parts.join(' · ');
}

// Pay summary, compliance panel, shift calendar and wage breakdown
function node(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt !== undefined) e.textContent = txt;
  return e;
}
function render() {
  const pay = calculate(start);
  $('periodTitle').textContent = range(start, pay.periodEnd);
  $('periodLabel').textContent = start === periodFor(today()) ? 'Current pay period' : 'Pay period';
  $('prev').disabled = start <= firstTrackerDate;
  $('next').disabled = pay.periodEnd >= lastTrackerDate;
  $('gross').textContent = money(pay.gross);
  $('takeHome').textContent = pay.takeHome === null ? '—' : money(pay.takeHome);
  $('withholdingSummary').textContent = pay.withholding === null
    ? 'PAYG rates unavailable for this period'
    : `${money(pay.withholding)} estimated PAYG withheld`;
  $('super').textContent = money(pay.superGross);
  $('superSub').textContent = pay.jobPay.length === 1
    ? `${pay.jobPay[0].job.superRate}% of eligible earnings`
    : 'Based on each job’s super rate';
  $('hours').textContent = hrs(pay.hours);
  $('hoursSub').textContent =
    `${pay.paid.length} paid shift${pay.paid.length === 1 ? '' : 's'} · ${visaHoursText(pay.visa)} confirmed visa hours`;
  renderSchedule();
  renderBreakdown(pay);
}
function renderSchedule() {
  const drafts = visibleRosterDrafts();
  renderForecast(drafts);
  renderCalendar(drafts);
}
function renderForecast(drafts = visibleRosterDrafts()) {
  renderCompliance(add(start, 13), drafts);
  if ($('shiftDialog').open) shiftPreview(true);
}
function renderCompliance(periodEnd, drafts) {
  const enabled = data.settings.compliance,
    st = $('status');
  $('complianceActive').hidden = !enabled;
  $('complianceOff').hidden = enabled;
  if (!enabled) {
    st.className = 'status off';
    st.textContent = 'Paused';
    return;
  }
  const windows = visaWindows(start, periodEnd, { drafts });
  const { worst, workedOver, review, warnings, mixedRisk } = visaSummary(windows);
  const risk = worst?.hours > visaLimit;
  st.className = 'status' + (risk || mixedRisk ? ' risk' : review || !worst ? ' off' : '');
  st.textContent = workedOver ? 'Over limit' : risk ? 'Projected over limit' : mixedRisk ? 'Review 48 h limit' : review ? 'Review'
    : !worst ? 'Scheduled break' : worst.hours === visaLimit ? 'At limit' : 'Within limit';

  const breakNote = $('complianceBreakNote');
  breakNote.hidden = !review && Boolean(worst);
  breakNote.textContent = review ? warnings.join(' ') : 'All overlapping fortnights fall within scheduled course breaks.';
  $('complianceMeter').hidden = !worst;
  if (worst) {
    const breakdown = visaBreakdown(worst);
    $('barFill').style.width = Math.min((worst.hours / visaLimit) * 100, 100) + '%';
    $('barFill').className = risk ? 'risk' : worst.hours >= 42 ? 'near' : '';
    $('bar').setAttribute('aria-valuenow', Math.min(worst.hours, visaLimit));
    $('bar').setAttribute('aria-valuetext', `${visaHoursText(worst.hours)} of ${visaLimit} h · ${breakdown}`);
    $('complianceHours').textContent = visaHoursText(worst.hours);
    $('complianceBreakdown').textContent = breakdown;
    $('remaining').textContent = review && !risk ? 'Review required' : visaBalance(worst.hours);
    $('remaining').classList.toggle('risk-text', risk);
    $('complianceNote').textContent = `Busiest in-session fortnight · ${range(worst.start, worst.end)}`;
    $('workedWarning').hidden = !workedOver || workedOver === worst;
    if (workedOver && workedOver !== worst) {
      $('workedWarning').textContent = `${visaHoursText(workedOver.worked)} already worked · ${range(workedOver.start, workedOver.end)}`;
    }
  }
  const el = $('windows');
  el.replaceChildren();
  for (const fortnight of windows) {
    const { start, end, hours, worked, scheduled, draft, breakHours, session } = fortnight;
    const overLimit = session !== 'break' && hours > visaLimit;
    let label = visaHoursText(hours);
    if (session === 'break') label += ' · Scheduled break';
    if (session === 'mixed') label += ` · ${visaHoursText(hours - breakHours)} in session · ${visaHoursText(breakHours)} on break · Review`;
    else if (fortnight.uncertain || fortnight.clockChanged) label += ' · Review times';
    else if (overLimit) label += worked > visaLimit ? ' · over limit' : ' · projected over limit';
    const row = node('li', 'window-row');
    row.append(
      node('span', '', range(start, end)),
      node('span', overLimit ? 'risk-text' : '', label)
    );
    if (scheduled || draft) row.append(node('span', 'window-breakdown muted', visaBreakdown(fortnight)));
    el.append(row);
  }
}
function renderCalendar(drafts) {
  const host = $('calendar');
  const currentDate = today();
  const roster = trackerAccount?.roster;
  $('rosterStatus').hidden = !roster?.url;
  $('rosterStatus').textContent = roster?.message ?? '';
  $('addToday').hidden = currentDate < start || currentDate > add(start, 13);
  host.replaceChildren();
  for (let w = 0; w < 2; w++) {
    const a = add(start, w * 7),
      b = add(a, 6),
      saved = inRange(a, b),
      list = saved.filter((x) => !x.scheduled),
      visible = [...saved, ...inRange(a, b, drafts)],
      paidHours = sum(list, (x) => x.type === 'paid' ? x.hours : 0),
      visa = visaTotals(a, b, [...data.shifts, ...drafts]),
      week = node('div', 'calendar-week'),
      header = node('div', 'week-header');
    const dates = `${fmt(a, { day: 'numeric', month: 'short' })} – ${fmt(b, { day: 'numeric', month: 'short' })}`;
    week.id = `calendarWeek${w + 1}`;
    $(`week${w + 1}Dates`).textContent = dates;
    header.append(
      node('strong', '', `Week ${w + 1} · ${dates}`),
      node(
        'span',
        '',
        `${hrs(paidHours)} paid · ${visaHoursText(visa.hours)} ${visa.draft || visa.scheduled ? 'projected visa hours' : 'visa hours'}`
      )
    );
    const grid = node('div', 'week-grid');
    for (let i = 0; i < 7; i++) {
      const d = add(a, i),
        k = kind(d),
        shifts = visible.filter((x) => x.date === d),
        day = node(
          'article',
          'day ' +
            (k === 'saturday' ? 'sat' : k === 'sunday' ? 'sun' : '') +
            (d === currentDate ? ' today' : '')
        );
      day.setAttribute(
        'aria-label',
        fmt(d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      );
      const top = node('div', 'day-top');
      top.append(
        node('span', 'day-name', fmt(d, { weekday: 'short' })),
        node('span', 'day-number', fmt(d, { day: 'numeric' }))
      );
      day.append(top);
      if (d === currentDate) {
        day.setAttribute('aria-current', 'date');
        day.append(node('span', 'day-today', 'Today'));
      }
      if (shifts.length) {
        const wrap = node('div', 'day-shifts');
        for (const x of shifts) {
          const paid = x.type === 'paid';
          const job = jobFor(x.jobId);
          const planned = x.draft || x.scheduled;
          const latest = roster?.shifts.get(x.id);
          const changed = x.scheduled && latest && latest.rosterSlot !== x.rosterSlot;
          const label = x.draft ? 'Humanforce draft' : job?.name ?? 'Other work';
          const details = planned
            ? [x.scheduled && 'Scheduled', x.timing ? `${x.timing.start}–${x.timing.end}` : hrs(x.hours)]
              .filter(Boolean).join(' · ')
            : paid ? `${hrs(x.hours)} · ${money(rate(d, job))}/h` : `${hrs(x.hours)} visa`;
          const chip = node('div', planned ? 'shift roster-shift' : paid ? 'shift' : 'shift other');
          const edit = node('button', 'edit');
          edit.type = 'button';
          edit.title = x.draft ? 'Review draft' : 'Edit shift';
          edit.append(
            node('span', 'shift-job', label),
            node('span', 'shift-details', changed ? `${details} · Roster changed` : details)
          );
          edit.setAttribute(
            'aria-label',
            `${x.draft ? 'Review' : 'Edit'} ${label} on ${d}, ${details}${changed ? ', roster changed' : ''}`
          );
          edit.onclick = () => openShift(d, x);
          const del = node('button', '', '×');
          del.type = 'button';
          del.title = x.draft ? 'Remove draft' : 'Remove shift';
          del.setAttribute('aria-label', x.draft ? `Remove Humanforce draft on ${d}, ${details}` : `Remove shift on ${d}`);
          del.onclick = () => removeShift(x.id, x.draft);
          chip.append(edit, del);
          wrap.append(chip);
        }
        day.append(wrap);
        const paid = list.filter((x) => x.date === d && x.type === 'paid');
        if (paid.length) {
          const hoursByJob = new Map();
          for (const shift of paid) {
            hoursByJob.set(shift.jobId, (hoursByJob.get(shift.jobId) ?? 0) + shift.hours);
          }
          const total = sum([...hoursByJob], ([id, hours]) => round(round(hours) * rate(d, jobFor(id))));
          day.append(node('div', 'day-total', `${hrs(sum(paid, (x) => x.hours))} · ${money(total)}`));
        }
      }
      const btn = node('button', 'add', '+ Add shift');
      btn.type = 'button';
      btn.disabled = !isDate(d);
      btn.setAttribute('aria-label', 'Add shift on ' + d);
      btn.onclick = () => openShift(d);
      day.append(btn);
      grid.append(day);
    }
    week.append(header, grid);
    host.append(week);
  }
  selectWeek(selectedWeek);
  renderShiftReminder(drafts);
}
function selectWeek(week) {
  selectedWeek = week;
  $('calendar').dataset.week = week;
  $('week1Btn').setAttribute('aria-pressed', week === 1);
  $('week2Btn').setAttribute('aria-pressed', week === 2);
}
function renderBreakdown(pay) {
  const t = $('breakdown');
  t.replaceChildren();
  function addRow(values, heading = false) {
    const tr = node('tr');
    values.forEach((value, i) => {
      const cell = node(heading && i === 0 ? 'th' : 'td', '', value);
      if (cell.tagName === 'TH') cell.scope = 'row';
      tr.append(cell);
    });
    if (heading) tr.className = 'breakdown-job';
    t.append(tr);
  }
  const showJobs = pay.jobPay.length > 1 || pay.jobPay.some(({ job }) => job.id !== originalJobId);
  for (const { job, groups, exceptions, hours, gross } of pay.jobPay) {
    if (showJobs) addRow([job.name, hrs(hours), money(gross)], true);
    for (const [type, label] of [['weekday', 'Weekday'], ['saturday', 'Saturday'], ['sunday', 'Sunday']]) {
      const group = groups[type];
      if (!showJobs || group.hours) addRow([label, hrs(group.hours), money(group.amount)]);
    }
    for (const { date, hours, amount } of exceptions) {
      addRow([`Exception rate (${fmt(date, { day: 'numeric', month: 'short' })})`, hrs(hours), money(amount)]);
    }
    if (!showJobs || job.allowance) addRow(['Allowance', '—', money(job.allowance)]);
  }
  addRow(['Gross wage', hrs(pay.hours), money(pay.gross)]);
  $('breakdownWithholding').textContent = pay.withholding === null ? '—' : money(-pay.withholding || 0);
  $('breakdownTakeHome').textContent = pay.takeHome === null ? '—' : money(pay.takeHome);
  $('breakdownSuper').textContent = money(pay.superGross);
  $('totalPackage').textContent =
    `Gross wage + employer super: ${money(round(pay.gross + pay.superGross))}`;
}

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

// Shift editor
function openShift(d, x = null) {
  activeDate = d;
  activeShift = x?.id || null;
  activeRosterDraft = x?.draft ? x : null;
  const scheduled = Boolean(x?.draft || x?.scheduled);
  const latest = x?.scheduled && trackerAccount?.roster?.shifts.get(x.id);
  const rosterChanged = latest && latest.rosterSlot !== x.rosterSlot;
  $('shiftTitle').textContent = x?.draft ? 'Review Humanforce shift' : x ? 'Edit shift' : 'Add shift';
  $('logRosterShiftField').hidden = !scheduled;
  $('logRosterShift').checked = false;
  $('rosterShiftNote').hidden = !scheduled;
  $('rosterShiftNote').textContent = rosterChanged
    ? `Humanforce now shows ${fmt(latest.date, { day: 'numeric', month: 'short' })}, ${latest.timing.start}–${latest.timing.end}. Check actual times before logging.`
    : 'Check actual times and the unpaid break before logging this shift as worked.';
  $('shiftDate').textContent = fmt(d, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
  $('shiftJobLabel').textContent = x?.draft || x?.rosterSlot ? 'Assign to' : 'Job';
  const select = $('shiftType');
  const available = data.jobs.filter((job) => !job.archived || job.id === x?.jobId);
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
  $('deleteShift').hidden = !x;
  $('deleteShift').textContent = x?.draft ? 'Remove draft' : 'Remove shift';
  $('shiftError').textContent = '';
  shiftPreview();
  $('shiftDialog').showModal();
  if (!mobileLayout.matches) $(x?.timing ? 'shiftStart' : 'shiftHours').focus();
}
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
function shiftVisaHours(hours) {
  const override = $('visaHours');
  return override.disabled || override.value === '' ? hours : override.valueAsNumber;
}
function rosterDraftChanged() {
  return activeRosterDraft && trackerAccount?.roster?.shifts.get(activeShift)?.rosterSlot !== activeRosterDraft.rosterSlot;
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
    preview.textContent = 'The roster changed. Reopen the latest draft to check your hours.';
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
  previewCompliance(hours, scheduled);
  $('saveShift').textContent = scheduled ? 'Save scheduled shift' : 'Save shift';
  if (!$('shiftType').value) {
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
    const hourlyRate = useExceptionRate ? exceptionRate.valueAsNumber : job[kind(activeDate)];
    const estimate = hours > 0
      ? ` · Estimated shift earnings: ${money(round(hours * hourlyRate))}`
      : '';
    $('shiftEstimate').textContent = `Rate: ${money(hourlyRate)}/h${estimate}`;
  } else {
    $('shiftEstimate').textContent = 'Counts toward visa hours only.';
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
    const rosterSlot = original?.rosterSlot ?? activeRosterDraft?.rosterSlot;
    const scheduled = !$('logRosterShiftField').hidden && !$('logRosterShift').checked;
    const job = jobFor($('shiftType').value);
    const type = job ? 'paid' : 'other';
    const timing = $('useShiftTimes').checked ? readShiftTiming() : null;
    const hours = timing ? timedHours(timing) : Number($('shiftHours').value);
    const visa = shiftVisaHours(hours);
    const id = activeShift || newId();
    const shift = {
      id, date: activeDate, type, hours, visa,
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
    data = validate({
      ...data,
      jobs,
      shifts: [...data.shifts.filter((x) => x.id !== id), shift]
    });
    persist();
    $('shiftDialog').close();
    render();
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

// Dialog controls and pay period navigation
// WebKit can mark dialog autofocus and restored focus as keyboard focus after a tap.
document.addEventListener('pointerdown', (event) => {
  document.documentElement.classList.toggle('touch-input', event.pointerType === 'touch');
}, true);
document.addEventListener('keydown', () => {
  document.documentElement.classList.remove('touch-input');
}, true);

const appMenu = $('appMenu');
const appMenuToggle = $('appMenuToggle');
$('settingsBtn').onclick = () => {
  appMenu.open = false;
  appMenuToggle.focus();
  openSettings();
};
document.addEventListener('click', (event) => {
  if (appMenu.open && !appMenu.contains(event.target)) appMenu.open = false;
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !appMenu.open) return;
  event.preventDefault();
  appMenu.open = false;
  appMenuToggle.focus();
});
$('week1Btn').onclick = () => selectWeek(1);
$('week2Btn').onclick = () => selectWeek(2);
$('addToday').onclick = () => {
  const date = today();
  showPeriod(date);
  openShift(date);
};
document
  .querySelectorAll('[data-close]')
  .forEach((b) => (b.onclick = () => $(b.dataset.close).close()));
function showPeriod(date) {
  if (!isDate(date)) return;
  start = periodFor(date);
  selectedWeek = date < add(start, 7) ? 1 : 2;
  render();
}
$('prev').onclick = () => {
  const date = add(start, -14);
  showPeriod(date < firstTrackerDate ? firstTrackerDate : date);
};
$('next').onclick = () => showPeriod(add(start, 14));
$('current').onclick = () => showPeriod(today());
$('jump').onclick = () => {
  $('jumpDate').value = start < firstTrackerDate ? firstTrackerDate : start;
  $('jumpDialog').showModal();
};
$('jumpForm').onsubmit = (e) => {
  e.preventDefault();
  $('jumpDialog').close();
  showPeriod($('jumpDate').value);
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

// Safari can also send a native gesture event for a pinch.
document.addEventListener('gesturestart', (event) => {
  if (matchMedia('screen and (pointer: coarse)').matches) event.preventDefault();
}, { passive: false });

// Keep mobile dialogs above keyboards that shrink only the visual viewport.
if (window.visualViewport) {
  const viewport = window.visualViewport;
  const settingsDialog = $('settingsDialog');
  const positionMobileDialogs = () => {
    const inset = viewport.scale === 1
      ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
      : 0;
    document.documentElement.style.setProperty('--keyboard-inset', `${inset}px`);
    const offsetTop = viewport.scale === 1 ? viewport.offsetTop : 0;
    document.documentElement.style.setProperty('--settings-viewport-top', `${offsetTop}px`);
    settingsDialog.classList.toggle('is-zoomed', viewport.scale > 1.01);
  };
  viewport.addEventListener('resize', positionMobileDialogs);
  viewport.addEventListener('scroll', positionMobileDialogs);
}

