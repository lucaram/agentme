-- Orders through your agent (phase 1, part 5): delivery by the business's own staff, the customer's
-- private addresses, opt-in offers, and personal details removed from delivery orders after 90 days.
-- All server-only, like the rest of ordering.

-- ---------------------------------------------------------------- the business: delivery settings
alter table public.business_ordering
  add column delivery boolean not null default false,
  -- Postcode districts it delivers to ("SW1A", "E1"…).
  add column delivery_areas text[] not null default '{}' check (cardinality(delivery_areas) <= 200),
  -- In minor units of `currency`.
  add column delivery_fee integer not null default 0 check (delivery_fee between 0 and 100000),
  add column delivery_min_order integer not null default 0 check (delivery_min_order between 0 and 1000000),
  add column delivery_notice_minutes integer not null default 45 check (delivery_notice_minutes between 10 and 240),
  -- Delivery hours, the same shape as pickup hours.
  add column delivery_hours jsonb not null default '{}'::jsonb check (jsonb_typeof(delivery_hours) = 'object');

-- ---------------------------------------------------------------- the customer: My addresses
-- Private: only the person sees them; one is shared with a business only inside an order they approve.
create table public.user_addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 40),
  line1 text not null check (char_length(line1) between 1 and 120),
  line2 text not null default '' check (char_length(line2) <= 120),
  city text not null check (char_length(city) between 1 and 60),
  postcode text not null check (char_length(postcode) between 5 and 10),
  -- For the driver: a number to call at the door.
  phone text not null check (char_length(phone) between 6 and 24),
  instructions text not null default '' check (char_length(instructions) <= 200),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index user_addresses_user on public.user_addresses(user_id, created_at);
create unique index user_addresses_one_default on public.user_addresses(user_id) where is_default;
alter table public.user_addresses enable row level security;
revoke all on public.user_addresses from anon, authenticated;

-- ---------------------------------------------------------------- offers: strictly opt-in
-- A row only when the person ticked "send me offers" on an order (unticked by default); deleting it
-- withdraws consent.
create table public.marketing_consents (
  user_id uuid not null references auth.users(id) on delete cascade,
  business_agent_id uuid not null references public.agents(id) on delete cascade,
  order_id uuid references public.orders(id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (user_id, business_agent_id)
);
create index marketing_consents_business on public.marketing_consents(business_agent_id);
alter table public.marketing_consents enable row level security;
revoke all on public.marketing_consents from anon, authenticated;

-- ---------------------------------------------------------------- 90 days, then the address goes
alter table public.orders add column personal_removed_at timestamptz;
create index orders_delivery_personal on public.orders(created_at)
  where personal_removed_at is null and fulfilment->>'type' = 'delivery';
