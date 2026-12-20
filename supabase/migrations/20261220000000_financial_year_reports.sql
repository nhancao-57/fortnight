-- Fortnight | Run once in the Supabase SQL Editor after the tracker migrations.
-- Actual pay dates are optional. Deleting an entry restores the period-end estimate.
begin;

create table public.job_pay_dates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  job_id uuid not null,
  -- The first supported work date (1900-01-01) can be day 14 of a fortnight.
  period_start date not null check (period_start between date '1899-12-19' and date '2099-12-31'),
  pay_date date not null check (pay_date between date '1900-01-01' and date '2099-12-31'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1,
  foreign key (user_id, job_id) references public.jobs(user_id, id) on delete cascade,
  unique (user_id, job_id, period_start)
);

comment on column public.job_pay_dates.period_start is
  'Use the exact start of the job fortnight. Changing the payroll anchor can leave saved dates unmatched.';

alter table public.job_pay_dates enable row level security;
revoke all on public.job_pay_dates from public, anon, authenticated;
grant select, insert, update, delete on public.job_pay_dates to authenticated;
create policy owner_only on public.job_pay_dates for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create trigger stamp_row before insert or update on public.job_pay_dates
  for each row execute function fortnight_private.stamp_row();

-- One row per job and fortnight through the account's local today.
-- The app can use pay_date, gross and withholding_scale for fortnightly PAYG.
create view public.financial_year_payments with (security_invoker = true) as
with job_dates as (
  select j.user_id, j.id as job_id, j.end_date, j.is_archived, s.payroll_anchor,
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
         d.pay_date as actual_pay_date, coalesce(d.pay_date, p.period_end) as pay_date,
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
    select coalesce(sum(day.shifts), 0)::bigint as shift_count,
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
  where coalesce(d.pay_date, p.period_end) <= p.today
    and (w.shift_count > 0 or (r.allowance_mode = 'every_fortnight' and r.allowance > 0
         and (not p.is_archived or p.end_date is not null)))
)
select user_id, job_id, period_start, period_end, actual_pay_date, pay_date,
       extract(year from pay_date - interval '6 months')::int as fy_start_year,
       shift_count, hours, wages, allowance, wages + allowance as gross,
       round(wage_super + allowance * allowance_super_rate / 100, 2) as employer_super,
       withholding_scale
from earnings;

-- Always include the current YTD, even before the first payday.
-- Status is derived on read so corrections also flow through to finished years.
create view public.financial_year_reports with (security_invoker = true) as
with accounts as (
  select user_id, (now() at time zone timezone)::date as today
  from public.user_settings
), totals as (
  select user_id, fy_start_year, count(*) as payment_count,
         count(*) filter (where actual_pay_date is null) as estimated_date_count,
         sum(shift_count) as shift_count, sum(hours) as hours, sum(wages) as wages,
         sum(allowance) as allowances, sum(gross) as gross, sum(employer_super) as employer_super
  from public.financial_year_payments
  group by user_id, fy_start_year
), years as (
  select user_id, fy_start_year from totals
  union
  select user_id, extract(year from today - interval '6 months')::int from accounts
)
select y.user_id, y.fy_start_year, make_date(y.fy_start_year, 7, 1) as fy_start,
       make_date(y.fy_start_year + 1, 6, 30) as fy_end,
       least(a.today, make_date(y.fy_start_year + 1, 6, 30)) as report_through,
       case when a.today > make_date(y.fy_start_year + 1, 6, 30)
            then 'finalised' else 'ytd' end as status,
       coalesce(t.payment_count, 0) as payment_count,
       coalesce(t.estimated_date_count, 0) as estimated_date_count,
       coalesce(t.shift_count, 0) as shift_count, coalesce(t.hours, 0) as hours,
       coalesce(t.wages, 0) as wages, coalesce(t.allowances, 0) as allowances,
       coalesce(t.gross, 0) as gross, coalesce(t.employer_super, 0) as employer_super
from years y
join accounts a using (user_id)
left join totals t using (user_id, fy_start_year);

revoke all on public.financial_year_payments, public.financial_year_reports
  from public, anon, authenticated;
grant select on public.financial_year_payments, public.financial_year_reports to authenticated;

commit;

-- Optional check after installation (the SQL Editor's admin role can see all accounts):
-- select * from public.financial_year_reports where user_id = 'YOUR-USER-UUID' order by fy_start desc;
