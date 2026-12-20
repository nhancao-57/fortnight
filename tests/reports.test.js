const assert = require('node:assert/strict');
const { test } = require('node:test');
const { tracker } = require('./tracker');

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
  assert.equal(result.withholding, rows.reduce((total, row) => total +
    app.fortnightlyWithholding(row.gross, row.pay_date, row.withholding_scale), 0));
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
