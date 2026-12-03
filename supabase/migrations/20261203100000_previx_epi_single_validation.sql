create or replace function public.previx_create_epi_delivery(
  p_company_id uuid,
  p_employee_id uuid,
  p_employee_pin text,
  p_payload jsonb,
  p_hand_signature text,
  p_consent boolean,
  p_biometric_token text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tipo text;
  v_empresa_id uuid;
  v_company_name text;
  v_employee_payload jsonb;
  v_employee_name text;
  v_record_id uuid;
  v_method text;
  v_proof_hash text;
  v_verified_at timestamptz;
  v_signature jsonb;
  v_record_payload jsonb;
begin
  select p.tipo, p.empresa_id
    into v_tipo, v_empresa_id
    from public.profiles p
    where p.id = (select auth.uid());

  if v_tipo is null
    or (v_tipo <> 'adm' and (v_tipo <> 'empresa' or v_empresa_id is distinct from p_company_id)) then
    raise exception 'Acesso não autorizado para esta empresa';
  end if;

  select e.nome into v_company_name
    from public.empresas e
    where e.id = p_company_id;
  if v_company_name is null then
    raise exception 'Empresa não encontrada';
  end if;

  v_method := p_payload ->> 'metodoConfirmacao';
  if jsonb_typeof(p_payload) is distinct from 'object'
    or nullif(btrim(p_payload ->> 'nome'), '') is null
    or coalesce((p_payload ->> 'quantidade')::integer, 0) < 1
    or p_consent is distinct from true
    or v_method is null
    or v_method not in ('pin', 'webauthn', 'assinatura') then
    raise exception 'Dados da entrega ou confirmação inválidos';
  end if;

  select r.payload
    into v_employee_payload
    from public.previx_records r
    where r.id = p_employee_id
      and r.company_id = p_company_id::text
      and r.category = 'funcionarios';

  if not found then
    raise exception 'Funcionário não encontrado nesta empresa';
  end if;
  v_employee_name := btrim(v_employee_payload ->> 'nome');
  if nullif(v_employee_name, '') is null then
    raise exception 'Funcionário sem nome válido no cadastro';
  end if;

  if v_method = 'pin' then
    if not public.previx_verify_employee_pin(p_company_id, p_employee_id, p_employee_pin) then
      raise exception 'PIN incorreto ou temporariamente bloqueado';
    end if;
  elsif v_method = 'webauthn' then
    if p_biometric_token is null then
      raise exception 'Conclua a autenticação do dispositivo antes de continuar';
    end if;

    v_proof_hash := encode(extensions.digest(p_biometric_token, 'sha256'), 'hex');
    delete from public.previx_webauthn_proofs p
      where p.proof_hash = v_proof_hash
        and p.company_id = p_company_id
        and p.employee_id = p_employee_id
        and p.actor_id = (select auth.uid())
        and p.expires_at > now()
    returning p.verified_at into v_verified_at;

    if v_verified_at is null then
      raise exception 'A autenticação do dispositivo expirou ou não foi validada';
    end if;
  elsif v_method = 'assinatura' then
    if lower(btrim(coalesce(p_payload ->> 'nomeDigitado', ''))) <> lower(v_employee_name)
      or p_hand_signature is null
      or p_hand_signature !~ '^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$'
      or length(p_hand_signature) > 200000 then
      raise exception 'Assinatura manuscrita inválida';
    end if;
  end if;

  v_signature := jsonb_build_object(
    'metodo', v_method,
    'nome', v_employee_name,
    'confirmado_em', now(),
    'confirmado_por', (select auth.uid()),
    'consentimento', true
  );
  if v_method = 'assinatura' then
    v_signature := v_signature || jsonb_build_object('imagem', p_hand_signature);
  end if;

  v_record_payload := (p_payload - 'metodoConfirmacao' - 'nomeDigitado' - 'pinVerificado' - 'biometria' - 'assinaturaImg')
    || jsonb_build_object(
      'empresa_id', p_company_id,
      'empresa', v_company_name,
      'employee_id', p_employee_id,
      'funcionario', v_employee_name,
      'pinVerificado', v_method = 'pin',
      'assinatura', v_signature
    );
  if v_method = 'webauthn' then
    v_record_payload := v_record_payload || jsonb_build_object(
      'biometria', jsonb_build_object('metodo', 'WebAuthn', 'verificado_em', v_verified_at)
    );
  elsif v_method = 'assinatura' then
    v_record_payload := v_record_payload || jsonb_build_object('assinaturaImg', p_hand_signature);
  end if;

  insert into public.previx_records (company_id, category, payload, created_by)
  values (p_company_id::text, 'epis', v_record_payload, (select auth.uid()))
  returning id into v_record_id;

  return v_record_id;
end;
$$;

revoke all on function public.previx_create_epi_delivery(uuid, uuid, text, jsonb, text, boolean, text) from public, anon;
grant execute on function public.previx_create_epi_delivery(uuid, uuid, text, jsonb, text, boolean, text) to authenticated;
