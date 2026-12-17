-- Fortnight | Run this entire file once in the Supabase SQL Editor (Postgres 15+).
-- Fresh, empty tracker tables. No changes to auth.users or fortnight_state.
-- Existing object name collisions abort the transaction instead of replacing data.
begin;

create table public.user_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  payroll_anchor date not null default date_trunc('week', now() at time zone 'Australia/Melbourne')::date
    check (payroll_anchor between date '1900-01-01' and date '2099-12-31'),
  compliance_enabled boolean not null default true,
  timezone text not null default 'Australia/Melbourne' check (btrim(timezone) <> ''),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name varchar(80) not null check (btrim(name) <> ''),
  start_date date not null check (start_date between date '1900-01-01' and date '2099-12-31'),
  end_date date check (end_date between start_date and date '2099-12-31'),
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1,
  unique (user_id, id)
);

-- Insert a new row for a raise. The next effective_from ends the preceding rate.
create table public.job_pay_rates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  job_id uuid not null,
  effective_from date not null check (effective_from between date '1900-01-01' and date '2099-12-31'),
  weekday_rate numeric(10,2) not null check (weekday_rate between 0 and 10000),
  saturday_rate numeric(10,2) not null check (saturday_rate between 0 and 10000),
  sunday_rate numeric(10,2) not null check (sunday_rate between 0 and 10000),
  super_rate numeric(5,2) not null check (super_rate between 0 and 100),
  allowance numeric(10,2) not null default 0 check (allowance between 0 and 10000),
  allowance_mode text not null default 'worked_fortnight'
    check (allowance_mode in ('every_fortnight', 'worked_fortnight', 'none')),
  allowance_super_eligible boolean not null default true,
  withholding_scale text not null
    check (withholding_scale in ('1', '2', '3', '5', '6', 'residentNoTfn', 'foreignNoTfn')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1,
  foreign key (user_id, job_id) references public.jobs(user_id, id) on delete cascade,
  unique (job_id, effective_from)
);

create table public.rate_overrides (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  job_id uuid not null,
  work_date date not null check (work_date between date '1900-01-01' and date '2099-12-31'),
  hourly_rate numeric(10,2) not null check (hourly_rate between 0 and 10000),
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1,
  foreign key (user_id, job_id) references public.jobs(user_id, id) on delete cascade,
  unique (job_id, work_date)
);

create table public.shifts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  job_id uuid,
  work_date date not null check (work_date between date '1900-01-01' and date '2099-12-31'),
  shift_type text not null default 'paid' check (shift_type in ('paid', 'other')),
  status text not null default 'worked' check (status in ('scheduled', 'worked')),
  source text not null default 'manual' check (source in ('manual', 'humanforce')),
  start_time time,
  end_time time,
  break_minutes smallint not null default 0 check (break_minutes between 0 and 1439),
  manual_hours numeric(5,2) check (manual_hours > 0 and manual_hours <= 24),
  -- Local clock arithmetic, including overnight shifts. Preserve raw times for visa checks.
  hours numeric(5,2) generated always as (
    coalesce(manual_hours, round(
      (mod(extract(epoch from (end_time - start_time)) / 60 + 1440, 1440) - break_minutes) / 60, 2
    ))
  ) stored not null check (hours > 0 and hours <= 24),
  visa_hours_override numeric(5,2) check (visa_hours_override between 0 and 24),
  roster_event_id text,
  roster_date date check (roster_date between date '1900-01-01' and date '2099-12-31'),
  roster_start_time time,
  roster_end_time time,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1,
  -- NO ACTION prevents deleting a job with shifts, but permits a full account cascade.
  foreign key (user_id, job_id) references public.jobs(user_id, id) on delete no action,
  constraint shift_job_type check (
    (shift_type = 'paid' and job_id is not null) or
    (shift_type = 'other' and job_id is null and visa_hours_override is null)
  ),
  constraint shift_entry_mode check (
    (manual_hours is not null and start_time is null and end_time is null and break_minutes = 0) or
    (manual_hours is null and start_time is not null and end_time is not null
      and start_time < time '24:00' and end_time < time '24:00'
      and extract(second from start_time) = 0 and extract(second from end_time) = 0)
  ),
  constraint shift_roster_source check (
    (source = 'manual' and status = 'worked' and roster_event_id is null
      and roster_date is null and roster_start_time is null and roster_end_time is null) or
    (source = 'humanforce' and roster_event_id is not null and btrim(roster_event_id) <> ''
      and roster_date is not null and roster_start_time is not null and roster_end_time is not null
      and roster_start_time <> roster_end_time
      and roster_start_time < time '24:00' and roster_end_time < time '24:00'
      and extract(second from roster_start_time) = 0 and extract(second from roster_end_time) = 0)
  ),
  unique (user_id, source, roster_event_id)
);

create table public.course_breaks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name varchar(100),
  start_date date not null check (start_date between date '1900-01-01' and date '2099-12-31'),
  end_date date not null check (end_date between start_date and date '2099-12-31'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1
);

create table public.dismissed_roster_drafts (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  source text not null default 'humanforce' check (source = 'humanforce'),
  roster_event_id text not null check (btrim(roster_event_id) <> ''),
  dismissed_at timestamptz not null default now(),
  primary key (user_id, source, roster_event_id)
);

