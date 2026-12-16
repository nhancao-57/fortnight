'use strict';

const $ = (id) => document.getElementById(id);
const KEY = 'fortnight-wage-tracker-v1';
const DAY = 86400000;
const mobileLayout = matchMedia(
  'screen and (max-width: 700px), screen and (hover: none) and (pointer: coarse)'
);
const shiftJobs = Object.fromEntries(
  Array.from($('shiftType').options, (option) => [option.value, option.text])
);

// Calendar dates and display formatting
const dateNumber = (s) => Date.parse(s + 'T00:00:00Z') / DAY;
const dateISO = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const add = (s, n) => dateISO(dateNumber(s) + n);
const dow = (s) => new Date(dateNumber(s) * DAY).getUTCDay();
const monday = (s) => add(s, -((dow(s) + 6) % 7));
const today = () => {
  const p = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Melbourne',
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
const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const hrs = (n) => round(n).toLocaleString('en-AU', { maximumFractionDigits: 2 }) + ' h';

// Tracker state and backup validation
const defaults = () => ({
  weekday: 34.44,
  saturday: 39.27,
  sunday: 47.39,
  superRate: 12,
  allowance: 33.58,
  includeAllowance: true,
  withholdingScale: defaultWithholdingScale,
  anchor: monday(today()),
  compliance: true
});
let data = { settings: defaults(), shifts: [], rateOverrides: {} };
let start;
let selectedWeek = 1;
let activeShift = null;
let activeDate = null;
let activeRosterDraft = null;
let toastTimer;
const isDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(dateNumber(s)) &&
  dateISO(dateNumber(s)) === s &&
  s >= '1900-01-01' &&
  s <= '2099-12-31';

function timedHours({ start, end, breakMinutes }) {
  const clockTime = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
  if (
    typeof start !== 'string' ||
    typeof end !== 'string' ||
    !clockTime.test(start) ||
    !clockTime.test(end)
  ) {
    throw Error('Enter a start and end time.');
  }
  if (start === end) throw Error('Start and end times must differ.');

  const startMinutes = Number(start.slice(0, 2)) * 60 + Number(start.slice(3));
  const endMinutes = Number(end.slice(0, 2)) * 60 + Number(end.slice(3));
  const duration = (endMinutes - startMinutes + 1440) % 1440;
  if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes >= duration) {
    throw Error('Enter a break in whole minutes shorter than the shift.');
  }
  return round((duration - breakMinutes) / 60);
}

