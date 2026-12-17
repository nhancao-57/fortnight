const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

// Use the page's script order without starting a cloud session or a roster timer.
const appDir = join(__dirname, '../fortnight');
const html = readFileSync(join(appDir, 'index.html'), 'utf8');
const scripts = Array.from(html.matchAll(/<script src="(wage-[^"]+\.js)"/g), ([, file]) => file)
  .filter((file) => file !== 'wage-theme.js');

function tracker() {
  const context = vm.createContext({
    document: {
      getElementById: () => ({ addEventListener() {} }),
      querySelectorAll: () => [],
      addEventListener() {}
    },
    window: { addEventListener() {} },
    matchMedia: () => ({}),
    setInterval() {},
    supabase: { createClient: () => ({ auth: { onAuthStateChange() {} } }) }
  });
  for (const file of scripts) {
    vm.runInContext(readFileSync(join(appDir, file), 'utf8'), context, { filename: file });
  }
  context.trackerAccount = vm.runInContext('trackerAccount = { roster: { shifts: new Map() } }', context);
  context.cloud = vm.runInContext('cloud', context);
  context.data = vm.runInContext('data', context);
  context.data.jobs.push({
    id: 'original-job', name: 'Test job', startDate: '2020-01-01', rateOverrides: {},
    rates: [{
      effectiveFrom: '2020-01-01', weekday: 34.44, saturday: 39.27, sunday: 47.39,
      superRate: 12, allowance: 33.58, allowanceMode: 'every_fortnight',
      includeAllowance: true, withholdingScale: '2'
    }]
  });
  return context;
}

const monday = '2026-12-14';
function shift(id, date, hours, extra = {}) {
  return { id, date, hours, visa: hours, type: 'paid', jobId: 'original-job', ...extra };
}

test('counts visible drafts and scheduled shifts once while payroll uses worked shifts only', () => {
  const app = tracker();
  const feed = app.trackerAccount.roster.shifts;
  for (const id of ['worked', 'scheduled', 'visible', 'dismissed']) {
    feed.set(id, shift(id, monday, 8, { draft: true }));
  }
  app.data.dismissedRosterDrafts.push('dismissed');
  app.data.shifts.push(shift('worked', monday, 8, { visa: 6 }), shift('other', monday, 2, { type: 'other' }));
  const pay = app.calculate(monday);
  app.data.shifts.push(shift('scheduled', monday, 7.5, { scheduled: true }));
  assert.deepEqual(app.calculate(monday), pay);
  assert.equal(pay.hours, 8);
  assert.equal(pay.visa, 8);
  const { worked, scheduled, draft, hours } = app.visaWindows(monday, monday)[0];
  assert.deepEqual([worked, scheduled, draft, hours], [8, 7.5, 8, 23.5]);
});

test('weekly headers show earned pay and only project pending paid shifts', () => {
  const app = tracker();
  const headers = [];
  app.document.createElement = () => ({
    setAttribute() {},
    append(...children) {
      if (this.className === 'week-header') headers.push(children[1].textContent);
    }
  });
  app.document.getElementById = () => ({
    dataset: {}, replaceChildren() {}, append() {}, setAttribute() {}
  });
  vm.runInContext(`start = '${monday}'`, app);
  const sunday = '2026-12-20';
  const nextMonday = '2026-12-21';
  app.data.jobs[0].rateOverrides[monday] = 40;
  app.data.shifts.push(
    shift('worked', monday, 4, { visa: 2 }),
    shift('weekend', sunday, 2),
    shift('scheduled', sunday, 3, { scheduled: true }),
    shift('other', nextMonday, 6, { type: 'other' }),
    shift('next', nextMonday, 1)
  );
  const feed = app.trackerAccount.roster.shifts;
  feed.set('scheduled', shift('scheduled', sunday, 3, { draft: true }));
  feed.set('draft', shift('draft', monday, 4.5, { draft: true, jobId: undefined }));
  app.renderCalendar(app.visibleRosterDrafts());
  assert.deepEqual(headers, ['6 h paid · 13.5 h projected · $254.78', '1 h paid · $34.44']);
});

