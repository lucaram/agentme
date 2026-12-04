-- Busy mode and capacity. Busy: new orders take 15 or 30 minutes longer for a while (the "as soon as
-- possible" estimate and the earliest time both move). Capacity: at most this many orders in any
-- 15-minute window (pickup and delivery together); a full window isn't offered. Null: no limit.
alter table public.business_ordering
  add column busy_extra_minutes integer not null default 0 check (busy_extra_minutes in (0, 15, 30)),
  add column busy_until timestamptz,
  add column slot_capacity integer check (slot_capacity is null or slot_capacity between 1 and 50);

-- Counting the orders in a window: open orders by their time.
create index orders_open_by_time on public.orders(business_agent_id, ((fulfilment->>'at')))
  where status in ('awaiting_payment', 'paid', 'time_proposed', 'accepted', 'ready');
