'use strict';

const KEY = 'fortnight-wage-tracker-v1';
const DAY = 86400000;
const trackerTimeZone = 'Australia/Melbourne';
const firstTrackerDate = '1900-01-01';
const lastTrackerDate = '2099-12-31';
const originalJobId = 'original-job';
const originalJobName = 'IELTS Operations Assistant';
const jobRateFields = ['weekday', 'saturday', 'sunday', 'superRate', 'allowance'];
function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // randomUUID requires HTTPS, but LAN development can use getRandomValues.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (n, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') +
    n.toString(16).padStart(2, '0')).join('');
}
const isUuid = (id) => typeof id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);

// Calendar dates and display formatting
const dateNumber = (s) => Date.parse(s + 'T00:00:00Z') / DAY;
const dateISO = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const add = (s, n) => dateISO(dateNumber(s) + n);
const dow = (s) => new Date(dateNumber(s) * DAY).getUTCDay();
const monday = (s) => add(s, -((dow(s) + 6) % 7));
const trackerDate = new Intl.DateTimeFormat('en-AU', {
  timeZone: trackerTimeZone, year: 'numeric', month: '2-digit', day: '2-digit'
});
const today = () => {
  const p = trackerDate.formatToParts(new Date());
  const v = (k) => p.find((x) => x.type === k).value;
  return `${v('year')}-${v('month')}-${v('day')}`;
};
// Calendar cells and report rows reuse a small set of date formats.
const dateFormats = new Map();
function fmt(s, opts) {
  const key = JSON.stringify(opts);
  let formatter = dateFormats.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', ...opts });
    dateFormats.set(key, formatter);
  }
  return formatter.format(dateNumber(s) * DAY);
}
const range = (a, b) =>
  `${fmt(a, { day: 'numeric', month: 'short', ...(a.slice(0, 4) !== b.slice(0, 4) ? { year: 'numeric' } : {}) })} – ${fmt(b, { day: 'numeric', month: 'short', year: 'numeric' })}`;
const money = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format;
const formatHours = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 }).format;
const round = (n) => Math.round((n + Math.abs(n) * Number.EPSILON) * 100) / 100;
const hourNumber = (n) => formatHours(round(n));
const hrs = (n) => hourNumber(n) + ' h';

// Tracker state and backup validation
function emptyTrackerData() {
  return {
    settings: { anchor: monday(today()), compliance: true, courseBreaks: [], taxBrackets: [] },
    jobs: [],
    shifts: [],
    dismissedRosterDrafts: []
  };
}
let data = emptyTrackerData();

const isDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  s >= firstTrackerDate &&
  s <= lastTrackerDate &&
  Number.isFinite(dateNumber(s)) &&
  dateISO(dateNumber(s)) === s;
// The first fortnight can start up to 13 days before the first tracker date.
function isPeriodStart(date) {
  return isDate(date) || (/^1899-12-(19|2\d|3[01])$/.test(date));
}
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

// Use local calendar minutes, just like the database's half-open timestamp
// ranges. A break has no position within a shift, so reserve the entire span.
function workedSpan(shift) {
  if (shift.scheduled || shift.draft || !shift.timing) return null;
  const midnight = dateNumber(shift.date) * 1440;
  const start = midnight + clockMinutes(shift.timing.start);
  const end = midnight + clockMinutes(shift.timing.end);
  return { shift, start, end: end < start ? end + 1440 : end };
}

function conflictingShift(candidate, saved) {
  const span = workedSpan(candidate);
  if (!span) return null;
  return saved.find((x) => {
    if (x.id === candidate.id) return false;
    const other = workedSpan(x);
    return other && span.start < other.end && other.start < span.end;
  });
}

function spanLabel({ date, timing }) {
  return `${date} ${timing.start}–${timing.end}`;
}

function checkWorkedSpans(shifts) {
  const spans = shifts.map(workedSpan).filter(Boolean).sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].start < spans[i - 1].end) {
      throw Error(`Worked shifts overlap on ${spanLabel(spans[i - 1].shift)} and ${spanLabel(spans[i].shift)}. Check the times.`);
    }
  }
}

function possibleDuplicate(shift, saved) {
  return !shift.scheduled && saved.some((x) =>
    x.id !== shift.id && !x.scheduled && x.date === shift.date && x.type === shift.type &&
    x.jobId === shift.jobId && x.hours === shift.hours && (!x.timing || !shift.timing)
  );
}

