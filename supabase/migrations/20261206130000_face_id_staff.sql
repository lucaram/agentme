-- Face ID for staff changes, checked where they happen. Inviting staff and changing a role or ownership are
-- database functions the signed-in session can call directly, so the app's own check (needsFaceId) isn't
-- enough on its own: the functions ask the same question.

-- Face ID confirmed in this session within the last 5 minutes (as needsFaceId); people who haven't set up
-- Face ID yet aren't asked. Only for these functions: not callable by the app's users.
create or replace function public.face_id_fresh() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (select 1 from public.passkeys where user_id = auth.uid())
    or exists (select 1 from public.face_id_checks
      where session_id = (auth.jwt()->>'session_id')::uuid and user_id = auth.uid()
        and verified_at > now() - interval '5 minutes');
$$;
revoke all on function public.face_id_fresh() from public, anon, authenticated;

do $$ declare d text; f text;
begin
  foreach f in array array['public.issue_business_invite(text,text,text,uuid)', 'public.change_business_member(uuid,text,boolean)'] loop
    d := pg_get_functiondef(f::regprocedure);
    if position(E'\nbegin\n' in d) = 0 then raise exception '%: body start not found', f; end if;
    -- The same words as the app's request, so the screen asks for Face ID and tries again.
    d := regexp_replace(d, E'\nbegin\n', E'\nbegin\n  if not public.face_id_fresh() then raise exception ''Confirm it''''s you with Face ID.''; end if;\n');
    execute d;
  end loop;
end $$;
