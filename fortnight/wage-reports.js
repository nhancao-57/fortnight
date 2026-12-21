'use strict';

let activePayment;
let reportRequest = 0;
let selectedReportYear;
let reportRoute;

function openPayDate(jobId, period) {
  const job = jobFor(jobId);
  if (!job || periodFor(period) !== period) return;
  activePayment = { jobId, period };
  const scheduled = scheduledPayday(period, job.paydayDelayDays);
  const actual = job.payDates[period];
  $('payDateJob').textContent = job.name;
  $('payDatePeriod').textContent = range(period, add(period, 13));
  $('actualPayDate').value = actual ?? scheduled;
  $('clearPayDate').hidden = !actual;
  $('clearPayDate').textContent = 'Use scheduled payday (' + rateDate(scheduled) + ')';
  showEditor($('payDateDialog'));
}

function savePayDate(date) {
  const { jobId, period } = activePayment;
  const job = jobFor(jobId);
  $('payDateDialog').close();
  if (job.payDates[period] === date) return;
  if (date) job.payDates[period] = date;
  else delete job.payDates[period];
  if ($('reportsDialog').open) {
    const payday = paydayFor(job, period);
    if (payday <= today()) selectedReportYear = financialYearStart(payday);
    setReportBusy(true);
  }
  persist();
  render();
}

$('payDateForm').onsubmit = event => {
  event.preventDefault();
  savePayDate($('actualPayDate').value);
};
$('clearPayDate').onclick = () => savePayDate();

function financialYearStart(date) {
  return Number(date.slice(0, 4)) - (date.slice(5, 7) < '07' ? 1 : 0);
}

function financialMonth(date) {
  return (Number(date.slice(5, 7)) + 5) % 12;
}

function reportYearLabel(year) {
  return 'FY ' + year + '–' + String(year + 1).slice(-2);
}

// One PAYG calculation per job and fortnight, even for two payments on the same date.
function reportBreakdown(report, payments) {
  const months = Array(12).fill(0);
  const monthlyWithholding = Array(12).fill(0);
  const jobs = new Map();
  const paymentRows = payments.map(payment => {
    const gross = Number(payment.gross);
    const index = financialMonth(payment.pay_date);
    months[index] = round(months[index] + gross);
    const job = jobs.get(payment.job_id) ?? { id: payment.job_id, gross: 0, hours: 0 };
    job.gross = round(job.gross + gross);
    job.hours = round(job.hours + Number(payment.hours));
    jobs.set(job.id, job);
    const tax = fortnightlyWithholding(gross, payment.pay_date, payment.withholding_scale);
    const prior = monthlyWithholding[index];
    monthlyWithholding[index] = tax === null || prior === null ? null : prior + tax;
    return { ...payment, takeHome: tax === null ? null : round(gross - tax) };
  });
  // A concurrent edit can change the two views between requests.
  if (payments.length !== Number(report.payment_count) || sum(months, n => n) !== Number(report.gross))
    throw Error('Report changed while loading.');
  const withholding = monthlyWithholding.includes(null) ? null : sum(monthlyWithholding, n => n);
  const monthlyTakeHome = months.map((gross, i) =>
    monthlyWithholding[i] === null ? null : round(gross - monthlyWithholding[i]));
  const takeHome = withholding === null ? null : round(report.gross - withholding);
  return {
    months, monthlyWithholding, monthlyTakeHome, withholding, takeHome,
    jobs: [...jobs.values()].sort((a, b) => b.gross - a.gross), paymentRows
  };
}

function setReportBusy(busy) {
  $('reportContent').setAttribute('aria-busy', String(busy));
  $('reportBrackets').disabled = busy;
  $('paymentMonth').disabled = busy;
  $('retryTax').disabled = busy;
  $('reportProgress').hidden = !busy || $('reportContent').hidden;
}