function validate(obj) {
  if (!obj || typeof obj !== 'object' || !obj.settings || !Array.isArray(obj.shifts))
    throw Error('Invalid tracker backup.');
  const s = obj.settings;
  for (const k of ['weekday', 'saturday', 'sunday', 'superRate', 'allowance'])
    if (
      typeof s[k] !== 'number' ||
      !Number.isFinite(s[k]) ||
      s[k] < 0 ||
      s[k] > (k === 'superRate' ? 100 : 10000)
    )
      throw Error('Invalid setting: ' + k);
  for (const k of ['includeAllowance', 'compliance'])
    if (typeof s[k] !== 'boolean') throw Error('Invalid setting: ' + k);
  const { withholdingScale = defaultWithholdingScale } = s;
  if (!isWithholdingScale(withholdingScale)) throw Error('Invalid PAYG withholding scale.');
  if (!isDate(s.anchor)) throw Error('Invalid payroll anchor.');
  const { rateOverrides = {} } = obj;
  if (!rateOverrides || typeof rateOverrides !== 'object' || Array.isArray(rateOverrides))
    throw Error('Invalid exception pay rates in backup.');
  const { dismissedRosterDrafts = [] } = obj;
  if (!Array.isArray(dismissedRosterDrafts) || dismissedRosterDrafts.some((id) => typeof id !== 'string' || !id))
    throw Error('Invalid dismissed Humanforce drafts in backup.');
  for (const [date, rate] of Object.entries(rateOverrides)) {
    if (!isDate(date) || !Number.isFinite(rate) || rate < 0 || rate > 10000 || round(rate) !== rate)
      throw Error('Invalid exception pay rate in backup.');
  }
  let ids = new Set(),
    totals = new Map();
  for (const x of obj.shifts) {
    if (
      !x ||
      typeof x.id !== 'string' ||
      !x.id ||
      ids.has(x.id) ||
      !isDate(x.date) ||
      !['paid', 'other'].includes(x.type) ||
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
      (x.rosterSlot !== undefined &&
        (typeof x.rosterSlot !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}-\d{2}:\d{2}$/.test(x.rosterSlot))) ||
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
    settings: { ...s, withholdingScale },
    rateOverrides: { ...rateOverrides },
    dismissedRosterDrafts: [...new Set(dismissedRosterDrafts)],
    shifts: obj.shifts.map((x) => ({
      id: x.id,
      date: x.date,
      type: x.type,
      hours: x.hours,
      visa: x.visa,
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
function rate(d) {
  return data.rateOverrides[d] ?? data.settings[kind(d)];
}
function inRange(a, b) {
  return data.shifts.filter((x) => !x.scheduled && x.date >= a && x.date <= b);
}
function sum(arr, fn) {
  return round(arr.reduce((n, x) => n + fn(x), 0));
}
function calculate(periodStart) {
  const periodEnd = add(periodStart, 13);
  const shifts = inRange(periodStart, periodEnd);
  const paid = shifts.filter((shift) => shift.type === 'paid');
  const groups = {};
  const exceptionHours = new Map();

  for (const shift of paid) {
    if (data.rateOverrides[shift.date] !== undefined)
      exceptionHours.set(shift.date, (exceptionHours.get(shift.date) ?? 0) + shift.hours);
  }

  for (const dayType of ['weekday', 'saturday', 'sunday']) {
    const hours = sum(
      paid.filter((shift) => !exceptionHours.has(shift.date) && kind(shift.date) === dayType),
      (shift) => shift.hours
    );
    groups[dayType] = { hours, amount: round(hours * data.settings[dayType]) };
  }

  const exceptions = [...exceptionHours.keys()].sort().map((date) => {
    const hours = round(exceptionHours.get(date));
    return { date, hours, amount: round(hours * rate(date)) };
  });
  const wages = sum([...Object.values(groups), ...exceptions], (group) => group.amount);
  const gross = round(wages + data.settings.allowance);
  const withholding = fortnightlyWithholding(gross, periodEnd, data.settings.withholdingScale);
  const superAllowance = data.settings.includeAllowance ? data.settings.allowance : 0;
  const superGross = round(((wages + superAllowance) * data.settings.superRate) / 100);

  return {
    periodEnd,
    shifts,
    paid,
    groups,
    exceptions,
    wages,
    gross,
    withholding,
    takeHome: withholding === null ? null : round(gross - withholding),
    superGross,
    hours: sum(paid, (x) => x.hours),
    visa: sum(shifts, (x) => x.visa)
  };
}
function visaWindows(a, b) {
  const windows = [];
  for (let d = add(monday(a), -7); d <= b; d = add(d, 7)) {
    const end = add(d, 13);
    if (end >= a) windows.push({ start: d, end, hours: sum(inRange(d, end), (x) => x.visa) });
  }
  return windows;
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
  const settings = data.settings;
  $('periodTitle').textContent = range(start, pay.periodEnd);
  $('periodLabel').textContent = start === periodFor(today()) ? 'Current pay period' : 'Pay period';
  $('gross').textContent = money(pay.gross);
  $('takeHome').textContent = pay.takeHome === null ? '—' : money(pay.takeHome);
  $('withholdingSummary').textContent = pay.withholding === null
    ? 'PAYG rates unavailable for this period'
    : `${money(pay.withholding)} estimated PAYG withheld`;
  $('super').textContent = money(pay.superGross);
  $('superSub').textContent = `${settings.superRate}% of eligible earnings`;
  $('hours').textContent = hrs(pay.hours);
  $('hoursSub').textContent =
    `${pay.paid.length} paid shift${pay.paid.length === 1 ? '' : 's'} · ${hrs(pay.visa)} visa-counted`;
  renderCompliance(pay.periodEnd);
  renderCalendar();
  renderBreakdown(pay);
}
function renderCompliance(periodEnd) {
  const enabled = data.settings.compliance,
    st = $('status');
  $('complianceActive').hidden = !enabled;
  $('complianceOff').hidden = enabled;
  if (!enabled) {
    st.className = 'status off';
    st.textContent = 'Paused';
    return;
  }
  const w = visaWindows(start, periodEnd),
    worst = w.reduce((a, b) => (b.hours > a.hours ? b : a)),
    risk = worst.hours > 48;
  st.className = 'status' + (risk ? ' risk' : '');
  st.textContent = risk ? 'Over limit' : 'Within limit';
  $('barFill').style.width = Math.min((worst.hours / 48) * 100, 100) + '%';
  $('barFill').className = risk ? 'risk' : worst.hours >= 42 ? 'near' : '';
  $('bar').setAttribute('aria-valuenow', Math.min(worst.hours, 48));
  $('bar').setAttribute('aria-valuetext', `${hrs(worst.hours)} recorded out of 48 hours`);
  $('complianceHours').textContent = hrs(worst.hours);
  $('remaining').textContent = risk
    ? `${hrs(worst.hours - 48)} over limit`
    : `${hrs(48 - worst.hours)} remaining`;
  $('remaining').classList.toggle('risk-text', risk);
  $('complianceNote').textContent = `Busiest fortnight · ${range(worst.start, worst.end)}`;
  const el = $('windows');
  el.replaceChildren();
  for (const x of w) {
    const row = node('li', 'window-row');
    row.append(
      node('span', '', range(x.start, x.end)),
      node(
        'span',
        x.hours > 48 ? 'risk-text' : '',
        hrs(x.hours) + (x.hours > 48 ? ' · over limit' : '')
      )
    );
    el.append(row);
  }
}
function renderCalendar() {
  const host = $('calendar');
  const currentDate = today();
  const roster = trackerAccount?.roster;
  const hiddenDraftIds = new Set(data.dismissedRosterDrafts);
  for (const shift of data.shifts) hiddenDraftIds.add(shift.id);
  const drafts = roster ? [...roster.shifts.values()].filter((x) => !hiddenDraftIds.has(x.id)) : [];
  $('rosterStatus').hidden = !roster?.url;
  $('rosterStatus').textContent = roster?.message ?? '';
  $('addToday').hidden = currentDate < start || currentDate > add(start, 13);
  host.replaceChildren();
  for (let w = 0; w < 2; w++) {
    const a = add(start, w * 7),
      b = add(a, 6),
      saved = data.shifts.filter((x) => x.date >= a && x.date <= b),
      list = saved.filter((x) => !x.scheduled),
      visible = [...saved, ...drafts.filter((x) => x.date >= a && x.date <= b)],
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
        `${hrs(sum(list, (x) => (x.type === 'paid' ? x.hours : 0)))} paid · ${hrs(sum(list, (x) => x.visa))} visa`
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
        const hourlyRate = rate(d);
        for (const x of shifts) {
          const paid = x.type === 'paid';
          const planned = x.draft || x.scheduled;
          const latest = roster?.shifts.get(x.id);
          const changed = x.scheduled && latest && latest.rosterSlot !== x.rosterSlot;
          let details = paid
            ? `${hrs(x.hours)} · ${money(hourlyRate)}/h`
            : `${hrs(x.hours)} visa`;
          if (planned) details = x.timing ? `${x.timing.start}–${x.timing.end}` : hrs(x.hours);
          const label = x.draft ? 'Humanforce draft' : x.scheduled ? 'Scheduled shift' : shiftJobs[x.type];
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
          const hours = sum(paid, (x) => x.hours);
          day.append(
            node('div', 'day-total', `${hrs(hours)} · ${money(round(hours * hourlyRate))}`)
          );
        }
      }
      const btn = node('button', 'add', '+ Add shift');
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Add shift on ' + d);
      btn.onclick = () => openShift(d);
      day.append(btn);
      grid.append(day);
    }
    week.append(header, grid);
    host.append(week);
  }
  selectWeek(selectedWeek);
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
  const rows = [
    ['Weekday', hrs(pay.groups.weekday.hours), money(pay.groups.weekday.amount)],
    ['Saturday', hrs(pay.groups.saturday.hours), money(pay.groups.saturday.amount)],
    ['Sunday', hrs(pay.groups.sunday.hours), money(pay.groups.sunday.amount)],
    ...pay.exceptions.map(({ date, hours, amount }) => [
      `Exception rate (${fmt(date, { day: 'numeric', month: 'short' })})`,
      hrs(hours),
      money(amount)
    ]),
    ['First aid allowance', '—', money(data.settings.allowance)],
    ['Gross wage', hrs(pay.hours), money(pay.gross)]
  ];
  for (const r of rows) {
    const tr = node('tr');
    for (const v of r) tr.append(node('td', '', v));
    t.append(tr);
  }
  $('breakdownSuper').textContent = money(pay.superGross);
  $('totalPackage').textContent =
    `Gross wage + employer super: ${money(round(pay.gross + pay.superGross))}`;
}

// Settings dialog
let settingsPageScroll = 0;
function openSettings() {
  const s = data.settings;
  for (const k of ['weekday', 'saturday', 'sunday', 'superRate', 'allowance', 'anchor', 'withholdingScale'])
    $(k).value = s[k];
  for (const k of ['includeAllowance', 'compliance']) $(k).checked = s[k];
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
  const s = {};
  for (const k of ['weekday', 'saturday', 'sunday', 'superRate', 'allowance'])
    s[k] = Number($(k).value);
  s.anchor = $('anchor').value;
  s.withholdingScale = $('withholdingScale').value;
  for (const k of ['includeAllowance', 'compliance']) s[k] = $(k).checked;
  try {
    data = validate({ ...data, settings: s });
    const updatedStart = periodFor(start);
    if (updatedStart !== start) selectedWeek = 1;
    start = updatedStart;
    persist();
    $('settingsDialog').close();
    render();
  } catch (err) {
    $('settingsError').textContent = err.message;
  }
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
    ? `Humanforce now shows ${fmt(latest.date, { day: 'numeric', month: 'short' })}, ${latest.timing.start}–${latest.timing.end}. Check your actual times before logging.`
    : 'Check your actual times and unpaid break before logging this shift as worked.';
  $('shiftDate').textContent = fmt(d, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
  $('shiftType').value = x?.type || 'paid';
  const exceptionRate = data.rateOverrides[d];
  $('useExceptionRate').checked = exceptionRate !== undefined;
  $('exceptionRate').value = exceptionRate ?? '';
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
function readShiftTiming() {
  return {
    start: $('shiftStart').value,
    end: $('shiftEnd').value,
    breakMinutes: Number($('shiftBreak').value)
  };
}
function shiftPreview() {
  const paid = $('shiftType').value === 'paid';
  const useTimes = $('useShiftTimes').checked;
  const scheduled = !$('logRosterShiftField').hidden && !$('logRosterShift').checked;
  const showPayFields = paid && !scheduled;
  const useExceptionRate = showPayFields && $('useExceptionRate').checked;
  const exceptionRate = $('exceptionRate');
  const hoursLabel = paid ? 'Payable hours' : 'Visa-counted hours';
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
  $('shiftError').textContent = '';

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
  $('saveShift').textContent = scheduled ? 'Save scheduled shift' : 'Save shift';
  if (scheduled) {
    $('shiftEstimate').textContent = 'Scheduled shifts count toward your totals when you log them as worked.';
  } else if (paid) {
    if (useExceptionRate && !exceptionRate.validity.valid) {
      $('shiftEstimate').textContent = 'Enter an exception rate to see estimated earnings.';
      return;
    }
    const hourlyRate = useExceptionRate ? exceptionRate.valueAsNumber : data.settings[kind(activeDate)];
    const estimate = hours > 0
      ? ` · Estimated shift earnings: ${money(round(hours * hourlyRate))}`
      : '';
    $('shiftEstimate').textContent = `Rate: ${money(hourlyRate)}/h${estimate}`;
  } else {
    $('shiftEstimate').textContent = 'Counts toward visa hours only.';
  }
}
for (const k of [
  'shiftType', 'shiftHours', 'visaHours', 'useShiftTimes', 'shiftStart', 'shiftEnd', 'shiftBreak',
  'useExceptionRate', 'exceptionRate', 'logRosterShift'
])
  $(k).addEventListener('input', shiftPreview);
$('shiftForm').onsubmit = (e) => {
  e.preventDefault();
  try {
    if (activeRosterDraft && trackerAccount.roster?.shifts.get(activeShift)?.rosterSlot !== activeRosterDraft.rosterSlot) {
      throw Error('The roster changed. Close this draft and review the latest shift.');
    }
    const original = data.shifts.find((x) => x.id === activeShift);
    const rosterSlot = original?.rosterSlot ?? activeRosterDraft?.rosterSlot;
    const scheduled = !$('logRosterShiftField').hidden && !$('logRosterShift').checked;
    const type = $('shiftType').value;
    const timing = $('useShiftTimes').checked ? readShiftTiming() : null;
    const hours = timing ? timedHours(timing) : Number($('shiftHours').value);
    const visa = scheduled || type === 'other' || $('visaHours').value === '' ? hours : Number($('visaHours').value);
    const id =
      activeShift ||
      globalThis.crypto?.randomUUID?.() ||
      Date.now().toString(36) + Math.random().toString(36);
    const shift = {
      id, date: activeDate, type, hours, visa,
      ...(timing && { timing }),
      ...(rosterSlot && { rosterSlot }),
      ...(scheduled && { scheduled: true })
    };
    const rateOverrides = { ...data.rateOverrides };
    if (type === 'paid' && !scheduled) {
      if ($('useExceptionRate').checked) rateOverrides[activeDate] = $('exceptionRate').valueAsNumber;
      else delete rateOverrides[activeDate];
    }
    data = validate({
      ...data,
      rateOverrides,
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
  start = periodFor(date);
  selectedWeek = date < add(start, 7) ? 1 : 2;
  render();
}
$('prev').onclick = () => showPeriod(add(start, -14));
$('next').onclick = () => showPeriod(add(start, 14));
$('current').onclick = () => showPeriod(today());
$('jump').onclick = () => {
  $('jumpDate').value = start;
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
        JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), ...data }, null, 2)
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
  if (!f) return;
  const account = trackerAccount;
  try {
    if (f.size > 10 * 1024 * 1024) throw Error('Backup exceeds 10 MB.');
    const incoming = validate(JSON.parse(await f.text()));
    if (account !== trackerAccount || !account?.ready) return;
    if (confirm('Replace all saved settings and shifts with this backup?')) {
      data = incoming;
      persist();
      $('settingsDialog').close();
      showPeriod(today());
      toast('Backup restored.');
    }
  } catch (err) {
    $('settingsError').textContent = err.message;
  } finally {
    e.target.value = '';
  }
};
$('print').onclick = () => {
  $('settingsDialog').close();
  window.print();
};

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

