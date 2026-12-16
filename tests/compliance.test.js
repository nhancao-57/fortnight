const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

// Load the browser scripts without starting a cloud session or a roster timer.
function tracker() {
  const context = vm.createContext({
    document: {
      getElementById: () => ({ addEventListener() {} }),
      querySelectorAll: () => [],
      addEventListener() {}
    },
    window: {},
    matchMedia: () => ({}),
    setInterval() {},
    trackerAccount: { roster: { shifts: new Map() } }
  });
  for (const file of ['wage-tax.js', 'wage-main.js', 'wage-roster.js']) {
    vm.runInContext(readFileSync(join(__dirname, '../fortnight', file), 'utf8'), context, { filename: file });
  }
  context.data = vm.runInContext('data', context);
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
