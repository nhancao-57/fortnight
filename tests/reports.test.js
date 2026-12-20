const assert = require('node:assert/strict');
const { test } = require('node:test');
const { tracker } = require('./tracker');

test('a job can pay eight calendar days after Sunday, including over New Year', () => {
  const app = tracker();
  const job = app.data.jobs[0];
  const period = '2026-12-14';
  assert.equal(app.paydayFor(job, period), '2026-12-27');
  job.paydayDelayDays = 8;
  assert.equal(app.calculate(period).jobPay[0].payDate, '2027-01-04');
  assert.equal(app.paydayFor(job, '2026-12-28'), '2027-01-18');
  job.payDates = { [period]: '2026-12-31' };
  assert.equal(app.paydayFor(job, period), '2026-12-31');
  delete job.payDates[period];
  assert.equal(app.paydayFor(job, period), '2027-01-04');
});

test('payday delay survives cloud and backup round trips and rejects invalid days', () => {
  const app = tracker();
  const model = app.validate(app.data);
  const job = model.jobs[0];
  assert.equal(job.paydayDelayDays, 0);
  job.paydayDelayDays = 8;
  const rows = app.toRows('owner', model);
  assert.equal(rows.jobs[0].payday_delay_days, 8);
  assert.equal(app.fromRows(rows).jobs[0].paydayDelayDays, 8);
  assert.equal(app.validate(JSON.parse(JSON.stringify(model))).jobs[0].paydayDelayDays, 8);
  for (const days of [-1, 1.5, '8', 32768]) {
    job.paydayDelayDays = days;
    assert.throws(() => app.validate(model), /whole days/);
  }
});

test('payment dates group July through June, with PAYG calculated for each payment', () => {
  const app = tracker();
  assert.equal(app.financialYearStart('2026-06-30'), 2025);
  assert.equal(app.financialYearStart('2026-07-01'), 2026);
  const rows = [
    { job_id: 'a', pay_date: '2025-07-01', gross: 1200.25, hours: 22, withholding_scale: '2' },
    { job_id: 'b', pay_date: '2025-07-01', gross: 700, hours: 10, withholding_scale: '1' },
    { job_id: 'a', pay_date: '2026-06-30', gross: 2012.75, hours: 37.5, withholding_scale: '2' }
  ];
  const report = { payment_count: 3, gross: 3913 };
  const result = app.reportBreakdown(report, rows);
  assert.equal(result.months[0], 1900.25);
  assert.equal(result.months[11], 2012.75);
  const [a, b, june] = rows.map(row =>
    app.fortnightlyWithholding(row.gross, row.pay_date, row.withholding_scale));
  assert.equal(result.withholding, a + b + june);
  assert.equal(result.takeHome, report.gross - result.withholding);
  assert.deepEqual([...result.monthlyWithholding], [a + b, ...Array(10).fill(0), june]);
  assert.deepEqual([...result.monthlyTakeHome], [1900.25 - a - b, ...Array(10).fill(0), 2012.75 - june]);
  assert.deepEqual(Array.from(result.paymentRows, row => row.takeHome), rows.map(row =>
    row.gross - app.fortnightlyWithholding(row.gross, row.pay_date, row.withholding_scale)));
  assert.equal(result.paymentRows.reduce((total, row) => total + row.takeHome, 0), report.gross - result.withholding);
  assert.deepEqual(structuredClone(result.jobs), [
    { id: 'a', gross: 3213, hours: 59.5 }, { id: 'b', gross: 700, hours: 10 }
  ]);
  assert.throws(() => app.reportBreakdown(report, rows.slice(1)), /changed/);
  assert.throws(() => app.reportBreakdown({ ...report, gross: 3914 }, rows), /changed/);
});

test('empty YTD starts at zero and an unavailable PAYG scale period stays unknown', () => {
  const app = tracker();
  const empty = app.reportBreakdown({ payment_count: 0, gross: 0 }, []);
  assert.equal(empty.withholding, 0);
  assert.deepEqual([...empty.months], Array(12).fill(0));
  const old = app.reportBreakdown({ payment_count: 1, gross: 810 }, [
    { job_id: 'a', pay_date: '2024-06-30', gross: 810, hours: 30, withholding_scale: '2' }
  ]);
  assert.equal(old.withholding, null);
  assert.equal(old.takeHome, null);
  assert.equal(old.monthlyTakeHome[11], null);
  assert.equal(old.monthlyWithholding[11], null);
  assert.equal(old.monthlyWithholding[10], 0);
  assert.equal(old.months[11], 810);
  assert.equal(old.paymentRows[0].takeHome, null);
});

test('a saved July payday changes June payroll and removing it restores the estimate', () => {
  const app = tracker();
  const job = app.data.jobs[0];
  const period = '2026-06-17';
  job.payDates = {};
  for (const date of ['2026-06-17', '2026-06-18', '2026-06-19', '2026-06-22', '2026-06-23'])
    app.data.shifts.push({ id: app.newId(), jobId: job.id, type: 'paid', date, hours: 8, visa: 8 });
  const before = app.calculate(period);
  const base = app.toRows('owner', app.data);
  job.payDates[period] = '2026-07-01';
  const after = app.calculate(period);
  assert.equal(after.gross, before.gross);
  assert.notEqual(after.withholding, before.withholding);
  assert.equal(after.withholding, app.fortnightlyWithholding(after.gross, '2026-07-01', '2'));
  const saved = app.toRows('owner', app.data);
  assert.equal(app.planChanges(base, saved)[0].table, 'job_pay_dates');
  assert.equal(app.planChanges(saved, base)[0].next, null);
  delete job.payDates[period];
  assert.equal(app.calculate(period).withholding, before.withholding);
  job.paydayDelayDays = 8;
  const delayed = app.calculate(period);
  assert.equal(delayed.jobPay[0].payDate, '2026-07-08');
  assert.equal(delayed.withholding, after.withholding);
  assert.equal(delayed.gross, before.gross);
  assert.equal(delayed.superGross, before.superGross);
  assert.equal(delayed.hours, before.hours);
});

test('legacy drafts preserve synced pay dates and invalid dates are rejected', () => {
  const app = tracker();
  const job = app.data.jobs[0];
  const draft = { base: app.toRows('owner', app.data), data: structuredClone(app.data) };
  delete draft.base.job_pay_dates;
  job.payDates = { '2026-06-17': '2026-07-01' };
  const account = { id: 'owner', base: app.toRows('owner', app.data) };
  app.sessionStorage = { getItem: () => JSON.stringify(draft) };
  const restored = app.readDraft(account);
  assert.equal(restored.data.jobs[0].payDates['2026-06-17'], '2026-07-01');
  job.payDates['2026-06-17'] = '2026-06-31';
  assert.throws(() => app.validate(app.data), /Invalid pay date/);
});
