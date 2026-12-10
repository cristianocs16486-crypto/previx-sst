alter table public.profiles
  drop constraint if exists profiles_tipo_check;

alter table public.profiles
  add constraint profiles_tipo_check
  check (tipo in ('adm', 'empresa', 'autonomo', 'empresa_consultoria'));

create or replace function public.previx_user_can_access_company(p_company_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tipo text;
  v_empresa_id uuid;
begin
  select p.tipo, p.empresa_id
    into v_tipo, v_empresa_id
    from public.profiles p
    where p.id = (select auth.uid());

  if v_tipo = 'adm' then
    return true;
  end if;

  if v_tipo in ('empresa', 'empresa_consultoria') then
    return v_empresa_id = p_company_id
      and exists (
        select 1
        from public.empresas e
        where e.id = p_company_id
          and e.status = 'Ativa'
      );
  end if;

  if v_tipo = 'autonomo' then
    return exists (
      select 1
      from public.previx_autonomo_empresas a
      join public.empresas e on e.id = a.company_id
      where a.profile_id = (select auth.uid())
        and a.company_id = p_company_id
        and e.status = 'Ativa'
    );
  end if;

  return false;
end;
$$;

revoke all on function public.previx_user_can_access_company(uuid) from public, anon;
grant execute on function public.previx_user_can_access_company(uuid) to authenticated;

alter function public.previx_create_record(uuid, text, jsonb)
  rename to previx_create_record_unrestricted;
revoke all on function public.previx_create_record_unrestricted(uuid, text, jsonb) from public, anon, authenticated;

create function public.previx_create_record(
  p_company_id uuid,
  p_category text,
  p_payload jsonb
)
returns uuid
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

  if v_tipo = 'empresa_consultoria' and p_category <> 'funcionarios' then
    raise exception 'Esta conta só pode cadastrar funcionários; entregas de EPI devem usar o fluxo de confirmação';
  end if;

  return public.previx_create_record_unrestricted(p_company_id, p_category, p_payload);
end;
$$;

revoke all on function public.previx_create_record(uuid, text, jsonb) from public, anon;
grant execute on function public.previx_create_record(uuid, text, jsonb) to authenticated;

alter function public.previx_update_record(uuid, uuid, jsonb)
  rename to previx_update_record_unrestricted;
revoke all on function public.previx_update_record_unrestricted(uuid, uuid, jsonb) from public, anon, authenticated;

create function public.previx_update_record(
  p_company_id uuid,
  p_record_id uuid,
  p_payload jsonb
)
returns boolean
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

  if v_tipo = 'empresa_consultoria'
    and not exists (
      select 1
      from public.previx_records r
      where r.id = p_record_id
        and r.company_id = p_company_id::text
        and r.category = 'funcionarios'
    ) then
    raise exception 'Esta conta só pode editar cadastros de funcionários';
  end if;

  return public.previx_update_record_unrestricted(p_company_id, p_record_id, p_payload);
end;
$$;

revoke all on function public.previx_update_record(uuid, uuid, jsonb) from public, anon;
grant execute on function public.previx_update_record(uuid, uuid, jsonb) to authenticated;

alter function public.previx_delete_record(uuid, uuid)
  rename to previx_delete_record_unrestricted;
revoke all on function public.previx_delete_record_unrestricted(uuid, uuid) from public, anon, authenticated;

create function public.previx_delete_record(
  p_company_id uuid,
  p_record_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.tipo = 'empresa_consultoria'
  ) then
    raise exception 'Esta conta não pode excluir registros';
  end if;

  return public.previx_delete_record_unrestricted(p_company_id, p_record_id);
end;
$$;

revoke all on function public.previx_delete_record(uuid, uuid) from public, anon;
grant execute on function public.previx_delete_record(uuid, uuid) to authenticated;

revoke insert, update, delete on public.previx_records from public, anon, authenticated;

drop policy if exists previx_documents_read on storage.objects;
create policy previx_documents_read
  on storage.objects for select to authenticated
  using (
    bucket_id = 'previx-documents'
    and exists (
      select 1
      from public.profiles p
      where p.id = (select auth.uid())
        and (
          p.tipo = 'adm'
          or (
            p.tipo in ('empresa', 'empresa_consultoria')
            and p.empresa_id::text = (storage.foldername(name))[1]
            and exists (
              select 1
              from public.empresas e
              where e.id = p.empresa_id
                and e.status = 'Ativa'
            )
          )
          or (
            p.tipo = 'autonomo'
            and exists (
              select 1
              from public.previx_autonomo_empresas a
              join public.empresas e on e.id = a.company_id
              where a.profile_id = p.id
                and a.company_id::text = (storage.foldername(name))[1]
                and e.status = 'Ativa'
            )
          )
        )
    )
  );

notify pgrst, 'reload schema';
