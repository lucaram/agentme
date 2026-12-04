-- Late orders: each side is warned once. The business when an order isn't out (delivery: 10 minutes
-- before its window; pickup: at its time); the customer when its time has passed (10 minutes' grace).
alter table public.orders
  add column late_business_at timestamptz,
  add column late_customer_at timestamptz;

-- The sweeper looks at accepted and ready orders not yet warned about.
create index orders_late_watch on public.orders(((fulfilment->>'at')))
  where status in ('accepted', 'ready') and (late_business_at is null or late_customer_at is null);
