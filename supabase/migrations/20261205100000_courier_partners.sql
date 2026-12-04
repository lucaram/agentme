-- Courier partners on AGENTME: a business picks one of its business contacts (a local courier) to
-- deliver for it. When it accepts a delivery, the courier gets a job in its own My Agent: accept or
-- decline (10 minutes), picked up, delivered; each step updates the customer. The job lives in the
-- order's fulfilment (job: partner, status, answer by); the courier has a topic of its own.
alter table public.business_ordering
  add column courier_partner_id uuid references public.agents(id) on delete set null;

-- The courier's topic for a job: offered (needs it), accepted / on its way (in progress), then done.
alter table public.agent_threads drop constraint agent_threads_order_state_check;
alter table public.agent_threads add constraint agent_threads_order_state_check check (order_state is null or order_state in (
  'order_paying', 'order_waiting', 'order_to_accept', 'order_new_time', 'order_new_time_sent', 'order_preparing', 'order_ready', 'order_on_way',
  'order_collected', 'order_delivered', 'order_refunded', 'order_declined', 'order_cancelled', 'order_missed',
  'job_offered', 'job_accepted', 'job_on_way', 'job_delivered', 'job_declined', 'job_missed', 'job_cancelled'
));

do $$ declare d text; before text; begin
  d := pg_get_functiondef('public.my_agent_topic_page(uuid,text,timestamptz,uuid,text,timestamptz)'::regprocedure);
  before := d;
  d := replace(d, $old$when th.order_state in ('order_to_accept','order_new_time') then 'needs'$old$, $new$when th.order_state in ('order_to_accept','order_new_time','job_offered') then 'needs'$new$);
  d := replace(d, $old$('order_paying','order_waiting','order_new_time_sent','order_preparing','order_ready','order_on_way')$old$, $new$('order_paying','order_waiting','order_new_time_sent','order_preparing','order_ready','order_on_way','job_accepted','job_on_way')$new$);
  if d = before or position('job_on_way' in d) = 0 then raise exception 'my_agent_topic_page: pattern not found'; end if;
  execute d;
end $$;

-- The sweeper: jobs offered and not answered in time.
create index orders_jobs_offered on public.orders(((fulfilment->'job'->>'answer_by')))
  where fulfilment->'job'->>'status' = 'offered';