function reportNotice(message, retry = false) {
  $('reportContent').hidden = true;
  setReportBusy(false);
  $('reportNotice').hidden = false;
  $('reportMessage').textContent = message;
  $('retryReports').hidden = !retry;
}

function openReports() {
  reportNotice('Loading report…');
  showEditor($('reportsDialog'));
  // Keep report selections with this history entry, never across accounts.
  reportRoute = editorStack.at(-1).route;
  selectedReportYear = reportRoute.year;
  void loadReports(reportRoute.scroll);
}

async function loadReports(restoreScroll) {
  const account = trackerAccount;
  const request = ++reportRequest;
  const current = () => request === reportRequest && account === trackerAccount && $('reportsDialog').open;
  if (account.saving) {
    if ($('reportContent').hidden) reportNotice('Waiting for changes to sync…');
    else setReportBusy(true);
    return;
  }
  if (account.pending) return reportNotice('Reports need saved changes. Close Reports and check sync in the app menu.', true);
  // Keep the last complete report in place during a refresh. Never pair its
  // totals with a different year label or allow edits against stale rows.
  if ($('reportContent').hidden) reportNotice('Loading report…');
  else setReportBusy(true);
  try {
    const years = await readTable(account, 'financial_year_reports');
    if (!current()) return;
    years.sort((a, b) => b.fy_start_year - a.fy_start_year);
    const report = years.find(row => row.fy_start_year === selectedReportYear) ?? years[0];
    if (!report) throw Error('Missing report.');
    const payments = await readTable(account, 'financial_year_payments', report.fy_start_year);
    if (!current()) return;
    payments.sort((a, b) => b.pay_date.localeCompare(a.pay_date) || b.period_start.localeCompare(a.period_start));
    const body = $('reportsDialog').querySelector('.modal-body');
    const sameYear = reportRoute.year === report.fy_start_year;
    const scroll = sameYear ? restoreScroll ?? body.scrollTop : 0;
    const focused = document.activeElement;
    const paymentKey = focused?.dataset.paymentKey;
    if (!sameYear) {
      reportRoute.month = undefined;
      reportRoute.paymentMonth = '';
    }
    const withholding = renderReport(years, report, payments);
    void loadTaxEstimate(report, withholding, current);
    reportRoute.year = report.fy_start_year;
    $('reportNotice').hidden = true;
    $('reportContent').hidden = false;
    setReportBusy(false);
    body.scrollTop = scroll;
    if (paymentKey && sameYear) {
      const replacement = Array.from($('reportPayments').querySelectorAll('.settings-group:not([hidden]) button'))
        .find(button => button.dataset.paymentKey === paymentKey);
      (replacement ?? (payments.length ? $('paymentMonth') : $('reportsTitle'))).focus({ preventScroll: true });
    } else if (focused === $('retryReports') || paymentKey) $('reportsTitle').focus({ preventScroll: true });
  } catch (error) {
    if (current()) reportNotice(error.code === 'PGRST205' || error.code === '42P01'
      ? 'The financial year views are missing. Check the Supabase migration.'
      : 'Could not load a complete report. Check your connection and try again.', true);
  }
}

$('reportsBtn').onclick = () => openFromAppMenu(openReports);
$('settingsReports').onclick = openReports;
$('retryReports').onclick = () => void loadReports();
$('reportYear').onchange = event => {
  selectedReportYear = Number(event.target.value);
  void loadReports();
};

function reportAmount(amount) {
  return amount === null ? '—' : money(amount);
}

async function fetchTaxEstimate(report, withholding) {
  const { data: estimate, error, status } = await cloud.rpc('estimate_financial_year_tax', {
    p_fy_start_year: report.fy_start_year,
    p_taxable_income: Number(report.gross),
    p_payg_withheld: withholding
  }).single();
  if (error) throw cloudRequestError(error, status);
  return estimate;
}

function taxBalance({ refund, payable }) {
  if (refund == null || payable == null) return null;
  if (refund > 0) return { label: 'Estimated refund', amount: refund };
  if (payable > 0) return { label: 'Estimated tax owing', amount: payable };
  return { label: 'No balance owing', amount: 0 };
}

