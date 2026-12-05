-- Dashboards: a 365-day period as well as 7, 30 and 90 days. Each function is changed in place
-- (only the list of accepted periods), so everything else in it stays exactly as it is.
do $$ declare d text; f text; begin
  foreach f in array array['public.business_dashboard(uuid,integer)', 'public.business_team_dashboard(integer,text,uuid)'] loop
    d := pg_get_functiondef(f::regprocedure);
    if position('in (7,30,90)' in d) = 0 then raise exception 'The accepted periods were not found in %', f; end if;
    execute replace(d, 'in (7,30,90)', 'in (7,30,90,365)');
  end loop;
end $$;
