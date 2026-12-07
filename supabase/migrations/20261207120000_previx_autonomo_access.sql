alter table public.profiles
  drop constraint if exists profiles_tipo_check;

alter table public.profiles
  add constraint profiles_tipo_check
  check (tipo in ('adm', 'empresa', 'autonomo'));

create table if not exists public.previx_autonomo_empresas (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  company_id uuid not null references public.empresas(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (profile_id, company_id)
);

create index if not exists previx_autonomo_empresas_company_idx
  on public.previx_autonomo_empresas (company_id);

alter table public.previx_autonomo_empresas enable row level security;
revoke all on public.previx_autonomo_empresas from public, anon, authenticated;
grant select on public.previx_autonomo_empresas to authenticated;

drop policy if exists previx_autonomo_empresas_select_own on public.previx_autonomo_empresas;
create policy previx_autonomo_empresas_select_own
  on public.previx_autonomo_empresas for select to authenticated
  using (profile_id = (select auth.uid()));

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

  if v_tipo = 'empresa' then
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

drop policy if exists previx_records_select_company on public.previx_records;
create policy previx_records_select_company
  on public.previx_records for select to authenticated
  using (public.previx_user_can_access_company(company_id::uuid));

drop policy if exists previx_records_insert_company on public.previx_records;
create policy previx_records_insert_company
  on public.previx_records for insert to authenticated
  with check (public.previx_user_can_access_company(company_id::uuid));

drop policy if exists previx_records_update_company on public.previx_records;
create policy previx_records_update_company
  on public.previx_records for update to authenticated
  using (public.previx_user_can_access_company(company_id::uuid))
  with check (public.previx_user_can_access_company(company_id::uuid));

drop policy if exists previx_records_delete_company on public.previx_records;
create policy previx_records_delete_company
  on public.previx_records for delete to authenticated
  using (public.previx_user_can_access_company(company_id::uuid));

drop policy if exists previx_empresas_select_accessible on public.empresas;
create policy previx_empresas_select_accessible
  on public.empresas for select to authenticated
  using (public.previx_user_can_access_company(id));

do $$
begin
  if to_regprocedure('public.previx_list_records_unfiltered(uuid,text)') is null then
    execute 'alter function public.previx_list_records(uuid, text) rename to previx_list_records_unfiltered';
  end if;
end;
$$;

-- Preserve the existing validations while centralizing company authorization.
do $$
declare
  v_function record;
  v_definition text;
  v_updated_definition text;
  v_updated_count integer := 0;
begin
  for v_function in
    select p.oid, p.proname, pg_get_functiondef(p.oid) as definition
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.prosrc like '%v_empresa_id is distinct from p_company_id%'
  loop
    v_definition := v_function.definition;
    v_updated_definition := regexp_replace(
      v_definition,
      'if v_tipo is null[[:space:]]+or \(v_tipo <> ''adm'' and \(v_tipo <> ''empresa'' or v_empresa_id is distinct from p_company_id\)\) then',
      'if not public.previx_user_can_access_company(p_company_id) then',
      'g'
    );
    if v_updated_definition = v_definition then
      raise exception 'Não foi possível atualizar a autorização da função %', v_function.proname;
    end if;
    execute v_updated_definition;
    v_updated_count := v_updated_count + 1;
  end loop;

  if v_updated_count < 4 then
    raise exception 'Foram atualizadas somente % funções de acesso a empresas.', v_updated_count;
  end if;
end;
$$;

create or replace function public.previx_list_records(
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
  if not public.previx_user_can_access_company(p_company_id) then
    raise exception 'Acesso não autorizado para esta empresa';
  end if;

  select p.tipo
    into v_tipo
    from public.profiles p
    where p.id = (select auth.uid());

  if p_category = 'financeiro' and v_tipo <> 'adm' then
    raise exception 'Acesso não autorizado à categoria financeira';
  end if;

  return query
    select r.id, r.company_id, r.category, r.payload, r.created_at
    from public.previx_list_records_unfiltered(p_company_id, p_category) r
    where v_tipo = 'adm'
      or r.category <> 'financeiro';
end;
$$;

revoke all on function public.previx_list_records_unfiltered(uuid, text) from public, anon, authenticated;
revoke all on function public.previx_list_records(uuid, text) from public, anon;
grant execute on function public.previx_list_records(uuid, text) to authenticated;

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
            p.tipo = 'empresa'
            and p.empresa_id::text = (storage.foldername(name))[1]
            and exists (
              select 1 from public.empresas e
              where e.id = p.empresa_id and e.status = 'Ativa'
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

drop policy if exists previx_documents_upload on storage.objects;
create policy previx_documents_upload
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'previx-documents'
    and array_length(storage.foldername(name), 1) = 1
    and exists (
      select 1
      from public.profiles p
      where p.id = (select auth.uid())
        and (
          p.tipo = 'adm'
          or (
            p.tipo = 'empresa'
            and p.empresa_id::text = (storage.foldername(name))[1]
            and exists (
              select 1 from public.empresas e
              where e.id = p.empresa_id and e.status = 'Ativa'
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

drop policy if exists previx_documents_delete on storage.objects;
create policy previx_documents_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'previx-documents'
    and exists (
      select 1
      from public.profiles p
      where p.id = (select auth.uid())
        and (
          p.tipo = 'adm'
          or (
            p.tipo = 'empresa'
            and p.empresa_id::text = (storage.foldername(name))[1]
            and exists (
              select 1 from public.empresas e
              where e.id = p.empresa_id and e.status = 'Ativa'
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
