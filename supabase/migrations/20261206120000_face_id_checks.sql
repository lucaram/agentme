-- Face ID for important changes, and the optional app lock ("Ask for Face ID when opening AGENTME").
-- Server-only tables: only the app's server reads and writes them.

alter table public.auth_challenges drop constraint auth_challenges_purpose_check,
  add constraint auth_challenges_purpose_check check (purpose in ('signup', 'device-login', 'passkey-login', 'link', 'device-request', 'approve-device', 'step-up'));

-- When Face ID was last confirmed in a session (important changes need it within a few minutes), and when that
-- session was last active while unlocked (the app lock asks again after 15 minutes away).
create table public.face_id_checks (
  session_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  verified_at timestamptz not null default now(),
  active_at timestamptz not null default now()
);
create index face_id_checks_user on public.face_id_checks(user_id);

create table public.security_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  app_lock boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.face_id_checks enable row level security;
alter table public.security_preferences enable row level security;
revoke all on public.face_id_checks, public.security_preferences from anon, authenticated;
