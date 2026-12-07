create or replace function public.previx_restrict_finance_to_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tipo text;
begin
  if tg_op = 'DELETE' then
    if old.category = 'financeiro' then
      select p.tipo
        into v_tipo
        from public.profiles p
        where p.id = (select auth.uid());

      if (select auth.role()) is distinct from 'service_role'
        and v_tipo is distinct from 'adm' then
        raise exception 'Somente o administrador pode alterar registros financeiros';
      end if;
    end if;
    return old;
  end if;

  if new.category = 'financeiro'
    or (tg_op = 'UPDATE' and old.category = 'financeiro') then
    select p.tipo
      into v_tipo
      from public.profiles p
      where p.id = (select auth.uid());

    if (select auth.role()) is distinct from 'service_role'
      and v_tipo is distinct from 'adm' then
      raise exception 'Somente o administrador pode alterar registros financeiros';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists previx_finance_admin_only on public.previx_records;

create trigger previx_finance_admin_only
  before insert or update or delete on public.previx_records
  for each row execute function public.previx_restrict_finance_to_admin();
