-- Orders through your agent (phase 1, part 2): passkeys, and approvals signed with them (AP2 mandates).
-- All server-only: written and read through the app with the service role; nobody reads them directly.

-- A person's passkeys (WebAuthn credentials): only the public key is ever stored.
create table public.passkeys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  credential_id text not null unique check (char_length(credential_id) between 16 and 1024),
  public_key text not null check (char_length(public_key) between 16 and 4096),
  counter bigint not null default 0,
  transports text[] not null default '{}',
  name text not null check (char_length(name) between 1 and 60),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index passkeys_user on public.passkeys(user_id);

-- One-time WebAuthn challenges (5 minutes): setting up a passkey, or approving one mandate.
create table public.webauthn_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  purpose text not null check (purpose in ('register', 'approve')),
  challenge text not null,
  mandate_id uuid,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index webauthn_challenges_user on public.webauthn_challenges(user_id, created_at desc);

-- AP2 cart mandates: what a person approved (exactly), the fingerprint of it, and their passkey's
-- signature over that fingerprint. Usable once, before it expires.
create table public.mandates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  buyer_agent_id uuid references public.agents(id) on delete set null,
  merchant_agent_id uuid references public.agents(id) on delete set null,
  kind text not null default 'cart' check (kind in ('cart')),
  contents jsonb not null,
  hash text not null unique,
  nonce text not null,
  status text not null default 'pending' check (status in ('pending', 'signed', 'used', 'expired')),
  credential_id text,
  signature jsonb,
  expires_at timestamptz not null,
  signed_at timestamptz,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index mandates_user on public.mandates(user_id, created_at desc);

alter table public.passkeys enable row level security;
alter table public.webauthn_challenges enable row level security;
alter table public.mandates enable row level security;
revoke all on public.passkeys, public.webauthn_challenges, public.mandates from anon, authenticated;
