create table public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  price_cents integer not null,
  image_url text,
  active boolean not null default true
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id),
  stripe_session_id text not null,
  total_cents integer not null,
  created_at timestamptz not null default now()
);

alter table public.products enable row level security;
alter table public.orders enable row level security;

create policy "Anyone can see active products" on public.products for select using (active);
create policy "Customers see their own orders" on public.orders for select to authenticated using (auth.uid() = user_id);