// A slow or unavailable tax calculation must not block the pay report.
async function loadTaxEstimate(report, withholding, current) {
  const result = $('taxResult');
  const note = $('taxEstimateNote');
  const retry = $('retryTax');
  const year = reportYearLabel(report.fy_start_year);
  $('reportTaxSection').hidden = false;
  $('reportTaxTitle').textContent = report.status === 'ytd' ? 'Income tax estimate · YTD' : 'Income tax estimate';
  $('reportBracketLabel').textContent = 'Tax brackets';
  note.textContent = '';
  retry.hidden = true;
  if (!Number(report.payment_count)) {
    result.textContent = 'Your estimate will appear after the first payment.';
    return;
  }
  result.textContent = 'Calculating tax…';
  let estimate;
  try {
    estimate = await fetchTaxEstimate(report, withholding);
  } catch {
    if (!current()) return;
    result.textContent = 'Could not load your tax estimate.';
    retry.hidden = false;
    retry.onclick = () => loadTaxEstimate(report, withholding, current);
    return;
  }
  if (!current()) return;
  if (estimate.income_tax == null) {
    result.textContent = `Set up ${year} rates to estimate your refund or tax owing.`;
    $('reportBracketLabel').textContent = 'Set up tax brackets';
    return;
  }
  $('reportBracketLabel').textContent = 'Edit tax brackets';
  const balance = taxBalance(estimate);
  const rows = node('dl', 'tax-amounts');
  function amount(label, value, cls) {
    const row = node('div', cls);
    row.append(node('dt', '', label), node('dd', '', reportAmount(value)));
    rows.append(row);
  }
  if (balance) amount(balance.label, balance.amount, estimate.payable > 0 ? 'tax-owing' : 'tax-refund');
  amount('Gross pay', report.gross);
  amount('Income tax', estimate.income_tax);
  amount('Estimated PAYG', withholding);
  result.replaceChildren(rows);
  if (!balance) result.append(node('p', 'tax-unavailable', 'Refund or tax owing unavailable because PAYG is incomplete.'));
  note.textContent = (report.status === 'ytd'
    ? 'Uses gross pay to date as your full-year income. Future pay can change this estimate.'
    : 'Uses gross pay for the financial year as taxable income.') +
    ' Excludes deductions, offsets and levies.';
}

function renderReport(years, report, payments) {
  const { months, monthlyWithholding, monthlyTakeHome, jobs, withholding, takeHome, paymentRows } =
    reportBreakdown(report, payments);
  const ytd = report.status === 'ytd';
  selectedReportYear = report.fy_start_year;
  const picker = $('reportYear');
  picker.replaceChildren(...years.map(year => new Option(
    reportYearLabel(year.fy_start_year) + (year.status === 'ytd' ? ' · YTD' : ' · Finalised'), year.fy_start_year
  )));
  picker.value = selectedReportYear;
  $('reportYearLabel').textContent = reportYearLabel(selectedReportYear);
  $('reportsDialog').querySelector('.compact-title').textContent = reportYearLabel(selectedReportYear);
  $('reportStatus').textContent = ytd ? 'Year to date' : 'Finalised';
  $('reportStatus').classList.toggle('finalised', !ytd);
  $('reportRange').textContent = rateDate(report.fy_start) + ' – ' + rateDate(report.report_through);
  $('reportEmpty').hidden = Boolean(payments.length);
  for (const section of $('reportContent').querySelectorAll('section, #reportFootnote'))
    section.hidden = !payments.length;
  renderReportChart(report, {
    gross: { months, total: report.gross },
    takeHome: { months: monthlyTakeHome, total: takeHome },
    withholding: { months: monthlyWithholding, total: withholding }
  });
  const summary = $('reportSummary');
  summary.replaceChildren();
  function metric(label, value, cls) {
    const row = node('div', cls);
    row.append(node('dt', '', label), node('dd', '', value));
    summary.append(row);
  }
  metric('Wages', money(report.wages));
  metric('Allowances', money(report.allowances));
  metric('Estimated PAYG', reportAmount(withholding));
  metric('Take-home pay', reportAmount(takeHome), 'report-net');
  metric('Employer super', money(report.employer_super));
  metric('Paid hours', hrs(Number(report.hours)));
  metric('Paid shifts', report.shift_count);
  $('reportTax').textContent = withholding === null
    ? 'PAYG rates are unavailable for some payments. Take-home pay cannot be estimated for the full period.'
    : 'Take-home pay is gross pay less estimated PAYG for each job and fortnight.';
  $('reportJobs').replaceChildren(...jobs.map(job => {
    const row = node('div', 'report-row');
    row.append(reportRowLabel(job.id, hrs(job.hours)), node('strong', '', money(job.gross)));
    return row;
  }));
  renderPaymentRows(paymentRows, ytd);
  return withholding;
}

