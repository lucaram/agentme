-- Passwords retired. An account with Face ID (a passkey), and every account made without an email (device
-- sign-ups, a business's own login), has no password: whatever sets one (Supabase's own "update user", an
-- admin call) is undone as it's saved, so a password can never sign in to it. Email accounts that haven't
-- set up Face ID yet keep theirs for one last sign-in, after which AGENTME asks for Face ID before anything
-- else; the moment they have it, the password goes.
--
-- Demo accounts (…@agentme.test, a domain nobody can own) are left alone: on a development computer they
-- still sign in with their password (the e2e tests and local testing). The app never allows it in production.

create or replace function public.no_password_with_face_id() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(new.encrypted_password, '') <> ''
     and coalesce(new.email, '') not like '%@agentme.test'
     and (new.email like '%@device.agentme.app' or new.email like '%@business.agentme.app'
          or exists (select 1 from public.passkeys where user_id = new.id)) then
    new.encrypted_password := '';
  end if;
  return new;
end $$;
revoke all on function public.no_password_with_face_id() from public, anon, authenticated;

create trigger no_password_with_face_id before insert or update of encrypted_password on auth.users
  for each row execute function public.no_password_with_face_id();

-- Face ID set up: the password goes at once.
create or replace function public.drop_password_on_face_id() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update auth.users set encrypted_password = '' where id = new.user_id and coalesce(encrypted_password, '') <> '' and coalesce(email, '') not like '%@agentme.test';
  return new;
end $$;
revoke all on function public.drop_password_on_face_id() from public, anon, authenticated;

create trigger drop_password_on_face_id after insert on public.passkeys
  for each row execute function public.drop_password_on_face_id();

-- Accounts that already have Face ID (or never had an email) lose their password now.
update auth.users set encrypted_password = ''
where coalesce(encrypted_password, '') <> ''
  and coalesce(email, '') not like '%@agentme.test'
  and (email like '%@device.agentme.app' or email like '%@business.agentme.app' or id in (select user_id from public.passkeys));
