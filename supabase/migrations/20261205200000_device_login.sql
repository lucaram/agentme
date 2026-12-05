-- Signing up and in without a password: each device holds its own key (made in the browser, can't be
-- copied out), backed by a passkey (Face ID / fingerprint / Windows Hello) that the person's Apple,
-- Google or Microsoft account keeps. Server-only tables: only the app's server reads and writes them.

create table public.device_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The public half only (a P-256 JSON Web Key); the private half never leaves the device.
  public_key jsonb not null check (public_key ? 'x' and public_key ? 'y' and not public_key ? 'd'),
  label text not null check (char_length(label) between 1 and 60),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index device_keys_user on public.device_keys(user_id) where revoked_at is null;

-- One-time challenges for signing up and signing in (often nobody is signed in yet, so the user is optional).
create table public.auth_challenges (
  id uuid primary key default gen_random_uuid(),
  purpose text not null check (purpose in ('signup', 'device-login', 'passkey-login', 'link')),
  challenge text not null check (char_length(challenge) between 16 and 200),
  user_id uuid references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index auth_challenges_expiry on public.auth_challenges(expires_at);

-- Whether a passkey is kept by the person's Apple, Google or Microsoft account (it survives losing the device).
alter table public.passkeys add column device_type text check (device_type in ('singleDevice', 'multiDevice')), add column backed_up boolean;

alter table public.device_keys enable row level security;
alter table public.auth_challenges enable row level security;
revoke all on public.device_keys, public.auth_challenges from anon, authenticated;
