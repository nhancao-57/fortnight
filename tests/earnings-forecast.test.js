const assert = require('node:assert/strict');
const { test } = require('node:test');
const { tracker } = require('./tracker');

const period = '2026-06-29';
function shift(date, hours, extra = {}) {
  return { type: 'paid', jobId: 'original-job', date, hours, visa: hours, ...extra };
}

test('forecast uses dated rates, overrides and combined withholding without changing worked pay', () => {
  const app = tracker();
  const job = app.data.jobs[0];
  const first = { ...job.rates[0], weekday: 30, superRate: 10, allowance: 10 };
  job.rates = [first, { ...first, effectiveFrom: '2026-07-01', weekday: 40, superRate: 12, allowance: 20 }];
  job.rateOverrides['2026-07-12'] = 60;
  app.data.shifts.push(
    shift(period, 8),
    shift('2026-07-01', 8, { scheduled: true }),
    shift('2026-07-12', 8, { scheduled: true }),
    shift('2026-07-13', 5, { scheduled: true }),
    shift('2026-07-04', 1, { type: 'other', scheduled: true }),
    shift('2026-07-05', 1, { draft: true })
  );
  const before = structuredClone(app.data);
  const result = app.forecastEarnings(period);
  assert.deepEqual(structuredClone(app.data), before);
  assert.equal(app.calculate(period).gross, 260);
  assert.equal(result.workedHours, 8);
  assert.equal(result.scheduledHours, 16);
  assert.equal(result.increase, 800);
  assert.equal(result.pay.gross, 1060);
  assert.equal(result.pay.superGross, 122.4);
  assert.equal(result.pay.withholding, app.fortnightlyWithholding(1060, '2026-07-12', '2'));
  assert.equal(result.pay.takeHome, 1060 - result.pay.withholding);
  delete app.data.shifts[1].scheduled;
  const confirmed = app.forecastEarnings(period);
  assert.equal(confirmed.pay.gross, result.pay.gross);
  assert.equal(confirmed.scheduledHours, 8);
  assert.equal(confirmed.increase, 480);
});

test('scheduled work activates the second job allowance only in the forecast', () => {
  const app = tracker();
  const second = structuredClone(app.data.jobs[0]);
  second.id = 'second';
  second.rates[0].allowanceMode = 'worked_fortnight';
  app.data.jobs.push(second);
  app.data.shifts.push(shift(period, 2, { scheduled: true, jobId: second.id }));
  const worked = app.calculate(period);
  assert.equal(worked.gross, 33.58);
  const { pay, increase } = app.forecastEarnings(period, worked);
  assert.equal(increase, 102.46);
  assert.equal(pay.gross, 136.04);
  assert.equal(pay.jobPay.length, 2);
});

test('forecast flags missing rates and leaves unavailable PAYG and take-home unknown', () => {
  const app = tracker();
  app.data.shifts.push(shift(period, 3, { scheduled: true }));
  app.data.jobs[0].rates[0].effectiveFrom = '2026-06-30';
  assert.match(app.forecastEarnings(period).warning, /Test job.*2026-06-29/);
  app.data.shifts[0].date = '2027-07-05';
  const { pay } = app.forecastEarnings('2027-07-05');
  assert.equal(pay.takeHome, null);
  assert.equal(pay.withholding, null);
  assert.equal(pay.gross, 136.9);
});

test('closed section skips forecast calculations', () => {
  const app = tracker();
  app.forecastEarnings = () => assert.fail('Forecast ran while closed');
  app.renderEarningsForecast();
});