test('preview replaces a draft or saved shift, checks both fortnights and leaves saved data alone', () => {
  const app = tracker();
  for (const date of ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']) {
    app.data.shifts.push(shift(date, date, 8));
  }
  app.trackerAccount.roster.shifts.set('edit', shift('edit', monday, 9, { draft: true }));
  const preview = (visa) => app.visaWindows(monday, monday, { proposal: { id: 'edit', date: monday, visa } });
  assert.deepEqual(Array.from(preview(8), (w) => w.hours), [48, 8]);
  assert.equal(app.visaBalance(48), '0 h remaining');
  assert.equal(app.visaSummary(app.visaWindows(monday, monday)).worst.hours, 49);
  app.data.shifts.push(shift('edit', monday, 8, { scheduled: true }));
  assert.equal(app.visaSummary(preview(0)).worst.hours, 40);
  assert.equal(app.visaSummary(preview(8.01)).worst.hours, 48.01);
  assert.equal(app.visaSummary(app.visaWindows(monday, monday)).worst.hours, 48);
});

test('a larger forecast in another fortnight does not hide a worked overrun', () => {
  const app = tracker();
  for (let day = 14; day <= 18; day++) app.data.shifts.push(shift(String(day), `2026-12-${day}`, 8));
  app.data.shifts.push(shift('previous', '2026-12-13', 9), shift('next', '2026-12-21', 10, { scheduled: true }));
  const { worst, workedOver } = app.visaSummary(app.visaWindows(monday, monday));
  assert.equal(worst.hours, 50);
  assert.equal(workedOver.worked, 49);
  assert.notEqual(worst.start, workedOver.start);
});

test('mixed fortnights retain the break split and full course breaks skip the limit', () => {
  const app = tracker();
  app.data.settings.courseBreaks.push({ start: monday, end: '2026-12-27' });
  app.data.shifts.push(shift('scheduled', monday, 7, { scheduled: true }));
  app.trackerAccount.roster.shifts.set('draft', shift('draft', '2026-12-13', 8, { draft: true }));
  const windows = app.visaWindows(monday, monday);
  assert.equal(windows[0].session, 'mixed');
  assert.equal(windows[0].hours, 15);
  assert.equal(windows[0].breakHours, 7);
  assert.equal(windows[1].session, 'break');
  assert.equal(app.visaSummary(windows).review, true);
  assert.equal(app.visaSummary(windows).worst, null);
});

function timed(app, date, start, end, extra = {}, breakMinutes = 0) {
  const timing = { start, end, breakMinutes };
  return shift(date + start, date, app.timedHours(timing), { timing, ...extra });
}

test('checks all overlapping Mondays for every pay anchor across the year boundary', () => {
  const app = tracker();
  const date = (offset) => new Date(Date.UTC(2026, 11, 21 + offset)).toISOString().slice(0, 10);
  for (let i = -14; i < 35; i++) app.data.shifts.push(shift(String(i), date(i), Math.abs(i % 9) + 1));
  for (let anchor = 0; anchor < 7; anchor++) {
    const windows = app.visaWindows(date(anchor), date(anchor + 13));
    const expected = [];
    for (let i = -14; i <= 21; i += 7) {
      if (i + 13 < anchor || i > anchor + 13) continue;
      const hours = app.data.shifts.filter((s) => date(i) <= s.date && s.date <= date(i + 13))
        .reduce((n, s) => n + s.visa, 0);
      expected.push([date(i), date(i + 13), hours]);
    }
    assert.deepEqual(Array.from(windows, (w) => [w.start, w.end, w.hours]), expected);
  }
});

test('the middle fortnight can be over while both payroll fortnights are under', () => {
  const app = tracker();
  for (const [week, total] of [15, 30, 30, 10].entries()) {
    for (let i = 0; i < 5; i++) {
      const date = new Date(Date.UTC(2026, 11, 7 + 7 * week + i)).toISOString().slice(0, 10);
      app.data.shifts.push(shift(date, date, total / 5));
    }
  }
  assert.equal(app.calculate('2026-12-07').visa, 45);
  assert.equal(app.calculate('2026-12-21').visa, 40);
  assert.equal(app.visaSummary(app.visaWindows(monday, monday)).workedOver.hours, 60);
});

