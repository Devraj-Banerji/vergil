create table public.stylists (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  bio text not null default '',
  photo_url text,
  specialties text[] not null default '{}'
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  stylist_id uuid references public.stylists(id),
  customer_name text not null,
  customer_email text not null,
  customer_phone text not null,
  service text not null,
  starts_at timestamptz not null,
  notes text,
  created_at timestamptz not null default now()
);

alter table public.stylists enable row level security;
create policy "Stylists are public" on public.stylists for select using (true);
