-- Fortnight | Run once after the financial year report migrations.
begin;

create table public.tax_brackets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  -- January 1900 belongs to the financial year starting in July 1899.
  fy_start_year integer not null check (fy_start_year between 1899 and 2099),
  threshold numeric(12,2) not null check (threshold >= 0 and threshold <> 'NaN'::numeric),
  rate_percent numeric(5,2) not null check (rate_percent between 0 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1,
  unique (user_id, fy_start_year, threshold)
);

comment on column public.tax_brackets.threshold is
  'Dollars above which this rate applies, up to the next threshold. Start at zero. The last band has no ceiling.';
comment on column public.tax_brackets.rate_percent is
  'Marginal percentage, e.g. 15 for 15%. Use 0 for a tax-free band.';

alter table public.tax_brackets enable row level security;
revoke all on public.tax_brackets from public, anon, authenticated;
grant select, insert, update, delete on public.tax_brackets to authenticated;
create policy owner_only on public.tax_brackets for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create trigger stamp_row before insert or update on public.tax_brackets
  for each row execute function fortnight_private.stamp_row();

-- Pass income and PAYG from the same YTD or finalised report. PAYG is calculated
-- per payment in the app. No annualisation, levies, offsets or deductions here.
create function public.estimate_financial_year_tax(
  p_fy_start_year integer,
  p_taxable_income numeric,
  p_payg_withheld numeric default null
) returns table (income_tax numeric, refund numeric, payable numeric)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_taxable_income is null or p_taxable_income < 0 or p_taxable_income >= 'Infinity'::numeric
     or p_payg_withheld < 0 or p_payg_withheld >= 'Infinity'::numeric then
    raise exception 'Income and PAYG must be finite, non-negative amounts.' using errcode = '22023';
  end if;

  -- Only include thresholds reached. The last included band ends at income.
  -- A missing zero threshold means the schedule is unconfigured, even mid-edit.
  with bands as (
    select threshold, lead(threshold, 1, p_taxable_income) over (order by threshold) as upper_limit,
           rate_percent
    from public.tax_brackets
    where user_id = (select auth.uid()) and fy_start_year = p_fy_start_year
      and threshold <= p_taxable_income
  )
  select case when min(threshold) = 0
              then round(sum((upper_limit - threshold) * rate_percent) / 100, 2) end
    into income_tax
  from bands;

  if income_tax is not null and p_payg_withheld is not null then
    refund := greatest(round(p_payg_withheld, 2) - income_tax, 0);
    payable := greatest(income_tax - round(p_payg_withheld, 2), 0);
  end if;
  return next;
end;
$$;

revoke all on function public.estimate_financial_year_tax(integer, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.estimate_financial_year_tax(integer, numeric, numeric)
  to authenticated;

commit;
