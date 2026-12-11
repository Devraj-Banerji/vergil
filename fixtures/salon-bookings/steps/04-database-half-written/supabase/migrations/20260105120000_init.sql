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
