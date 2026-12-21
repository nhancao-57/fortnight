'use strict';

// UI models use local dates and HH:mm. Humanforce event IDs identify drafts
// across feed refreshes, while the database uses UUIDs for saved shifts.
const trackerTables = [
  'user_settings', 'jobs', 'job_pay_rates', 'rate_overrides',
  'shifts', 'course_breaks', 'dismissed_roster_drafts', 'job_pay_dates', 'tax_brackets'
];

function rowKey(table, row) {
  switch (table) {
    case 'user_settings': return row.user_id;
    case 'tax_brackets': return row.fy_start_year + ':' + row.threshold;
    case 'job_pay_rates': return row.job_id + ':' + row.effective_from;
    case 'rate_overrides': return row.job_id + ':' + row.work_date;
    case 'job_pay_dates':
    case 'financial_year_payments': return row.job_id + ':' + row.period_start;
    case 'financial_year_reports': return row.fy_start_year;
    case 'dismissed_roster_drafts': return row.roster_event_id;
    default: return row.id;
  }
}

function toRows(userId, model) {
  const { settings, jobs, shifts, dismissedRosterDrafts } = model;
  const rows = {
    user_settings: [{ payroll_anchor: settings.anchor, compliance_enabled: settings.compliance }],
    tax_brackets: settings.taxBrackets.map(({ year, threshold, rate }) =>
      ({ fy_start_year: year, threshold, rate_percent: rate })),
    jobs: jobs.map((job) => ({
      id: job.id, name: job.name, start_date: job.startDate, end_date: job.endDate,
      is_archived: Boolean(job.archived), payday_delay_days: job.paydayDelayDays ?? 0
    })),
    job_pay_rates: jobs.flatMap((job) => job.rates.map((r) => ({
      job_id: job.id, effective_from: r.effectiveFrom, weekday_rate: r.weekday,
      saturday_rate: r.saturday, sunday_rate: r.sunday, super_rate: r.superRate,
      allowance: r.allowance, allowance_mode: r.allowanceMode,
      allowance_super_eligible: r.includeAllowance, withholding_scale: r.withholdingScale
    }))),
    rate_overrides: jobs.flatMap((job) => Object.entries(job.rateOverrides).map(([date, hourly_rate]) =>
      ({ job_id: job.id, work_date: date, hourly_rate }))),
    job_pay_dates: jobs.flatMap((job) => Object.entries(job.payDates ?? {}).map(([period_start, pay_date]) =>
      ({ job_id: job.id, period_start, pay_date }))),
    shifts: shifts.map((x) => ({
      id: x.dbId ?? x.id, job_id: x.jobId ?? null, work_date: x.date, shift_type: x.type,
      status: x.scheduled ? 'scheduled' : 'worked', source: x.rosterSlot ? 'humanforce' : 'manual',
      start_time: x.timing?.start ?? null, end_time: x.timing?.end ?? null,
      break_minutes: x.timing?.breakMinutes ?? 0, manual_hours: x.timing ? null : x.hours,
      visa_hours_override: x.visa === x.hours ? null : x.visa,
      roster_event_id: x.rosterSlot ? x.id : null, roster_date: x.rosterSlot?.slice(0, 10) ?? null,
      roster_start_time: x.rosterSlot?.slice(11, 16) ?? null, roster_end_time: x.rosterSlot?.slice(17) ?? null,
      notes: x.notes ?? null
    })),
    course_breaks: settings.courseBreaks.map((b) =>
      ({ id: b.id, name: b.name, start_date: b.start, end_date: b.end })),
    dismissed_roster_drafts: dismissedRosterDrafts.map((id) => ({ source: 'humanforce', roster_event_id: id }))
  };
  for (const table of trackerTables) {
    for (const row of rows[table]) row.user_id = userId;
  }
  return rows;
}

function taxBracketsFromRows(rows) {
  return rows.map(({ fy_start_year, threshold, rate_percent }) =>
    ({ year: fy_start_year, threshold, rate: rate_percent }));
}

function fromRows(rows) {
  const settings = rows.user_settings[0];
  const jobs = new Map(rows.jobs.map((j) => [j.id, {
    id: j.id, name: j.name, startDate: j.start_date, endDate: j.end_date,
    paydayDelayDays: j.payday_delay_days,
    ...(j.is_archived && { archived: true }), rates: [], rateOverrides: {}, payDates: {}
  }]));
  for (const r of rows.job_pay_rates) {
    jobs.get(r.job_id).rates.push({
      effectiveFrom: r.effective_from, weekday: r.weekday_rate, saturday: r.saturday_rate,
      sunday: r.sunday_rate, superRate: r.super_rate, allowance: r.allowance,
      allowanceMode: r.allowance_mode, includeAllowance: r.allowance_super_eligible,
      withholdingScale: r.withholding_scale
    });
  }
  for (const r of rows.rate_overrides) jobs.get(r.job_id).rateOverrides[r.work_date] = r.hourly_rate;
  for (const r of rows.job_pay_dates) jobs.get(r.job_id).payDates[r.period_start] = r.pay_date;
  // Keep pre-migration conflicts accessible so they can be corrected in the calendar.
  return validate({
    settings: {
      anchor: settings?.payroll_anchor ?? monday(today()),
      compliance: settings?.compliance_enabled ?? true,
      taxBrackets: taxBracketsFromRows(rows.tax_brackets),
      courseBreaks: rows.course_breaks.map((b) => ({
        id: b.id, start: b.start_date, end: b.end_date, name: b.name
      }))
    },
    jobs: [...jobs.values()],
    shifts: rows.shifts.map((x) => ({
      id: x.roster_event_id ?? x.id, dbId: x.id, jobId: x.job_id, date: x.work_date,
      type: x.shift_type, hours: x.hours, visa: x.visa_hours_override ?? x.hours, notes: x.notes,
      ...(x.status === 'scheduled' && { scheduled: true }),
      ...(x.start_time && { timing: {
        start: x.start_time.slice(0, 5), end: x.end_time.slice(0, 5), breakMinutes: x.break_minutes
      } }),
      ...(x.roster_event_id && {
        rosterSlot: x.roster_date + 'T' + x.roster_start_time.slice(0, 5) + '-' + x.roster_end_time.slice(0, 5)
      })
    })),
    dismissedRosterDrafts: rows.dismissed_roster_drafts.map((r) => r.roster_event_id)
  }, { allowExistingOverlaps: true });
}
