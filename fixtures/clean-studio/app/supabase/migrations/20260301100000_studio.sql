-- Classes are public; bookings belong to the member who made them.
create table public.classes (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  starts_at timestamptz not null,
  stripe_price_id text not null,
  spaces integer not null default 12
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes (id),
  user_id uuid not null references auth.users (id),
  created_at timestamptz not null default now()
);

alter table public.classes enable row level security;
alter table public.bookings enable row level security;

create policy "Timetable is public" on public.classes for select using (true);
create policy "Members see their own bookings" on public.bookings
  for select to authenticated using (auth.uid() = user_id);
create policy "Members book for themselves" on public.bookings
  for insert to authenticated with check (auth.uid() = user_id);
create policy "Members cancel their own bookings" on public.bookings
  for delete to authenticated using (auth.uid() = user_id);
