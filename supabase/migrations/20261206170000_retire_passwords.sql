-- Passwords retired.
-- 1. No password is ever set or changed again (not by Supabase's own "update user" with someone's session,
--    not by an admin call): an email account keeps at most the password it already had, for one last sign-in.
-- 2. An account with Face ID (a passkey), and every account made without an email (device sign-ups, a
--    business's own login), has none at all: it goes the moment Face ID is set up.
-- After the one last sign-in, AGENTME asks for Face ID before anything else.
--
-- Demo accounts are the exception (local testing and e2e): marked by the seed with app_metadata.demo, which
-- only the server can set. The app lets them use their password on a development computer only.

create or replace function public.no_password_with_face_id() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(new.raw_app_meta_data->>'demo', '') = 'true' then return new; end if;
  -- Never a new or changed password: at most the one the account already had.
  if tg_op = 'UPDATE' and coalesce(new.encrypted_password, '') <> '' and new.encrypted_password is distinct from old.encrypted_password then
    new.encrypted_password := old.encrypted_password;
  end if;
  -- None at all with Face ID, or for an account made without an email.
  if coalesce(new.encrypted_password, '') <> ''
     and (new.email like '%@device.agentme.app' or new.email like '%@business.agentme.app'
          or exists (select 1 from public.passkeys where user_id = new.id)) then
    new.encrypted_password := '';
  end if;
  return new;
end $$;
revoke all on function public.no_password_with_face_id() from public, anon, authenticated;

drop trigger if exists no_password_with_face_id on auth.users;
create trigger no_password_with_face_id before insert or update of encrypted_password on auth.users
  for each row execute function public.no_password_with_face_id();

-- Face ID set up: the password goes at once.
create or replace function public.drop_password_on_face_id() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update auth.users set encrypted_password = ''
  where id = new.user_id and coalesce(encrypted_password, '') <> '' and coalesce(raw_app_meta_data->>'demo', '') <> 'true';
  return new;
end $$;
revoke all on function public.drop_password_on_face_id() from public, anon, authenticated;

drop trigger if exists drop_password_on_face_id on public.passkeys;
create trigger drop_password_on_face_id after insert on public.passkeys
  for each row execute function public.drop_password_on_face_id();

-- The demo accounts there already are (…@agentme.test, a domain nobody can own) stay demo accounts.
update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"demo": true}'::jsonb
where email like '%@agentme.test' and coalesce(raw_app_meta_data->>'demo', '') <> 'true';

-- Accounts that already have Face ID (or never had an email) lose their password now.
update auth.users set encrypted_password = ''
where coalesce(encrypted_password, '') <> ''
  and coalesce(raw_app_meta_data->>'demo', '') <> 'true'
  and (email like '%@device.agentme.app' or email like '%@business.agentme.app' or id in (select user_id from public.passkeys));
