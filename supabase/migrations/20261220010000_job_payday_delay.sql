-- Run after 20261220000000_financial_year_reports.sql. Safe to retry.
-- Existing jobs keep their previous schedule. A saved payment date always wins.
begin;

alter table public.jobs
  add column if not exists payday_delay_days smallint not null default 0 check (payday_delay_days >= 0);

comment on column public.jobs.payday_delay_days is
  'Calendar days after the inclusive fortnight end. Zero means payday is the last day of the period.';

-- Earlier installs used numeric for shift_count, later ones used bigint.
-- CREATE OR REPLACE VIEW must retain the installed type and precision.
do $migration$
declare
  count_type text;
begin
  select pg_catalog.format_type(atttypid, atttypmod) into strict count_type
  from pg_catalog.pg_attribute
  where attrelid = 'public.financial_year_payments'::regclass
    and attname = 'shift_count' and not attisdropped
    and atttypid in ('numeric'::regtype, 'bigint'::regtype);

  execute format($view$
create or replace view public.financial_year_payments with (security_invoker = true) as
with job_dates as (
  select j.user_id, j.id as job_id, j.end_date, j.is_archived, j.payday_delay_days,
         s.payroll_anchor,
         (now() at time zone s.timezone)::date as today,
         -- Old backups used 1900 for unknown employment dates. Start their
         -- recurring allowances at the first recorded work or payment.
         case when j.start_date = date '1900-01-01' then least(
           (select min(w.work_date) from public.shifts w
            where w.user_id = j.user_id and w.job_id = j.id and w.status = 'worked'),
           (select min(p.period_start) from public.job_pay_dates p
            where p.user_id = j.user_id and p.job_id = j.id)
         ) else j.start_date end as first_day
  from public.jobs j
  join public.user_settings s on s.user_id = j.user_id
), periods as (
  -- Include periods without shifts for jobs with an every-fortnight allowance.
  -- Floor also handles dates before the payroll anchor.
  select j.*, j.payroll_anchor + n * 14 as period_start,
         j.payroll_anchor + n * 14 + 13 as period_end
  from job_dates j
  cross join lateral generate_series(
    floor((j.first_day - j.payroll_anchor) / 14.0)::int,
    floor((least(j.end_date, j.today) - j.payroll_anchor) / 14.0)::int
  ) as series(n)
), earnings as (
  select p.user_id, p.job_id, p.period_start, p.period_end,
         d.pay_date as actual_pay_date, coalesce(d.pay_date, p.period_end + p.payday_delay_days) as pay_date,
         p.today,
         w.shift_count, coalesce(w.hours, 0) as hours, coalesce(w.wages, 0) as wages,
         case when r.allowance_mode = 'none' then 0 else r.allowance end as allowance,
         coalesce(w.wage_super, 0) as wage_super,
         case when r.allowance_super_eligible then r.super_rate else 0 end as allowance_super_rate,
         r.withholding_scale
  from periods p
  left join public.job_pay_dates d
    on d.user_id = p.user_id and d.job_id = p.job_id and d.period_start = p.period_start
  -- Apply fortnightly terms on the final employed day, as in wage-payroll.js.
  join lateral (
    select t.* from public.job_pay_rates t
    where t.user_id = p.user_id and t.job_id = p.job_id
      and t.effective_from <= least(p.period_end, p.end_date)
    order by t.effective_from desc limit 1
  ) r on true
  cross join lateral (
    select coalesce(sum(day.shifts), 0)::%s as shift_count,
           sum(day.hours) as hours, sum(day.wages) as wages,
           sum(day.wages * day.super_rate / 100) as wage_super
    from (
      -- Round once per job and day before summing wages or calculating super.
      select count(*) as shifts, sum(s.hours) as hours,
             round(sum(s.hours) * s.hourly_rate, 2) as wages, s.super_rate
      from public.paid_shift_rates s
      where s.user_id = p.user_id and s.job_id = p.job_id
        and s.work_date between p.period_start and least(p.period_end, p.today)
      group by s.work_date, s.hourly_rate, s.super_rate
    ) day
  ) w
  where w.shift_count > 0 or (r.allowance_mode = 'every_fortnight' and r.allowance > 0
        and (not p.is_archived or p.end_date is not null))
)
select user_id, job_id, period_start, period_end, actual_pay_date, pay_date,
       extract(year from pay_date - interval '6 months')::int as fy_start_year,
       shift_count, hours, wages, allowance, wages + allowance as gross,
       round(wage_super + allowance * allowance_super_rate / 100, 2) as employer_super,
       withholding_scale
from earnings
where pay_date <= today;
$view$, count_type);
end;
$migration$;

commit;
