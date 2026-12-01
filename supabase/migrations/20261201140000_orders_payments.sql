-- Orders through your agent (phase 1, part 3): the business's own Stripe account, and orders paid
-- straight to it (the business is the seller; AGENTME takes no fee). All server-only.

-- The business's connected Stripe account (a full, Standard-style account: its own dashboard; it
-- handles its refunds and disputes).
create table public.business_stripe (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  stripe_account_id text not null unique check (stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
  charges_enabled boolean not null default false,
  details_submitted boolean not null default false,
  updated_at timestamptz not null default now()
);

-- An order: what was approved (its signed mandate), paid for, and what the business did with it.
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  buyer_user_id uuid references auth.users(id) on delete set null,
  buyer_agent_id uuid references public.agents(id) on delete set null,
  business_agent_id uuid not null references public.agents(id) on delete cascade,
  mandate_id uuid not null unique references public.mandates(id),
  status text not null default 'awaiting_payment' check (status in (
    'awaiting_payment', -- approved; the customer is paying
    'paid',             -- paid: waiting for the business to accept
    'accepted', 'ready', 'collected',
    'declined',         -- the business said no (refunded)
    'cancelled',        -- the customer cancelled before it was accepted (refunded), or never paid
    'expired'           -- the business didn't answer in time (refunded)
  )),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  total_amount integer not null check (total_amount >= 0),
  lines jsonb not null,
  fulfilment jsonb not null,
  shared jsonb not null default '{}'::jsonb,
  stripe_account_id text not null,
  checkout_session_id text unique,
  payment_intent_id text,
  paid_at timestamptz,
  accept_by timestamptz,
  accepted_at timestamptz,
  ready_at timestamptz,
  closed_at timestamptz,
  refund_id text,
  refunded_amount integer,
  refunded_at timestamptz,
  reason text check (reason is null or char_length(reason) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index orders_business on public.orders(business_agent_id, created_at desc);
create index orders_buyer on public.orders(buyer_user_id, created_at desc);
create index orders_waiting on public.orders(accept_by) where status = 'paid';

alter table public.business_stripe enable row level security;
alter table public.orders enable row level security;
revoke all on public.business_stripe, public.orders from anon, authenticated;
