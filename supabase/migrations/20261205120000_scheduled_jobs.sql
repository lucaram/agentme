-- Background jobs on any host. Supabase's scheduler (pg_cron) calls the app's /api/cron/sweep every
-- minute (refunds when a business or customer doesn't answer, courier jobs, late warnings, interrupted
-- plans) and /api/cron/maintain every 15 minutes (housekeeping), through pg_net, with a secret.
-- The app's address and the secret come from Supabase Vault ("agentme_app_url", "agentme_cron_secret"):
-- until both are set (locally, say), the scheduled calls do nothing.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- Leases: one run of each job at a time, whoever starts it (the scheduler, or a dev server's timer).
create table public.sweeper_leases (
  name text primary key,
  holder text not null,
  until timestamptz not null
);
alter table public.sweeper_leases enable row level security;
revoke all on public.sweeper_leases from anon, authenticated;

/** Take the lease for `p_seconds` if it's free (or already this holder's). True when taken. */
create or replace function public.claim_sweeper_lease(p_name text, p_holder text, p_seconds integer) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  insert into public.sweeper_leases as l (name, holder, until) values (p_name, p_holder, now() + make_interval(secs => p_seconds))
  on conflict (name) do update set holder = excluded.holder, until = excluded.until
    where l.until < now() or l.holder = excluded.holder;
  return found;
end $$;

/** Give the lease back as soon as the run ends. */
create or replace function public.release_sweeper_lease(p_name text, p_holder text) returns void
language sql security definer set search_path = public as $$
  update public.sweeper_leases set until = now() where name = p_name and holder = p_holder;
$$;

revoke execute on function public.claim_sweeper_lease(text, text, integer) from public, anon, authenticated;
revoke execute on function public.release_sweeper_lease(text, text) from public, anon, authenticated;
grant execute on function public.claim_sweeper_lease(text, text, integer) to service_role;
grant execute on function public.release_sweeper_lease(text, text) to service_role;

/** The scheduler's call to the app's cron route: only once Vault has the app's address and the secret. */
create or replace function public.call_agentme_cron(p_job text) returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare
  base text;
  secret text;
begin
  if p_job not in ('sweep', 'maintain') then return null; end if;
  select decrypted_secret into base from vault.decrypted_secrets where name = 'agentme_app_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'agentme_cron_secret';
  if base is null or secret is null or base = '' or secret = '' then return null; end if;
  return net.http_post(
    url := rtrim(base, '/') || '/api/cron/' || p_job,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret, 'Content-Type', 'application/json'),
    timeout_milliseconds := 60000
  );
end $$;
revoke execute on function public.call_agentme_cron(text) from public, anon, authenticated;

select cron.schedule('agentme-sweep', '* * * * *', $$select public.call_agentme_cron('sweep')$$);
select cron.schedule('agentme-maintain', '*/15 * * * *', $$select public.call_agentme_cron('maintain')$$);
