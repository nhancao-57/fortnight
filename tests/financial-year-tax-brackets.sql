-- Run against a disposable local Supabase database after applying the migrations.
begin;
insert into auth.users (id) values
  ('10000000-0000-4000-8000-000000000001'), ('10000000-0000-4000-8000-000000000002');
set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';

do $$
declare
  estimate record;
begin
  assert not has_table_privilege('anon', 'public.tax_brackets', 'select');
  assert not has_function_privilege('anon',
    'public.estimate_financial_year_tax(integer,numeric,numeric)', 'execute');

  -- Example settings only. Neither a missing year nor an incomplete schedule
  -- should turn the full PAYG amount into a refund.
  select * into strict estimate from public.estimate_financial_year_tax(2026, 50000, 6000);
  assert estimate.income_tax is null and estimate.refund is null and estimate.payable is null;
  insert into public.tax_brackets (fy_start_year, threshold, rate_percent) values
    (2026, 45000, 30), (2026, 18200, 15), (2025, 0, 12.5);
  assert (select income_tax is null from public.estimate_financial_year_tax(2026, 50000));
  insert into public.tax_brackets (fy_start_year, threshold, rate_percent) values (2026, 0, 0);

  assert (select income_tax = 0 from public.estimate_financial_year_tax(2026, 0));
  assert (select income_tax = 0 from public.estimate_financial_year_tax(2026, 18200));
  assert (select income_tax = 0.15 from public.estimate_financial_year_tax(2026, 18201));
  assert (select income_tax = 4020 from public.estimate_financial_year_tax(2026, 45000));
  assert (select income_tax = 6250 from public.estimate_financial_year_tax(2025, 50000));
  select * into strict estimate from public.estimate_financial_year_tax(2026, 50000);
  assert estimate.income_tax = 5520 and estimate.refund is null and estimate.payable is null;
  select * into strict estimate from public.estimate_financial_year_tax(2026, 50000, 6000);
  assert estimate.income_tax = 5520 and estimate.refund = 480 and estimate.payable = 0;
  select * into strict estimate from public.estimate_financial_year_tax(2026, 50000.25, 5000);
  assert estimate.income_tax = 5520.08 and estimate.refund = 0 and estimate.payable = 520.08;
  select * into strict estimate from public.estimate_financial_year_tax(2026, 50000, 5520);
  assert estimate.refund = 0 and estimate.payable = 0;

  update public.tax_brackets set rate_percent = 20 where fy_start_year = 2026 and threshold = 18200;
  assert (select version = 2 from public.tax_brackets where threshold = 18200);
  assert (select income_tax = 5360 from public.estimate_financial_year_tax(2026, 45000));
  begin
    insert into public.tax_brackets (fy_start_year, threshold, rate_percent) values (2026, 18200, 25);
    raise exception 'Duplicate threshold accepted';
  exception when unique_violation then null;
  end;
  begin
    insert into public.tax_brackets (fy_start_year, threshold, rate_percent) values (2026, -1, 15);
    raise exception 'Negative threshold accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.tax_brackets (fy_start_year, threshold, rate_percent) values (2026, 50000, 101);
    raise exception 'Invalid percentage accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.estimate_financial_year_tax(2026, 50000, -1);
    raise exception 'Negative withholding accepted';
  exception when invalid_parameter_value then null;
  end;
end;
$$;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
do $$
begin
  assert not exists (select from public.tax_brackets);
  assert (select income_tax is null from public.estimate_financial_year_tax(2026, 50000));
  begin
    insert into public.tax_brackets (user_id, fy_start_year, threshold, rate_percent)
      values ('10000000-0000-4000-8000-000000000001', 2026, 80000, 40);
    raise exception 'Cross-account insert accepted';
  exception when insufficient_privilege then null;
  end;
  insert into public.tax_brackets (fy_start_year, threshold, rate_percent) values (2026, 0, 10);
  assert (select income_tax = 5000 from public.estimate_financial_year_tax(2026, 50000));
end;
$$;
rollback;
