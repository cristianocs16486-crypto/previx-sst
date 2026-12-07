alter function public.previx_list_records(uuid, text)
  rename to previx_list_records_unfiltered;

revoke all on function public.previx_list_records_unfiltered(uuid, text) from public, anon, authenticated;

create function public.previx_list_records(
  p_company_id uuid,
  p_category text default null
)
returns table (
  id uuid,
  company_id text,
  category text,
  payload jsonb,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tipo text;
begin
  select p.tipo
    into v_tipo
    from public.profiles p
    where p.id = (select auth.uid());

  if v_tipo = 'empresa' and p_category = 'financeiro' then
    raise exception 'Acesso não autorizado à categoria financeira';
  end if;

  return query
    select r.id, r.company_id, r.category, r.payload, r.created_at
    from public.previx_list_records_unfiltered(p_company_id, p_category) r
    where v_tipo = 'adm'
      or r.category <> 'financeiro';
end;
$$;

revoke all on function public.previx_list_records(uuid, text) from public, anon;
grant execute on function public.previx_list_records(uuid, text) to authenticated;

create or replace function public.previx_restrict_finance_to_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tipo text;
begin
  if (tg_op <> 'INSERT' and old.category = 'financeiro')
    or (tg_op <> 'DELETE' and new.category = 'financeiro') then
    select p.tipo
      into v_tipo
      from public.profiles p
      where p.id = (select auth.uid());

    if (select auth.role()) is distinct from 'service_role'
      and v_tipo is distinct from 'adm' then
      raise exception 'Somente o administrador pode alterar registros financeiros';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger previx_finance_admin_only
  before insert or update or delete on public.previx_records
  for each row execute function public.previx_restrict_finance_to_admin();