function validateRate(entry) {
  if (!isDate(entry?.effectiveFrom)) throw Error('Enter a valid effective date.');
  const rate = { effectiveFrom: entry.effectiveFrom };
  for (const k of jobRateFields) {
    const n = entry[k];
    if (!Number.isFinite(n) || n < 0 || n > (k === 'superRate' ? 100 : 10000) || round(n) !== n)
      throw Error('Invalid setting: ' + k);
    rate[k] = n;
  }
  const { includeAllowance, allowanceMode, withholdingScale } = entry;
  if (typeof includeAllowance !== 'boolean' ||
      !['none', 'every_fortnight', 'worked_fortnight'].includes(allowanceMode))
    throw Error('Invalid allowance setting.');
  if (!isWithholdingScale(withholdingScale)) throw Error('Invalid PAYG withholding scale.');
  return { ...rate, includeAllowance, allowanceMode, withholdingScale };
}

function validateJob(job) {
  if (!job || typeof job.id !== 'string' || !job.id || job.id === 'other' ||
      typeof job.name !== 'string' || !job.name.trim() || job.name.length > 80 ||
      (job.archived !== undefined && job.archived !== true))
    throw Error('Invalid job profile.');
  // Old backups had one configuration per job, with no employment dates.
  const legacy = job.rates === undefined;
  const startDate = legacy ? firstTrackerDate : job.startDate;
  const endDate = job.endDate ?? null;
  if (!isDate(startDate) || (endDate !== null && (!isDate(endDate) || endDate < startDate)))
    throw Error('Check the job start and end dates.');
  const entries = legacy ? [{
    ...job, effectiveFrom: startDate, withholdingScale: job.withholdingScale ?? defaultWithholdingScale,
    allowanceMode: job.id === originalJobId ? 'every_fortnight' : 'worked_fortnight'
  }] : job.rates;
  if (!Array.isArray(entries)) throw Error('Invalid rate history.');
  const rates = entries.map(validateRate).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  if (new Set(rates.map((r) => r.effectiveFrom)).size !== rates.length)
    throw Error('A pay rate already starts on this date.');
  const { rateOverrides = {} } = job;
  if (!rateOverrides || typeof rateOverrides !== 'object' || Array.isArray(rateOverrides))
    throw Error('Invalid exception pay rates in backup.');
  for (const [date, rate] of Object.entries(rateOverrides)) {
    if (!isDate(date) || !Number.isFinite(rate) || rate < 0 || rate > 10000 || round(rate) !== rate)
      throw Error('Invalid exception pay rate in backup.');
  }
  const { paydayDelayDays = 0 } = job;
  if (!Number.isInteger(paydayDelayDays) || paydayDelayDays < 0 || paydayDelayDays > 32767)
    throw Error('Enter a valid number of whole days after the period ends.');
  const payDates = job.payDates ?? {};
  if (typeof payDates !== 'object' || Array.isArray(payDates) ||
      Object.entries(payDates).some(([period, date]) => !isPeriodStart(period) || !isDate(date)))
    throw Error('Invalid pay date in backup.');
  return {
    id: isUuid(job.id) ? job.id : newId(), name: job.name.trim(), startDate, endDate, rates,
    rateOverrides: { ...rateOverrides }, paydayDelayDays, payDates: { ...payDates },
    ...(job.archived && { archived: true })
  };
}

function employed(job, date) {
  return date >= job.startDate && (!job.endDate || date <= job.endDate);
}

function rateAt(job, date) {
  return job.rates.findLast((entry) => entry.effectiveFrom <= date);
}

function validateTaxBrackets(brackets = []) {
  if (!Array.isArray(brackets)) throw Error('Invalid tax brackets.');
  const keys = new Set();
  return brackets.map(entry => {
    const { year, threshold, rate } = entry ?? {};
    if (!Number.isInteger(year) || year < 1899 || year > 2099)
      throw Error('Invalid financial year for tax brackets.');
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 9999999999.99 || round(threshold) !== threshold)
      throw Error('Enter a valid income threshold in dollars and cents.');
    if (!Number.isFinite(rate) || rate < 0 || rate > 100 || round(rate) !== rate)
      throw Error('Enter a rate from 0 to 100 with up to two decimal places.');
    const key = year + ':' + threshold;
    if (keys.has(key)) throw Error('Each bracket needs a different threshold.');
    keys.add(key);
    return { year, threshold, rate };
  }).sort((a, b) => b.year - a.year || a.threshold - b.threshold);
}

