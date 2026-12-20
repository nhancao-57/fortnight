'use strict';

function calculate(periodStart) {
  const periodEnd = add(periodStart, 13);
  const paid = inRange(periodStart, periodEnd).filter((x) => x.type === 'paid' && !x.scheduled && !x.draft);
  return {
    ...payForShifts(periodStart, periodEnd, paid),
    visa: visaTotals(periodStart, periodEnd, data.shifts).worked
  };
}

function payForShifts(periodStart, periodEnd, paid) {
  const jobPay = [];
  for (const job of data.jobs) {
    const jobShifts = paid.filter((shift) => shift.jobId === job.id);
    // Use the final employed day for settings applied once per job per fortnight.
    const lastDay = job.endDate && job.endDate < periodEnd ? job.endDate : periodEnd;
    if (lastDay < periodStart || lastDay < job.startDate) continue;
    const terms = rateAt(job, lastDay);
    if (jobShifts.length || (terms?.allowanceMode === 'every_fortnight' && (!job.archived || job.endDate)))
      jobPay.push(calculateJob(job, jobShifts, periodStart, terms));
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
    hours: sum(paid, (x) => x.hours)
  };
}

function forecastEarnings(periodStart, worked = calculate(periodStart)) {
  const scheduled = inRange(periodStart, worked.periodEnd).filter((x) =>
    x.type === 'paid' && x.scheduled && !x.draft);
  for (const shift of scheduled) {
    const job = jobFor(shift.jobId);
    if (!rateAt(job, shift.date)) {
      return { warning: `Add a pay rate for ${job.name} covering ${shift.date} to see this fortnight’s forecast.` };
    }
  }
  // Recalculate the combined pay once so each job's allowance and PAYG apply once.
  const pay = scheduled.length
    ? payForShifts(periodStart, worked.periodEnd, [...worked.paid, ...scheduled])
    : worked;
  return {
    pay, workedHours: worked.hours, scheduledHours: sum(scheduled, (x) => x.hours),
    increase: round(pay.gross - worked.gross)
  };
}

function renderEarningsForecast(worked) {
  if (!$('earningsForecast').open) return;
  const { pay, warning, workedHours, scheduledHours, increase } = forecastEarnings(start, worked);
  $('forecastMetrics').hidden = Boolean(warning);
  $('forecastNote').textContent = warning || (scheduledHours
    ? 'Includes worked and scheduled paid shifts this fortnight. Roster drafts and visa-only work are excluded.'
    : 'No scheduled paid shifts this fortnight. The forecast matches the current pay estimate.');
  if (warning) return;
  $('forecastTakeHome').textContent = pay.takeHome === null ? '—' : money(pay.takeHome);
  $('forecastWithholding').textContent = pay.withholding === null
    ? 'PAYG rates unavailable for this period' : `${money(pay.withholding)} estimated PAYG`;
  $('forecastGross').textContent = money(pay.gross);
  $('forecastIncrease').textContent = scheduledHours ? `+${money(increase)} from scheduled shifts` : 'Before tax';
  $('forecastSuper').textContent = money(pay.superGross);
  $('forecastHours').textContent = hrs(pay.hours);
  $('forecastHoursSplit').textContent = `${hrs(workedHours)} worked · ${hrs(scheduledHours)} scheduled`;
}

$('earningsForecast').addEventListener('toggle', (event) => {
  const section = event.currentTarget;
  if (!section.open || disclosureAnimations.has(section)) return;
  renderEarningsForecast();
  revealForecast(section);
});

function revealForecast(section) {
  // Keep the expanded totals above the floating shift reminder on small screens.
  const reminder = $('shiftReminder');
  const bottom = reminder.hidden ? window.innerHeight : reminder.getBoundingClientRect().top;
  const rect = section.getBoundingClientRect();
  const header = document.querySelector('.app-bar');
  const top = compactScreen.matches ? header.getBoundingClientRect().bottom : 0;
  const offset = Math.min(rect.top - top - 12, rect.bottom - bottom + 12);
  if (offset > 0) window.scrollBy({ top: offset, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
}

// Round each job's daily wages once, just as displayed on the calendar.
function dailyWages(job, date, hours) {
  return round(round(hours) * rate(date, job));
}

function calculateJob(job, paid, periodStart, terms) {
  const buckets = new Map();
  const labels = { weekday: 'Weekday', saturday: 'Saturday', sunday: 'Sunday' };
  const days = new Map();
  for (const { date, hours } of paid) {
    days.set(date, (days.get(date) ?? 0) + hours);
  }
  for (const [date, hours] of days) {
    const entry = rateAt(job, date);
    const exception = job.rateOverrides[date] !== undefined;
    const key = exception ? date : entry.effectiveFrom + kind(date);
    if (!buckets.has(key)) {
      buckets.set(key, {
        label: exception ? 'Exception rate (' + fmt(date, { day: 'numeric', month: 'short' }) + ')' : labels[kind(date)],
        hourlyRate: rate(date, job), superRate: entry.superRate, hours: 0, amount: 0
      });
    }
    const group = buckets.get(key);
    group.hours = round(group.hours + hours);
    group.amount = round(group.amount + dailyWages(job, date, hours));
  }
  const groups = [...buckets.values()];
  const allowance = terms.allowanceMode === 'none' ? 0 : terms.allowance;
  const gross = round(sum(groups, (g) => g.amount) + allowance);
  const payDate = paydayFor(job, periodStart);
  const withholding = fortnightlyWithholding(gross, payDate, terms.withholdingScale);
  const superAmount = groups.reduce((n, g) => n + g.amount * g.superRate, 0) +
    (terms.includeAllowance ? allowance * terms.superRate : 0);
  const percentages = new Set(groups.map((g) => g.superRate));
  if (terms.includeAllowance && allowance) percentages.add(terms.superRate);
  return {
    job, groups, allowance, gross, payDate, withholding, superGross: round(superAmount / 100),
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
  function addRow(label, detail, amount, className) {
    const tr = node('tr', className);
    const title = node('th', '', label);
    title.scope = 'row';
    tr.append(title, node('td', '', detail), node('td', '', money(amount)));
    t.append(tr);
    return title;
  }
  for (const { job, groups, allowance, hours, gross, payDate } of pay.jobPay) {
    const title = addRow(job.name, hrs(hours), gross, 'breakdown-job');
    const label = job.payDates?.[start] ? 'Pay date' : 'Expected payday';
    const edit = node('button', 'pay-date-link', label + ' · ' + rateDate(payDate));
    edit.type = 'button';
    edit.setAttribute('aria-haspopup', 'dialog');
    edit.setAttribute('aria-label', 'Edit pay date for ' + job.name + ', ' + rateDate(payDate));
    edit.onclick = () => openPayDate(job.id, start);
    title.append(edit);
    for (const group of groups) {
      addRow(group.label, `${hrs(group.hours)} · ${money(group.hourlyRate)}/h`, group.amount);
    }
    if (allowance) addRow('Allowance', '—', allowance, 'allowance-row');
  }
  $('breakdownHours').textContent = hrs(pay.hours);
  $('breakdownGross').textContent = money(pay.gross);
  $('breakdownWithholding').textContent = pay.withholding === null ? '—' : money(-pay.withholding || 0);
  $('breakdownTakeHome').textContent = pay.takeHome === null ? '—' : money(pay.takeHome);
  $('breakdownSuper').textContent = money(pay.superGross);
  $('totalPackage').textContent =
    `Gross wage + employer super: ${money(round(pay.gross + pay.superGross))}`;
}
