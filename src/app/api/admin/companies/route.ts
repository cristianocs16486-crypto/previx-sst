import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CompanyInput = {
  tipo?: string;
  empresaIds?: string[];
  id?: string;
  nome?: string;
  cnpj?: string;
  responsavel?: string;
  telefone?: string;
  email?: string;
  login?: string;
  senha?: string;
  status?: string;
  motivo_bloqueio?: string;
  accessAction?: "block" | "unblock";
};

type RequestContext = {
  userId: string;
  tipo: string;
  url: string;
};

class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function validateEnvironmentValue(name: string, value: string) {
  if (value !== value.trim() || /\s/.test(value)) {
    throw new ApiError(`A variável ${name} deve conter somente o valor, sem espaços ou outras variáveis.`, 500);
  }
}

function getSupabaseConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new ApiError("Configure NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_ANON_KEY no ambiente do servidor.", 500);
  }
  validateEnvironmentValue("NEXT_PUBLIC_SUPABASE_URL", url);
  validateEnvironmentValue("NEXT_PUBLIC_SUPABASE_ANON_KEY", anonKey);
  try {
    const parsedUrl = new URL(url);
    const localHost = parsedUrl.hostname === "localhost" || parsedUrl.hostname === "127.0.0.1";
    if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && localHost)) throw new Error();
  } catch {
    throw new ApiError("NEXT_PUBLIC_SUPABASE_URL deve ser uma URL válida do projeto Supabase.", 500);
  }
  return { url, anonKey };
}

async function getRequestContext(request: NextRequest): Promise<RequestContext> {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) throw new ApiError("Sessão não autenticada.", 401);

  const { url, anonKey } = getSupabaseConfig();
  const authClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: { user }, error: authError } = await authClient.auth.getUser(token);
  if (authError || !user) throw new ApiError("Sessão inválida ou expirada.", 401);

  const userClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: profile, error: profileError } = await userClient
    .from("profiles")
    .select("tipo")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) {
    console.error("Não foi possível consultar o perfil para validar o acesso administrativo.", {
      code: profileError.code,
      message: profileError.message,
      details: profileError.details,
      hint: profileError.hint,
    });
    throw new ApiError("Não foi possível validar o perfil ADM. Tente novamente; se persistir, consulte os logs do servidor.", 500);
  }
  if (!profile?.tipo) throw new ApiError("Perfil do usuário não encontrado.", 403);

  return { userId: user.id, tipo: profile.tipo, url };
}

function getServiceRoleClient(url: string) {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!serviceRoleKey) {
    throw new ApiError("Configure SUPABASE_SERVICE_ROLE_KEY ou SUPABASE_SECRET_KEY no ambiente do servidor.", 500);
  }
  validateEnvironmentValue(
    process.env.SUPABASE_SERVICE_ROLE_KEY ? "SUPABASE_SERVICE_ROLE_KEY" : "SUPABASE_SECRET_KEY",
    serviceRoleKey,
  );
  return createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function getAdminClient(request: NextRequest): Promise<SupabaseClient> {
  const context = await getRequestContext(request);
  if (context.tipo !== "adm") throw new ApiError("Apenas administradores podem gerenciar empresas.", 403);
  return getServiceRoleClient(context.url);
}

function validInput(body: CompanyInput, creating: boolean) {
  const nome = body.nome?.trim();
  const email = body.email?.trim().toLowerCase();
  const login = body.login?.trim().toLowerCase();
  const status = body.status || "Ativa";
  if (body.motivo_bloqueio !== undefined && typeof body.motivo_bloqueio !== "string") {
    return { error: "O motivo do bloqueio deve ser um texto." };
  }
  const motivoBloqueio = body.motivo_bloqueio?.trim() || null;
  if (!nome || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: "Informe o nome da empresa e um e-mail válido para a conta Supabase Auth." };
  }
  if (!login || !/^[a-z0-9][a-z0-9._-]{1,39}$/.test(login)) {
    return { error: "O login deve ter 2 a 40 caracteres minúsculos, sem espaços." };
  }
  if (status !== "Ativa" && status !== "Inativa") return { error: "Status de empresa inválido." };
  if ((body.motivo_bloqueio?.length || 0) > 300) return { error: "O motivo do bloqueio deve ter até 300 caracteres." };
  if (creating && (typeof body.senha !== "string" || body.senha.length < 6)) {
    return { error: "A senha inicial deve conter pelo menos seis caracteres." };
  }
  return {
    value: {
      nome,
      cnpj: body.cnpj?.trim() || null,
      responsavel: body.responsavel?.trim() || null,
      telefone: body.telefone?.trim() || null,
      email,
      login,
      status,
      motivo_bloqueio: status === "Inativa" ? motivoBloqueio : null,
    },
  };
}