function renderPaymentRows(payments, ytd) {
  const picker = $('paymentMonth');
  const months = new Map();
  const list = document.createDocumentFragment();
  for (const p of payments) {
    const month = p.pay_date.slice(0, 7);
    if (!months.has(month)) {
      const title = node('h4', '', fmt(p.pay_date, { month: 'long', year: 'numeric' }));
      const group = node('div', 'settings-group');
      months.set(month, { title, group, estimates: 0 });
      list.append(title, group);
    }
    const entry = months.get(month);
    const row = node('button', 'report-row');
    row.type = 'button';
    row.dataset.paymentKey = p.job_id + ':' + p.period_start;
    const actual = p.actual_pay_date ?? undefined;
    if (!actual) entry.estimates++;
    const job = jobFor(p.job_id);
    const editable = job && periodFor(p.period_start) === p.period_start && job.payDates[p.period_start] === actual;
    const date = node('time', 'report-day');
    date.dateTime = p.pay_date;
    date.setAttribute('aria-hidden', 'true');
    const monthLabel = fmt(p.pay_date, { month: 'short' }).slice(0, 3);
    date.append(node('span', '', monthLabel), node('b', '', Number(p.pay_date.slice(-2))));
    const amount = node('strong', '', reportAmount(p.takeHome));
    const status = actual ? 'Actual' : 'Estimated';
    const detail = fmt(p.pay_date, { weekday: 'short' }) + ' · ' + status;
    const spokenAmount = p.takeHome === null ? 'Take-home pay unavailable' : 'Take-home pay ' + amount.textContent;
    row.setAttribute('aria-label', `${job?.name ?? 'Unknown job'}, ${status} pay date ${rateDate(p.pay_date)}, ${spokenAmount}`);
    row.append(date, reportRowLabel(p.job_id, detail), amount);
    if (editable) {
      row.setAttribute('aria-haspopup', 'dialog');
      row.append(node('span', 'chevron chevron-right'));
      row.onclick = () => {
        if ($('reportProgress').hidden) openPayDate(p.job_id, p.period_start);
      };
    } else row.disabled = true;
    entry.group.append(row);
  }
  $('reportPayments').replaceChildren(list);
  picker.replaceChildren(new Option('All months', ''),
    ...Array.from(months, ([month, entry]) => new Option(entry.title.textContent, month)));
  picker.value = months.has(reportRoute.paymentMonth) ? reportRoute.paymentMonth : '';

  // Filter the existing groups locally, independently of the chart and annual totals.
  function filterPayments() {
    const selected = picker.value;
    reportRoute.paymentMonth = selected;
    $('paymentMonthLabel').textContent = picker.selectedOptions[0].textContent;
    let count = 0, estimates = 0;
    for (const [month, { title, group, estimates: scheduled }] of months) {
      title.hidden = Boolean(selected);
      group.hidden = Boolean(selected) && month !== selected;
      if (!group.hidden) {
        count += group.childElementCount;
        estimates += scheduled;
      }
    }
    $('paymentCount').textContent = `${count} payment${count === 1 ? '' : 's'}`;
    $('reportFootnote').textContent = (estimates
      ? `${estimates} ${estimates === 1 ? 'payment uses' : 'payments use'} the job’s scheduled payday. `
      : '') + 'Select a payment to edit its date. ' +
      (ytd ? 'Only payments through today are included.' : 'Corrections still update this finalised year.');
  }
  picker.onchange = filterPayments;
  filterPayments();
}

