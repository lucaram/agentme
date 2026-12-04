-- Delivery times: "as soon as possible" by default, a 15-minute window for deliveries, and the business
-- confirms the time when accepting. Up to 15 minutes later is just announced; more is a new time the
-- customer is asked to OK ('time_proposed', until accept_by), or the order is cancelled and refunded.

-- The order's new state.
do $$ declare c text; begin
  select conname into c from pg_constraint where conrelid = 'public.orders'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%awaiting_payment%';
  execute format('alter table public.orders drop constraint %I', c);
end $$;
alter table public.orders add constraint orders_status_check check (status in (
  'awaiting_payment', 'paid',
  'time_proposed',    -- the business can only do it later: waiting for the customer's OK (refunded if not)
  'accepted', 'ready', 'collected', 'declined', 'cancelled', 'expired'
));
create index orders_time_proposed on public.orders(accept_by) where status = 'time_proposed';

-- The topics: the customer is asked ("New time · OK it", needs them); the business waits (in progress).
do $$ declare c text; begin
  select conname into c from pg_constraint where conrelid = 'public.agent_threads'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%order_to_accept%';
  execute format('alter table public.agent_threads drop constraint %I', c);
end $$;
alter table public.agent_threads add constraint agent_threads_order_state_check check (order_state is null or order_state in (
  'order_paying', 'order_waiting', 'order_to_accept', 'order_new_time', 'order_new_time_sent', 'order_preparing', 'order_ready', 'order_on_way',
  'order_collected', 'order_delivered', 'order_refunded', 'order_declined', 'order_cancelled', 'order_missed'
));

do $$ declare d text; before text; begin
  d := pg_get_functiondef('public.my_agent_topic_page(uuid,text,timestamptz,uuid,text,timestamptz)'::regprocedure);
  before := d;
  d := replace(d, $old$when th.order_state='order_to_accept' then 'needs'$old$, $new$when th.order_state in ('order_to_accept','order_new_time') then 'needs'$new$);
  d := replace(d, $old$('order_paying','order_waiting','order_preparing','order_ready','order_on_way')$old$, $new$('order_paying','order_waiting','order_new_time_sent','order_preparing','order_ready','order_on_way')$new$);
  if d = before or position('order_new_time_sent' in d) = 0 then raise exception 'my_agent_topic_page: pattern not found'; end if;
  execute d;
end $$;
