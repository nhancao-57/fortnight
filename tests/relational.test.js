const assert = require('node:assert/strict');
const { test } = require('node:test');
const { blankTracker, tracker } = require('./tracker');

const owner = '10000000-0000-4000-8000-000000000001';
const date = '2026-06-29';

function sample(app) {
  return app.validate({
    settings: { anchor: date, compliance: false, courseBreaks: [{ start: date, end: date }] },
    jobs: [{
      id: 'original-job', name: 'Test job', weekday: 30, saturday: 40, sunday: 50, superRate: 12,
      allowance: 12, includeAllowance: true, rateOverrides: { [date]: 0 }
    }],
    shifts: [{
      id: 'humanforce:example', type: 'paid', jobId: 'original-job', date, hours: 3.5, visa: 0,
      timing: { start: '23:00', end: '03:00', breakMinutes: 30 }, rosterSlot: date + 'T22:00-03:00'
    }, { id: 'manual', type: 'other', date, hours: 1, visa: 1 }],
    dismissedRosterDrafts: ['humanforce:removed']
  });
}

test('legacy backups get stable database UUIDs and round trip through all seven tables', () => {
  const app = blankTracker();
  const model = sample(app);
  const rows = app.toRows(owner, model);
  assert.equal(Object.keys(rows).length, 7);
  for (const records of Object.values(rows)) {
    assert.ok(records.length);
    for (const row of records) assert.equal(row.user_id, owner);
  }
  assert.equal(rows.job_pay_rates[0].allowance_mode, 'every_fortnight');
  assert.equal(rows.job_pay_rates[0].job_id, rows.jobs[0].id);
  assert.equal(rows.shifts[0].job_id, rows.jobs[0].id);
  assert.equal(rows.shifts[0].roster_event_id, 'humanforce:example');
  assert.match(rows.shifts[0].id, /^[0-9a-f-]{36}$/);
  assert.equal(rows.shifts[0].visa_hours_override, 0);
  assert.equal(rows.shifts[1].manual_hours, 1);
  assert.equal(rows.shifts[1].job_id, null);
  assert.equal('hours' in rows.shifts[0], false);
  const saved = structuredClone(rows);
  Object.assign(saved.shifts[0], { hours: 3.5, start_time: '23:00:00', end_time: '03:00:00' });
  saved.shifts[1].hours = 1;
  const restored = app.fromRows(saved);
  assert.deepEqual(structuredClone(app.toRows(owner, restored)), structuredClone(rows));
  assert.ok(app.matchesRow(saved.shifts[0], rows.shifts[0]));
  assert.equal(app.validate(restored).shifts[0].dbId, rows.shifts[0].id);
});

test('mid-period raise uses each shift date and applies the final allowance once', () => {
  const app = tracker();
  const job = app.data.jobs[0];
  const base = { ...job.rates[0], weekday: 30, superRate: 10 };
  job.rates = [base, { ...base, effectiveFrom: '2026-07-01', weekday: 35, superRate: 12, allowance: 12 },
    { ...base, effectiveFrom: '2027-01-01', weekday: 60 }];
  for (const [day, hours] of [['2026-06-30', 2], ['2026-07-01', 3.5]]) {
    app.data.shifts.push({ id: day, date: day, jobId: job.id, type: 'paid', hours, visa: hours });
  }
  const pay = app.calculate(date);
  assert.equal(pay.gross, 194.5);
  assert.equal(pay.superGross, 22.14);
  assert.equal(pay.jobPay[0].groups.length, 2);
  assert.equal(app.rate('2026-07-04', job), base.saturday);
  assert.equal(app.rate('2026-07-05', job), base.sunday);
  job.rateOverrides['2026-07-01'] = 0;
  assert.equal(app.calculate(date).gross, 72);
  app.data.shifts.length = 0;
  assert.equal(app.calculate(date).gross, 12);
  job.rates[1].allowanceMode = 'worked_fortnight';
  assert.equal(app.calculate(date).gross, 0);
});

test('rejects duplicate effective dates and corrections leaving shifts uncovered', () => {
  const app = blankTracker();
  const model = sample(app);
  const job = model.jobs[0];
  job.rates.push(job.rates[0]);
  assert.throws(() => app.validate(model), /already starts/);
  job.rates.pop();
  job.rates[0].effectiveFrom = '2026-07-01';
  assert.throws(() => app.validate(model), /no effective pay rate/);
  job.startDate = '2026-07-01';
  assert.throws(() => app.validate(model), /job dates/);
});

test('saves only changed rows, filters by owner and version, and stops on conflicts', async () => {
  const app = blankTracker();
  const model = sample(app);
  const account = app.trackerAccount;
  const base = app.toRows(owner, model);
  Object.assign(account, { id: owner, base });
  Object.assign(base.shifts[1], { version: 3, hours: 1 });
  const writes = [];
  app.cloud.from = (table) => ({
    update(row) {
      const filters = {};
      writes.push({ table, row, filters });
      return {
        eq(k, v) { filters[k] = v; return this; },
        select() { return this; },
        async maybeSingle() { return { data: null }; }
      };
    }
  });
  await app.writeCloud(account, model);
  assert.equal(writes.length, 0);
  model.shifts[1].visa = model.shifts[1].hours = 2;
  await app.writeCloud(account, model);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].table, 'shifts');
  assert.deepEqual(writes[0].filters, { id: model.shifts[1].id, user_id: owner, version: 3 });
  assert.equal(account.conflict, true);
  assert.equal(base.shifts[1].manual_hours, 1);
});

test('an interrupted save resumes after a lost response but detects a competing edit', () => {
  const app = blankTracker();
  const model = sample(app);
  const base = app.toRows(owner, model);
  base.jobs[0].version = 1;
  model.jobs[0].name = 'New name';
  const wanted = app.toRows(owner, model);
  const remote = structuredClone(wanted);
  remote.jobs[0].version = 2;
  assert.ok(app.canResume(base, remote, wanted));
  remote.jobs[0].name = 'Changed elsewhere';
  assert.equal(app.canResume(base, remote, wanted), false);
});