create index jobs_user_archived_idx on public.jobs (user_id, is_archived);
create index job_pay_rates_owner_idx on public.job_pay_rates (user_id, job_id);
create index rate_overrides_owner_idx on public.rate_overrides (user_id, job_id);
create index shifts_user_date_idx on public.shifts (user_id, work_date);
create index shifts_user_status_date_idx on public.shifts (user_id, status, work_date);
create index shifts_job_date_idx on public.shifts (job_id, work_date);
create index course_breaks_dates_idx on public.course_breaks (user_id, start_date, end_date);

-- Internal trigger helpers run with the caller's permissions.
create schema fortnight_private;
revoke all on schema fortnight_private from public, anon, authenticated;

-- Clients can filter updates by the last version they read and detect zero matching rows.
create function fortnight_private.stamp_row() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := clock_timestamp();
    new.version := 1;
  else
    new.created_at := old.created_at;
    new.version := old.version + 1;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

-- Serialize checks for one account across browser tabs under READ COMMITTED.
-- Check after the write so generated hours and all rows in a batch are visible.
create function fortnight_private.check_shift() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  if new.shift_type = 'paid' then
    if not exists (
      select 1 from public.jobs j
      where j.user_id = new.user_id and j.id = new.job_id
        and new.work_date >= j.start_date and (j.end_date is null or new.work_date <= j.end_date)
    ) then
      raise exception 'Choose a job covering the shift date.' using errcode = '23514';
    end if;
    if new.status = 'worked' and not exists (
      select 1 from public.job_pay_rates r where r.user_id = new.user_id
        and r.job_id = new.job_id and r.effective_from <= new.work_date
    ) then
      raise exception 'Add a pay rate effective on or before the shift date.' using errcode = '23514';
    end if;
  end if;

  if new.status = 'worked' and exists (
    select 1 from public.shifts s
    where s.user_id = new.user_id and s.work_date = new.work_date and s.status = 'worked'
    having sum(s.hours) filter (where s.shift_type = 'paid') > 24
        or sum(coalesce(s.visa_hours_override, s.hours)) > 24
  ) then
    raise exception 'Daily paid or visa hours exceed 24.' using errcode = '23514';
  end if;
  return null;
end;
$$;

create trigger validate_shift after insert or update on public.shifts
  for each row execute function fortnight_private.check_shift();

-- A correction must still leave existing shifts within employment dates and
-- every worked paid shift with a base configuration for super and withholding.
create function fortnight_private.check_job_history() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  affected_job uuid;
begin
  if tg_table_name = 'jobs' then
    affected_job := old.id;
  else
    affected_job := old.job_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(old.user_id::text, 0));
  if exists (
    select 1 from public.shifts s
    join public.jobs j on j.user_id = s.user_id and j.id = s.job_id
    where s.user_id = old.user_id and s.job_id = affected_job and (
      s.work_date < j.start_date or s.work_date > j.end_date or
      (s.status = 'worked' and not exists (
        select 1 from public.job_pay_rates r where r.user_id = s.user_id
          and r.job_id = s.job_id and r.effective_from <= s.work_date
      ))
    )
  ) then
    raise exception 'This edit would leave shifts outside employment dates or without a pay rate.'
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create trigger protect_job_dates after update of start_date, end_date on public.jobs
  for each row execute function fortnight_private.check_job_history();
create trigger protect_rate_history after delete or update of effective_from, job_id, user_id on public.job_pay_rates
  for each row execute function fortnight_private.check_job_history();

-- Apply the same owner policy to all seven tables, including both sides of updates.
do $$
declare
  t text;
begin
  foreach t in array array['user_settings', 'jobs', 'job_pay_rates', 'rate_overrides',
                           'shifts', 'course_breaks', 'dismissed_roster_drafts']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy owner_only on public.%I for all to authenticated
                    using (user_id = (select auth.uid()))
                    with check (user_id = (select auth.uid()))', t);
    if t <> 'dismissed_roster_drafts' then
      execute format('create trigger stamp_row before insert or update on public.%I
                      for each row execute function fortnight_private.stamp_row()', t);
    end if;
  end loop;
end;
$$;

-- One row per worked paid shift. Overrides affect only the hourly rate.
-- Allowances are fortnightly and must not be summed across shifts.
create view public.paid_shift_rates with (security_invoker = true) as
select s.user_id, s.id as shift_id, s.job_id, s.work_date, s.hours,
       r.id as pay_rate_id, r.effective_from, o.id as override_id,
       coalesce(o.hourly_rate, case extract(isodow from s.work_date)
         when 6 then r.saturday_rate
         when 7 then r.sunday_rate
         else r.weekday_rate
       end) as hourly_rate,
       r.super_rate, r.withholding_scale
from public.shifts s
join lateral (
  select p.* from public.job_pay_rates p
  where p.user_id = s.user_id and p.job_id = s.job_id and p.effective_from <= s.work_date
  order by p.effective_from desc limit 1
) r on true
left join public.rate_overrides o
  on o.user_id = s.user_id and o.job_id = s.job_id and o.work_date = s.work_date
where s.shift_type = 'paid' and s.status = 'worked';

revoke all on public.paid_shift_rates from public, anon, authenticated;
grant select on public.paid_shift_rates to authenticated;

commit;
