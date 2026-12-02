-- A business can disconnect its Stripe account from AGENTME (or do it from inside Stripe): its agent stops
-- taking orders. The link is kept, marked, so reconnecting uses the same Stripe account again.
alter table public.business_stripe add column disconnected_at timestamptz;
