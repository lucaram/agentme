-- Orders live in My Agent: each order has its own topic, for the customer and for the business. The
-- topic knows its order and where the order stands for that side, so it sits under "Needs your
-- attention" (a business with a paid order to accept), "In progress" (paying, waiting, being
-- prepared, ready, on its way) or with the finished topics. Written by the server only.

alter table public.agent_threads
  add column order_id uuid references public.orders(id) on delete set null,
  add column order_state text check (order_state is null or order_state in (
    'order_paying', 'order_waiting', 'order_to_accept', 'order_preparing', 'order_ready', 'order_on_way',
    'order_collected', 'order_delivered', 'order_refunded', 'order_declined', 'order_cancelled', 'order_missed'
  ));
create index agent_threads_order on public.agent_threads(order_id) where order_id is not null;

-- The topic list: an order's state decides its group (and is shown as its status line).
do $$ declare d text; before text; begin
  d := pg_get_functiondef('public.my_agent_topic_page(uuid,text,timestamptz,uuid,text,timestamptz)'::regprocedure);
  before := d;
  d := replace(d,
    $old$select th.id,th.kind,th.title,th.last_activity_at,th.last_read_at,tk.status::text task_status,
      case when tk.status::text in ('awaiting_approval','proposal_ready') then 'needs'$old$,
    $new$select th.id,th.kind,th.title,th.last_activity_at,th.last_read_at,coalesce(th.order_state,tk.status::text) task_status,
      case when th.order_state='order_to_accept' then 'needs'
        when th.order_state in ('order_paying','order_waiting','order_preparing','order_ready','order_on_way') then 'progress'
        when th.order_state is not null then (case when th.last_activity_at<p_as_of-interval '7 days' then 'older' else 'recent' end)
        when tk.status::text in ('awaiting_approval','proposal_ready') then 'needs'$new$);
  if d = before then raise exception 'my_agent_topic_page: pattern not found'; end if;
  execute d;
end $$;

-- A notification can open a My Agent topic: a path plus "?t=<topic id>", and nothing else.
alter table public.notices drop constraint notices_link_check;
alter table public.notices add constraint notices_link_check check (link is null or link ~ '^/[A-Za-z0-9/_-]*(\?t=[0-9a-f-]{36})?$');