test('compares the actual minutes even where stored payroll hours round to 48', () => {
  const app = tracker();
  for (let day = 14; day < 19; day++) app.data.shifts.push(timed(app, `2026-12-${day}`, '09:00', '17:02'));
  for (const [end, minutes] of [['16:49', 2879], ['16:50', 2880], ['16:51', 2881]]) {
    const last = timed(app, '2026-12-19', '09:00', end);
    const preview = app.visaSummary(app.visaWindows(monday, monday, { proposal: last }));
    assert.equal(Math.round(preview.worst.hours * 60), minutes);
    assert.equal(Boolean(preview.workedOver), minutes > 2880);
    app.data.shifts.push(last);
    assert.equal(app.calculate(monday).visa, preview.worst.hours);
    app.data.shifts.pop();
  }
  const draft = timed(app, '2026-12-19', '09:00', '16:51', { draft: true });
  app.trackerAccount.roster.shifts.set(draft.id, draft);
  const forecast = app.visaSummary(app.visaWindows(monday, monday));
  assert.equal(app.visaBalance(forecast.worst.hours), '1 min over limit');
  assert.equal(forecast.workedOver, undefined);
});

test('Sunday overnight preview checks the next Monday and allocates only the hours inside each window', () => {
  const app = tracker();
  const sunday = '2026-12-13';
  for (let day = 21; day <= 25; day++) app.data.shifts.push(shift(String(day), `2026-12-${day}`, 9));
  const proposal = timed(app, sunday, '22:00', '04:00', { scheduled: true });
  const windows = app.visaWindows(sunday, sunday, { proposal });
  assert.deepEqual(Array.from(windows, (w) => w.hours), [2, 6, 49]);
  assert.equal(app.visaSummary(windows).worst.start, monday);
  app.data.shifts.push(proposal);
  assert.equal(app.visaWindows(monday, monday)[1].scheduled, 4);
  assert.equal(app.calculate(monday).visa, 45);
  const midnight = timed(app, sunday, '22:00', '00:00');
  assert.deepEqual(Array.from(app.visaWindows(sunday, sunday, { proposal: midnight }), (w) => w.hours), [2, 2]);
});

test('ambiguous overnight breaks, explicit overrides and changing clocks get appropriate treatment', () => {
  const app = tracker();
  const night = timed(app, '2026-12-13', '22:00', '04:00', {}, 30);
  const windows = app.visaWindows(monday, monday, { proposal: night });
  assert.deepEqual(Array.from(windows, (w) => w.hours), [5.5, 4]);
  assert.equal(app.visaSummary(windows).review, true);
  assert.equal(app.visaWindows(monday, monday, { proposal: { ...night, visa: 0 } })[0].hours, 0);
  const date = '2026-04-05';
  const repeatedHour = timed(app, date, '01:00', '04:00');
  assert.equal(app.visaSummary(app.visaWindows(date, date, { proposal: repeatedHour })).review, true);
});

test('mixed periods over 48 are flagged even when no fully in-session window is over', () => {
  const app = tracker();
  app.data.settings.courseBreaks.push({ start: '2026-12-25', end: '2026-12-27' });
  for (let i = 21; i <= 25; i++) app.data.shifts.push(shift(String(i), `2026-12-${i}`, 10));
  const summary = app.visaSummary(app.visaWindows(monday, monday));
  assert.equal(summary.mixedRisk, true);
  assert.equal(summary.workedOver, undefined);
  assert.match(summary.warnings.join(' '), /50 h/);
});

test('incomplete feeds warn until a clean refresh, and moved shifts flag both dates', async () => {
  const app = tracker();
  const account = app.trackerAccount;
  account.ready = true;
  account.roster.url = 'test';
  app.renderSchedule = app.renderForecast = () => {};
  const review = (date) => app.visaSummary(app.visaWindows(date, date)).review;
  const feed = { entries: [], skipped: 1 };
  app.cloud.functions = { invoke: async () => ({ data: feed }) };
  const pending = app.refreshHumanforce(account);
  assert.equal(review(monday), true);
  await pending;
  assert.equal(review(monday), true);
  feed.skipped = 0;
  await app.refreshHumanforce(account);
  assert.equal(review(monday), false);
  const moved = '2027-02-01';
  app.data.shifts.push(shift('saved', monday, 3, { scheduled: true, rosterSlot: monday + 'T09:00-12:00' }));
  feed.entries.push({ id: 'saved', date: moved, start: '09:00', end: '17:00' });
  await app.refreshHumanforce(account);
  assert.equal(review(monday), true);
  assert.equal(review(moved), true);
  app.cloud.functions.invoke = async () => { throw Error('offline'); };
  await app.refreshHumanforce(account);
  assert.equal(review('2027-05-01'), true);
});
