-- Run against a disposable local Supabase database after applying the migrations.
begin;
insert into auth.users (id) values
  ('10000000-0000-4000-8000-000000000001'), ('10000000-0000-4000-8000-000000000002');
set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';

do $$
declare
  a uuid;
  b uuid;
  report public.financial_year_reports%rowtype;
begin
  insert into public.user_settings (payroll_anchor) values ('2024-07-01');
  select * into strict report from public.financial_year_reports;
  assert report.status = 'ytd' and report.gross = 0
    and report.report_through = (now() at time zone 'Australia/Melbourne')::date;

  insert into public.jobs (name, start_date, end_date)
    values ('Job A', '2024-06-17', '2024-07-14') returning id into a;
  insert into public.jobs (name, start_date, end_date)
    values ('Job B', '1900-01-01', '2024-07-14') returning id into b;
  insert into public.job_pay_rates (job_id, effective_from, weekday_rate, saturday_rate,
      sunday_rate, super_rate, allowance, allowance_mode, withholding_scale) values
    (a, '2024-06-17', 30, 40, 50, 10, 5, 'worked_fortnight', '2'),
    (a, '2024-06-30', 35, 45, 55, 12, 12, 'worked_fortnight', '2'),
    (b, '1900-01-01', 20, 25, 30, 10, 6, 'every_fortnight', '1');
  insert into public.rate_overrides (job_id, work_date, hourly_rate)
    values (a, '2024-06-18', 30.01);
  insert into public.shifts (job_id, work_date, manual_hours) values
    (a, '2024-06-18', 0.5), (a, '2024-06-18', 0.5), (a, '2024-06-30', 2),
    (b, '2024-06-17', 1);
  insert into public.shifts (shift_type, work_date, manual_hours) values ('other', '2024-06-17', 4);
  insert into public.shifts (job_id, work_date, manual_hours, status, source, roster_event_id,
      roster_date, roster_start_time, roster_end_time)
    values (a, '2024-06-22', 2, 'scheduled', 'humanforce', 'example', '2024-06-22', '09:00', '11:00');

  select * into strict report from public.financial_year_reports where fy_start_year = 2023;
  assert report.status = 'finalised' and report.fy_start = date '2023-07-01'
    and report.report_through = date '2024-06-30' and report.fy_end = report.report_through;
  assert report.payment_count = 2 and report.estimated_date_count = 2 and report.shift_count = 4;
  assert report.hours = 4 and report.gross = 178.01 and report.employer_super = 20.24;

  -- Only A's June fortnight moves to July. B also has one allowance-only fortnight.
  update public.jobs set payday_delay_days = 8 where id = a;
  assert (select pay_date from public.financial_year_payments where job_id = a) = date '2024-07-08';
  select * into strict report from public.financial_year_reports where fy_start_year = 2024;
  assert report.gross = 158.01 and report.estimated_date_count = 2;
  assert (select gross from public.financial_year_reports where fy_start_year = 2023) = 26;

  -- A manual payday overrides the schedule, including across the FY boundary.
  insert into public.job_pay_dates (job_id, period_start, pay_date)
    values (a, '2024-06-17', '2024-07-01');
  assert (select pay_date from public.financial_year_payments where job_id = a) = date '2024-07-01';
  select * into strict report from public.financial_year_reports where fy_start_year = 2024;
  assert report.gross = 158.01 and report.allowances = 18 and report.estimated_date_count = 1;
  assert (select gross from public.financial_year_reports where fy_start_year = 2023) = 26;
  assert (select count(*) from public.financial_year_payments) = 3;

  update public.job_pay_dates set pay_date = date '2099-12-31' where job_id = a;
  assert not exists (select from public.financial_year_payments where job_id = a);
  update public.job_pay_dates set pay_date = date '2024-06-30' where job_id = a;
  update public.shifts set manual_hours = 3 where job_id = a and work_date = date '2024-06-30';
  select * into strict report from public.financial_year_reports where fy_start_year = 2023;
  assert report.gross = 233.01 and report.estimated_date_count = 1 and report.status = 'finalised';
  delete from public.job_pay_dates where job_id = a;
  assert (select pay_date from public.financial_year_payments where job_id = a) = date '2024-07-08';
  assert (select gross from public.financial_year_reports where fy_start_year = 2023) = 26;
  -- Keep a private row for the account isolation checks below.
  insert into public.job_pay_dates (job_id, period_start, pay_date)
    values (a, '2024-06-17', '2024-06-30');
end;
$$;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
do $$
begin
  assert not exists (select from public.job_pay_dates);
  assert not exists (select from public.financial_year_payments);
  assert not exists (select from public.financial_year_reports);
end;
$$;
rollback;