function errorResponse(error: unknown) {
  const originalMessage = error instanceof Error ? error.message : "";
  const invalidHeader = /Headers\.set:|invalid header value/i.test(originalMessage);
  const message = error instanceof ApiError
    ? error.message
    : invalidHeader
      ? "A configuração da chave Supabase no servidor está inválida. Confira as variáveis de ambiente da Vercel."
      : originalMessage || "Falha inesperada ao gerenciar a empresa.";
  const status = error instanceof ApiError ? error.status : 500;
  if (invalidHeader) {
    console.error("O Supabase rejeitou um cabeçalho de configuração inválido.", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  } else if (status >= 500 && !(error instanceof ApiError)) {
    console.error("Falha inesperada ao gerenciar empresa.", error);
  }
  return NextResponse.json({ error: message }, { status });
}

function isMissingAuthUser(error: { code?: string; message?: string }) {
  return error.code === "user_not_found" || /user not found/i.test(error.message || "");
}

function isDuplicateAuthEmail(error: { code?: string; message?: string }) {
  return error.code === "email_exists" || /already (?:been )?registered/i.test(error.message || "");
}

async function cadastrarAutonomo(admin: SupabaseClient, body: CompanyInput) {
  const nome = body.nome?.trim();
  const email = body.email?.trim().toLowerCase();
  const empresaIds = Array.isArray(body.empresaIds) ? Array.from(new Set(body.empresaIds)) : [];
  if (!nome || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError("Informe o nome do profissional e um e-mail válido para a conta Supabase Auth.", 400);
  }
  if (typeof body.senha !== "string" || body.senha.length < 6) {
    throw new ApiError("A senha inicial deve conter pelo menos seis caracteres.", 400);
  }
  if (empresaIds.length === 0 || empresaIds.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
    throw new ApiError("Selecione pelo menos um cliente válido atendido pelo profissional.", 400);
  }

  const { data: empresas, error: empresasError } = await admin
    .from("empresas")
    .select("id")
    .in("id", empresaIds)
    .eq("status", "Ativa");
  if (empresasError) throw new Error(`Não foi possível validar os clientes selecionados: ${empresasError.message}`);
  if ((empresas || []).length !== empresaIds.length) {
    throw new ApiError("Um ou mais clientes selecionados estão inativos ou não existem.", 400);
  }

  const { data: authData, error: authError } = await admin.auth.admin.createUser({
    email,
    password: body.senha,
    email_confirm: true,
    user_metadata: { nome, tipo: "autonomo" },
  });
  if (authError || !authData.user) {
    throw new Error(`Não foi possível criar a conta do profissional autônomo: ${authError?.message || "usuário ausente."}`);
  }

  const { error: profileError } = await admin.from("profiles").upsert({
    id: authData.user.id,
    email,
    nome,
    tipo: "autonomo",
    empresa_id: null,
  }, { onConflict: "id" });
  if (profileError) {
    const { error: rollbackError } = await admin.auth.admin.deleteUser(authData.user.id);
    throw new Error(`A conta Auth foi criada, mas o perfil não pôde ser vinculado: ${profileError.message}${rollbackError ? ` A limpeza da conta falhou: ${rollbackError.message}` : ""}`);
  }

  const { error: acessosError } = await admin.from("previx_autonomo_empresas").insert(
    empresaIds.map(companyId => ({ profile_id: authData.user.id, company_id: companyId })),
  );
  if (acessosError) {
    const { error: rollbackError } = await admin.auth.admin.deleteUser(authData.user.id);
    throw new Error(`O perfil foi criado, mas os clientes não puderam ser vinculados: ${acessosError.message}${rollbackError ? ` A limpeza da conta falhou: ${rollbackError.message}` : ""}`);
  }

  return NextResponse.json({
    autonomo: { id: authData.user.id, nome, email, tipo: "autonomo" },
  }, { status: 201 });
}

async function cadastrarEmpresaConsultoria(
  admin: SupabaseClient,
  consultantId: string,
  body: CompanyInput,
) {
  const nome = body.nome?.trim();
  const email = body.email?.trim().toLowerCase();
  if (!nome || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError("Informe o nome da empresa e um e-mail válido para a conta Supabase Auth.", 400);
  }
  if (typeof body.senha !== "string" || body.senha.length < 6) {
    throw new ApiError("A senha inicial deve conter pelo menos seis caracteres.", 400);
  }

  let login = (body.login || nome)
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "")
    .slice(0, 40);
  if (login.length < 2) login = "cliente";
  if (!/^[a-z0-9][a-z0-9._-]{1,39}$/.test(login)) {
    throw new ApiError("O login deve ter 2 a 40 caracteres minúsculos, sem espaços.", 400);
  }

  const { data: company, error: companyError } = await admin
    .from("empresas")
    .insert({
      nome,
      cnpj: body.cnpj?.trim() || null,
      responsavel: body.responsavel?.trim() || null,
      telefone: body.telefone?.trim() || null,
      email,
      login,
      status: "Ativa",
      motivo_bloqueio: null,
    })
    .select("id, nome, cnpj, responsavel, telefone, email, login, status, motivo_bloqueio")
    .single();
  if (companyError || !company) {
    throw new Error(`Não foi possível cadastrar a empresa atendida: ${companyError?.message || "registro ausente."}`);
  }

  const { data: authData, error: authError } = await admin.auth.admin.createUser({
    email,
    password: body.senha,
    email_confirm: true,
    user_metadata: { nome: body.responsavel?.trim() || nome, empresa_id: company.id, tipo: "empresa_consultoria" },
  });
  if (authError || !authData.user) {
    const { error: rollbackError } = await admin.from("empresas").delete().eq("id", company.id);
    const mensagemEmailDuplicado = authError && isDuplicateAuthEmail(authError)
      ? "Este e-mail já está cadastrado no PREVIX. Informe um e-mail exclusivo para o cliente; não reutilize o e-mail da sua conta de autônomo."
      : `Não foi possível criar a conta do cliente: ${authError?.message || "usuário ausente."}`;
    if (rollbackError) {
      throw new Error(`${mensagemEmailDuplicado} A limpeza do cadastro da empresa também falhou: ${rollbackError.message}`);
    }
    if (authError && isDuplicateAuthEmail(authError)) throw new ApiError(`${mensagemEmailDuplicado} O cadastro da empresa foi cancelado.`, 409);
    throw new Error(`${mensagemEmailDuplicado} O cadastro da empresa foi cancelado.`);
  }

  const { error: profileError } = await admin.from("profiles").upsert({
    id: authData.user.id,
    email,
    nome: body.responsavel?.trim() || nome,
    tipo: "empresa_consultoria",
    empresa_id: company.id,
  }, { onConflict: "id" });
  if (profileError) {
    const { error: userRollbackError } = await admin.auth.admin.deleteUser(authData.user.id);
    const { error: companyRollbackError } = await admin.from("empresas").delete().eq("id", company.id);
    throw new Error(`A conta Auth foi criada, mas o perfil não pôde ser vinculado: ${profileError.message}${userRollbackError ? ` A limpeza do usuário falhou: ${userRollbackError.message}` : ""}${companyRollbackError ? ` A limpeza da empresa falhou: ${companyRollbackError.message}` : ""}`);
  }

  const { error: companyLinkError } = await admin
    .from("empresas")
    .update({ auth_user_id: authData.user.id })
    .eq("id", company.id);
  if (companyLinkError) {
    const { error: userRollbackError } = await admin.auth.admin.deleteUser(authData.user.id);
    const { error: companyRollbackError } = await admin.from("empresas").delete().eq("id", company.id);
    throw new Error(`A empresa foi cadastrada, mas a conta não pôde ser vinculada: ${companyLinkError.message}${userRollbackError ? ` A limpeza do usuário falhou: ${userRollbackError.message}` : ""}${companyRollbackError ? ` A limpeza da empresa falhou: ${companyRollbackError.message}` : ""}`);
  }

  const { error: accessError } = await admin.from("previx_autonomo_empresas").insert({
    profile_id: consultantId,
    company_id: company.id,
  });
  if (accessError) {
    const { error: userRollbackError } = await admin.auth.admin.deleteUser(authData.user.id);
    const { error: companyRollbackError } = await admin.from("empresas").delete().eq("id", company.id);
    throw new Error(`A empresa foi criada, mas não pôde ser vinculada ao profissional: ${accessError.message}${userRollbackError ? ` A limpeza do usuário falhou: ${userRollbackError.message}` : ""}${companyRollbackError ? ` A limpeza da empresa falhou: ${companyRollbackError.message}` : ""}`);
  }

  return NextResponse.json({ company }, { status: 201 });
}