function validate(obj, { allowExistingOverlaps = false } = {}) {
  if (!obj || typeof obj !== 'object' || !obj.settings || !Array.isArray(obj.shifts))
    throw Error('Invalid tracker backup.');
  const { anchor, compliance, courseBreaks = [] } = obj.settings;
  if (!isDate(anchor)) throw Error('Invalid payroll anchor.');
  if (typeof compliance !== 'boolean') throw Error('Invalid compliance setting.');
  if (!Array.isArray(courseBreaks) || courseBreaks.some((entry) =>
    !isDate(entry?.start) || !isDate(entry?.end) || entry.start > entry.end ||
    (entry.name != null && (typeof entry.name !== 'string' || entry.name.length > 100))
  )) throw Error('Enter valid course break dates with the last day on or after the first day.');
  const breakIds = courseBreaks.map((b) => b.id).filter(isUuid);
  if (new Set(breakIds).size !== breakIds.length) throw Error('Duplicate course breaks in backup.');
  const legacy = obj.jobs === undefined;
  const profiles = legacy
    ? [{ ...obj.settings, id: originalJobId, name: originalJobName, rateOverrides: obj.rateOverrides }]
    : obj.jobs;
  if (!Array.isArray(profiles)) throw Error('Invalid job profiles.');
  const jobs = profiles.map(validateJob);
  const jobIds = new Map(profiles.map((profile, i) => [profile.id, jobs[i]]));
  if (jobIds.size !== jobs.length) throw Error('Duplicate job profiles.');
  const { dismissedRosterDrafts = [] } = obj;
  if (!Array.isArray(dismissedRosterDrafts) || dismissedRosterDrafts.some((id) => typeof id !== 'string' || !id.trim()))
    throw Error('Invalid dismissed Humanforce drafts in backup.');
  const shifts = obj.shifts.map((x) => {
    const job = jobIds.get(legacy ? originalJobId : x?.jobId);
    if (x?.type === 'paid') {
      if (!job || !employed(job, x.date)) throw Error('Check that all shifts fall within the job dates.');
      if (!x.scheduled && !rateAt(job, x.date)) throw Error('A worked shift has no effective pay rate on ' + x.date + '.');
    }
    return { ...x, jobId: job?.id };
  });
  const ids = new Set(), databaseIds = new Set(),
    totals = new Map();
  for (const x of shifts) {
    if (
      !x ||
      typeof x.id !== 'string' ||
      !x.id.trim() ||
      ids.has(x.id) ||
      !isDate(x.date) ||
      !['paid', 'other'].includes(x.type) ||
      round(x.hours) !== x.hours || round(x.visa) !== x.visa ||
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
    const dbId = x.rosterSlot ? x.dbId : x.id;
    if (isUuid(dbId)) {
      if (databaseIds.has(dbId)) throw Error('Duplicate shift record in backup.');
      databaseIds.add(dbId);
    }
    ids.add(x.id);
    if (x.scheduled) continue;
    const t = totals.get(x.date) || [0, 0];
    t[0] += x.type === 'paid' ? x.hours : 0;
    t[1] += x.visa;
    if (round(t[0]) > 24 || round(t[1]) > 24) throw Error('Daily hours exceed 24 in backup.');
    totals.set(x.date, t);
  }
  if (!allowExistingOverlaps) checkWorkedSpans(shifts);
  return {
    settings: {
      anchor,
      compliance,
      taxBrackets: validateTaxBrackets(obj.settings.taxBrackets),
      courseBreaks: courseBreaks.map(({ id, start, end, name }) =>
        ({ id: isUuid(id) ? id : newId(), start, end, name: name ?? null }))
        .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))
    },
    jobs,
    dismissedRosterDrafts: [...new Set(dismissedRosterDrafts)],
    shifts: shifts.map((x) => ({
      id: x.rosterSlot || isUuid(x.id) ? x.id : newId(),
      ...(x.rosterSlot && { dbId: isUuid(x.dbId) ? x.dbId : newId() }),
      ...(typeof x.notes === 'string' && { notes: x.notes }),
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

function periodFor(d) {
  const a = data.settings.anchor;
  return add(a, Math.floor((dateNumber(d) - dateNumber(a)) / 14) * 14);
}
function scheduledPayday(periodStart, delayDays = 0) {
  return add(periodStart, 13 + delayDays);
}
function paydayFor(job, periodStart) {
  return job.payDates?.[periodStart] ?? scheduledPayday(periodStart, job.paydayDelayDays);
}
function kind(d) {
  return dow(d) === 0 ? 'sunday' : dow(d) === 6 ? 'saturday' : 'weekday';
}
function jobFor(id) {
  return data.jobs.find((job) => job.id === id);
}
function rate(date, job) {
  return job.rateOverrides[date] ?? rateAt(job, date)?.[kind(date)];
}
function inRange(a, b, shifts = data.shifts) {
  return shifts.filter((x) => x.date >= a && x.date <= b);
}
function sum(arr, fn) {
  return round(arr.reduce((n, x) => n + fn(x), 0));
}
