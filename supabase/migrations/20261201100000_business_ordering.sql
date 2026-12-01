-- Orders through your agent (phase 1, part 1): what a business sells to other agents and how.
-- Server-only, like prices: written by the business's owners and managers through the app, read by
-- the public UCP catalogue (only for businesses that take orders, only items marked orderable).

create table public.business_ordering (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  enabled boolean not null default false,
  -- Pickup only for now; delivery comes later.
  pickup boolean not null default true,
  -- How much notice the business needs before a pickup.
  notice_minutes integer not null default 20 check (notice_minutes between 5 and 240),
  -- In minor units (pence) of `currency`.
  min_order integer not null default 0 check (min_order between 0 and 1000000),
  max_order integer not null default 10000 check (max_order between 100 and 1000000),
  currency text not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  timezone text not null default 'Europe/London' check (char_length(timezone) between 3 and 64),
  -- Pickup hours: {"mon": [["12:00","15:00"],["18:00","23:00"]], …}; a day that's missing is closed.
  hours jsonb not null default '{}'::jsonb check (jsonb_typeof(hours) = 'object'),
  -- Only the business's contacts may order.
  contacts_only boolean not null default false,
  updated_at timestamptz not null default now(),
  check (min_order <= max_order)
);
alter table public.business_ordering enable row level security;
revoke all on public.business_ordering from anon, authenticated;

-- Which products and services can be ordered (all options of an item together).
alter table public.business_prices add column orderable boolean not null default false;
