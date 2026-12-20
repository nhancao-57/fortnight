'use strict';

let activePayment;
let reportRequest = 0;
let selectedReportYear;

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
    reportNotice('Saving pay date…');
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
  const jobs = new Map();
  let withholding = 0;
  const paymentRows = payments.map(payment => {
    const gross = Number(payment.gross);
    const index = financialMonth(payment.pay_date);
    months[index] = round(months[index] + gross);
    const job = jobs.get(payment.job_id) ?? { id: payment.job_id, gross: 0, hours: 0 };
    job.gross = round(job.gross + gross);
    job.hours = round(job.hours + Number(payment.hours));
    jobs.set(job.id, job);
    const tax = fortnightlyWithholding(gross, payment.pay_date, payment.withholding_scale);
    withholding = tax === null || withholding === null ? null : withholding + tax;
    return { ...payment, takeHome: tax === null ? null : round(gross - tax) };
  });
  // A concurrent edit can change the two views between requests.
  if (payments.length !== Number(report.payment_count) || sum(months, n => n) !== Number(report.gross))
    throw Error('Report changed while loading.');
  return { months, jobs: [...jobs.values()].sort((a, b) => b.gross - a.gross), withholding, paymentRows };
}

function reportNotice(message, retry = false) {
  $('reportContent').hidden = true;
  $('reportNotice').hidden = false;
  $('reportMessage').textContent = message;
  $('retryReports').hidden = !retry;
}

function openReports() {
  selectedReportYear = undefined;
  showEditor($('reportsDialog'));
  void loadReports();
}

async function loadReports() {
  const account = trackerAccount;
  const request = ++reportRequest;
  const current = () => request === reportRequest && account === trackerAccount && $('reportsDialog').open;
  if (account.saving) return reportNotice('Waiting for changes to sync…');
  if (account.pending) return reportNotice('Reports need saved changes. Close Reports and check sync in the app menu.', true);
  const changingYear = document.activeElement === $('reportYear');
  reportNotice('Loading report…');
  try {
    const years = await readTable(account, 'financial_year_reports');
    if (!current()) return;
    years.sort((a, b) => b.fy_start_year - a.fy_start_year);
    const report = years.find(row => row.fy_start_year === selectedReportYear) ?? years[0];
    if (!report) throw Error('Missing report.');
    const payments = await readTable(account, 'financial_year_payments', report.fy_start_year);
    if (!current()) return;
    payments.sort((a, b) => b.pay_date.localeCompare(a.pay_date));
    renderReport(years, report, payments);
    $('reportNotice').hidden = true;
    $('reportContent').hidden = false;
    if (changingYear) $('reportYear').focus({ preventScroll: true });
  } catch (error) {
    if (current()) reportNotice(error.code === 'PGRST205' || error.code === '42P01'
      ? 'The financial year views are missing. Check the Supabase migration.'
      : 'Could not load a complete report. Check your connection and try again.', true);
  }
}

$('reportsBtn').onclick = () => {
  closeAppMenu();
  openReports();
};
$('settingsReports').onclick = openReports;
$('retryReports').onclick = () => void loadReports();
$('reportYear').onchange = event => {
  selectedReportYear = Number(event.target.value);
  void loadReports();
};

