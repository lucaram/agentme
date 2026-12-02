-- Orders, simpler: pickup follows the opening hours (My Business → About) unless the business sets
-- different times, delivery follows pickup unless it sets its own, and everything on the menu can be
-- ordered unless the business picks some items. Existing businesses keep what they set.

alter table public.business_ordering
  add column pickup_same_as_opening boolean not null default true,
  add column delivery_same_as_pickup boolean not null default true,
  add column menu text not null default 'all' check (menu in ('all', 'some'));

-- Hours already set in Orders stay as they are; items already chosen stay chosen.
update public.business_ordering set pickup_same_as_opening = false where hours <> '{}'::jsonb;
update public.business_ordering set delivery_same_as_pickup = false where delivery_hours <> '{}'::jsonb;
update public.business_ordering o set menu = 'some'
  where exists (select 1 from public.business_prices p where p.agent_id = o.agent_id and p.orderable);
