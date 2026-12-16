'use strict';

const KEY = 'fortnight-wage-tracker-v1';
const DAY = 86400000;
const trackerTimeZone = 'Australia/Melbourne';
const firstTrackerDate = '1900-01-01';
const lastTrackerDate = '2099-12-31';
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