function renderReport(years, report, payments) {
  const { months, jobs, withholding, paymentRows } = reportBreakdown(report, payments);
  const ytd = report.status === 'ytd';
  selectedReportYear = report.fy_start_year;
  const picker = $('reportYear');
  picker.replaceChildren(...years.map(year => new Option(
    reportYearLabel(year.fy_start_year) + (year.status === 'ytd' ? ' · YTD' : ' · Finalised'), year.fy_start_year
  )));
  picker.value = selectedReportYear;
  $('reportYearLabel').textContent = reportYearLabel(selectedReportYear);
  $('reportStatus').textContent = ytd ? 'Year to date' : 'Finalised';
  $('reportStatus').classList.toggle('finalised', !ytd);
  $('reportRange').textContent = rateDate(report.fy_start) + ' – ' + rateDate(report.report_through);
  $('reportGross').textContent = money(report.gross);
  renderReportChart(months, report);
  const summary = $('reportSummary');
  summary.replaceChildren();
  function metric(label, value, cls) {
    const row = node('div', cls);
    row.append(node('dt', '', label), node('dd', '', value));
    summary.append(row);
  }
  metric('Wages', money(report.wages));
  metric('Allowances', money(report.allowances));
  metric('Estimated PAYG', withholding === null ? '—' : money(withholding));
  metric('Take-home pay', withholding === null ? '—' : money(round(report.gross - withholding)), 'report-net');
  metric('Employer super', money(report.employer_super));
  metric('Paid hours', hrs(Number(report.hours)));
  metric('Paid shifts', report.shift_count);
  $('reportTax').textContent = withholding === null
    ? 'PAYG rates are unavailable for some payments. Take-home pay cannot be estimated for the full period.'
    : 'Take-home pay is gross pay less estimated PAYG for each job and fortnight.';
  $('reportEmpty').hidden = Boolean(payments.length);
  $('reportJobSection').hidden = $('reportPaymentSection').hidden = !payments.length;
  $('reportJobs').replaceChildren(...jobs.map(job => {
    const row = node('div', 'report-row');
    row.append(reportRowLabel(job.id, hrs(job.hours)), node('strong', '', money(job.gross)));
    return row;
  }));
  $('reportPayments').replaceChildren(...paymentRows.map(p => {
    const row = node('button', 'report-row');
    row.type = 'button';
    const actual = p.actual_pay_date ?? undefined;
    const job = jobFor(p.job_id);
    const editable = job && periodFor(p.period_start) === p.period_start && job.payDates[p.period_start] === actual;
    row.append(reportRowLabel(p.job_id, rateDate(p.pay_date) + (actual ? '' : ' · Estimated')),
      node('strong', '', p.takeHome === null ? '—' : money(p.takeHome)));
    if (editable) {
      row.setAttribute('aria-haspopup', 'dialog');
      row.append(node('span', 'chevron chevron-right'));
      row.onclick = () => openPayDate(p.job_id, p.period_start);
    } else row.disabled = true;
    return row;
  }));
  const estimates = Number(report.estimated_date_count);
  $('reportFootnote').textContent = (estimates
    ? `${estimates} ${estimates === 1 ? 'payment uses' : 'payments use'} the job’s scheduled payday. `
    : '') + (payments.length ? 'Tap a payment to change its date. ' : '') +
    (ytd ? 'Only payments through today are included.' : 'Corrections still update this finalised year.');
}

function reportRowLabel(id, detail) {
  const label = node('span', 'job-row-details');
  label.append(node('span', 'job-row-name', jobFor(id)?.name ?? 'Unknown job'), node('span', 'small muted', detail));
  return label;
}

function renderReportChart(months, report) {
  const bars = $('reportBars');
  const peak = Math.max(...months);
  const last = financialMonth(report.report_through);
  function selectMonth(index) {
    const month = (index + 6) % 12 + 1;
    const date = (report.fy_start_year + Number(index >= 6)) + '-' + String(month).padStart(2, '0') + '-01';
    for (const [i, bar] of Array.from(bars.children).entries())
      bar.setAttribute('aria-pressed', i === index);
    $('reportMonth').replaceChildren(node('span', '', fmt(date, { month: 'long', year: 'numeric' })),
      node('strong', '', money(months[index])));
  }
  bars.replaceChildren(...months.map((amount, index) => {
    const name = fmt('2000-' + String((index + 6) % 12 + 1).padStart(2, '0') + '-01', { month: 'short' });
    const button = node('button');
    button.type = 'button';
    button.disabled = index > last;
    button.setAttribute('aria-label', name + (button.disabled ? ', upcoming' : ', ' + money(amount)));
    const bar = node('span', 'report-bar');
    bar.style.height = (peak ? 100 * amount / peak : 0) + '%';
    const tick = node('span', 'report-tick', name[0]);
    tick.dataset.rest = name.slice(1, 3);
    button.append(bar, tick);
    button.onclick = () => selectMonth(index);
    return button;
  }));
  selectMonth(last);
}
