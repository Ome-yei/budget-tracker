-- Budget Tracker: run this once in Supabase → SQL Editor → New query → Run.
-- Each signed-in user gets one row holding all of their budget data, and can only ever
-- read or write their own row (Row Level Security). Visitors who aren't signed in get nothing.

create table if not exists public.budgets (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.budgets enable row level security;
revoke all on public.budgets from anon;

create policy "Read own budget" on public.budgets
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Create own budget" on public.budgets
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Update own budget" on public.budgets
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Daily backups: before the first change each day, keep a copy of the previous version.
-- Restore one from Table Editor → budget_backups if something goes wrong.
create table if not exists public.budget_backups (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  data jsonb not null,
  primary key (user_id, day)
);

alter table public.budget_backups enable row level security;
revoke all on public.budget_backups from anon;

create policy "Read own backups" on public.budget_backups
  for select to authenticated using ((select auth.uid()) = user_id);

create or replace function public.backup_budget() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.budget_backups (user_id, day, data)
  values (old.user_id, current_date, old.data)
  on conflict (user_id, day) do nothing;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists budget_daily_backup on public.budgets;
create trigger budget_daily_backup before update on public.budgets
  for each row execute function public.backup_budget();
