'use strict';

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

function renderPaySummary(pay) {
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
  $('hoursSub').textContent = `${pay.paid.length} paid shift${pay.paid.length === 1 ? '' : 's'}`;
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
