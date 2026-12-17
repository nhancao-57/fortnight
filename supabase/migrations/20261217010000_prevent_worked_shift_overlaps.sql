-- Run once after the tracker tables have been created.
-- Existing overlaps abort the migration without changing any shifts. Correct the
-- conflicting times shown in the error in Fortnight, then run this file again.
begin;

create extension if not exists btree_gist with schema extensions;

-- Local clock times match the app. The end is exclusive, so a 17:00 finish
-- and a 17:00 start are allowed. Breaks have no recorded start or end time.
alter table public.shifts
  add constraint shifts_no_worked_overlap
  exclude using gist (
    user_id with =,
    tsrange(
      work_date + start_time,
      (work_date + case when end_time < start_time then 1 else 0 end) + end_time,
      '[)'
    ) with &&
  )
  where (status = 'worked' and start_time is not null and end_time is not null);

commit;
