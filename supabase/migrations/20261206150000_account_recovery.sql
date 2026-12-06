-- Getting back in after losing every device, with a trusted person: someone you chose (an AGENTME contact
-- who accepted) confirms it's really you with their Face ID and gives your new device a code. You're back in
-- after a wait (24 hours; 7 days if you own a business), while your devices are told and can cancel it.
-- Server-only tables: your devices learn only that something changed (the device-request revision), then ask.

alter table public.auth_challenges drop constraint auth_challenges_purpose_check,
  add constraint auth_challenges_purpose_check check (purpose in ('signup', 'device-login', 'passkey-login', 'link', 'device-request', 'approve-device', 'step-up', 'recovery-request', 'recovery-finish'));

-- Who can vouch for you: chosen by you (up to 2), counted once they accept.
create table public.trusted_people (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  helper_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  unique (user_id, helper_id),
  check (user_id <> helper_id)
);
create index trusted_people_helper on public.trusted_people(helper_id);

create table public.account_recoveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The new device's key (public half only) and its name, as the server saw it ("iPhone").
  public_key jsonb not null check (public_key ? 'x' and public_key ? 'y' and not public_key ? 'd'),
  label text not null check (char_length(label) between 1 and 60),
  -- What only the new device knows: it signs this to enter the code.
  claim_nonce text not null check (char_length(claim_nonce) between 16 and 200),
  -- asking: waiting for a trusted person's code; waiting: code entered, the wait is on; done; cancelled.
  status text not null default 'asking' check (status in ('asking', 'waiting', 'done', 'cancelled')),
  -- The latest code a trusted person gave (hashed), who gave it, and until when it works.
  helper_id uuid references auth.users(id) on delete set null,
  code_hash text,
  code_expires_at timestamptz,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  verified_at timestamptz,
  ready_at timestamptz,
  ended_at timestamptz,
  ended_by text check (ended_by in ('owner', 'helper', 'attempts', 'recovered'))
);
create index account_recoveries_user on public.account_recoveries(user_id, created_at desc);

alter table public.trusted_people enable row level security;
alter table public.account_recoveries enable row level security;
revoke all on public.trusted_people, public.account_recoveries from anon, authenticated;
