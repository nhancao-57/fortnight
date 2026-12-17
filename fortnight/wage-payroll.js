'use strict';

function calculate(periodStart) {
  const periodEnd = add(periodStart, 13);
  const shifts = inRange(periodStart, periodEnd).filter((x) => !x.scheduled);
  const paid = shifts.filter((shift) => shift.type === 'paid');
  const jobPay = [];
  for (const job of data.jobs) {
    const jobShifts = paid.filter((shift) => shift.jobId === job.id);
    // Use the final employed day for settings applied once per job per fortnight.
    const lastDay = job.endDate && job.endDate < periodEnd ? job.endDate : periodEnd;
    if (lastDay < periodStart || lastDay < job.startDate) continue;
    const terms = rateAt(job, lastDay);
    if (jobShifts.length || (terms?.allowanceMode === 'every_fortnight' && (!job.archived || job.endDate)))
      jobPay.push(calculateJob(job, jobShifts, periodEnd, terms));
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

function calculateJob(job, paid, periodEnd, terms) {
  const buckets = new Map();
  const labels = { weekday: 'Weekday', saturday: 'Saturday', sunday: 'Sunday' };
  for (const { date, hours } of paid) {
    const entry = rateAt(job, date);
    const exception = job.rateOverrides[date] !== undefined;
    const key = exception ? date : entry.effectiveFrom + kind(date);
    if (!buckets.has(key)) {
      buckets.set(key, {
        label: exception ? 'Exception rate (' + fmt(date, { day: 'numeric', month: 'short' }) + ')' : labels[kind(date)],
        hourlyRate: rate(date, job), superRate: entry.superRate, hours: 0
      });
    }
    buckets.get(key).hours += hours;
  }
  const groups = [...buckets.values()].map((g) => ({
    ...g, hours: round(g.hours), amount: round(round(g.hours) * g.hourlyRate)
  }));
  const allowance = terms.allowanceMode === 'none' ? 0 : terms.allowance;
  const gross = round(sum(groups, (g) => g.amount) + allowance);
  const withholding = fortnightlyWithholding(gross, periodEnd, terms.withholdingScale);
  const superAmount = groups.reduce((n, g) => n + g.amount * g.superRate, 0) +
    (terms.includeAllowance ? allowance * terms.superRate : 0);
  const percentages = new Set(groups.map((g) => g.superRate));
  if (terms.includeAllowance && allowance) percentages.add(terms.superRate);
  return {
    job, groups, allowance, gross, withholding, superGross: round(superAmount / 100),
    superRate: percentages.size === 1 ? [...percentages][0] : null, hours: sum(paid, (x) => x.hours)
  };
}

function renderPaySummary(pay) {
  $('gross').textContent = money(pay.gross);
  $('takeHome').textContent = pay.takeHome === null ? '—' : money(pay.takeHome);
  $('withholdingSummary').textContent = pay.withholding === null
    ? 'PAYG rates unavailable for this period'
    : `${money(pay.withholding)} estimated PAYG withheld`;
  $('super').textContent = money(pay.superGross);
  $('superSub').textContent = pay.jobPay.length === 1 && pay.jobPay[0].superRate !== null
    ? `${pay.jobPay[0].superRate}% of eligible earnings`
    : 'Based on applicable super rates';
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
