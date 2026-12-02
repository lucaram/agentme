-- Busy or out of something: a business can pause new orders for a while, and mark an item sold out
-- for the rest of the day. Both end by themselves. Server-only, like the rest of ordering.

-- New orders paused until this moment (null: not paused).
alter table public.business_ordering add column paused_until timestamptz;

-- Sold out until this moment (the start of the business's next day), on every option of the item.
alter table public.business_prices add column sold_out_until timestamptz;