function reportRowLabel(id, detail) {
  const label = node('span', 'job-row-details');
  label.append(node('span', 'job-row-name', jobFor(id)?.name ?? 'Unknown job'), node('span', 'small muted', detail));
  return label;
}

function renderReportChart(report, series) {
  const picker = $('reportMetric');
  const bars = $('reportBars');
  const last = financialMonth(report.report_through);
  const first = report.fy_start + 'T00:00:00Z';
  const dates = series.gross.months.map((_, i) => {
    const date = new Date(first);
    date.setUTCMonth(date.getUTCMonth() + i);
    return date.toISOString().slice(0, 10);
  });
  function selectMonth(index) {
    if (index < 0 || index > last) return;
    reportRoute.month = index;
    for (const [i, bar] of Array.from(bars.children).entries()) {
      bar.setAttribute('aria-pressed', i === index);
      bar.tabIndex = i === index ? 0 : -1;
    }
    $('previousReportMonth').disabled = index === 0;
    $('nextReportMonth').disabled = index === last;
    $('reportMonth').replaceChildren(node('span', '', fmt(dates[index], { month: 'long', year: 'numeric' })),
      node('strong', '', reportAmount(series[reportRoute.metric].months[index])));
  }
  $('previousReportMonth').onclick = () => selectMonth(reportRoute.month - 1);
  $('nextReportMonth').onclick = () => selectMonth(reportRoute.month + 1);
  bars.onkeydown = event => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const index = { ArrowLeft: reportRoute.month - 1, ArrowRight: reportRoute.month + 1,
      Home: 0, End: last }[event.key];
    if (index === undefined) return;
    event.preventDefault();
    selectMonth(index);
    bars.children[reportRoute.month].focus({ preventScroll: true });
  };
  const names = dates.map(date => fmt(date, { month: 'long' }));
  bars.replaceChildren(...names.map((name, index) => {
    const button = node('button');
    button.type = 'button';
    button.disabled = index > last;
    const tick = node('span', 'report-tick', name[0]);
    tick.dataset.rest = name.slice(1, 3);
    button.append(node('span', 'report-bar'), tick);
    button.onclick = () => selectMonth(index);
    return button;
  }));
  function selectMetric() {
    reportRoute.metric = picker.value;
    const { months, total } = series[picker.value];
    const peak = Math.max(0, ...months);
    const label = picker.selectedOptions[0].textContent;
    $('reportMetricLabel').textContent = label;
    $('reportChartTotal').textContent = reportAmount(total);
    $('reportEstimate').textContent = total === null ? 'PAYG unavailable' : picker.value === 'gross' ? '' : 'Estimated';
    bars.setAttribute('aria-label', label + ' by month');
    months.forEach((amount, index) => {
      const button = bars.children[index];
      const value = amount === null ? 'unavailable' : money(amount);
      button.setAttribute('aria-label', names[index] + ', ' + (button.disabled ? 'upcoming' : value));
      const bar = button.firstElementChild;
      bar.hidden = amount === null;
      bar.style.height = (peak && amount ? 100 * amount / peak : 0) + '%';
    });
    selectMonth(Math.min(reportRoute.month ?? last, last));
  }
  picker.value = reportRoute.metric ?? 'gross';
  picker.onchange = selectMetric;
  selectMetric();
}