export async function GET(request: NextRequest) {
  try {
    const admin = await getAdminClient(request);
    const { data: autonomos, error } = await admin
      .from("profiles")
      .select("id, email, nome, tipo")
      .eq("tipo", "autonomo")
      .order("nome");
    if (error) throw new Error(`Não foi possível carregar os perfis autônomos: ${error.message}`);
    return NextResponse.json({ autonomos: autonomos || [] });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const context = await getRequestContext(request);
    const admin = getServiceRoleClient(context.url);
    let body: CompanyInput;
    try {
      body = await request.json() as CompanyInput;
    } catch {
      throw new ApiError("Corpo da solicitação inválido.", 400);
    }
    if (context.tipo === "autonomo") {
      if (body.tipo !== "empresa_consultoria") {
        throw new ApiError("Profissionais autônomos só podem cadastrar empresas atendidas.", 403);
      }
      return await cadastrarEmpresaConsultoria(admin, context.userId, body);
    }
    if (context.tipo !== "adm") throw new ApiError("Apenas administradores e profissionais autônomos podem cadastrar empresas.", 403);
    if (body.tipo === "autonomo") return await cadastrarAutonomo(admin, body);
    if (body.tipo !== undefined && body.tipo !== "empresa") {
      throw new ApiError("Tipo de cadastro inválido.", 400);
    }
    const validated = validInput(body, true);
    if (validated.error || !validated.value) return NextResponse.json({ error: validated.error }, { status: 400 });

    const { data: company, error: companyError } = await admin
      .from("empresas")
      .insert(validated.value)
      .select("id, nome, cnpj, responsavel, telefone, email, login, status, motivo_bloqueio")
      .single();
    if (companyError || !company) throw new Error(`Não foi possível cadastrar a empresa: ${companyError?.message || "registro ausente."}`);

    const { data: authData, error: authError } = await admin.auth.admin.createUser({
      email: validated.value.email,
      password: body.senha!,
      email_confirm: true,
      user_metadata: { nome: validated.value.responsavel || validated.value.nome, empresa_id: company.id },
    });
    if (authError || !authData.user) {
      const { error: rollbackError } = await admin.from("empresas").delete().eq("id", company.id);
      throw new Error(`A empresa foi cadastrada, mas a conta Auth não pôde ser criada: ${authError?.message || "usuário ausente."}${rollbackError ? ` A limpeza também falhou: ${rollbackError.message}` : ""}`);
    }

    const { error: profileError } = await admin.from("profiles").upsert({
      id: authData.user.id,
      email: validated.value.email,
      nome: validated.value.responsavel || validated.value.nome,
      tipo: "empresa",
      empresa_id: company.id,
    }, { onConflict: "id" });
    if (profileError) {
      const { error: userRollbackError } = await admin.auth.admin.deleteUser(authData.user.id);
      const { error: companyRollbackError } = await admin.from("empresas").delete().eq("id", company.id);
      throw new Error(`A conta Auth foi criada, mas o perfil não pôde ser vinculado: ${profileError.message}${userRollbackError ? ` A limpeza do usuário falhou: ${userRollbackError.message}` : ""}${companyRollbackError ? ` A limpeza da empresa falhou: ${companyRollbackError.message}` : ""}`);
    }
    const { error: authLinkError } = await admin
      .from("empresas")
      .update({ auth_user_id: authData.user.id })
      .eq("id", company.id);
    if (authLinkError) {
      const { error: userRollbackError } = await admin.auth.admin.deleteUser(authData.user.id);
      const { error: companyRollbackError } = await admin.from("empresas").delete().eq("id", company.id);
      throw new Error(`A empresa foi cadastrada, mas não foi possível vincular sua conta: ${authLinkError.message}${userRollbackError ? ` A limpeza do usuário falhou: ${userRollbackError.message}` : ""}${companyRollbackError ? ` A limpeza da empresa falhou: ${companyRollbackError.message}` : ""}`);
    }

    return NextResponse.json({ company }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const admin = await getAdminClient(request);
    let body: CompanyInput;
    try {
      body = await request.json() as CompanyInput;
    } catch {
      throw new ApiError("Corpo da solicitação inválido.", 400);
    }
    if (!body.id) return NextResponse.json({ error: "Informe a empresa a editar." }, { status: 400 });
    if (body.accessAction) {
      if (body.accessAction !== "block" && body.accessAction !== "unblock") {
        throw new ApiError("Ação de acesso inválida.", 400);
      }
      const bloquear = body.accessAction === "block";
      if (body.motivo_bloqueio !== undefined && typeof body.motivo_bloqueio !== "string") {
        throw new ApiError("O motivo do bloqueio deve ser um texto.", 400);
      }
      const motivoBloqueio = body.motivo_bloqueio?.trim() || "";
      if (bloquear && !motivoBloqueio) throw new ApiError("Informe o motivo do bloqueio.", 400);
      if (motivoBloqueio.length > 300) throw new ApiError("O motivo do bloqueio deve ter até 300 caracteres.", 400);

      const { data: company, error: companyLookupError } = await admin
        .from("empresas")
        .select("id, auth_user_id, motivo_bloqueio, status")
        .eq("id", body.id)
        .single();
      if (companyLookupError || !company) throw new Error(`Empresa não encontrada: ${companyLookupError?.message || ""}`);

      const { data: companyProfiles, error: profilesLookupError } = await admin
        .from("profiles")
        .select("id, tipo")
        .eq("empresa_id", company.id)
        .in("tipo", ["empresa", "empresa_consultoria"]);
      if (profilesLookupError) throw new Error(`Não foi possível consultar os acessos da empresa: ${profilesLookupError.message}`);
      const { data: primaryProfile, error: primaryProfileError } = company.auth_user_id
        ? await admin.from("profiles").select("id, tipo, empresa_id").eq("id", company.auth_user_id).maybeSingle()
        : { data: null, error: null };
      if (primaryProfileError) throw new Error(`Não foi possível validar a conta de acesso principal: ${primaryProfileError.message}`);
      const primaryProfileBelongsToCompany = (primaryProfile?.tipo === "empresa" || primaryProfile?.tipo === "empresa_consultoria")
        && (!primaryProfile.empresa_id || primaryProfile.empresa_id === company.id);
      const linkedUserId = primaryProfileBelongsToCompany
        ? primaryProfile.id
        : companyProfiles?.[0]?.id || null;
      if (!bloquear && !linkedUserId) {
        throw new ApiError("A conta de acesso principal não está vinculada. Edite a empresa para reparar o vínculo.", 409);
      }

      if (bloquear && linkedUserId) {
        const { data: blockedProfile, error: profileBlockError } = await admin
          .from("profiles")
          .update({ empresa_id: null })
          .eq("id", linkedUserId)
          .in("tipo", ["empresa", "empresa_consultoria"])
          .select("id")
          .maybeSingle();
        if (profileBlockError || !blockedProfile) {
          throw new Error(`Não foi possível bloquear o acesso da conta: ${profileBlockError?.message || "perfil não encontrado."}`);
        }
      }

      const { data: updatedCompany, error: accessUpdateError } = await admin
        .from("empresas")
        .update({
          status: bloquear ? "Inativa" : "Ativa",
          motivo_bloqueio: bloquear ? motivoBloqueio : null,
          auth_user_id: linkedUserId,
        })
        .eq("id", company.id)
        .select("id, nome, cnpj, responsavel, telefone, email, login, status, motivo_bloqueio")
        .single();
      if (accessUpdateError || !updatedCompany) {
        const rollbackError = bloquear && company.status === "Ativa" && linkedUserId
          ? (await admin
            .from("profiles")
            .update({ empresa_id: company.id })
            .eq("id", linkedUserId)
            .in("tipo", ["empresa", "empresa_consultoria"])).error
          : null;
        throw new Error(`Não foi possível atualizar o acesso da empresa: ${accessUpdateError?.message || "registro ausente."}${rollbackError ? ` A restauração do vínculo também falhou: ${rollbackError.message}` : ""}`);
      }

      if (!bloquear) {
        const { data: restoredProfile, error: profileRestoreError } = await admin
          .from("profiles")
          .update({ empresa_id: company.id })
          .eq("id", linkedUserId)
          .in("tipo", ["empresa", "empresa_consultoria"])
          .select("id")
          .maybeSingle();
        if (profileRestoreError || !restoredProfile) {
          const { error: rollbackError } = await admin
            .from("empresas")
            .update({ status: "Inativa", motivo_bloqueio: company.motivo_bloqueio || "Bloqueada pelo administrador" })
            .eq("id", company.id);
          throw new Error(`O acesso não pôde ser reativado: ${profileRestoreError?.message || "perfil ausente."}${rollbackError ? ` A restauração do bloqueio também falhou: ${rollbackError.message}` : ""}`);
        }
      }

      return NextResponse.json({ company: updatedCompany });
    }
    const validated = validInput(body, false);
    if (validated.error || !validated.value) return NextResponse.json({ error: validated.error }, { status: 400 });

    const { data: company, error: companyError } = await admin
      .from("empresas")
      .select("id, auth_user_id, email, motivo_bloqueio")
      .eq("id", body.id)
      .single();
    if (companyError || !company) throw new Error(`Empresa não encontrada: ${companyError?.message || ""}`);

    const { data: companyProfiles, error: profilesError } = await admin
      .from("profiles")
      .select("id, tipo")
      .eq("empresa_id", company.id)
      .in("tipo", ["empresa", "empresa_consultoria"]);
    if (profilesError) throw new Error(`Não foi possível consultar os acessos da empresa: ${profilesError.message}`);

    const candidateUserIds = new Set([
      ...(company.auth_user_id ? [company.auth_user_id] : []),
      ...(companyProfiles || []).map(profile => profile.id),
    ]);
    let linkedUser: { id: string; email?: string } | null = null;
    let linkedProfileType: "empresa" | "empresa_consultoria" = "empresa";
    const staleProfileIds: string[] = [];
    for (const userId of Array.from(candidateUserIds)) {
      const { data: profile, error: profileError } = await admin
        .from("profiles")
        .select("id, tipo, empresa_id")
        .eq("id", userId)
        .maybeSingle();
      if (profileError) throw new Error(`Não foi possível consultar o perfil vinculado: ${profileError.message}`);
      if (profile && ((profile.tipo !== "empresa" && profile.tipo !== "empresa_consultoria") || (profile.empresa_id && profile.empresa_id !== company.id))) continue;
      if (profile?.tipo === "empresa_consultoria") linkedProfileType = "empresa_consultoria";

      const { data: authData, error: authLookupError } = await admin.auth.admin.getUserById(userId);
      if (authLookupError) {
        if (isMissingAuthUser(authLookupError)) {
          if (profile) staleProfileIds.push(profile.id);
          continue;
        }
        throw new Error(`Não foi possível consultar a conta Auth vinculada: ${authLookupError.message}`);
      }
      if (authData.user) {
        linkedUser = authData.user;
        if (authData.user.user_metadata?.tipo === "empresa_consultoria") {
          linkedProfileType = "empresa_consultoria";
        }
        break;
      }
    }

    if (staleProfileIds.length) {
      const { error: staleProfilesError } = await admin.from("profiles").delete().in("id", staleProfileIds);
      if (staleProfilesError) throw new Error(`Não foi possível limpar os perfis de acesso sem conta Auth: ${staleProfilesError.message}`);
    }

    const authUpdate: { email?: string; password?: string; email_confirm?: boolean } = {};
    let linkedUserId = linkedUser?.id || null;
    let createdUserId: string | null = null;
    if (body.senha && (typeof body.senha !== "string" || body.senha.length < 6)) {
      return NextResponse.json({ error: "A nova senha deve conter pelo menos seis caracteres." }, { status: 400 });
    }

    const emailAtual = (linkedUser?.email || company.email || "").toLowerCase();
    const emailAlterado = validated.value.email !== emailAtual;
    if (linkedUser && emailAlterado) {
      authUpdate.email = validated.value.email;
      authUpdate.email_confirm = true;
    }
    if (linkedUser && body.senha) {
      authUpdate.password = body.senha;
    }
    if (linkedUser && Object.keys(authUpdate).length) {
      const { error: authError } = await admin.auth.admin.updateUserById(linkedUser.id, authUpdate);
      if (authError) throw new Error(`Não foi possível atualizar as credenciais Auth: ${authError.message}`);
    }
    if (!linkedUser && (emailAlterado || body.senha)) {
      if (!body.senha) {
        throw new ApiError("A conta Auth vinculada não existe. Informe uma nova senha para recriar o acesso da empresa.", 409);
      }
      const { data: authData, error: authError } = await admin.auth.admin.createUser({
        email: validated.value.email,
        password: body.senha,
        email_confirm: true,
        user_metadata: { nome: validated.value.responsavel || validated.value.nome, empresa_id: company.id, tipo: linkedProfileType },
      });
      if (authError || !authData.user) throw new Error(`Não foi possível recriar a conta Auth da empresa: ${authError?.message || "usuário ausente."}`);
      linkedUserId = authData.user.id;
      createdUserId = authData.user.id;
    }

    if (linkedUserId) {
      const { error: profileUpdateError } = await admin.from("profiles").upsert({
        id: linkedUserId,
        email: validated.value.email,
        nome: validated.value.responsavel || validated.value.nome,
        tipo: linkedProfileType,
        empresa_id: validated.value.status === "Ativa" ? company.id : null,
      }, { onConflict: "id" });
      if (profileUpdateError) {
        let rollbackMessage = "";
        if (createdUserId) {
          const { error: rollbackError } = await admin.auth.admin.deleteUser(createdUserId);
          if (rollbackError && !isMissingAuthUser(rollbackError)) rollbackMessage = ` A limpeza da nova conta Auth falhou: ${rollbackError.message}`;
        }
        throw new Error(`A conta Auth existe, mas o perfil não pôde ser atualizado: ${profileUpdateError.message}${rollbackMessage}`);
      }
    }
    const { data: updatedCompany, error: updateError } = await admin
      .from("empresas")
      .update({
        ...validated.value,
        motivo_bloqueio: validated.value.status === "Ativa"
          ? null
          : validated.value.motivo_bloqueio || company.motivo_bloqueio || "Bloqueada pelo administrador",
        auth_user_id: linkedUserId,
      })
      .eq("id", company.id)
      .select("id, nome, cnpj, responsavel, telefone, email, login, status, motivo_bloqueio")
      .single();
    if (updateError || !updatedCompany) throw new Error(`Não foi possível atualizar a empresa: ${updateError?.message || "registro ausente."}`);
    return NextResponse.json({ company: updatedCompany, authAccountMissing: !linkedUserId });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const admin = await getAdminClient(request);
    let body: { id?: string };
    try {
      body = await request.json() as { id?: string };
    } catch {
      throw new ApiError("Corpo da solicitação inválido.", 400);
    }
    if (!body.id) return NextResponse.json({ error: "Informe a empresa a excluir." }, { status: 400 });

    const { data: company, error: companyLookupError } = await admin
      .from("empresas")
      .select("id, auth_user_id")
      .eq("id", body.id)
      .single();
    if (companyLookupError || !company) throw new Error(`Empresa não encontrada: ${companyLookupError?.message || ""}`);
    const { data: linkedProfiles, error: linkedProfilesError } = await admin
      .from("profiles")
      .select("id")
      .eq("empresa_id", body.id)
      .in("tipo", ["empresa", "empresa_consultoria"]);
    if (linkedProfilesError) throw new Error(`Não foi possível consultar os acessos vinculados: ${linkedProfilesError.message}`);
    const userIds = new Set((linkedProfiles || []).map(profile => profile.id));
    if (company.auth_user_id) userIds.add(company.auth_user_id);
    for (const userId of Array.from(userIds)) {
      const { error: userError } = await admin.auth.admin.deleteUser(userId);
      if (userError && !isMissingAuthUser(userError)) {
        throw new Error(`Não foi possível excluir a conta Auth vinculada: ${userError.message}`);
      }
    }

    if (userIds.size) {
      const { error: profilesDeleteError } = await admin.from("profiles").delete().in("id", Array.from(userIds));
      if (profilesDeleteError) throw new Error(`As contas Auth foram removidas, mas os perfis vinculados não puderam ser excluídos: ${profilesDeleteError.message}`);
    }

    const { error: recordsError } = await admin
      .from("previx_records")
      .delete()
      .eq("company_id", body.id);
    if (recordsError) throw new Error(`As contas foram excluídas, mas os registros da empresa não puderam ser removidos: ${recordsError.message}`);

    const { error: companyError } = await admin.from("empresas").delete().eq("id", body.id);
    if (companyError) throw new Error(`Os dados relacionados foram removidos, mas a empresa não pôde ser excluída: ${companyError.message}`);
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return errorResponse(error);
  }
}
