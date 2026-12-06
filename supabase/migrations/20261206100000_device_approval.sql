-- Signing in on a new device by approving it from one you already use: the new device shows a number,
-- you enter it on your phone and confirm with Face ID. Requests are server-only; your devices only see
-- that something changed (a revision), then ask the server what's waiting.

alter table public.auth_challenges drop constraint auth_challenges_purpose_check,
  add constraint auth_challenges_purpose_check check (purpose in ('signup', 'device-login', 'passkey-login', 'link', 'device-request', 'approve-device'));

create table public.device_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The new device's key (public half only) and its name ("Windows computer").
  public_key jsonb not null check (public_key ? 'x' and public_key ? 'y' and not public_key ? 'd'),
  label text not null check (char_length(label) between 1 and 60),
  -- The number shown on the new device, entered on the approving one.
  code text not null check (code ~ '^[0-9]{2}$'),
  -- What the new device signs to collect its approval.
  claim_nonce text not null check (char_length(claim_nonce) between 16 and 200),
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'claimed')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  approved_at timestamptz,
  claimed_at timestamptz
);
create index device_requests_user on public.device_requests(user_id, created_at desc);
alter table public.device_requests enable row level security;
revoke all on public.device_requests from anon, authenticated;

-- Only a revision reaches the browser (live, through Realtime): "a device is waiting", nothing else.
create table public.device_request_versions (user_id uuid primary key references auth.users(id) on delete cascade, revision bigint not null default 1);
alter table public.device_request_versions enable row level security;
revoke all on public.device_request_versions from public, anon, authenticated;
grant select on public.device_request_versions to authenticated;
grant all on public.device_request_versions to service_role;
create policy own_device_request_revision on public.device_request_versions for select to authenticated using (user_id = auth.uid());
alter publication supabase_realtime add table public.device_request_versions;

create function public.bump_device_requests(p_user uuid) returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.device_request_versions(user_id) values (p_user)
  on conflict (user_id) do update set revision = public.device_request_versions.revision + 1;
$$;
revoke execute on function public.bump_device_requests(uuid) from public, anon, authenticated;
grant execute on function public.bump_device_requests(uuid) to service_role;
