-- Wait List: run this once in Supabase > SQL Editor > New query > Run
create table if not exists public.items (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.settings (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.push_subs (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  sub jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.items enable row level security;
alter table public.settings enable row level security;
alter table public.push_subs enable row level security;
drop policy if exists "own items" on public.items;
drop policy if exists "own settings" on public.settings;
drop policy if exists "own subs" on public.push_subs;
create policy "own items" on public.items for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own settings" on public.settings for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own subs" on public.push_subs for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Let signed-in users (and the daily checker) use the tables
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on public.items, public.settings, public.push_subs to authenticated;
grant all on public.items, public.settings, public.push_subs to service_role;
