"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { supabase } from "./supabaseClient";
import { MAX_ESOCIAL_XML_BYTES, parseEsocialS2200, parseEsocialS2210 } from "../lib/esocialXml";

type Profile = {
  id: string;
  email: string;
  nome?: string | null;
  tipo: string;
  empresa_id?: string | null;
};

type Empresa = {
  id: string;
  nome: string;
  cnpj?: string | null;
  responsavel?: string | null;
  telefone?: string | null;
  email?: string | null;
  login?: string | null;
  status?: "Ativa" | "Inativa";
  motivo_bloqueio?: string | null;
};

const MOTIVOS_BLOQUEIO_EMPRESA = [
  "Falta de pagamento",
  "Fim do teste grátis",
  "Solicitação do cliente",
  "Outro",
] as const;

type MetodoConfirmacaoEpi = "pin" | "webauthn" | "assinatura";

type EntregaEpiPendente = {
  id: string;
  companyId: string;
  employeeId: string;
  payload: Record<string, unknown>;
  signature: string;
  invoice: File | null;
  invoicePath: string | null;
  invoiceUploaded: boolean;
  syncing: boolean;
  error?: string;
};

type CatForm = {
  tipo: string;
  emitente: string;
  funcionarioId: string;
  nome: string;
  cpf: string;
  cargo: string;
  setor: string;
  matricula: string;
  dataAdmissao: string;
  dataAcidente: string;
  horaAcidente: string;
  horasTrabalhadas: string;
  naturezaAcidente: string;
  localTipo: string;
  enderecoLocal: string;
  municipio: string;
  uf: string;
  descricao: string;
  parteCorpo: string;
  agenteCausador: string;
  houveAtendimento: string;
  internacao: string;
  duracaoTratamento: string;
  afastamento: string;
  obito: string;
  dataObito: string;
  diagnostico: string;
  cid: string;
  naturezaLesao: string;
  medico: string;
  conselho: string;
  ufConselho: string;
  dataAtendimento: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEmpresa(value: unknown): value is Empresa {
  return isRecord(value) && typeof value.id === "string" && typeof value.nome === "string";
}

function isAutonomoProfile(value: unknown): value is Profile {
  return isRecord(value)
    && typeof value.id === "string"
    && typeof value.email === "string"
    && value.tipo === "autonomo";
}

async function lerRespostaApi(response: Response): Promise<Record<string, unknown>> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`A API retornou uma resposta inválida (HTTP ${response.status}).`);
  }
  if (!isRecord(payload)) throw new Error(`A API retornou uma resposta inválida (HTTP ${response.status}).`);
  if (!response.ok) {
    throw new Error(typeof payload.error === "string" ? payload.error : `Falha na API (HTTP ${response.status}).`);
  }
  return payload;
}

type Registro = Record<string, any> & {
  id: string;
  company_id: string;
};

type AvisoPrazo = {
  id: string;
  categoria: Categoria;
  titulo: string;
  detalhe: string;
  data: string;
  dias: number;
};

type Categoria =
  | "funcionarios"
  | "epis"
  | "extintores"
  | "inspecoes"
  | "documentos"
  | "exames"
  | "clinicas"
  | "riscos"
  | "financeiro"
  | "tecnico";

function registrosVazios(): Record<Categoria, Registro[]> {
  return {
    funcionarios: [], epis: [], extintores: [], inspecoes: [], documentos: [],
    exames: [], clinicas: [], riscos: [], financeiro: [], tecnico: [],
  };
}

const CATEGORIAS: { id: Categoria; label: string; icone: string; singular: string }[] = [
  { id: "funcionarios", label: "Funcionários", icone: "👷", singular: "Funcionário" },
  { id: "epis", label: "EPIs", icone: "🦺", singular: "EPI" },
  { id: "extintores", label: "Extintores", icone: "🧯", singular: "Extintor" },
  { id: "inspecoes", label: "Inspeções", icone: "📋", singular: "Inspeção" },
  { id: "documentos", label: "Documentos", icone: "📄", singular: "Documento" },
  { id: "exames", label: "Exames", icone: "🩺", singular: "Exame" },
  { id: "clinicas", label: "Clínicas", icone: "🏥", singular: "Clínica" },
  { id: "riscos", label: "PGR / Riscos", icone: "⚠️", singular: "Risco" },
  { id: "financeiro", label: "Financeiro", icone: "💰", singular: "Lançamento" },
  { id: "tecnico", label: "Responsável técnico", icone: "🧑‍🔧", singular: "Responsável técnico" },
];

const CATEGORIAS_POR_RELATORIO: Record<string, Categoria[]> = {
  PGR: ["riscos", "funcionarios", "epis", "extintores", "documentos", "tecnico"],
  LTCAT: ["tecnico", "funcionarios", "riscos", "documentos"],
  LIP: ["tecnico", "funcionarios", "riscos"],
  PCMSO: ["exames", "clinicas", "funcionarios", "tecnico"],
};

const REFERENCIAS_NORMATIVAS: Record<string, string[]> = {
  "Painel completo": [
    "Referências aplicáveis às seções correspondentes: NR-01 (GRO/PGR), NR-06 (EPI), NR-07 (PCMSO) e NR-23 (proteção contra incêndios).",
    "CLT, arts. 166 e 168, e Lei nº 13.709/2018 (LGPD), conforme a natureza dos dados e documentos.",
  ],
  PGR: ["NR-01 — Gerenciamento de Riscos Ocupacionais (GRO/PGR), item 1.5.", "Lei nº 6.514/1977 e Portaria MTb nº 3.214/1978, com alterações vigentes."],
  LTCAT: ["Lei nº 8.213/1991, art. 58.", "Decreto nº 3.048/1999, art. 68."],
  LIP: ["CLT, arts. 189 a 197.", "NR-15 e NR-16, conforme o agente, atividade e avaliação aplicáveis."],
  PCMSO: ["NR-07 — Programa de Controle Médico de Saúde Ocupacional.", "CLT, art. 168. Dados de saúde devem observar a Lei nº 13.709/2018 (LGPD)."],
  Funcionários: ["NR-01 — Gerenciamento de Riscos Ocupacionais, quando aplicável à gestão de riscos.", "Lei nº 13.709/2018 (LGPD) para tratamento de dados pessoais."],
  EPIs: ["NR-06 — Equipamento de Proteção Individual.", "CLT, art. 166, e Portaria MTb nº 3.214/1978, com alterações vigentes."],
  Extintores: ["NR-23 — Proteção contra incêndios.", "Instruções técnicas do Corpo de Bombeiros estadual e normas técnicas aplicáveis, em suas versões vigentes."],
  Inspeções: ["NR-01, item 1.5, para gerenciamento de riscos.", "A NR específica depende do equipamento, atividade e risco registrados em cada inspeção."],
  Documentos: ["As referências dependem do tipo e finalidade de cada documento cadastrado; este relatório apenas consolida os metadados disponíveis."],
  Exames: ["NR-07 — Programa de Controle Médico de Saúde Ocupacional; CLT, art. 168.", "Dados de saúde devem observar a Lei nº 13.709/2018 (LGPD)."],
  Clínicas: ["NR-07 — Programa de Controle Médico de Saúde Ocupacional.", "Dados pessoais e de saúde devem observar a Lei nº 13.709/2018 (LGPD)."],
  "PGR / Riscos": ["NR-01 — Gerenciamento de Riscos Ocupacionais (GRO/PGR), item 1.5.", "Lei nº 6.514/1977 e Portaria MTb nº 3.214/1978, com alterações vigentes."],
  Financeiro: ["Relatório administrativo: não há uma referência normativa única de SST aplicável a todos os lançamentos financeiros."],
  "Responsável técnico": ["As exigências de habilitação, registro e responsabilidade técnica variam conforme o tipo de documento e atividade; valide com o conselho profissional competente."],
};

const SETORES = ["Vendas", "Caixa", "Estoque", "Limpeza", "Gerência", "Entrega", "Administrativo", "Produção", "Manutenção", "Segurança", "Almoxarifado", "RH", "Outro"];

const TIPOS_EXAME = [
  { tipo: "Admissional", descricao: "Exame de admissão", obrigatorio: true },
  { tipo: "Periódico", descricao: "Acompanhamento anual", obrigatorio: true },
  { tipo: "Demissional", descricao: "Exame de desligamento", obrigatorio: false },
  { tipo: "Audiometria", descricao: "Avaliação auditiva", obrigatorio: false },
  { tipo: "Espirometria", descricao: "Capacidade pulmonar", obrigatorio: false },
  { tipo: "Raio-X", descricao: "Tórax PA", obrigatorio: false },
  { tipo: "Exame de Sangue", descricao: "Hemograma completo", obrigatorio: false },
  { tipo: "Eletrocardiograma", descricao: "Avaliação cardíaca", obrigatorio: false },
  { tipo: "Retorno ao Trabalho", descricao: "Após afastamento", obrigatorio: true },
  { tipo: "Mudança de Função", descricao: "Nova função", obrigatorio: true },
  { tipo: "Acuidade Visual", descricao: "Visão", obrigatorio: false },
  { tipo: "Exame Clínico", descricao: "Avaliação geral", obrigatorio: true },
];

const TIPOS_INSPECAO = [
  "NR-01 - Gerenciamento de Riscos Ocupacionais",
  "NR-05 - CIPA",
  "NR-06 - EPI / EPC",
  "NR-07 - PCMSO / Exames",
  "NR-09 - Avaliação de Exposições",
  "NR-10 - Eletricidade",
  "NR-11 - Transporte / Movimentação",
  "NR-12 - Máquinas e Equipamentos",
  "NR-17 - Ergonomia",
  "NR-23 - Proteção Contra Incêndio / Extintores",
  "NR-26 - Sinalização de Segurança",
  "NR-33 - Espaço Confinado",
  "NR-35 - Trabalho em Altura",
  "Inspeção Geral",
];

const CATALOGO_RISCOS = [
  { nome: "Ruído", tipo: "Físico", agente: "Ruído contínuo", limite: "85 dB" },
  { nome: "Calor", tipo: "Físico", agente: "Calor", limite: "IBUTG" },
  { nome: "Vibração", tipo: "Físico", agente: "Vibração de mãos e braços", limite: "" },
  { nome: "Frio", tipo: "Físico", agente: "Baixas temperaturas", limite: "" },
  { nome: "Poeira", tipo: "Químico", agente: "Poeira total", limite: "8 mg/m3" },
  { nome: "Fumos de Solda", tipo: "Químico", agente: "Fumos metálicos", limite: "" },
  { nome: "Solventes / Tintas", tipo: "Químico", agente: "Tolueno / Xileno", limite: "" },
  { nome: "Produtos de Limpeza", tipo: "Químico", agente: "Cloro / Detergentes", limite: "" },
  { nome: "Bactérias / Vírus", tipo: "Biológico", agente: "Agentes biológicos", limite: "" },
  { nome: "Queda de altura", tipo: "Acidente", agente: "Trabalho em altura", limite: "" },
  { nome: "Eletricidade", tipo: "Acidente", agente: "Eletricidade", limite: "" },
  { nome: "Máquinas sem proteção", tipo: "Acidente", agente: "Partes móveis", limite: "" },
  { nome: "Postura inadequada", tipo: "Ergonômico", agente: "Postura", limite: "" },
  { nome: "Levantamento de peso", tipo: "Ergonômico", agente: "Esforço físico", limite: "" },
  { nome: "Trabalho repetitivo", tipo: "Ergonômico", agente: "LER/DORT", limite: "" },
  { nome: "Stress / Pressão", tipo: "Ergonômico", agente: "Psicossocial", limite: "" },
];

const CAMPOS: Record<Categoria, { chave: string; rotulo: string; tipo?: string; opcoes?: string[] }[]> = {
  funcionarios: [
    { chave: "nome", rotulo: "Nome", tipo: "text" },
    { chave: "cpf", rotulo: "CPF", tipo: "text" },
    { chave: "cargo", rotulo: "Cargo", tipo: "text" },
    { chave: "setor", rotulo: "Setor", tipo: "select", opcoes: SETORES },
    { chave: "telefone", rotulo: "Telefone", tipo: "tel" },
    { chave: "admissao", rotulo: "Data de admissão", tipo: "date" },
  ],
  epis: [
    { chave: "nome", rotulo: "Nome do EPI", tipo: "text" },
    { chave: "ca", rotulo: "Certificado de Aprovação (CA)", tipo: "text" },
    { chave: "tipo", rotulo: "Tipo / modelo", tipo: "text" },
    { chave: "funcionario", rotulo: "Funcionário", tipo: "text" },
    { chave: "quantidade", rotulo: "Quantidade", tipo: "number" },
    { chave: "data_entrega", rotulo: "Data de entrega", tipo: "date" },
    { chave: "validade", rotulo: "Validade do EPI", tipo: "date" },
  ],
  extintores: [
    { chave: "localizacao", rotulo: "Localização", tipo: "text" },
    { chave: "tipo", rotulo: "Tipo (PQS, CO2, água...)", tipo: "text" },
    { chave: "ultima_recarga", rotulo: "Última recarga", tipo: "date" },
    { chave: "proxima_recarga", rotulo: "Próxima recarga", tipo: "date" },
  ],
  inspecoes: [
    { chave: "titulo", rotulo: "Título", tipo: "text" },
    { chave: "local", rotulo: "Local", tipo: "text" },
    { chave: "responsavel", rotulo: "Responsável", tipo: "text" },
    { chave: "data", rotulo: "Data", tipo: "date" },
    { chave: "status", rotulo: "Status", tipo: "select", opcoes: ["Pendente", "Em Andamento", "Concluída"] },
    { chave: "tipo_nr", rotulo: "Tipo NR", tipo: "select", opcoes: TIPOS_INSPECAO },
    { chave: "observacao", rotulo: "Observações", tipo: "textarea" },
  ],
  documentos: [
    { chave: "titulo", rotulo: "Título", tipo: "text" },
    { chave: "pasta", rotulo: "Pasta", tipo: "select", opcoes: ["PGR", "PCMSO", "ASO / Exames", "Laudos", "Treinamentos", "Outros"] },
    { chave: "vencimento", rotulo: "Vencimento", tipo: "date" },
  ],
  exames: [
    { chave: "nome", rotulo: "Funcionário", tipo: "text" },
    { chave: "tipo", rotulo: "Tipo de exame", tipo: "select", opcoes: ["Admissional", "Periódico", "Demissional", "Audiometria", "Espirometria", "Raio-X", "Exame de Sangue", "Eletrocardiograma", "Retorno ao Trabalho", "Mudança de Função", "Acuidade Visual", "Exame Clínico"] },
    { chave: "data", rotulo: "Data", tipo: "date" },
    { chave: "resultado", rotulo: "Resultado / status", tipo: "text" },
    { chave: "clinica", rotulo: "Clínica", tipo: "text" },
  ],
  clinicas: [
    { chave: "nome", rotulo: "Nome da clínica", tipo: "text" },
    { chave: "telefone", rotulo: "Telefone", tipo: "tel" },
    { chave: "endereco", rotulo: "Endereço", tipo: "text" },
    { chave: "convenio", rotulo: "Convênio", tipo: "text" },
    { chave: "status", rotulo: "Status", tipo: "text" },
  ],
  riscos: [
    { chave: "ghe", rotulo: "GHE / Setor", tipo: "text" },
    { chave: "nome", rotulo: "Risco", tipo: "text" },
    { chave: "tipo", rotulo: "Tipo de risco", tipo: "select", opcoes: ["Físico", "Químico", "Biológico", "Ergonômico", "Acidente"] },
    { chave: "agente", rotulo: "Agente", tipo: "text" },
    { chave: "limite", rotulo: "Limite", tipo: "text" },
    { chave: "epi", rotulo: "EPI de controle", tipo: "text" },
  ],
  financeiro: [
    { chave: "descricao", rotulo: "Descrição", tipo: "text" },
    { chave: "valor", rotulo: "Valor (R$)", tipo: "number" },
    { chave: "vencimento", rotulo: "Vencimento", tipo: "date" },
    { chave: "status", rotulo: "Status", tipo: "select", opcoes: ["Pendente", "Pago", "Atrasado"] },
  ],
  tecnico: [
    { chave: "nome", rotulo: "Nome", tipo: "text" },
    { chave: "funcao", rotulo: "Função", tipo: "text" },
    { chave: "crea", rotulo: "CREA", tipo: "text" },
    { chave: "mte", rotulo: "MTE", tipo: "text" },
    { chave: "cnpj", rotulo: "CNPJ", tipo: "text" },
    { chave: "empresaLaudo", rotulo: "Empresa do laudo", tipo: "text" },
    { chave: "telefone", rotulo: "Telefone", tipo: "tel" },
    { chave: "email", rotulo: "E-mail", tipo: "email" },
  ],
};

const INPUT_CLASS = "w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100";
const EXTENSOES_DOCUMENTOS = ["pdf", "png", "jpg", "jpeg", "webp", "doc", "docx", "xls", "xlsx"];
const TIPOS_DOCUMENTOS: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const CATALOGO_EPIS = [
  { codigo: "C", nome: "Capacete de segurança", icone: "⛑️" },
  { codigo: "B", nome: "Botina de segurança", icone: "🥾" },
  { codigo: "L", nome: "Luva de proteção", icone: "🧤" },
  { codigo: "O", nome: "Óculos de proteção", icone: "🥽" },
  { codigo: "P", nome: "Protetor auricular", icone: "🎧" },
  { codigo: "M", nome: "Máscara descartável", icone: "😷" },
  { codigo: "R", nome: "Respirador semifacial", icone: "😷" },
  { codigo: "V", nome: "Protetor facial / viseira", icone: "🛡️" },
  { codigo: "A", nome: "Avental de proteção", icone: "🥼" },
  { codigo: "C", nome: "Cinturão de segurança", icone: "🦺" },
  { codigo: "C", nome: "Colete refletivo", icone: "🦺" },
  { codigo: "P", nome: "Perneira de proteção", icone: "🦵" },
  { codigo: "M", nome: "Mangote de proteção", icone: "🦾" },
  { codigo: "C", nome: "Capuz de proteção", icone: "🥷" },
  { codigo: "P", nome: "Protetor solar", icone: "🧴" },
  { codigo: "P", nome: "Protetor facial para solda", icone: "🥽" },
  { codigo: "L", nome: "Luva para alta temperatura", icone: "🧤" },
  { codigo: "L", nome: "Luva química", icone: "🧤" },
  { codigo: "L", nome: "Luva anticorte", icone: "🧤" },
  { codigo: "B", nome: "Bota impermeável", icone: "🥾" },
  { codigo: "T", nome: "Talabarte de segurança", icone: "🪢" },
  { codigo: "T", nome: "Trava-quedas", icone: "🪢" },
  { codigo: "A", nome: "Abafador tipo concha", icone: "🎧" },
  { codigo: "M", nome: "Macacão de proteção", icone: "🥼" },
  { codigo: "C", nome: "Calçado ocupacional", icone: "🥾" },
  { codigo: "J", nome: "Jaqueta térmica", icone: "🧥" },
  { codigo: "P", nome: "Capacete com protetor facial", icone: "⛑️" },
];

function dataHoje() {
  return new Date().toISOString().slice(0, 10);
}

function novoFormularioCAT(): CatForm {
  return {
    tipo: "Inicial",
    emitente: "Empregador",
    funcionarioId: "",
    nome: "",
    cpf: "",
    cargo: "",
    setor: "",
    matricula: "",
    dataAdmissao: "",
    dataAcidente: dataLocalISO(new Date()),
    horaAcidente: "",
    horasTrabalhadas: "",
    naturezaAcidente: "Típico",
    localTipo: "Estabelecimento do empregador",
    enderecoLocal: "",
    municipio: "",
    uf: "",
    descricao: "",
    parteCorpo: "",
    agenteCausador: "",
    houveAtendimento: "Sim",
    internacao: "Não",
    duracaoTratamento: "",
    afastamento: "Não",
    obito: "Não",
    dataObito: "",
    diagnostico: "",
    cid: "",
    naturezaLesao: "",
    medico: "",
    conselho: "",
    ufConselho: "",
    dataAtendimento: "",
  };
}

function dataLocalISO(data: Date) {
  const ano = data.getFullYear();
  const mes = String(data.getMonth() + 1).padStart(2, "0");
  const dia = String(data.getDate()).padStart(2, "0");
  return `${ano}-${mes}-${dia}`;
}

function formatarData(data: string) {
  if (!data) return "—";
  const valor = new Date(`${data}T12:00:00`);
  return Number.isNaN(valor.getTime()) ? data : valor.toLocaleDateString("pt-BR");
}

function diasAteData(data: unknown): number | null {
  const dataISO = String(data || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataISO)) return null;
  const prazo = new Date(`${dataISO}T12:00:00`);
  const hoje = new Date(`${dataLocalISO(new Date())}T12:00:00`);
  if (Number.isNaN(prazo.getTime())) return null;
  return Math.round((prazo.getTime() - hoje.getTime()) / 86400000);
}

function statusPrazo(data: unknown): "Vencido" | "A vencer" | "Em dia" | "Sem data" {
  const dias = diasAteData(data);
  if (dias === null) return "Sem data";
  if (dias < 0) return "Vencido";
  if (dias <= 30) return "A vencer";
  return "Em dia";
}

function formatarCpf(cpf: unknown) {
  const digitos = String(cpf || "").replace(/\D/g, "");
  if (digitos.length !== 11) return String(cpf || "CPF não informado");
  return digitos.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
}

function convenioVigente(clinica: Registro) {
  const estado = `${clinica.status || ""} ${clinica.convenio || ""}`.toLocaleLowerCase("pt-BR");
  return !/(inativ|vencid|cancel|n[aã]o)/i.test(estado) && /(ativ[oa]|vigente|valid|sim|true)/i.test(estado);
}

function escaparHtml(valor: unknown) {
  return String(valor ?? "—")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatarValorRelatorio(valor: unknown): string {
  if (valor === null || valor === undefined || valor === "") return "—";
  if (typeof valor === "boolean") return valor ? "Sim" : "Não";
  if (Array.isArray(valor)) return valor.map(formatarValorRelatorio).join(" · ");
  if (typeof valor === "object") {
    return Object.entries(valor as Record<string, unknown>)
      .filter(([chave]) => chave !== "assinaturaImg")
      .map(([chave, item]) => `${chave}: ${formatarValorRelatorio(item)}`)
      .join(" · ") || "—";
  }
  return String(valor);
}

const ESTILOS_DOCUMENTO_PDF = `
  :root{--navy:#082f49;--blue:#12345a;--teal:#0d9488;--cyan:#06b6d4;--ink:#172b4d;--muted:#60748a;--line:#dbe5ef}
  *{box-sizing:border-box}
  body{margin:0;background:#edf3f8;color:var(--ink);font:13px/1.5 Arial,Helvetica,sans-serif}
  .actions{position:sticky;top:0;z-index:2;display:flex;justify-content:flex-end;gap:10px;padding:12px max(16px,calc((100vw - 980px)/2));background:#fff;border-bottom:1px solid var(--line);box-shadow:0 3px 14px #17324d12}
  .actions button{border:0;border-radius:10px;background:linear-gradient(110deg,var(--teal),var(--blue));color:#fff;padding:11px 18px;font-weight:800;cursor:pointer;box-shadow:0 5px 14px #0d948833}
  .report{max-width:980px;margin:24px auto;background:#fff;box-shadow:0 16px 50px #17324d18}
  .cover{display:grid;grid-template-columns:118px minmax(0,1fr) 172px;align-items:center;gap:20px;padding:22px 28px;background:linear-gradient(120deg,#082f49 0%,#12345a 58%,#0d9488 100%);color:#fff}
  .brand-logo{width:112px;height:82px;object-fit:contain;border-radius:10px;background:#fff;padding:6px}
  .eyebrow{margin:0 0 5px;color:var(--teal);font-size:9px;font-weight:900;letter-spacing:1.5px;text-transform:uppercase}
  .brand{margin:0;color:#d9faff;font-size:10px;font-weight:900;letter-spacing:1.6px}
  .cover .eyebrow{margin-top:7px;color:#99f6e4}
  h1{margin:4px 0;font-size:23px;line-height:1.2}
  .subtitle{margin:4px 0 0;color:#e3f2ff;font-size:11px}
  .doc-meta{min-width:0;padding:12px;border:1px solid #ffffff44;border-radius:10px;background:#ffffff12;overflow-wrap:anywhere}
  .doc-meta span,.doc-meta small{display:block;color:#dbeafe;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase}
  .doc-meta strong{display:block;margin:4px 0;font-size:12px}
  .content{padding:22px 28px 28px;counter-reset:section}
  .company-card{padding:13px 16px;border:1px solid #cce8f0;border-left:5px solid var(--cyan);border-radius:11px;background:linear-gradient(110deg,#effbfc,#f4f8fc)}
  .company-card h2{margin:0;color:var(--navy);font-size:16px}
  .company-details{display:flex;flex-wrap:wrap;gap:6px 10px;margin-top:8px}
  .company-details span{padding:4px 8px;border-radius:6px;background:#fff;color:var(--muted);font-size:9px;overflow-wrap:anywhere}
  .company-details b{margin-right:4px;color:var(--navy)}
  .purpose{margin:12px 0 18px;padding:11px 14px;border-radius:9px;background:linear-gradient(110deg,#0f766e,#12345a);color:#effcff;font-size:10px}
  .purpose strong{display:block;margin-bottom:2px;color:#fff;font-size:11px}
  .metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px;margin:14px 0 20px}
  .metric{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:58px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:#f8fbfd}
  .metric span{color:#52677d;font-size:9px;font-weight:700}
  .metric strong{font-size:21px;line-height:1}
  .metric.teal strong{color:var(--teal)}.metric.orange strong{color:#ea580c}.metric.blue strong{color:#2563eb}.metric.violet strong{color:#7c3aed}
  .section{margin:19px 0;break-inside:avoid}
  .section-heading{display:flex;align-items:center;gap:9px;margin-bottom:9px;padding-bottom:7px;border-bottom:2px solid #dcecf2}
  .section-heading:before{counter-increment:section;content:counter(section);display:grid;flex:none;width:27px;height:27px;place-items:center;border-radius:7px;background:linear-gradient(135deg,var(--teal),var(--cyan));color:#fff;font-size:12px;font-weight:900}
  .section-heading h2{margin:0;color:var(--navy);font-size:14px;text-transform:uppercase}
  .section-heading .eyebrow{margin-bottom:2px}
  .count{flex:none;margin-left:auto;padding:4px 9px;border-radius:999px;background:#e6f7fb;color:#087e86;font-size:9px;font-weight:900}
  .section-intro{margin:0 0 9px;color:var(--muted);font-size:10px}
  .table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:8px}
  table{width:100%;border-collapse:collapse;font-size:9px}
  thead{display:table-header-group}
  th{padding:8px 7px;background:linear-gradient(110deg,#12345a,#0f766e);color:#fff;text-align:left;font-size:8px;letter-spacing:.3px;text-transform:uppercase}
  td{padding:7px;border-top:1px solid #e5edf3;color:#344b63;vertical-align:top;overflow-wrap:anywhere}
  tbody tr:nth-child(even){background:#f3f8fa}
  .row-number{width:36px;color:#7a8da1;text-align:center}
  .empty-state{padding:14px;border:1px dashed #b6c8d8;border-radius:8px;background:#f8fbfd;color:var(--muted);font-size:10px;text-align:center}
  .verified{display:inline-block;padding:4px 7px;border-radius:999px;background:#dcfce7;color:#166534;font-size:8px;font-weight:900}
  .signature-thumb{display:block;max-width:130px;max-height:48px;margin-top:5px;object-fit:contain}
  .muted{color:var(--muted)}
  .pending{color:#b45309;font-size:8px;font-weight:800}
  .technical-note{margin-top:18px;padding:12px 14px;border:1px solid #fed7aa;border-left:4px solid #f97316;border-radius:8px;background:#fff7ed;color:#7c3f12;font-size:10px}
  .technical-note strong{display:block;margin-bottom:3px;color:#9a3412}
  .references ul{margin:0;padding-left:18px;color:#52677d;font-size:10px}
  .references li{margin:4px 0}
  .references p{margin:8px 0 0;color:var(--muted);font-size:9px}
  .field-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
  .field{color:var(--muted);font-size:10px;overflow-wrap:anywhere}
  .field strong{display:block;color:var(--ink);font-size:11px}
  .confirmation{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
  .check{padding:10px;border:1px solid #dcecf2;border-radius:8px;background:#f2f8fb;color:#52677d;font-size:10px}
  .check strong{display:block;margin-bottom:2px;color:var(--ink)}
  .signature-image{display:block;max-width:260px;max-height:100px;margin:18px auto 8px;object-fit:contain}
  .signatures{display:grid;grid-template-columns:1fr 1fr;gap:38px;margin:44px 0 16px}
  .signature-line{min-height:44px;padding-top:9px;border-top:1px solid #64748b;color:#334b63;font-size:10px;text-align:center}
  .signature-line strong{display:block;color:var(--navy)}
  .notice{margin:10px 0;padding:11px 13px;border:1px solid #dcecf2;border-radius:8px;background:#f4f8fc;color:var(--muted);font-size:10px}
  .footer{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 28px;border-top:4px solid var(--teal);background:linear-gradient(110deg,#082f49,#12345a);color:#dbeafe;font-size:8px}
  .footer strong{color:#fff;font-size:10px;letter-spacing:.8px}
  @media print{
    @page{size:A4;margin:11mm}
    body{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .actions{display:none}
    .report{max-width:none;margin:0;box-shadow:none}
    .content{padding:18px 22px}
    .cover{padding:17px 22px}
    .section,.metric,.company-card,.purpose,.technical-note,tr{break-inside:avoid}
    .table-wrap{overflow:visible}
  }
  @media(max-width:680px){
    .report{margin:0}
    .cover{grid-template-columns:72px 1fr;padding:16px;gap:12px}
    .brand-logo{width:70px;height:58px}
    .doc-meta{grid-column:1/-1}
    .content{padding:15px}
    .metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
    .field-grid,.confirmation,.signatures{grid-template-columns:1fr}
    .footer{align-items:flex-start;flex-direction:column;padding:12px 16px}
  }
`;

function criarDocumentoPdf({
  titulo,
  finalidade,
  identificador,
  empresa,
  urlLogo,
  dataEmissao,
  conteudo,
}: {
  titulo: string;
  finalidade: string;
  identificador: string;
  empresa: Empresa;
  urlLogo: string;
  dataEmissao: string;
  conteudo: string;
}) {
  const metadadosEmpresa = [
    empresa.cnpj && `<span><b>CNPJ</b>${escaparHtml(empresa.cnpj)}</span>`,
    empresa.responsavel && `<span><b>Responsável</b>${escaparHtml(empresa.responsavel)}</span>`,
    empresa.telefone && `<span><b>Telefone</b>${escaparHtml(empresa.telefone)}</span>`,
    empresa.email && `<span><b>E-mail</b>${escaparHtml(empresa.email)}</span>`,
  ].filter((valor): valor is string => Boolean(valor));
  const dadosEmpresa = metadadosEmpresa.length ? metadadosEmpresa.join("") : "<span>Dados complementares não informados.</span>";
  const nomeEmpresa = escaparHtml(empresa.nome);

  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escaparHtml(titulo)} · ${nomeEmpresa}</title>
  <style>${ESTILOS_DOCUMENTO_PDF}</style>
</head>
<body>
  <div class="actions"><button onclick="window.print()">Imprimir / Salvar PDF</button></div>
  <main class="report">
    <header class="cover">
      <img class="brand-logo" src="${urlLogo}" alt="Logo PREVIX SST">
      <div><p class="brand">PREVIX SST · PREVENÇÃO QUE PROTEGE</p><p class="eyebrow">DOCUMENTO DE SST</p><h1>${escaparHtml(titulo)}</h1><p class="subtitle">${escaparHtml(finalidade)}</p></div>
      <div class="doc-meta"><span>Identificação</span><strong>${escaparHtml(identificador)}</strong><small>Emitido em ${escaparHtml(dataEmissao)}</small></div>
    </header>
    <div class="content">
      <section class="company-card">
        <p class="eyebrow">IDENTIFICAÇÃO DA EMPRESA</p>
        <h2>${nomeEmpresa}</h2>
        <div class="company-details">${dadosEmpresa}</div>
      </section>
      <div class="purpose"><strong>Finalidade do documento</strong>${escaparHtml(finalidade)} Os dados apresentados refletem os registros disponíveis na data de emissão.</div>
      ${conteudo}
    </div>
    <footer class="footer"><strong>PREVIX SST</strong><span>Prevenção que protege · ${escaparHtml(identificador)} · Emitido em ${escaparHtml(dataEmissao)}</span></footer>
  </main>
</body>
</html>`;
}

function gerarPin() {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(1000 + (bytes[0] % 9000));
}

function CardIndicador({ titulo, valor, icone, cor, onClick }: { titulo: string; valor: number | string; icone: string; cor: string; onClick?: () => void }) {
  return (
    <button onClick={onClick} aria-label={`Abrir ${titulo}`} className="group rounded-2xl border border-white/25 p-5 text-left text-white shadow-lg shadow-slate-900/10 transition duration-200 hover:-translate-y-1 hover:shadow-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700" style={{ background: cor }}>
      <span className="flex items-center justify-between">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/20 text-2xl shadow-inner">{icone}</span>
        <span className="rounded-full bg-slate-950/15 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-white/90">SST</span>
      </span>
      <span className="mt-4 block text-sm font-bold text-white/90">{titulo}</span>
      <span className="mt-0.5 block text-4xl font-black tracking-tight">{valor}</span>
      <span className="mt-3 inline-flex items-center gap-1 text-xs font-bold text-white/85 transition group-hover:gap-2">Abrir seção <span aria-hidden="true">→</span></span>
    </button>
  );
}

export default function Dashboard({ usuario, onSair }: { usuario: Profile; onSair: (message?: string) => void }) {
  const ehAdm = usuario.tipo === "adm";
  const ehAutonomo = usuario.tipo === "autonomo";
  const ehClienteConsultoria = usuario.tipo === "empresa_consultoria";
  const ehEmpresa = usuario.tipo === "empresa" || ehClienteConsultoria;
  const categoriasVisiveis = CATEGORIAS.filter(item => item.id !== "tecnico" && (ehAdm || item.id !== "financeiro"));
  const [empresas, setEmpresas] = useState<Empresa[]>([]);
  const [empresaAtual, setEmpresaAtual] = useState<Empresa | null>(null);
  const [autonomos, setAutonomos] = useState<Profile[]>([]);
  const [carregandoAutonomos, setCarregandoAutonomos] = useState(false);
  const [erroAutonomos, setErroAutonomos] = useState("");
  const [autonomoSelecionado, setAutonomoSelecionado] = useState<Profile | null>(null);
  const [empresaForm, setEmpresaForm] = useState({ nome: "", cnpj: "", responsavel: "", telefone: "", email: "", login: "", senha: "", status: "Ativa" });
  const [empresaClienteForm, setEmpresaClienteForm] = useState({ nome: "", cnpj: "", responsavel: "", telefone: "", email: "", senha: "" });
  const [tipoCadastroEmpresa, setTipoCadastroEmpresa] = useState<"empresa" | "autonomo">("empresa");
  const [empresasAutonomoSelecionadas, setEmpresasAutonomoSelecionadas] = useState<string[]>([]);
  const [acessoInicialAutonomo, setAcessoInicialAutonomo] = useState<{ login: string; email: string; senha: string } | null>(null);
  const formularioEmpresaRef = useRef<HTMLFormElement>(null);
  const funcionarioXmlInputRef = useRef<HTMLInputElement>(null);
  const catXmlInputRef = useRef<HTMLInputElement>(null);
  const [empresaEdicaoId, setEmpresaEdicaoId] = useState("");
  const [empresaLoginManual, setEmpresaLoginManual] = useState(false);
  const [empresaSenhaVisivel, setEmpresaSenhaVisivel] = useState(false);
  const [acessoTemporarioEmpresa, setAcessoTemporarioEmpresa] = useState<{ login: string; email: string; senha: string; tipo: "criada" | "redefinida"; categoria: "empresa" | "autonomo" } | null>(null);
  const [buscaEmpresas, setBuscaEmpresas] = useState("");
  const [salvandoEmpresa, setSalvandoEmpresa] = useState(false);
  const [empresaExcluindoId, setEmpresaExcluindoId] = useState("");
  const [empresaBloqueioAtual, setEmpresaBloqueioAtual] = useState<Empresa | null>(null);
  const [motivoBloqueioEmpresa, setMotivoBloqueioEmpresa] = useState<string>(MOTIVOS_BLOQUEIO_EMPRESA[0]);
  const [detalheBloqueioEmpresa, setDetalheBloqueioEmpresa] = useState("");
  const [empresaAcessoSalvandoId, setEmpresaAcessoSalvandoId] = useState("");
  const [erroCadastroEmpresa, setErroCadastroEmpresa] = useState("");
  const [erroAcessoEmpresa, setErroAcessoEmpresa] = useState("");
  const [erroExclusaoEmpresa, setErroExclusaoEmpresa] = useState("");
  const [mensagemEmpresa, setMensagemEmpresa] = useState("");
  const [categoria, setCategoria] = useState<"inicio" | "empresas" | Categoria>("inicio");
  const [registros, setRegistros] = useState<Record<Categoria, Registro[]>>({
    funcionarios: [], epis: [], extintores: [], inspecoes: [], documentos: [],
    exames: [], clinicas: [], riscos: [], financeiro: [], tecnico: [],
  });
  const [estaOnline, setEstaOnline] = useState(true);
  const [empresaDadosCarregadosId, setEmpresaDadosCarregadosId] = useState<string | null>(null);
  const [busca, setBusca] = useState("");
  const [listarTodosFuncionarios, setListarTodosFuncionarios] = useState(false);
  const [modal, setModal] = useState(false);
  const [catModalAberto, setCatModalAberto] = useState(false);
  const [catForm, setCatForm] = useState<CatForm>(novoFormularioCAT);
  const [importandoFuncionarioXml, setImportandoFuncionarioXml] = useState(false);
  const [mensagemFuncionarioXml, setMensagemFuncionarioXml] = useState("");
  const [arquivoCatXml, setArquivoCatXml] = useState<File | null>(null);
  const [arquivandoCatXml, setArquivandoCatXml] = useState(false);
  const [catXmlArquivado, setCatXmlArquivado] = useState(false);
  const [mensagemCatXml, setMensagemCatXml] = useState("");
  const [editando, setEditando] = useState<Registro | null>(null);
  const [form, setForm] = useState<Record<string, any>>({});
  const [carregandoEmpresas, setCarregandoEmpresas] = useState(true);
  const [carregandoRegistros, setCarregandoRegistros] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [mensagem, setMensagem] = useState("");
  const [avisosAbertos, setAvisosAbertos] = useState(false);
  const [pastaAtual, setPastaAtual] = useState("Todas");
  const [filtroStatus, setFiltroStatus] = useState("Todos");
  const [filtroSetor, setFiltroSetor] = useState("Todos");
  const [filtroTipoInspecao, setFiltroTipoInspecao] = useState("Todos");
  const [diaExameSelecionado, setDiaExameSelecionado] = useState(() => dataLocalISO(new Date()));
  const [mesCalendario, setMesCalendario] = useState(() => dataLocalISO(new Date()).slice(0, 7));
  const [buscaFuncionarioExame, setBuscaFuncionarioExame] = useState("");
  const [funcionarioExameId, setFuncionarioExameId] = useState("");
  const [tiposExameSelecionados, setTiposExameSelecionados] = useState<string[]>([]);
  const [clinicaExameId, setClinicaExameId] = useState("");
  const [buscaExames, setBuscaExames] = useState("");
  const [buscaFuncionarioEpi, setBuscaFuncionarioEpi] = useState("");
  const [listaFuncionariosEpiAberta, setListaFuncionariosEpiAberta] = useState(false);
  const requestId = useRef(0);
  const empresaCompletaRef = useRef<string | null>(null);
  const assinaturaCanvas = useRef<HTMLCanvasElement>(null);
  const desenhandoAssinatura = useRef(false);
  const sincronizacaoEpiPendenteEmAndamento = useRef(false);
  const [pinAutomatico, setPinAutomatico] = useState(true);
  const [pinManual, setPinManual] = useState("");
  const [pinGerado, setPinGerado] = useState<{ nome: string; pin: string } | null>(null);
  const [entregaEpi, setEntregaEpi] = useState({
    employeeId: "",
    nome: "",
    ca: "",
    tipo: "",
    quantidade: "1",
    data_entrega: dataHoje(),
    validade: "",
  });
  const [pinConfirmacao, setPinConfirmacao] = useState("");
  const [metodoConfirmacaoEpi, setMetodoConfirmacaoEpi] = useState<MetodoConfirmacaoEpi>("pin");
  const [nomeDigitadoAssinatura, setNomeDigitadoAssinatura] = useState("");
  const [consentimento, setConsentimento] = useState(false);
  const [assinaturaFeita, setAssinaturaFeita] = useState(false);
  const [pinVerificado, setPinVerificado] = useState(false);
  const [verificandoPin, setVerificandoPin] = useState(false);
  const [coletandoBiometria, setColetandoBiometria] = useState(false);
  const [webAuthnToken, setWebAuthnToken] = useState("");
  const [webAuthnVerificadoEm, setWebAuthnVerificadoEm] = useState("");
  const [arquivoNotaFiscalEpi, setArquivoNotaFiscalEpi] = useState<File | null>(null);
  const [entregasEpiPendentes, setEntregasEpiPendentes] = useState<EntregaEpiPendente[]>([]);
  const [arquivoDocumento, setArquivoDocumento] = useState<File | null>(null);
  const [catalogoEpiAberto, setCatalogoEpiAberto] = useState(false);

  const carregarEmpresas = useCallback(async () => {
    setCarregandoEmpresas(true);
    setErro("");
    let query = supabase.from("empresas").select("id, nome, cnpj, responsavel, telefone, email, login, status, motivo_bloqueio").order("nome");
    if (ehAutonomo) {
      const { data: vinculos, error: vinculosError } = await supabase
        .from("previx_autonomo_empresas")
        .select("company_id")
        .eq("profile_id", usuario.id);
      if (vinculosError) {
        setEmpresas([]);
        setEmpresaAtual(null);
        setErro(`Não foi possível carregar os clientes vinculados: ${vinculosError.message}`);
        setCarregandoEmpresas(false);
        return;
      }
      const companyIds = (vinculos || []).map(vinculo => vinculo.company_id).filter((id): id is string => typeof id === "string");
      if (companyIds.length === 0) {
        setEmpresas([]);
        setEmpresaAtual(null);
        setCarregandoEmpresas(false);
        return;
      }
      query = query.in("id", companyIds).eq("status", "Ativa");
    } else if (!ehAdm) {
      if (!usuario.empresa_id) {
        setEmpresas([]);
        setEmpresaAtual(null);
        setErro("Esta conta não possui uma empresa vinculada. Fale com o administrador.");
        setCarregandoEmpresas(false);
        return;
      }
      query = query.eq("id", usuario.empresa_id).eq("status", "Ativa");
    }

    const { data, error } = await query;
    if (error) {
      setErro(`Não foi possível carregar as empresas: ${error.message}`);
      setCarregandoEmpresas(false);
      return;
    }
    const lista = (data || []) as Empresa[];
    setEmpresas(lista);
    setEmpresaAtual(atual => lista.find(empresa => empresa.id === atual?.id) || lista[0] || null);
    if (ehAutonomo && lista.length === 0) {
      setErro("Nenhum cliente ativo está vinculado a este profissional. Fale com o administrador.");
    }
    setCarregandoEmpresas(false);
  }, [ehAdm, ehAutonomo, usuario.empresa_id, usuario.id]);

  const carregarAutonomos = useCallback(async () => {
    if (!ehAdm) return;
    setCarregandoAutonomos(true);
    setErroAutonomos("");
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) {
        throw new Error(`Não foi possível validar a sessão administrativa: ${sessionError?.message || "sessão ausente."}`);
      }
      const response = await fetch("/api/admin/companies", {
        headers: { Authorization: `Bearer ${sessionData.session.access_token}` },
      });
      const result = await lerRespostaApi(response);
      if (!Array.isArray(result.autonomos) || !result.autonomos.every(isAutonomoProfile)) {
        throw new Error("A API retornou uma lista inválida de profissionais autônomos.");
      }
      setAutonomos(result.autonomos);
    } catch (error) {
      setErroAutonomos(`Não foi possível carregar os perfis autônomos: ${error instanceof Error ? error.message : "falha inesperada."}`);
    } finally {
      setCarregandoAutonomos(false);
    }
  }, [ehAdm]);

  useEffect(() => { void carregarEmpresas(); }, [carregarEmpresas]);
  useEffect(() => { void carregarAutonomos(); }, [carregarAutonomos]);
  useEffect(() => {
    if (!ehAutonomo || carregandoEmpresas) return;
    let active = true;
    const verificarAcessos = async () => {
      if (!navigator.onLine) return;
      const { data: vinculos, error: vinculosError } = await supabase
        .from("previx_autonomo_empresas")
        .select("company_id")
        .eq("profile_id", usuario.id);
      if (vinculosError) {
        console.error("Não foi possível verificar os clientes vinculados ao profissional.", vinculosError.message);
        return;
      }
      const companyIds = (vinculos || []).map(vinculo => vinculo.company_id).filter((id): id is string => typeof id === "string");
      const { data, error } = companyIds.length
        ? await supabase
          .from("empresas")
          .select("id, nome, cnpj, responsavel, telefone, email, login, status, motivo_bloqueio")
          .in("id", companyIds)
          .eq("status", "Ativa")
          .order("nome")
        : { data: [], error: null };
      if (error) {
        console.error("Não foi possível atualizar a lista de clientes autorizados.", error.message);
        return;
      }
      if (!active) return;
      const lista = (data || []) as Empresa[];
      setEmpresas(lista);
      const empresaAtualPermitida = lista.some(empresa => empresa.id === empresaAtual?.id);
      if (empresaAtual ? !empresaAtualPermitida : lista.length > 0) {
        requestId.current += 1;
        setRegistros(registrosVazios());
        setEmpresaDadosCarregadosId(null);
        empresaCompletaRef.current = null;
        setEmpresaAtual(lista[0] || null);
      }
    };
    const intervalId = window.setInterval(() => { void verificarAcessos(); }, 15000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [carregandoEmpresas, ehAutonomo, empresaAtual?.id, usuario.id]);

  function selecionarEmpresa(id: string) {
    const selecionada = empresas.find(empresa => empresa.id === id) || null;
    if (selecionada?.id !== empresaAtual?.id) {
      requestId.current += 1;
      setRegistros(registrosVazios());
      setEmpresaDadosCarregadosId(null);
      empresaCompletaRef.current = null;
    }
    setEmpresaAtual(selecionada);
    setAvisosAbertos(false);
    setFuncionarioExameId("");
    setBuscaFuncionarioExame("");
    setTiposExameSelecionados([]);
    setClinicaExameId("");
    setBuscaExames("");
  }
  useEffect(() => {
    if (!ehEmpresa || !usuario.empresa_id) return;
    let active = true;
    const verificarAcesso = async () => {
      if (!navigator.onLine) return;
      const { data: profile, error } = await supabase
        .from("profiles")
        .select("empresa_id")
        .eq("id", usuario.id)
        .maybeSingle();
      if (error) {
        console.error("Não foi possível verificar o acesso da empresa.", error.message);
        return;
      }
      if (!active || profile?.empresa_id === usuario.empresa_id) return;
      setRegistros({
        funcionarios: [], epis: [], extintores: [], inspecoes: [], documentos: [],
        exames: [], clinicas: [], riscos: [], financeiro: [], tecnico: [],
      });
      setEmpresas([]);
      setEmpresaAtual(null);
      onSair("O acesso desta empresa foi bloqueado ou removido pelo administrador.");
    };
    const intervalId = window.setInterval(() => { void verificarAcesso(); }, 15000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [ehEmpresa, onSair, usuario.empresa_id, usuario.id]);
  useEffect(() => {
    if (categoria !== "empresas") setAcessoTemporarioEmpresa(null);
  }, [categoria]);
  useEffect(() => {
    if (categoria !== "empresas") setAcessoInicialAutonomo(null);
  }, [categoria]);

  const carregarRegistros = useCallback(async (carregarTodasCategorias = false): Promise<Record<Categoria, Registro[]> | null> => {
    const request = ++requestId.current;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setEstaOnline(false);
      setCarregandoRegistros(false);
      return null;
    }
    if (!empresaAtual) {
      const vazio: Record<Categoria, Registro[]> = {
        funcionarios: [], epis: [], extintores: [], inspecoes: [], documentos: [],
        exames: [], clinicas: [], riscos: [], financeiro: [], tecnico: [],
      };
      setRegistros(vazio);
      setEmpresaDadosCarregadosId(null);
      setCarregandoRegistros(false);
      return vazio;
    }
    const categoriaSolicitada = carregarTodasCategorias || categoria === "inicio" || categoria === "empresas" ? null : categoria;
    if (!ehAdm && categoriaSolicitada === "financeiro") {
      setCategoria("inicio");
      setCarregandoRegistros(false);
      return null;
    }
    setCarregandoRegistros(true);
    const categoriasNecessarias: (Categoria | null)[] = categoriaSolicitada === "exames"
      ? ["exames", "funcionarios", "clinicas"]
      : categoriaSolicitada
        ? [categoriaSolicitada]
        : ehAdm
          ? [null]
          : CATEGORIAS.filter(item => item.id !== "financeiro").map(item => item.id);
    const respostas = await Promise.all(categoriasNecessarias.map(p_category => supabase.rpc("previx_list_records", {
      p_company_id: empresaAtual.id,
      p_category,
    })));
    if (request !== requestId.current) return null;
    const erroResposta = respostas.find(resposta => resposta.error)?.error;
    if (erroResposta) {
      setErro(`Não foi possível carregar os dados. Aplique a migration de segurança do Supabase: ${erroResposta.message}`);
      setCarregandoRegistros(false);
      return null;
    }
    const novo: Record<Categoria, Registro[]> = {
      funcionarios: [], epis: [], extintores: [], inspecoes: [], documentos: [],
      exames: [], clinicas: [], riscos: [], financeiro: [], tecnico: [],
    };
    for (const linha of respostas.flatMap(resposta => resposta.data || [])) {
      if (linha.category in novo) {
        const categoriaLinha = linha.category as Categoria;
        novo[categoriaLinha].push({
          ...(linha.payload as Record<string, any>),
          id: linha.id,
          company_id: linha.company_id,
          created_at: linha.created_at,
        });
      }
    }
    if (!categoriaSolicitada) setEmpresaDadosCarregadosId(empresaAtual.id);
    setRegistros(atual => {
      if (!categoriaSolicitada) return novo;
      if (categoriaSolicitada === "exames") {
        return { ...atual, exames: novo.exames, funcionarios: novo.funcionarios, clinicas: novo.clinicas };
      }
      return { ...atual, [categoriaSolicitada]: novo[categoriaSolicitada] };
    });
    setCarregandoRegistros(false);
    return novo;
  }, [categoria, ehAdm, empresaAtual]);

  const sincronizarEntregasEpiPendentes = useCallback(async () => {
    if (!navigator.onLine || sincronizacaoEpiPendenteEmAndamento.current || entregasEpiPendentes.length === 0) return;
    sincronizacaoEpiPendenteEmAndamento.current = true;
    setEstaOnline(true);
    let sincronizadas = 0;

    try {
      for (const entrega of entregasEpiPendentes) {
        if (!navigator.onLine) {
          setEstaOnline(false);
          break;
        }
        setEntregasEpiPendentes(atual => atual.map(item => item.id === entrega.id
          ? { ...item, syncing: true, error: undefined }
          : item));

        const { data: registrosServidor, error: consultaError } = await supabase.rpc("previx_list_records", {
          p_company_id: entrega.companyId,
          p_category: "epis",
        });
        if (consultaError) {
          setEntregasEpiPendentes(atual => atual.map(item => item.id === entrega.id
            ? { ...item, syncing: false, error: `Não foi possível verificar se a entrega já foi sincronizada: ${consultaError.message}` }
            : item));
          if (!navigator.onLine) {
            setEstaOnline(false);
            break;
          }
          continue;
        }

        const jaSincronizada = (registrosServidor || []).some((registro: unknown) =>
          isRecord(registro) && isRecord(registro.payload) && registro.payload.offline_delivery_id === entrega.id);
        if (jaSincronizada) {
          setEntregasEpiPendentes(atual => atual.filter(item => item.id !== entrega.id));
          sincronizadas += 1;
          continue;
        }

        if (entrega.invoice && entrega.invoicePath && !entrega.invoiceUploaded) {
          const extensao = entrega.invoice.name.split(".").pop()?.toLowerCase() || "";
          const { error: uploadError } = await supabase.storage
            .from("previx-documents")
            .upload(entrega.invoicePath, entrega.invoice, {
              contentType: entrega.invoice.type || TIPOS_DOCUMENTOS[extensao],
              upsert: false,
            });
          if (uploadError) {
            const { data: arquivoExistente, error: arquivoConsultaError } = await supabase.storage
              .from("previx-documents")
              .createSignedUrl(entrega.invoicePath, 60);
            if (arquivoConsultaError || !arquivoExistente?.signedUrl) {
              setEntregasEpiPendentes(atual => atual.map(item => item.id === entrega.id
                ? { ...item, syncing: false, error: `Não foi possível sincronizar a nota fiscal: ${uploadError.message}` }
                : item));
              if (!navigator.onLine) {
                setEstaOnline(false);
                break;
              }
              continue;
            }
          }
          setEntregasEpiPendentes(atual => atual.map(item => item.id === entrega.id
            ? { ...item, invoiceUploaded: true }
            : item));
        }

        const { data: recordId, error: deliveryError } = await supabase.rpc("previx_create_epi_delivery", {
          p_company_id: entrega.companyId,
          p_employee_id: entrega.employeeId,
          p_employee_pin: "",
          p_payload: entrega.payload,
          p_hand_signature: entrega.signature,
          p_consent: true,
          p_biometric_token: null,
        });
        if (deliveryError || !recordId) {
          const { data: registrosApósFalha, error: consultaApósFalhaError } = await supabase.rpc("previx_list_records", {
            p_company_id: entrega.companyId,
            p_category: "epis",
          });
          const gravadaApesarDaFalha = !consultaApósFalhaError && (registrosApósFalha || []).some((registro: unknown) =>
            isRecord(registro) && isRecord(registro.payload) && registro.payload.offline_delivery_id === entrega.id);
          if (gravadaApesarDaFalha) {
            setEntregasEpiPendentes(atual => atual.filter(item => item.id !== entrega.id));
            sincronizadas += 1;
            continue;
          }
          setEntregasEpiPendentes(atual => atual.map(item => item.id === entrega.id
            ? {
              ...item,
              syncing: false,
              error: deliveryError
                ? `A entrega continua pendente: ${deliveryError.message}`
                : "O Supabase não confirmou o registro; a entrega continua pendente.",
            }
            : item));
          if (!navigator.onLine) {
            setEstaOnline(false);
            break;
          }
          continue;
        }

        setEntregasEpiPendentes(atual => atual.filter(item => item.id !== entrega.id));
        sincronizadas += 1;
      }
    } finally {
      sincronizacaoEpiPendenteEmAndamento.current = false;
    }

    if (sincronizadas > 0) {
      setMensagem(`${sincronizadas} entrega(s) de EPI offline sincronizada(s) com sucesso.`);
      void carregarRegistros(true);
    }
  }, [carregarRegistros, entregasEpiPendentes]);

  useEffect(() => {
    void carregarRegistros();
    return () => { requestId.current += 1; };
  }, [carregarRegistros]);
  useEffect(() => {
    const ficarOffline = () => {
      setEstaOnline(false);
      setMetodoConfirmacaoEpi("assinatura");
      setPinConfirmacao("");
      setPinVerificado(false);
      setWebAuthnToken("");
      setWebAuthnVerificadoEm("");
    };
    const ficarOnline = () => {
      setEstaOnline(true);
      void carregarRegistros(true);
      void sincronizarEntregasEpiPendentes();
    };
    setEstaOnline(navigator.onLine);
    window.addEventListener("offline", ficarOffline);
    window.addEventListener("online", ficarOnline);
    return () => {
      window.removeEventListener("offline", ficarOffline);
      window.removeEventListener("online", ficarOnline);
    };
  }, [carregarRegistros, sincronizarEntregasEpiPendentes]);
  useEffect(() => {
    if (entregasEpiPendentes.length === 0) return;
    const avisarAntesDeSair = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", avisarAntesDeSair);
    return () => window.removeEventListener("beforeunload", avisarAntesDeSair);
  }, [entregasEpiPendentes.length]);
  useEffect(() => {
    if (!empresaAtual) {
      empresaCompletaRef.current = null;
      return;
    }
    if (categoria === "inicio" || categoria === "empresas") {
      empresaCompletaRef.current = empresaAtual.id;
      return;
    }
    if (empresaCompletaRef.current !== empresaAtual.id) {
      empresaCompletaRef.current = empresaAtual.id;
      void carregarRegistros(true);
    }
  }, [carregarRegistros, categoria, empresaAtual]);

  const contagens = useMemo(() => ({
    funcionarios: registros.funcionarios.length,
    epis: registros.epis.length,
    exames: registros.exames.length,
    riscos: registros.riscos.length,
    examesVencidos: registros.exames.filter(item => item.data && item.data < dataHoje() && !/realizad|apto/i.test(item.resultado || "")).length,
    examesRealizados: registros.exames.filter(item => /realizad|apto/i.test(item.resultado || "")).length,
    totalFinanceiro: registros.financeiro.reduce((soma, item) => soma + (Number(String(item.valor || "0").replace(",", ".")) || 0), 0),
    totalRecebido: registros.financeiro.filter(item => /pago/i.test(item.status || "")).reduce((soma, item) => soma + (Number(String(item.valor || "0").replace(",", ".")) || 0), 0),
  }), [registros]);

  const avisosPrazo = useMemo(() => {
    if (!empresaAtual) return [];
    const avisos: AvisoPrazo[] = [];
    const adicionarAvisos = (
      categoriaAviso: Categoria,
      itens: Registro[],
      obterPrazo: (item: Registro) => { data: unknown; titulo: string; detalhe: string } | null,
    ) => {
      itens.forEach(item => {
        if (item.company_id !== empresaAtual.id) return;
        const prazo = obterPrazo(item);
        if (!prazo) return;
        const dias = diasAteData(prazo.data);
        if (dias === null || dias > 30) return;
        avisos.push({
          id: `${categoriaAviso}-${item.id}`,
          categoria: categoriaAviso,
          titulo: prazo.titulo,
          detalhe: prazo.detalhe,
          data: String(prazo.data).slice(0, 10),
          dias,
        });
      });
    };

    adicionarAvisos("extintores", registros.extintores, item => ({
      data: item.proxima_recarga,
      titulo: `Prazo de extintor · ${item.localizacao || "local não informado"}`,
      detalhe: `Próxima recarga: ${formatarData(String(item.proxima_recarga || ""))}`,
    }));
    adicionarAvisos("epis", registros.epis, item => {
      if (!item.validade) return null;
      return {
        data: item.validade,
        titulo: `Validade de EPI · ${item.nome || "EPI sem nome"}`,
        detalhe: `${item.funcionario || "Funcionário não informado"} · Validade: ${formatarData(String(item.validade))}`,
      };
    });
    adicionarAvisos("documentos", registros.documentos, item => ({
      data: item.vencimento,
      titulo: `Documento · ${item.titulo || "sem título"}`,
      detalhe: `Vencimento: ${formatarData(String(item.vencimento || ""))}`,
    }));
    adicionarAvisos("exames", registros.exames, item => {
      const estado = `${item.status || ""} ${item.resultado || ""}`;
      if (/realizad|apto|inapto|conclu|cancel/i.test(estado)) return null;
      return {
        data: item.data,
        titulo: "Prazo de exame ocupacional",
        detalhe: `Data prevista: ${formatarData(String(item.data || ""))}`,
      };
    });
    adicionarAvisos("inspecoes", registros.inspecoes, item => {
      if (/conclu|cancel/i.test(String(item.status || ""))) return null;
      return {
        data: item.data,
        titulo: `Inspeção · ${item.titulo || "atividade programada"}`,
        detalhe: `Data prevista: ${formatarData(String(item.data || ""))}`,
      };
    });
    if (ehAdm) {
      adicionarAvisos("financeiro", registros.financeiro, item => {
        if (/pago|quitad/i.test(String(item.status || ""))) return null;
        return {
          data: item.vencimento,
          titulo: "Prazo financeiro",
          detalhe: `Vencimento: ${formatarData(String(item.vencimento || ""))}`,
        };
      });
    }
    return avisos.sort((a, b) => a.dias - b.dias || a.data.localeCompare(b.data));
  }, [ehAdm, empresaAtual, registros]);

  const extintoresDaEmpresa = registros.extintores.filter(item => item.company_id === empresaAtual?.id);
  const contagemExtintores = {
    vencidos: extintoresDaEmpresa.filter(item => statusPrazo(item.proxima_recarga) === "Vencido").length,
    aVencer: extintoresDaEmpresa.filter(item => statusPrazo(item.proxima_recarga) === "A vencer").length,
    emDia: extintoresDaEmpresa.filter(item => statusPrazo(item.proxima_recarga) === "Em dia").length,
  };

  const listaAtual = useMemo(() => {
    if (categoria === "inicio" || categoria === "empresas") return [];
    if (categoria === "funcionarios" && !busca.trim() && !listarTodosFuncionarios) return [];
    let lista = registros[categoria];
    if (busca.trim()) {
      const termo = busca.toLocaleLowerCase("pt-BR");
      lista = lista.filter(item => JSON.stringify(item).toLocaleLowerCase("pt-BR").includes(termo));
    }
    if (categoria === "documentos" && pastaAtual !== "Todas") {
      lista = lista.filter(item => (item.pasta || "Outros") === pastaAtual);
    }
    if (categoria === "funcionarios" && filtroSetor !== "Todos") {
      lista = lista.filter(item => (item.setor || "Outro") === filtroSetor);
    }
    if (categoria === "inspecoes" && filtroTipoInspecao !== "Todos") {
      lista = lista.filter(item => item.tipo_nr === filtroTipoInspecao);
    }
    if ((categoria === "extintores" || categoria === "documentos") && filtroStatus !== "Todos") {
      lista = lista.filter(item => {
        const vencimento = categoria === "extintores" ? item.proxima_recarga : item.vencimento;
        return statusPrazo(vencimento) === filtroStatus;
      });
    }
    return lista;
  }, [busca, categoria, filtroSetor, filtroTipoInspecao, filtroStatus, listarTodosFuncionarios, pastaAtual, registros]);

  function abrirNovo() {
    if (categoria === "inicio" || categoria === "empresas") return;
    setMensagemFuncionarioXml("");
    setArquivoDocumento(null);
    setArquivoNotaFiscalEpi(null);
    if (categoria === "epis") {
      setEntregaEpi({ employeeId: "", nome: "", ca: "", tipo: "", quantidade: "1", data_entrega: dataHoje(), validade: "" });
      setBuscaFuncionarioEpi("");
      setListaFuncionariosEpiAberta(false);
      setPinConfirmacao("");
      setMetodoConfirmacaoEpi(navigator.onLine ? "pin" : "assinatura");
      setNomeDigitadoAssinatura("");
      setConsentimento(false);
      setAssinaturaFeita(false);
      setPinVerificado(false);
      setWebAuthnToken("");
      setWebAuthnVerificadoEm("");
      setEditando(null);
      setModal(true);
      return;
    }
    if (categoria === "tecnico" && registros.tecnico[0]) {
      abrirEditar(registros.tecnico[0]);
      return;
    }
    setEditando(null);
    const valores: Record<string, any> = {};
    for (const campo of CAMPOS[categoria]) {
      if (campo.tipo === "date") valores[campo.chave] = dataHoje();
    }
    if (categoria === "financeiro") valores.status = "Pendente";
    if (categoria === "inspecoes") valores.status = "Pendente";
    if (categoria === "documentos") valores.pasta = "PGR";
    setForm(valores);
    if (categoria === "funcionarios") {
      setPinAutomatico(true);
      setPinManual("");
      setPinGerado(null);
    }
    setModal(true);
  }

  function abrirEditar(registro: Registro) {
    setEditando(registro);
    setArquivoDocumento(null);
    setForm(Object.fromEntries(CAMPOS[categoria as Categoria].map(campo => [campo.chave, registro[campo.chave] ?? ""])));
    setModal(true);
  }

  async function importarFuncionarioXml(arquivo: File | null) {
    if (!arquivo) return;
    setErro("");
    setMensagem("");
    setImportandoFuncionarioXml(true);
    try {
      if (!arquivo.name.toLowerCase().endsWith(".xml")) throw new Error("Selecione um arquivo XML do eSocial.");
      if (arquivo.size > MAX_ESOCIAL_XML_BYTES) throw new Error("O XML excede o limite de 5 MB.");
      const funcionario = parseEsocialS2200(await arquivo.text());
      const cpfImportado = funcionario.cpf.replace(/\D/g, "");
      const existente = registros.funcionarios.find(item => String(item.cpf || "").replace(/\D/g, "") === cpfImportado);
      if (existente) {
        throw new Error(`O CPF ${funcionario.cpf} já está cadastrado como ${existente.nome || "funcionário"}.`);
      }

      setCategoria("funcionarios");
      setEditando(null);
      setArquivoDocumento(null);
      setForm({
        nome: funcionario.nome,
        cpf: funcionario.cpf,
        cargo: funcionario.cargo,
        setor: "Outro",
        telefone: funcionario.telefone,
        admissao: funcionario.admissao,
      });
      setPinAutomatico(true);
      setPinManual("");
      setPinGerado(null);
      setFiltroSetor("Todos");
      setListarTodosFuncionarios(true);
      setModal(true);
      setMensagemFuncionarioXml("XML S-2200 validado. Revise os dados, escolha o setor e confirme o cadastro.");
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Não foi possível importar o XML S-2200.");
    } finally {
      setImportandoFuncionarioXml(false);
    }
  }

  async function importarCatXml(arquivo: File | null) {
    if (!arquivo) return;
    setErro("");
    setMensagemCatXml("");
    setArquivoCatXml(null);
    setCatXmlArquivado(false);
    try {
      if (!arquivo.name.toLowerCase().endsWith(".xml")) throw new Error("Selecione um arquivo XML do eSocial.");
      if (arquivo.size > MAX_ESOCIAL_XML_BYTES) throw new Error("O XML excede o limite de 5 MB.");
      const acidente = parseEsocialS2210(await arquivo.text());
      const cpfImportado = acidente.cpf.replace(/\D/g, "");
      const funcionario = registros.funcionarios.find(item => String(item.cpf || "").replace(/\D/g, "") === cpfImportado);
      setCatForm({
        ...novoFormularioCAT(),
        ...acidente,
        funcionarioId: funcionario?.id || "",
        nome: funcionario?.nome || "",
        cpf: acidente.cpf,
        cargo: funcionario?.cargo || "",
        setor: funcionario?.setor || "",
        dataAdmissao: funcionario?.admissao || "",
      });
      setArquivoCatXml(arquivo);
      setMensagemCatXml("XML S-2210 importado. Revise os campos e confirme os códigos antes de gerar a minuta.");
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Não foi possível importar o XML S-2210.");
    }
  }

  async function salvarXmlCatEmDocumentos() {
    if (!empresaAtual) {
      setErro("Selecione uma empresa antes de arquivar o XML da CAT.");
      return;
    }
    if (!arquivoCatXml) {
      setErro("Importe um XML S-2210 válido antes de arquivar.");
      return;
    }
    if (!verificarConexaoParaAlterar()) return;

    setArquivandoCatXml(true);
    setErro("");
    setMensagemCatXml("");
    const arquivoPath = `${empresaAtual.id}/${crypto.randomUUID()}.xml`;
    try {
      const { error: uploadError } = await supabase.storage
        .from("previx-documents")
        .upload(arquivoPath, arquivoCatXml, {
          contentType: arquivoCatXml.type || "application/xml",
          upsert: false,
        });
      if (uploadError) {
        setErro(`Não foi possível enviar o XML: ${uploadError.message}. Verifique se a migration de documentos foi aplicada.`);
        return;
      }

      const { data: recordId, error: recordError } = await supabase.rpc("previx_create_record", {
        p_company_id: empresaAtual.id,
        p_category: "documentos",
        p_payload: {
          titulo: `eSocial CAT S-2210 - ${catForm.nome || catForm.cpf || "Trabalhador"}`,
          pasta: "Outros",
          vencimento: null,
          empresa: empresaAtual.nome,
          arquivo: arquivoCatXml.name,
          arquivo_path: arquivoPath,
          arquivo_tipo: arquivoCatXml.type || "application/xml",
          arquivo_tamanho: arquivoCatXml.size,
        },
      });

      if (recordError || typeof recordId !== "string" || !recordId) {
        const { error: cleanupError } = await supabase.storage.from("previx-documents").remove([arquivoPath]);
        const detalheLimpeza = cleanupError ? ` O XML enviado também não pôde ser removido: ${cleanupError.message}` : "";
        setErro(`Não foi possível registrar o XML em Documentos${recordError ? `: ${recordError.message}` : "."}${detalheLimpeza}`);
        return;
      }

      setCatXmlArquivado(true);
      setMensagemCatXml("XML original arquivado em Documentos > Outros.");
      await carregarRegistros();
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Não foi possível arquivar o XML S-2210.");
    } finally {
      setArquivandoCatXml(false);
    }
  }

  function verificarConexaoParaAlterar() {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setEstaOnline(false);
      setErro("Sem conexão com a internet. Alterações não podem ser salvas no modo offline.");
      return false;
    }
    return true;
  }

  function sairComSeguranca() {
    if (entregasEpiPendentes.length > 0) {
      setErro("Há entregas de EPI aguardando sincronização. Conecte-se e sincronize antes de sair.");
      return;
    }
    onSair();
  }

  async function salvarRegistro(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verificarConexaoParaAlterar()) return;
    if (!empresaAtual || categoria === "inicio" || categoria === "empresas") return;
    setSalvando(true);
    setErro("");
    setMensagem("");
    const camposForm = Object.fromEntries(
      Object.entries(form).filter(([, valor]) => valor !== "" && valor !== undefined && valor !== null),
    );
    const payload: Record<string, any> = categoria === "exames" && editando
      ? {
          ...editando,
          id: undefined,
          company_id: undefined,
          created_at: undefined,
          ...camposForm,
          funcionario: editando.funcionario || editando.nome,
          cpf: editando.cpf,
          status: camposForm.status || editando.status || "Agendado",
          empresa: empresaAtual.nome,
        }
      : { ...camposForm, empresa: empresaAtual.nome };
    if (categoria === "funcionarios" && !editando) {
      const pin = pinAutomatico ? gerarPin() : pinManual.trim();
      if (!/^\d{4}$/.test(pin)) {
        setErro("O PIN precisa ter exatamente quatro dígitos.");
        setSalvando(false);
        return;
      }
      const { data: employeeId, error } = await supabase.rpc("previx_create_record", {
        p_company_id: empresaAtual.id,
        p_category: "funcionarios",
        p_payload: { ...payload, pin },
      });
      if (error || typeof employeeId !== "string" || !employeeId) {
        setErro(`Não foi possível cadastrar o funcionário${error
          ? `: ${error.message}`
          : ": o Supabase não retornou o ID. Aplique a migration previx_create_record_returns_id no projeto Supabase."}`);
        setSalvando(false);
        return;
      }
      setPinGerado({ nome: String(payload.nome || "Funcionário"), pin });
      setModal(false);
      setForm({});
      setBusca("");
      setFiltroSetor("Todos");
      setListarTodosFuncionarios(false);
      const registrosAtualizados = await carregarRegistros();
      if (!registrosAtualizados?.funcionarios.some(registro => registro.id === employeeId)) {
        setErro("O Supabase confirmou o cadastro, mas o funcionário não apareceu na lista atualizada. Não tente cadastrar novamente antes de atualizar a lista.");
      } else {
        setMensagem("Funcionário cadastrado. Guarde o PIN: ele será exibido somente agora.");
      }
      setSalvando(false);
      return;
    }
    let novoArquivoPath: string | null = null;
    if (categoria === "documentos" && arquivoDocumento) {
      const extensao = arquivoDocumento.name.split(".").pop()?.toLowerCase() || "";
      if (!EXTENSOES_DOCUMENTOS.includes(extensao) || arquivoDocumento.size > 20 * 1024 * 1024) {
        setErro("Selecione PDF, imagem, Word ou Excel de até 20 MB.");
        setSalvando(false);
        return;
      }
      novoArquivoPath = `${empresaAtual.id}/${crypto.randomUUID()}.${extensao}`;
      const { error: uploadError } = await supabase.storage
        .from("previx-documents")
        .upload(novoArquivoPath, arquivoDocumento, { contentType: arquivoDocumento.type || TIPOS_DOCUMENTOS[extensao], upsert: false });
      if (uploadError) {
        setErro(`Não foi possível enviar o documento: ${uploadError.message}. Verifique se a migration de documentos foi aplicada.`);
        setSalvando(false);
        return;
      }
      payload.arquivo = arquivoDocumento.name;
      payload.arquivo_path = novoArquivoPath;
      payload.arquivo_tipo = arquivoDocumento.type;
      payload.arquivo_tamanho = arquivoDocumento.size;
    } else if (categoria === "documentos" && editando?.arquivo_path) {
      payload.arquivo = editando.arquivo;
      payload.arquivo_path = editando.arquivo_path;
      payload.arquivo_tipo = editando.arquivo_tipo;
      payload.arquivo_tamanho = editando.arquivo_tamanho;
    }
    let resultado: { data: any; error: any };
    if (editando) {
      resultado = await supabase.rpc("previx_update_record", {
        p_company_id: empresaAtual.id,
        p_record_id: editando.id,
        p_payload: payload,
      });
    } else {
      resultado = await supabase.rpc("previx_create_record", {
        p_company_id: empresaAtual.id,
        p_category: categoria,
        p_payload: payload,
      });
    }
    const recordId = editando
      ? resultado.data === true ? editando.id : ""
      : typeof resultado.data === "string" ? resultado.data : "";
    if (resultado.error || !recordId) {
      let falhaLimpeza = "";
      if (novoArquivoPath) {
        const { error: cleanupError } = await supabase.storage.from("previx-documents").remove([novoArquivoPath]);
        if (cleanupError) falhaLimpeza = ` O arquivo enviado também não pôde ser removido: ${cleanupError.message}`;
      }
      const detalheFalha = resultado.error
        ? `: ${resultado.error.message}`
        : editando
          ? ": registro não encontrado ou não autorizado."
          : ": o Supabase não retornou o ID. Aplique a migration previx_create_record_returns_id no projeto Supabase.";
      setErro(`Não foi possível salvar${detalheFalha}${falhaLimpeza}`);
    } else {
      if (novoArquivoPath && editando?.arquivo_path) {
        const { error: cleanupError } = await supabase.storage.from("previx-documents").remove([editando.arquivo_path]);
        if (cleanupError) setErro(`Documento salvo, mas o arquivo anterior não pôde ser removido: ${cleanupError.message}`);
      }
      setModal(false);
      setForm({});
      setEditando(null);
      setArquivoDocumento(null);
      const registrosAtualizados = await carregarRegistros();
      if (!registrosAtualizados?.[categoria as Categoria].some(registro => registro.id === recordId)) {
        setErro("O Supabase confirmou a gravação, mas o registro não apareceu na lista atualizada. Não repita o cadastro antes de atualizar a lista.");
      } else {
        setMensagem("Salvo com sucesso.");
      }
    }
    setSalvando(false);
  }

  async function confirmarAgendamentoExame() {
    if (!verificarConexaoParaAlterar()) return;
    const funcionario = registros.funcionarios.find(item => item.id === funcionarioExameId);
    const clinica = registros.clinicas.find(item => item.id === clinicaExameId) || registros.clinicas[0];
    if (!empresaAtual || !funcionario || !clinica || tiposExameSelecionados.length === 0) {
      setErro("Selecione um funcionário, uma clínica parceira e pelo menos um tipo de exame.");
      return;
    }

    setSalvando(true);
    setErro("");
    setMensagem("");
    const resultados = await Promise.all(tiposExameSelecionados.map(tipo => supabase.rpc("previx_create_record", {
      p_company_id: empresaAtual.id,
      p_category: "exames",
      p_payload: {
        nome: funcionario.nome,
        funcionario: funcionario.nome,
        cpf: funcionario.cpf || "",
        tipo,
        data: diaExameSelecionado,
        resultado: "Aguardando",
        clinica: clinica.nome,
        clinica_id: clinica.id,
        empresa: empresaAtual.nome,
        status: "Agendado",
      },
    })));

    const falha = resultados.find(resultado => resultado.error || typeof resultado.data !== "string" || !resultado.data);
    if (falha) {
      await carregarRegistros();
      setErro(`Não foi possível concluir todos os agendamentos: ${falha.error?.message || "o Supabase não retornou o identificador do registro."} Verifique a lista antes de tentar novamente.`);
      setSalvando(false);
      return;
    }

    const idsCriados = resultados.map(resultado => resultado.data as string);
    setFuncionarioExameId("");
    setBuscaFuncionarioExame("");
    setTiposExameSelecionados([]);
    const registrosAtualizados = await carregarRegistros();
    if (!registrosAtualizados || !idsCriados.every(id => registrosAtualizados.exames.some(registro => registro.id === id))) {
      setErro("O Supabase confirmou o agendamento, mas os exames não apareceram na lista atualizada. Atualize a lista antes de tentar novamente.");
    } else {
      setMensagem(`✅ Agendado! ${funcionario.nome} • ${clinica.nome} • ${formatarData(diaExameSelecionado)}`);
    }
    setSalvando(false);
  }

  function limparAssinatura() {
    const canvas = assinaturaCanvas.current;
    if (canvas) canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    setAssinaturaFeita(false);
  }

  async function verificarPinEntrega() {
    const funcionario = registros.funcionarios.find(item => item.id === entregaEpi.employeeId);
    if (!empresaAtual || !funcionario || !/^\d{4}$/.test(pinConfirmacao)) {
      setErro("Selecione o funcionário e informe o PIN de quatro dígitos.");
      return;
    }
    setVerificandoPin(true);
    setErro("");
    setPinVerificado(false);
    setWebAuthnToken("");
    setWebAuthnVerificadoEm("");
    const { data, error } = await supabase.rpc("previx_verify_employee_pin", {
      p_company_id: empresaAtual.id,
      p_employee_id: funcionario.id,
      p_pin: pinConfirmacao,
    });
    if (error) setErro(`Não foi possível verificar o PIN: ${error.message}`);
    else if (data !== true) setErro("PIN incorreto ou temporariamente bloqueado.");
    else setPinVerificado(true);
    setVerificandoPin(false);
  }

  async function coletarAutenticador() {
    const funcionario = registros.funcionarios.find(item => item.id === entregaEpi.employeeId);
    if (!empresaAtual || !funcionario) {
      setErro("Selecione o funcionário antes de autenticar o dispositivo.");
      return;
    }
    if (!window.isSecureContext || !navigator.credentials) {
      setErro("Este navegador não oferece WebAuthn seguro. Use o domínio HTTPS do painel em um dispositivo compatível.");
      return;
    }

    setColetandoBiometria(true);
    setErro("");
    try {
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !session) throw new Error("Sessão expirada. Entre novamente no PREVIX.");

      const pinParaCadastro = pinConfirmacao.trim();
      const optionsResponse = await fetch("/api/webauthn/options", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          companyId: empresaAtual.id,
          employeeId: funcionario.id,
          ...(pinParaCadastro ? { pin: pinParaCadastro } : {}),
        }),
      });
      const optionsResult = await optionsResponse.json();
      if (!optionsResponse.ok) throw new Error(optionsResult.error || "Não foi possível iniciar o autenticador.");

      const credential = optionsResult.purpose === "registration"
        ? await startRegistration({ optionsJSON: optionsResult.options })
        : await startAuthentication({ optionsJSON: optionsResult.options });
      const verificationResponse = await fetch("/api/webauthn/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          companyId: empresaAtual.id,
          employeeId: funcionario.id,
          challengeId: optionsResult.challengeId,
          response: credential,
        }),
      });
      const verification = await verificationResponse.json();
      if (!verificationResponse.ok || verification.verified !== true || typeof verification.token !== "string") {
        throw new Error(verification.error || "O servidor não confirmou o autenticador.");
      }
      setWebAuthnToken(verification.token);
      setWebAuthnVerificadoEm(verification.verifiedAt);
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Não foi possível verificar o autenticador.");
    } finally {
      setColetandoBiometria(false);
    }
  }

  function iniciarAssinatura(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = assinaturaCanvas.current;
    if (!canvas) return;
    desenhandoAssinatura.current = true;
    canvas.setPointerCapture(event.pointerId);
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.beginPath();
    ctx.moveTo((event.clientX - rect.left) * canvas.width / rect.width, (event.clientY - rect.top) * canvas.height / rect.height);
  }

  function desenharAssinatura(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = assinaturaCanvas.current;
    if (!canvas || !desenhandoAssinatura.current) return;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#0f172a";
    ctx.lineTo((event.clientX - rect.left) * canvas.width / rect.width, (event.clientY - rect.top) * canvas.height / rect.height);
    ctx.stroke();
    setAssinaturaFeita(true);
  }

  async function salvarEntregaEpi(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const temConexao = typeof navigator === "undefined" || navigator.onLine;
    if (!temConexao) setEstaOnline(false);
    if (!empresaAtual) return;
    const funcionario = registros.funcionarios.find(item => item.id === entregaEpi.employeeId);
    if (!funcionario) {
      setErro("Selecione um funcionário cadastrado nesta empresa.");
      return;
    }
    if (!entregaEpi.nome.trim()) {
      setErro("Informe o EPI entregue.");
      return;
    }
    if (!temConexao && metodoConfirmacaoEpi !== "assinatura") {
      setErro("Sem internet, a entrega só pode ser registrada com assinatura manuscrita e confirmação de recebimento.");
      return;
    }
    if (metodoConfirmacaoEpi === "pin" && !pinVerificado) {
      setErro("Verifique o PIN do funcionário antes de continuar.");
      return;
    }
    if (metodoConfirmacaoEpi === "webauthn" && !webAuthnToken) {
      setErro("Conclua a autenticação local do dispositivo antes de continuar.");
      return;
    }
    if (metodoConfirmacaoEpi === "assinatura"
      && (!assinaturaFeita || nomeDigitadoAssinatura.trim().toLocaleLowerCase("pt-BR") !== funcionario.nome.trim().toLocaleLowerCase("pt-BR"))) {
      setErro("O funcionário deve assinar e digitar o próprio nome completo como está cadastrado.");
      return;
    }
    if (!consentimento) {
      setErro("O funcionário precisa confirmar o recebimento do EPI.");
      return;
    }

    setSalvando(true);
    setErro("");
    setMensagem("");

    const imagemAssinatura = metodoConfirmacaoEpi === "assinatura"
      ? assinaturaCanvas.current?.toDataURL("image/png")
      : undefined;
    let arquivoNotaFiscalPath: string | null = null;
    if (arquivoNotaFiscalEpi) {
      const extensao = arquivoNotaFiscalEpi.name.split(".").pop()?.toLowerCase() || "";
      if (!EXTENSOES_DOCUMENTOS.includes(extensao) || arquivoNotaFiscalEpi.size > 20 * 1024 * 1024) {
        setErro("Selecione uma nota fiscal em PDF, imagem, Word ou Excel de até 20 MB.");
        setSalvando(false);
        return;
      }
      arquivoNotaFiscalPath = `${empresaAtual.id}/${crypto.randomUUID()}.${extensao}`;
    }
    const entregaOfflineId = temConexao ? null : crypto.randomUUID();
    const payload = {
      nome: entregaEpi.nome.trim(),
      ca: entregaEpi.ca.trim(),
      tipo: entregaEpi.tipo.trim(),
      quantidade: Math.max(1, Number(entregaEpi.quantidade) || 1),
      data_entrega: entregaEpi.data_entrega || dataHoje(),
      validade: entregaEpi.validade || null,
      funcionario: funcionario.nome,
      empresa_id: empresaAtual.id,
      empresa: empresaAtual.nome,
      ...(entregaOfflineId ? {
        offline_delivery_id: entregaOfflineId,
        offline_registrado_em: new Date().toISOString(),
      } : {}),
      metodoConfirmacao: metodoConfirmacaoEpi,
      nomeDigitado: metodoConfirmacaoEpi === "assinatura" ? nomeDigitadoAssinatura.trim() : undefined,
      pinVerificado: metodoConfirmacaoEpi === "pin",
      ...(metodoConfirmacaoEpi === "webauthn" ? { biometria: { metodo: "WebAuthn", verificado_em: webAuthnVerificadoEm } } : {}),
      ...(imagemAssinatura ? { assinaturaImg: imagemAssinatura } : {}),
      ...(arquivoNotaFiscalEpi && arquivoNotaFiscalPath ? {
        arquivo: arquivoNotaFiscalEpi.name,
        arquivo_path: arquivoNotaFiscalPath,
        arquivo_tipo: arquivoNotaFiscalEpi.type || TIPOS_DOCUMENTOS[arquivoNotaFiscalEpi.name.split(".").pop()?.toLowerCase() || ""],
        arquivo_tamanho: arquivoNotaFiscalEpi.size,
      } : {}),
    };
    if (!temConexao) {
      if (!entregaOfflineId || !imagemAssinatura) {
        setErro("Não foi possível capturar a assinatura para a fila offline. Assine novamente antes de continuar.");
        setSalvando(false);
        return;
      }
      setEntregasEpiPendentes(atual => [...atual, {
        id: entregaOfflineId,
        companyId: empresaAtual.id,
        employeeId: funcionario.id,
        payload,
        signature: imagemAssinatura,
        invoice: arquivoNotaFiscalEpi,
        invoicePath: arquivoNotaFiscalPath,
        invoiceUploaded: false,
        syncing: false,
      }]);
      setModal(false);
      setPinConfirmacao("");
      setArquivoNotaFiscalEpi(null);
      setNomeDigitadoAssinatura("");
      setConsentimento(false);
      setAssinaturaFeita(false);
      setPinVerificado(false);
      setWebAuthnToken("");
      setWebAuthnVerificadoEm("");
      setMensagem(`Entrega de ${entregaEpi.nome.trim()} para ${funcionario.nome} guardada temporariamente. Ela será sincronizada quando a internet voltar; mantenha esta página aberta.`);
      setSalvando(false);
      return;
    }
    if (arquivoNotaFiscalEpi && arquivoNotaFiscalPath) {
      const extensao = arquivoNotaFiscalEpi.name.split(".").pop()?.toLowerCase() || "";
      const { error: uploadError } = await supabase.storage
        .from("previx-documents")
        .upload(arquivoNotaFiscalPath, arquivoNotaFiscalEpi, {
          contentType: arquivoNotaFiscalEpi.type || TIPOS_DOCUMENTOS[extensao],
          upsert: false,
        });
      if (uploadError) {
        setErro(`Não foi possível anexar a nota fiscal: ${uploadError.message}. Verifique se a migration de documentos foi aplicada.`);
        setSalvando(false);
        return;
      }
    }
    const { data: recordId, error } = await supabase.rpc("previx_create_epi_delivery", {
      p_company_id: empresaAtual.id,
      p_employee_id: funcionario.id,
      p_employee_pin: metodoConfirmacaoEpi === "pin" ? pinConfirmacao.trim() : "",
      p_payload: payload,
      p_hand_signature: imagemAssinatura || null,
      p_consent: consentimento,
      p_biometric_token: metodoConfirmacaoEpi === "webauthn" ? webAuthnToken : null,
    });
    if (error) {
      let falhaLimpeza = "";
      if (arquivoNotaFiscalPath) {
        const { error: cleanupError } = await supabase.storage.from("previx-documents").remove([arquivoNotaFiscalPath]);
        if (cleanupError) falhaLimpeza = ` A nota fiscal enviada também não pôde ser removida: ${cleanupError.message}`;
      }
      setErro(`Não foi possível registrar a entrega: ${error.message}.${falhaLimpeza}`);
      setSalvando(false);
      return;
    }
    if (!recordId) {
      let falhaLimpeza = "";
      if (arquivoNotaFiscalPath) {
        const { error: cleanupError } = await supabase.storage.from("previx-documents").remove([arquivoNotaFiscalPath]);
        if (cleanupError) falhaLimpeza = ` A nota fiscal enviada também não pôde ser removida: ${cleanupError.message}`;
      }
      setErro(`A validação não foi aceita; a entrega não foi registrada.${falhaLimpeza}`);
      setSalvando(false);
      return;
    }
    setModal(false);
    setPinConfirmacao("");
    setArquivoNotaFiscalEpi(null);
    setNomeDigitadoAssinatura("");
    setConsentimento(false);
    setAssinaturaFeita(false);
    setPinVerificado(false);
    setWebAuthnToken("");
    setWebAuthnVerificadoEm("");
    const registrosAtualizados = await carregarRegistros();
    if (!registrosAtualizados?.epis.some(registro => registro.id === recordId)) {
      setErro("O Supabase confirmou a entrega, mas ela não apareceu na lista atualizada. Não repita o registro antes de atualizar a lista.");
    } else {
      const metodoUsado = metodoConfirmacaoEpi === "pin" ? "PIN" : metodoConfirmacaoEpi === "webauthn" ? "autenticador do dispositivo" : "assinatura manuscrita";
      setMensagem(`Entrega registrada para ${funcionario.nome} com validação por ${metodoUsado}.`);
    }
    setSalvando(false);
  }

  async function excluirRegistro(registro: Registro) {
    if (!verificarConexaoParaAlterar()) return;
    if (!empresaAtual || categoria === "inicio" || categoria === "empresas") return;
    if (!window.confirm(`Excluir "${registro.nome || registro.titulo || registro.descricao || "este registro"}"?`)) return;
    const { data, error } = await supabase.rpc("previx_delete_record", {
      p_company_id: empresaAtual.id,
      p_record_id: registro.id,
    });
    if (error || data !== true) {
      setErro(`Não foi possível excluir${error ? `: ${error.message}` : ": registro não encontrado ou não autorizado."}`);
      return;
    }
    if (typeof registro.arquivo_path === "string") {
      const { error: storageError } = await supabase.storage.from("previx-documents").remove([registro.arquivo_path]);
      if (storageError) {
        setErro(`Registro excluído, mas o documento ${registro.arquivo || "anexado"} não pôde ser removido: ${storageError.message}`);
      }
    }
    setMensagem("Registro excluído.");
    await carregarRegistros();
  }

  async function abrirDocumento(registro: Registro) {
    if (!empresaAtual || typeof registro.arquivo_path !== "string" || !registro.arquivo_path.startsWith(`${empresaAtual.id}/`)) {
      setErro("O documento não possui um caminho válido para esta empresa.");
      return;
    }
    const { data, error } = await supabase.storage.from("previx-documents").createSignedUrl(registro.arquivo_path, 60);
    if (error || !data?.signedUrl) {
      setErro(`Não foi possível abrir o documento: ${error?.message || "link protegido indisponível."}`);
      return;
    }
    const link = document.createElement("a");
    link.href = data.signedUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.click();
  }

  function gerarSenhaAleatoria() {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function gerarSenhaEmpresa() {
    setEmpresaForm(atual => ({ ...atual, senha: gerarSenhaAleatoria() }));
  }

  function editarEmpresa(empresa: Empresa) {
    setEmpresaEdicaoId(empresa.id);
    setTipoCadastroEmpresa("empresa");
    setEmpresasAutonomoSelecionadas([]);
    setEmpresaLoginManual(true);
    setEmpresaSenhaVisivel(false);
    setErroCadastroEmpresa("");
    setMensagemEmpresa("");
    setEmpresaForm({
      nome: empresa.nome,
      cnpj: empresa.cnpj || "",
      responsavel: empresa.responsavel || "",
      telefone: empresa.telefone || "",
      email: empresa.email || "",
      login: empresa.login || "",
      senha: "",
      status: empresa.status || "Ativa",
    });
    window.requestAnimationFrame(() => formularioEmpresaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  function cancelarEdicaoEmpresa() {
    setEmpresaEdicaoId("");
    setTipoCadastroEmpresa("empresa");
    setEmpresasAutonomoSelecionadas([]);
    setEmpresaLoginManual(false);
    setEmpresaSenhaVisivel(false);
    setEmpresaForm({ nome: "", cnpj: "", responsavel: "", telefone: "", email: "", login: "", senha: "", status: "Ativa" });
  }

  async function salvarEmpresa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verificarConexaoParaAlterar()) return;
    const criandoAutonomo = !empresaEdicaoId && tipoCadastroEmpresa === "autonomo";
    if (criandoAutonomo && empresasAutonomoSelecionadas.length === 0) {
      setErroCadastroEmpresa("Selecione pelo menos um cliente atendido pelo profissional.");
      return;
    }
    setErro("");
    setMensagem("");
    setErroCadastroEmpresa("");
    setErroExclusaoEmpresa("");
    setMensagemEmpresa("");
    setAcessoTemporarioEmpresa(null);
    setAcessoInicialAutonomo(null);
    setSalvandoEmpresa(true);
    const login = (empresaForm.login || empresaForm.nome)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "")
      .slice(0, 40);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) throw new Error(`Não foi possível validar a sessão administrativa: ${sessionError?.message || "sessão ausente."}`);
      const response = await fetch("/api/admin/companies", {
        method: empresaEdicaoId ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify(criandoAutonomo
          ? {
            tipo: "autonomo",
            nome: empresaForm.nome,
            email: empresaForm.email,
            senha: empresaForm.senha,
            empresaIds: empresasAutonomoSelecionadas,
          }
          : { ...empresaForm, login, id: empresaEdicaoId || undefined }),
      });
      const result = await lerRespostaApi(response);
      if (criandoAutonomo) {
        if (!isRecord(result.autonomo) || typeof result.autonomo.nome !== "string" || typeof result.autonomo.email !== "string") {
          throw new Error("A API não confirmou o cadastro do profissional autônomo.");
        }
        setAcessoInicialAutonomo({
          login: result.autonomo.email,
          email: result.autonomo.email,
          senha: empresaForm.senha,
        });
        setMensagemEmpresa(`Profissional autônomo "${result.autonomo.nome}" cadastrado. Copie os dados de acesso antes de fechar este aviso.`);
        await carregarAutonomos();
        cancelarEdicaoEmpresa();
        return;
      }
      if (!isEmpresa(result.company)) throw new Error("A API não confirmou a empresa cadastrada.");
      const savedCompany = result.company;
      const isCreation = !empresaEdicaoId;
      if (isCreation || empresaForm.senha) {
        setAcessoTemporarioEmpresa({
          login,
          email: empresaForm.email,
          senha: empresaForm.senha,
          tipo: isCreation ? "criada" : "redefinida",
          categoria: "empresa",
        });
      }
      setEmpresas(atual => isCreation
        ? [...atual, savedCompany].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"))
        : atual.map(item => item.id === savedCompany.id ? savedCompany : item));
      if (isCreation) {
        setEmpresaAtual(savedCompany);
        setBuscaEmpresas("");
      }
      setMensagemEmpresa(isCreation
        ? `Empresa "${savedCompany.nome}" cadastrada. Copie os dados de acesso antes de fechar este aviso.`
        : empresaForm.senha
          ? `Senha de "${savedCompany.nome}" redefinida. Copie a nova senha agora; ela não será exibida novamente.`
          : result.authAccountMissing === true
          ? `Empresa "${savedCompany.nome}" atualizada, mas a conta de acesso não existe. Informe uma nova senha ao editar para recriar o login.`
          : `Empresa "${savedCompany.nome}" atualizada. A senha não é armazenada nem exibida; use o campo de senha para redefini-la.`);
      cancelarEdicaoEmpresa();
    } catch (error) {
      setErroCadastroEmpresa(`Não foi possível ${empresaEdicaoId ? "atualizar" : "cadastrar"} a empresa: ${error instanceof Error ? error.message : "falha inesperada."}`);
    } finally {
      setSalvandoEmpresa(false);
    }
  }

  async function salvarEmpresaConsultoria(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verificarConexaoParaAlterar()) return;
    setErro("");
    setMensagem("");
    setMensagemEmpresa("");
    setAcessoTemporarioEmpresa(null);
    if (empresaClienteForm.email.trim().toLowerCase() === usuario.email.trim().toLowerCase()) {
      setErro("Esse e-mail já é usado pela sua conta de autônomo. Informe um e-mail exclusivo para o cliente.");
      return;
    }
    setSalvandoEmpresa(true);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) {
        throw new Error(`Não foi possível validar a sessão: ${sessionError?.message || "sessão ausente."}`);
      }
      const response = await fetch("/api/admin/companies", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({ tipo: "empresa_consultoria", ...empresaClienteForm }),
      });
      const result = await lerRespostaApi(response);
      if (!isEmpresa(result.company)) throw new Error("A API não confirmou o cadastro da empresa atendida.");
      const company = result.company;
      setEmpresas(atual => [...atual.filter(item => item.id !== company.id), company].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")));
      setEmpresaAtual(company);
      setAcessoTemporarioEmpresa({
        login: empresaClienteForm.email,
        email: empresaClienteForm.email,
        senha: empresaClienteForm.senha,
        tipo: "criada",
        categoria: "empresa",
      });
      setMensagemEmpresa(`Empresa "${company.nome}" cadastrada. Copie os dados de acesso antes de fechar este aviso.`);
      setEmpresaClienteForm({ nome: "", cnpj: "", responsavel: "", telefone: "", email: "", senha: "" });
    } catch (error) {
      setErro(`Não foi possível cadastrar a empresa atendida: ${error instanceof Error ? error.message : "falha inesperada."}`);
    } finally {
      setSalvandoEmpresa(false);
    }
  }

  async function excluirEmpresa(empresa: Empresa) {
    if (!verificarConexaoParaAlterar()) return;
    if (!window.confirm(`Excluir a empresa "${empresa.nome}", o acesso de login e todos os registros associados? Esta ação não pode ser desfeita.`)) return;
    setErro("");
    setMensagem("");
    setErroCadastroEmpresa("");
    setErroExclusaoEmpresa("");
    setMensagemEmpresa("");
    setEmpresaExcluindoId(empresa.id);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) {
        throw new Error(`Não foi possível validar a sessão administrativa: ${sessionError?.message || "sessão ausente."}`);
      }
      const response = await fetch("/api/admin/companies", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({ id: empresa.id }),
      });
      const result = await lerRespostaApi(response);
      if (result.deleted !== true) throw new Error("A API não confirmou a exclusão da empresa.");
      setEmpresas(atual => atual.filter(item => item.id !== empresa.id));
      if (empresaAtual?.id === empresa.id) setEmpresaAtual(empresas.find(item => item.id !== empresa.id) || null);
      if (empresaEdicaoId === empresa.id) cancelarEdicaoEmpresa();
      setMensagemEmpresa(`Empresa "${empresa.nome}" e os registros associados foram excluídos.`);
    } catch (error) {
      setErroExclusaoEmpresa(`Não foi possível excluir a empresa: ${error instanceof Error ? error.message : "falha inesperada."}`);
    } finally {
      setEmpresaExcluindoId("");
    }
  }

  async function atualizarAcessoEmpresa(empresa: Empresa, accessAction: "block" | "unblock", motivo = "") {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setErroAcessoEmpresa("Sem conexão com a internet. Tente novamente quando estiver online.");
      return;
    }
    setErroAcessoEmpresa("");
    setMensagemEmpresa("");
    setEmpresaAcessoSalvandoId(empresa.id);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) {
        throw new Error(`Não foi possível validar a sessão administrativa: ${sessionError?.message || "sessão ausente."}`);
      }
      const response = await fetch("/api/admin/companies", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({ id: empresa.id, accessAction, motivo_bloqueio: motivo }),
      });
      const result = await lerRespostaApi(response);
      if (!isEmpresa(result.company)) throw new Error("A API não confirmou a alteração de acesso.");
      const savedCompany = result.company;
      setEmpresas(atual => atual.map(item => item.id === savedCompany.id ? savedCompany : item));
      setEmpresaAtual(atual => atual?.id === savedCompany.id ? savedCompany : atual);
      setEmpresaBloqueioAtual(null);
      setMensagemEmpresa(accessAction === "block"
        ? `Acesso de "${savedCompany.nome}" bloqueado. Os dados da empresa foram preservados.`
        : `Acesso de "${savedCompany.nome}" reativado.`);
    } catch (error) {
      setErroAcessoEmpresa(`Não foi possível ${accessAction === "block" ? "bloquear" : "reativar"} o acesso: ${error instanceof Error ? error.message : "falha inesperada."}`);
    } finally {
      setEmpresaAcessoSalvandoId("");
    }
  }

  async function confirmarBloqueioEmpresa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!empresaBloqueioAtual) return;
    const motivo = motivoBloqueioEmpresa === "Outro"
      ? `Outro: ${detalheBloqueioEmpresa.trim()}`
      : motivoBloqueioEmpresa;
    if (!motivo.trim() || motivo.length > 300) {
      setErroAcessoEmpresa("Informe um motivo de bloqueio com até 300 caracteres.");
      return;
    }
    await atualizarAcessoEmpresa(empresaBloqueioAtual, "block", motivo);
  }

  function abrirBloqueioEmpresa(empresa: Empresa) {
    setErroAcessoEmpresa("");
    setMotivoBloqueioEmpresa(MOTIVOS_BLOQUEIO_EMPRESA[0]);
    setDetalheBloqueioEmpresa("");
    setEmpresaBloqueioAtual(empresa);
  }

  async function copiarLoginEmpresa(empresa: Empresa) {
    try {
      await navigator.clipboard.writeText(`Login: ${empresa.login || "—"}\nE-mail: ${empresa.email || "—"}`);
      setMensagem(`Login e e-mail de ${empresa.nome} copiados. A senha não é recuperável; redefina-a editando o acesso.`);
    } catch (error) {
      setErro(`Não foi possível copiar o acesso: ${error instanceof Error ? error.message : "permissão da área de transferência indisponível."}`);
    }
  }

  async function copiarAcessoInicialAutonomo() {
    if (!acessoInicialAutonomo) return;
    try {
      await navigator.clipboard.writeText(`Login: ${acessoInicialAutonomo.login}\nE-mail: ${acessoInicialAutonomo.email}\nSenha: ${acessoInicialAutonomo.senha}`);
      setAcessoInicialAutonomo(null);
      setMensagem("Acesso inicial copiado. Guarde a senha com segurança; ela não será exibida novamente.");
    } catch (error) {
      setErro(`Não foi possível copiar os dados de acesso: ${error instanceof Error ? error.message : "permissão da área de transferência indisponível."}`);
    }
  }

  async function copiarAcessoTemporarioEmpresa() {
    if (!acessoTemporarioEmpresa) return;
    try {
      await navigator.clipboard.writeText(`Login: ${acessoTemporarioEmpresa.login}\nE-mail: ${acessoTemporarioEmpresa.email}\nNova senha: ${acessoTemporarioEmpresa.senha}`);
      setAcessoTemporarioEmpresa(null);
      setMensagem("Dados de acesso copiados. Guarde a nova senha com segurança; ela não será exibida novamente.");
    } catch (error) {
      setErro(`Não foi possível copiar os dados de acesso: ${error instanceof Error ? error.message : "permissão da área de transferência indisponível."}`);
    }
  }

  function imprimirRelatorio(tipo: string) {
    if (!empresaAtual) return;
    const categorias = tipo === "Painel completo"
      ? CATEGORIAS.filter(item => ehAdm || item.id !== "financeiro").map(item => item.id)
      : CATEGORIAS_POR_RELATORIO[tipo] || CATEGORIAS.filter(item => item.label === tipo).map(item => item.id);
    const urlLogo = escaparHtml(new URL("/logo.png", window.location.origin).toString());
    const secoes = categorias.map(categoriaRelatorio => {
      const definicao = CATEGORIAS.find(item => item.id === categoriaRelatorio);
      const campos = categoriaRelatorio === "documentos"
        ? [...CAMPOS.documentos, { chave: "arquivo", rotulo: "Arquivo anexado", tipo: "text" }]
        : CAMPOS[categoriaRelatorio];
      const itens = registros[categoriaRelatorio];
      const linhas = itens.map((item, index) => {
        const confirmacao = item.assinatura?.metodo === "pin_biometria_assinatura"
          ? `<span class="verified">PIN · WebAuthn · assinatura</span>${typeof item.assinaturaImg === "string" && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(item.assinaturaImg) ? `<img class="signature-thumb" alt="Assinatura do funcionário" src="${escaparHtml(item.assinaturaImg)}">` : ""}`
          : escaparHtml(formatarValorRelatorio(item.assinatura?.metodo));
        const valores = campos.map(campo => {
          const valor = item[campo.chave];
          const formatado = campo.tipo === "date" ? formatarData(String(valor || "")) : formatarValorRelatorio(valor);
          return `<td>${escaparHtml(formatado)}</td>`;
        }).join("");
        return `<tr><td class="row-number">${index + 1}</td>${valores}${categoriaRelatorio === "epis" ? `<td>${confirmacao}</td>` : ""}</tr>`;
      }).join("");
      const totalColunas = campos.length + 1 + (categoriaRelatorio === "epis" ? 1 : 0);
      return `<section class="section"><div class="section-heading"><div><p class="eyebrow">DADOS CADASTRADOS</p><h2>${escaparHtml(definicao?.label || categoriaRelatorio)}</h2></div><span class="count">${itens.length} registro(s)</span></div>${itens.length ? `<div class="table-wrap"><table><thead><tr><th class="row-number">Nº</th>${campos.map(campo => `<th>${escaparHtml(campo.rotulo)}</th>`).join("")}${categoriaRelatorio === "epis" ? "<th>Confirmação</th>" : ""}</tr></thead><tbody>${linhas}</tbody></table></div>` : `<div class="empty-state" colspan="${totalColunas}">Nenhum registro cadastrado nesta seção.</div>`}</section>`;
    }).join("");
    const profissional = registros.tecnico[0];
    const nomeProfissional = profissional?.nome || "Cristiano Vicente";
    const nomeSeguro = escaparHtml(nomeProfissional);
    const nomeEmpresa = escaparHtml(empresaAtual.nome);
    const dataEmissao = new Date().toLocaleString("pt-BR");
    const metricasDisponiveis: { categoria: Categoria; rotulo: string; cor: string }[] = [
      { categoria: "funcionarios", rotulo: "Funcionários", cor: "teal" },
      { categoria: "riscos", rotulo: "Riscos mapeados", cor: "orange" },
      { categoria: "epis", rotulo: "Registros de EPI", cor: "blue" },
      { categoria: "exames", rotulo: "Exames", cor: "violet" },
    ];
    const metricas = metricasDisponiveis
      .filter(item => categorias.includes(item.categoria))
      .map(item => `<div class="metric ${item.cor}"><span>${escaparHtml(item.rotulo)}</span><strong>${registros[item.categoria].length}</strong></div>`)
      .join("");
    const riscosPlano = ["PGR", "LTCAT"].includes(tipo) ? `
      <section class="section">
        <div class="section-heading"><div><p class="eyebrow">ACOMPANHAMENTO</p><h2>Plano de ação e medidas de controle</h2></div></div>
        <p class="section-intro">Os campos sem informação permanecem como pendentes de definição; prazos e responsáveis devem ser validados pela equipe responsável.</p>
        ${registros.riscos.length ? `<div class="table-wrap"><table><thead><tr><th>Risco / agente</th><th>Medida de controle cadastrada</th><th>Responsável</th><th>Prazo</th><th>Status</th></tr></thead><tbody>${registros.riscos.map(risco => `<tr><td><strong>${escaparHtml(formatarValorRelatorio(risco.nome))}</strong><br><span class="muted">${escaparHtml(formatarValorRelatorio(risco.agente))} · ${escaparHtml(formatarValorRelatorio(risco.ghe))}</span></td><td>${escaparHtml(formatarValorRelatorio(risco.epi))}</td><td>A definir</td><td>A definir</td><td><span class="pending">Pendente de planejamento</span></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty-state">Nenhum risco cadastrado para compor o plano de ação.</div>`}
      </section>` : "";
    const observacoesTipo: Record<string, string> = {
      PGR: "Este relatório organiza os registros cadastrados no PREVIX. A caracterização dos riscos, medidas e plano de ação deve ser revisada por profissional habilitado e validada para o ambiente real.",
      LTCAT: "Os registros apresentados não determinam, por si só, exposição ocupacional ou enquadramento previdenciário. A conclusão depende de avaliação e medições aplicáveis realizadas por profissional habilitado.",
      LIP: "Este relatório reúne os dados cadastrados e não substitui avaliação técnica das atividades e condições reais de trabalho.",
      PCMSO: "Este resumo de exames e clínicas não substitui a elaboração, coordenação ou validação do PCMSO e dos ASOs pelo profissional médico responsável.",
    };
    const referenciasNormativas = REFERENCIAS_NORMATIVAS[tipo] || [
      "As normas aplicáveis dependem da finalidade do documento, da atividade e das condições reais de trabalho.",
    ];
    const objetivo = tipo === "Painel completo"
      ? "Visão consolidada das informações de SST cadastradas para a empresa."
      : `Consolidação dos registros relacionados a ${tipo}, conforme dados disponíveis no PREVIX.`;
    const conteudo = `
      ${metricas ? `<section class="metrics" aria-label="Resumo do relatório">${metricas}</section>` : ""}
      <section class="section">
        <div class="section-heading"><div><p class="eyebrow">RESPONSABILIDADE TÉCNICA</p><h2>Profissional informado</h2></div></div>
        <div class="table-wrap"><table><thead><tr><th>Nome</th><th>Função</th><th>CREA</th><th>MTE</th><th>Contato</th></tr></thead><tbody><tr><td>${nomeSeguro}</td><td>${escaparHtml(formatarValorRelatorio(profissional?.funcao))}</td><td>${escaparHtml(formatarValorRelatorio(profissional?.crea))}</td><td>${escaparHtml(formatarValorRelatorio(profissional?.mte))}</td><td>${escaparHtml(formatarValorRelatorio(profissional?.telefone))}<br>${escaparHtml(formatarValorRelatorio(profissional?.email))}</td></tr></tbody></table></div>
      </section>
      ${secoes}
      ${riscosPlano}
      <section class="section references">
        <div class="section-heading"><div><p class="eyebrow">BASE LEGAL E NORMATIVA</p><h2>Referências normativas relacionadas</h2></div></div>
        <ul>${referenciasNormativas.map(referencia => `<li>${escaparHtml(referencia)}</li>`).join("")}</ul>
        <p>Referências informativas para orientar a revisão. A citação não certifica validade, conformidade ou substitui análise, medições, assinatura e responsabilidade técnica exigidas para cada documento.</p>
      </section>
      <div class="technical-note"><strong>Nota técnica e validação</strong>${escaparHtml(observacoesTipo[tipo] || "Relatório compilado a partir dos registros cadastrados. Verifique a exatidão e a atualização das informações antes de utilizar este documento.")} Este material não substitui vistoria, análise técnica ou validação profissional quando aplicáveis.</div>
      <footer class="signatures"><div class="signature-line"><strong>${nomeSeguro}</strong>Responsável técnico · assinatura e registro profissional</div><div class="signature-line"><strong>${nomeEmpresa}</strong>Representante da empresa · ciência dos dados</div></footer>
    `;
    const html = criarDocumentoPdf({
      titulo: `Relatório ${tipo}`,
      finalidade: objetivo,
      identificador: tipo === "Painel completo" ? "RELATÓRIO CONSOLIDADO" : tipo.toLocaleUpperCase("pt-BR"),
      empresa: empresaAtual,
      urlLogo,
      dataEmissao,
      conteudo,
    });
    const reportWindow = window.open("", "_blank");
    if (!reportWindow) {
      setErro("O navegador bloqueou a nova aba. Permita pop-ups para gerar o relatório.");
      return;
    }
    reportWindow.opener = null;
    reportWindow.document.open();
    reportWindow.document.write(html);
    reportWindow.document.close();
  }

  function imprimirCAT(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!empresaAtual) {
      setErro("Selecione uma empresa antes de gerar a CAT.");
      return;
    }

    const campoCAT = (rotulo: string, valor: string) =>
      `<div class="field">${escaparHtml(rotulo)}<strong>${escaparHtml(valor || "—")}</strong></div>`;
    const secaoCAT = (titulo: string, campos: string) => `
      <section class="section">
        <div class="section-heading"><div><p class="eyebrow">COMUNICAÇÃO DE ACIDENTE DE TRABALHO</p><h2>${escaparHtml(titulo)}</h2></div></div>
        <div class="field-grid">${campos}</div>
      </section>`;
    const conteudo = `
      <div class="technical-note"><strong>Documento de apoio — não transmitido ao eSocial</strong>Confira os dados e os prazos legais. Esta minuta não é protocolo oficial nem substitui o envio do evento S-2210 ao eSocial.</div>
      ${secaoCAT("Identificação do acidente", [
        campoCAT("Tipo de comunicação", catForm.tipo),
        campoCAT("Emitente", catForm.emitente),
        campoCAT("Natureza do acidente", catForm.naturezaAcidente),
        campoCAT("Data do acidente", formatarData(catForm.dataAcidente)),
        campoCAT("Horário", catForm.horaAcidente),
        campoCAT("Horas trabalhadas antes do acidente", catForm.horasTrabalhadas),
        campoCAT("Local", catForm.localTipo),
        campoCAT("Endereço do local", catForm.enderecoLocal),
        campoCAT("Município", catForm.municipio),
        campoCAT("UF", catForm.uf),
        campoCAT("Agente causador", catForm.agenteCausador),
        campoCAT("Parte do corpo atingida", catForm.parteCorpo),
        campoCAT("Descrição do acidente", catForm.descricao),
      ].join(""))}
      ${secaoCAT("Identificação do trabalhador", [
        campoCAT("Nome", catForm.nome),
        campoCAT("CPF", catForm.cpf),
        campoCAT("Matrícula", catForm.matricula),
        campoCAT("Cargo", catForm.cargo),
        campoCAT("Setor", catForm.setor),
        campoCAT("Data de admissão", formatarData(catForm.dataAdmissao)),
      ].join(""))}
      ${secaoCAT("Atendimento médico", [
        campoCAT("Houve atendimento médico", catForm.houveAtendimento),
        campoCAT("Houve internação", catForm.internacao),
        campoCAT("Duração provável do tratamento (dias)", catForm.duracaoTratamento),
        campoCAT("Afastamento do trabalho", catForm.afastamento),
        campoCAT("Diagnóstico provável", catForm.diagnostico),
        campoCAT("CID-10", catForm.cid),
        campoCAT("Natureza da lesão", catForm.naturezaLesao),
        campoCAT("Data do atendimento", formatarData(catForm.dataAtendimento)),
        campoCAT("Profissional de saúde", catForm.medico),
        campoCAT("Conselho / registro", catForm.conselho),
        campoCAT("UF do conselho", catForm.ufConselho),
      ].join(""))}
      ${secaoCAT("Informações complementares", [
        campoCAT("Houve óbito", catForm.obito),
        campoCAT("Data do óbito", formatarData(catForm.dataObito)),
      ].join(""))}
      <section class="section"><div class="section-heading"><div><p class="eyebrow">CONFERÊNCIA</p><h2>Responsáveis</h2></div></div>
        <div class="signatures"><div class="signature-line">Representante do empregador · assinatura e data</div><div class="signature-line">Responsável pelas informações médicas · assinatura e registro, quando aplicável</div></div>
      </section>
      <p class="technical-note">Revise a classificação, os dados cadastrais e os códigos exigidos no leiaute vigente do eSocial antes de transmitir o evento S-2210.</p>`;
    const urlLogo = escaparHtml(new URL("/logo.png", window.location.origin).toString());
    const dataEmissao = new Date().toLocaleString("pt-BR");
    const html = criarDocumentoPdf({
      titulo: "CAT — Comunicação de Acidente de Trabalho",
      finalidade: "Minuta de apoio para organizar os dados do acidente e revisar antes da comunicação oficial.",
      identificador: "MINUTA CAT · eSOCIAL S-2210",
      empresa: empresaAtual,
      urlLogo,
      dataEmissao,
      conteudo,
    });
    const reportWindow = window.open("", "_blank");
    if (!reportWindow) {
      setErro("O navegador bloqueou a nova aba. Permita pop-ups para gerar a CAT.");
      return;
    }
    reportWindow.opener = null;
    reportWindow.document.open();
    reportWindow.document.write(html);
    reportWindow.document.close();
    setCatModalAberto(false);
    setCatForm(novoFormularioCAT());
  }

  function imprimirTermoEpi(registro: Registro) {
    if (!empresaAtual) return;
    const assinatura = typeof registro.assinaturaImg === "string"
      && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(registro.assinaturaImg)
      ? `<img class="signature-image" src="${escaparHtml(registro.assinaturaImg)}" alt="Assinatura do funcionário">`
      : "";
    const metodoConfirmacao = registro.assinatura?.metodo === "pin"
      ? "PIN do funcionário"
      : registro.assinatura?.metodo === "webauthn"
        ? "Autenticador do dispositivo (WebAuthn)"
        : registro.assinatura?.metodo === "assinatura" || registro.assinatura?.metodo === "punho"
          ? "Assinatura manuscrita"
          : registro.assinatura?.metodo === "pin_biometria_assinatura"
            ? "PIN, autenticador do dispositivo e assinatura manuscrita"
            : escaparHtml(formatarValorRelatorio(registro.assinatura?.metodo));
    const urlLogo = escaparHtml(new URL("/logo.png", window.location.origin).toString());
    const dataEmissao = new Date().toLocaleString("pt-BR");
    const nomeFuncionario = escaparHtml(formatarValorRelatorio(registro.funcionario));
    const conteudo = `
      <section class="section">
        <div class="section-heading"><div><p class="eyebrow">DADOS CADASTRADOS</p><h2>Dados da entrega</h2></div></div>
        <div class="field-grid">
          <div class="field">Funcionário<strong>${nomeFuncionario}</strong></div>
          <div class="field">EPI<strong>${escaparHtml(formatarValorRelatorio(registro.nome))}</strong></div>
          <div class="field">Certificado de Aprovação (CA)<strong>${escaparHtml(formatarValorRelatorio(registro.ca))}</strong></div>
          <div class="field">Tipo / modelo<strong>${escaparHtml(formatarValorRelatorio(registro.tipo))}</strong></div>
          <div class="field">Quantidade<strong>${escaparHtml(formatarValorRelatorio(registro.quantidade))}</strong></div>
          <div class="field">Data da entrega<strong>${escaparHtml(formatarData(String(registro.data_entrega || "")))}</strong></div>
          ${registro.validade ? `<div class="field">Validade do EPI<strong>${escaparHtml(formatarData(String(registro.validade)))}</strong></div>` : ""}
          ${registro.offline_registrado_em ? `<div class="field">Capturada offline em<strong>${escaparHtml(new Date(String(registro.offline_registrado_em)).toLocaleString("pt-BR"))}</strong></div>` : ""}
          ${registro.arquivo ? `<div class="field">Nota fiscal anexada<strong>${escaparHtml(formatarValorRelatorio(registro.arquivo))}</strong></div>` : ""}
        </div>
      </section>
      <section class="section">
        <div class="section-heading"><div><p class="eyebrow">VALIDAÇÃO DO RECEBIMENTO</p><h2>Confirmações registradas</h2></div></div>
        <div class="confirmation">
          <div class="check"><strong>Forma de validação</strong>${escaparHtml(metodoConfirmacao)}</div>
          <div class="check"><strong>Recebimento</strong>${registro.assinatura?.consentimento === true ? "Confirmado" : "Não confirmado"}</div>
        </div>
        ${assinatura}
      </section>
      <section class="section references">
        <div class="section-heading"><div><p class="eyebrow">BASE LEGAL E NORMATIVA</p><h2>Referências normativas relacionadas</h2></div></div>
        <ul><li>NR-06 — Equipamento de Proteção Individual.</li><li>CLT, art. 166, e Portaria MTb nº 3.214/1978, com alterações vigentes.</li></ul>
        <p>As referências são informativas e não substituem a conferência dos dados, da identificação do EPI e do Certificado de Aprovação, nem atestam validade legal por si só.</p>
      </section>
      <div class="technical-note"><strong>Conferência antes de arquivar</strong>Este termo reproduz os dados e confirmações registrados no PREVIX SST para a entrega acima. Confira a identificação, o CA e a data antes de arquivar o documento.</div>
    `;
    const html = criarDocumentoPdf({
      titulo: "Termo de entrega de EPI — NR-06",
      finalidade: "Registrar a entrega do equipamento e as confirmações associadas ao recebimento.",
      identificador: registro.id,
      empresa: empresaAtual,
      urlLogo,
      dataEmissao,
      conteudo,
    });
    const reportWindow = window.open("", "_blank");
    if (!reportWindow) {
      setErro("O navegador bloqueou a nova aba. Permita pop-ups para gerar o termo.");
      return;
    }
    reportWindow.opener = null;
    reportWindow.document.open();
    reportWindow.document.write(html);
    reportWindow.document.close();
  }

  const titulo = categoria === "inicio"
    ? "Início"
    : categoria === "empresas"
      ? ehAutonomo ? "Meus clientes" : "Empresas"
      : CATEGORIAS.find(item => item.id === categoria)?.label || "";
  const termoEpi = entregaEpi.nome.trim().toLocaleLowerCase("pt-BR");
  const episSugeridos = CATALOGO_EPIS.filter(item => {
    if (!termoEpi) return true;
    if (termoEpi.length === 1) return item.codigo.toLocaleLowerCase("pt-BR") === termoEpi;
    return item.nome.toLocaleLowerCase("pt-BR").includes(termoEpi) || item.codigo.toLocaleLowerCase("pt-BR").startsWith(termoEpi);
  });
  const funcionariosSugeridos = registros.funcionarios.filter(item => {
    const termo = buscaFuncionarioEpi.trim().toLocaleLowerCase("pt-BR");
    return !termo || `${item.nome || ""} ${item.cpf || ""}`.toLocaleLowerCase("pt-BR").includes(termo);
  });
  const funcionarioSelecionadoExame = registros.funcionarios.find(item => item.id === funcionarioExameId) || null;
  const termoFuncionarioExame = buscaFuncionarioExame.trim().toLocaleLowerCase("pt-BR");
  const digitosFuncionarioExame = buscaFuncionarioExame.replace(/\D/g, "");
  const funcionariosSugeridosExame = registros.funcionarios.filter(item => {
    if (!termoFuncionarioExame) return false;
    const nome = String(item.nome || "").toLocaleLowerCase("pt-BR");
    const cpf = String(item.cpf || "");
    return nome.includes(termoFuncionarioExame)
      || (digitosFuncionarioExame.length > 0 && cpf.replace(/\D/g, "").includes(digitosFuncionarioExame));
  }).slice(0, 5);
  const clinicaSelecionadaExame = registros.clinicas.find(item => item.id === clinicaExameId) || registros.clinicas[0] || null;
  const registrosExameEmDia = registros.exames
    .filter(item => String(item.data || "").slice(0, 10) === diaExameSelecionado)
    .sort((a, b) => String(a.funcionario || a.nome || "").localeCompare(String(b.funcionario || b.nome || ""), "pt-BR"));
  const termoBuscaExames = buscaExames.trim().toLocaleLowerCase("pt-BR");
  const examesOrdenados = [...registros.exames]
    .filter(item => !termoBuscaExames || [
      item.nome, item.funcionario, item.cpf, item.tipo, item.clinica, item.resultado, item.status,
    ].some(valor => String(valor || "").toLocaleLowerCase("pt-BR").includes(termoBuscaExames))
      || (buscaExames.replace(/\D/g, "").length > 0 && String(item.cpf || "").replace(/\D/g, "").includes(buscaExames.replace(/\D/g, ""))))
    .sort((a, b) => String(a.data || "").localeCompare(String(b.data || "")) || String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR"));
  const dataMesCalendario = new Date(`${mesCalendario}-01T12:00:00`);
  const diasNoMesCalendario = new Date(dataMesCalendario.getFullYear(), dataMesCalendario.getMonth() + 1, 0).getDate();
  const deslocamentoCalendario = (new Date(dataMesCalendario.getFullYear(), dataMesCalendario.getMonth(), 1).getDay() + 6) % 7;
  const diasCalendario: (string | null)[] = [
    ...Array.from({ length: deslocamentoCalendario }, () => null),
    ...Array.from({ length: diasNoMesCalendario }, (_, index) => dataLocalISO(new Date(dataMesCalendario.getFullYear(), dataMesCalendario.getMonth(), index + 1))),
  ];
  const mesCalendarioTitulo = dataMesCalendario.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  const telefoneDigitado = String(empresaAtual?.telefone || "").replace(/\D/g, "");
  const telefoneWhatsApp = telefoneDigitado.startsWith("55") && [12, 13].includes(telefoneDigitado.length)
    ? telefoneDigitado
    : [10, 11].includes(telefoneDigitado.length) ? `55${telefoneDigitado}` : "";
  return (
    <div className="min-h-screen bg-gradient-to-br from-emerald-100 via-teal-50 to-lime-100 text-slate-900">
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-64 flex-col bg-gradient-to-b from-emerald-950 via-green-900 to-teal-950 px-4 py-5 text-white md:flex">
        <div className="mb-6 flex items-center gap-3 px-2">
          <Image src="/logo.png" alt="Logo PREVIX SST" width={1920} height={1280} priority className="h-12 w-12 shrink-0 rounded-xl bg-white p-1 object-contain shadow-lg" />
          <div>
            <p className="text-sm font-black tracking-wide">PREVIX <span className="text-cyan-300">SST</span></p>
            <p className="mt-1 text-[9px] font-bold tracking-[0.15em] text-teal-200">PREVENÇÃO QUE PROTEGE</p>
          </div>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto">
          <button onClick={() => setCategoria("inicio")} className={`w-full rounded-xl px-3 py-2.5 text-left text-sm font-bold transition ${categoria === "inicio" ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-950/20" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}>🏠 <span className="ml-2">Início</span></button>
          {ehAutonomo && <button onClick={() => setCategoria("empresas")} className={`w-full rounded-xl px-3 py-2.5 text-left text-sm font-bold transition ${categoria === "empresas" ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-950/20" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}>🏢 <span className="ml-2">Meus clientes</span></button>}
          {categoriasVisiveis.map(item => (
            <button key={item.id} onClick={() => setCategoria(item.id)} className={`w-full rounded-xl px-3 py-2.5 text-left text-sm font-bold transition ${categoria === item.id ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-950/20" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}>
              {item.icone}<span className="ml-2">{item.label}</span>
            </button>
          ))}
          <button onClick={() => setCategoria("tecnico")} className={`w-full rounded-xl px-3 py-2.5 text-left text-sm font-bold transition ${categoria === "tecnico" ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-950/20" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}>🧑‍🔧 <span className="ml-2">Responsável técnico</span></button>
          {ehAdm && <button onClick={() => setCategoria("empresas")} className={`w-full rounded-xl px-3 py-2.5 text-left text-sm font-bold transition ${categoria === "empresas" ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-950/20" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}>🏢 <span className="ml-2">Empresas</span></button>}
        </nav>
        <button onClick={sairComSeguranca} className="mt-4 rounded-xl px-3 py-3 text-left text-sm font-bold text-red-200 transition hover:bg-red-500/15 hover:text-red-100">↪ <span className="ml-2">Sair</span></button>
      </aside>

      <div className="md:pl-64">
        <header className="sticky top-0 z-10 border-b-2 border-emerald-300 bg-gradient-to-r from-emerald-100 via-teal-50 to-lime-100 px-4 py-3 shadow-md shadow-emerald-950/10 backdrop-blur md:px-8">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 md:hidden">
                <Image src="/logo.png" alt="Logo PREVIX SST" width={1920} height={1280} priority className="h-9 w-9 rounded-lg bg-white p-0.5 object-contain" />
                <span className="text-base font-black text-slate-900">PREVIX <span className="text-teal-700">SST</span></span>
              </div>
              <span className="hidden text-sm font-bold text-slate-500 md:inline">{titulo}</span>
              {!ehAdm && !ehAutonomo && empresaAtual && <span className="rounded-full border border-teal-300 bg-gradient-to-r from-teal-500 to-cyan-500 px-3 py-1 text-xs font-bold text-white shadow-sm">{empresaAtual.nome}</span>}
              <span className={`rounded-full px-3.5 py-1.5 text-[10px] font-black tracking-wider ring-1 ring-white/70 ${ehAdm ? "bg-gradient-to-r from-orange-500 via-rose-500 to-violet-600 text-white shadow-md shadow-rose-500/25" : "bg-gradient-to-r from-teal-500 to-emerald-500 text-white shadow-md shadow-teal-500/20"}`}>{ehAdm ? "✦ ADMIN" : ehAutonomo ? "✓ AUTÔNOMO" : ehClienteConsultoria ? "✓ EMPRESA CLIENTE" : "✓ EMPRESA"}</span>
            </div>
            <div className="flex items-center gap-3">
              <div className="relative">
                <button
                  type="button"
                  aria-expanded={avisosAbertos}
                  aria-label={`Alertas de prazo: ${avisosPrazo.length}`}
                  onClick={() => setAvisosAbertos(aberto => !aberto)}
                  className="relative inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 via-orange-500 to-rose-500 px-3 py-2 text-xs font-black text-white shadow-md shadow-orange-500/20 transition hover:-translate-y-0.5 hover:shadow-lg"
                >
                  <span aria-hidden="true">🔔</span><span className="hidden sm:inline">Prazos</span>
                  {avisosPrazo.length > 0 && <span className="min-w-5 rounded-full bg-white px-1.5 py-0.5 text-center text-[10px] font-black text-rose-700">{avisosPrazo.length > 99 ? "99+" : avisosPrazo.length}</span>}
                </button>
                {avisosAbertos && (
                  <div className="absolute right-0 top-full z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
                    <div className="bg-gradient-to-r from-slate-900 to-blue-900 px-4 py-3 text-white">
                      <p className="text-sm font-black">Alertas de prazo</p>
                      <p className="mt-0.5 text-[10px] text-blue-100">Vencidos ou com prazo nos próximos 30 dias</p>
                    </div>
                    <div className="max-h-80 space-y-2 overflow-y-auto p-3">
                      {avisosPrazo.length ? avisosPrazo.map(aviso => {
                        const statusAviso = aviso.dias < 0
                          ? `Vencido há ${Math.abs(aviso.dias)} dia(s)`
                          : aviso.dias === 0 ? "Vence hoje" : `Vence em ${aviso.dias} dia(s)`;
                        const classeAviso = aviso.dias < 0
                          ? "border-red-200 bg-red-50 text-red-800"
                          : "border-amber-200 bg-amber-50 text-amber-900";
                        const textoWhatsapp = encodeURIComponent(`PREVIX SST · ${empresaAtual?.nome || "Empresa"}\n${aviso.titulo}\nPrazo: ${formatarData(aviso.data)}\nConsulte o painel autenticado para verificar os detalhes.`);
                        return (
                          <article key={aviso.id} className={`rounded-xl border p-3 ${classeAviso}`}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs font-black">{aviso.titulo}</p>
                                <p className="mt-1 text-[10px]">{aviso.detalhe}</p>
                                <p className="mt-1 text-[10px] font-black">{statusAviso}</p>
                              </div>
                              <a
                                href={`https://wa.me/${telefoneWhatsApp}?text=${textoWhatsapp}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="shrink-0 rounded-lg bg-white px-2 py-1.5 text-[10px] font-black text-green-700 shadow-sm hover:bg-green-50"
                              >
                                WhatsApp
                              </a>
                            </div>
                          </article>
                        );
                      }) : <p className="rounded-xl bg-emerald-50 p-4 text-center text-xs font-semibold text-emerald-800">Nenhum prazo vencido ou próximo dos próximos 30 dias.</p>}
                    </div>
                  </div>
                )}
              </div>
              {ehAdm && (
                <label className="flex items-center gap-2 text-xs font-bold text-slate-500">
                  Empresa / perfil
                  <select
                    value={empresaAtual?.id || ""}
                    onChange={event => {
                      const value = event.target.value;
                      if (value.startsWith("autonomo:")) {
                        const profile = autonomos.find(item => item.id === value.slice("autonomo:".length));
                        if (profile) setAutonomoSelecionado(profile);
                        return;
                      }
                      selecionarEmpresa(value);
                    }}
                    disabled={!estaOnline || carregandoEmpresas || carregandoAutonomos || (empresas.length === 0 && autonomos.length === 0)}
                    className="max-w-48 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm text-slate-800"
                  >
                    {!empresaAtual && <option value="" disabled>{empresas.length === 0 && autonomos.length === 0 ? "Nenhum perfil cadastrado" : "Selecione um perfil"}</option>}
                    {empresas.length > 0 && (
                      <optgroup label="Empresas">
                        {empresas.map(empresa => <option key={empresa.id} value={empresa.id}>{empresa.nome}</option>)}
                      </optgroup>
                    )}
                    {autonomos.length > 0 && (
                      <optgroup label="Perfis autônomos">
                        {autonomos.map(profile => <option key={profile.id} value={`autonomo:${profile.id}`}>{profile.nome || profile.email}</option>)}
                      </optgroup>
                    )}
                  </select>
                </label>
              )}
              {ehAutonomo && (
                <label className="flex items-center gap-2 text-xs font-bold text-slate-500">
                  Filtrar cliente
                  <select
                    value={empresaAtual?.id || ""}
                    onChange={event => selecionarEmpresa(event.target.value)}
                    disabled={!estaOnline || carregandoEmpresas || empresas.length === 0}
                    className="max-w-48 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm text-slate-800"
                  >
                    {empresas.length === 0 && <option value="">Nenhum cliente</option>}
                    {empresas.map(empresa => <option key={empresa.id} value={empresa.id}>{empresa.nome}</option>)}
                  </select>
                </label>
              )}
              <div className="hidden text-right sm:block">
                <p className="text-sm font-bold">{usuario.nome || usuario.email}</p>
                <p className="text-[11px] uppercase text-slate-400">{usuario.tipo}</p>
              </div>
              <button onClick={sairComSeguranca} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 md:hidden">Sair</button>
            </div>
          </div>
        </header>

        <nav className="sticky top-[57px] z-[9] flex gap-1 overflow-x-auto border-b border-emerald-200 bg-emerald-50/95 p-2 shadow-sm md:hidden">
          <button onClick={() => setCategoria("inicio")} className={`shrink-0 rounded-lg px-3 py-2 text-xs font-bold ${categoria === "inicio" ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-sm" : "text-slate-600 hover:bg-emerald-100"}`}>🏠 Início</button>
          {ehAutonomo && <button onClick={() => setCategoria("empresas")} className={`shrink-0 rounded-lg px-3 py-2 text-xs font-bold ${categoria === "empresas" ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-sm" : "text-slate-600 hover:bg-emerald-100"}`}>🏢 Meus clientes</button>}
          {categoriasVisiveis.map(item => (
            <button key={item.id} onClick={() => setCategoria(item.id)} className={`shrink-0 rounded-lg px-3 py-2 text-xs font-bold ${categoria === item.id ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-sm" : "text-slate-600 hover:bg-emerald-100"}`}>{item.icone} {item.label}</button>
          ))}
          <button onClick={() => setCategoria("tecnico")} className={`shrink-0 rounded-lg px-3 py-2 text-xs font-bold ${categoria === "tecnico" ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-sm" : "text-slate-600 hover:bg-emerald-100"}`}>🧑‍🔧 Técnico</button>
          {ehAdm && <button onClick={() => setCategoria("empresas")} className={`shrink-0 rounded-lg px-3 py-2 text-xs font-bold ${categoria === "empresas" ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-sm" : "text-slate-600 hover:bg-emerald-100"}`}>🏢 Empresas</button>}
        </nav>

        <main className="mx-auto max-w-7xl p-4 md:p-8">
          {autonomoSelecionado && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-labelledby="titulo-perfil-autonomo">
              <section className="w-full max-w-md rounded-2xl border border-emerald-200 bg-white p-6 shadow-2xl">
                <p className="text-xs font-bold uppercase tracking-wider text-teal-700">Perfil cadastrado</p>
                <h2 id="titulo-perfil-autonomo" className="mt-1 text-xl font-black text-slate-900">Profissional autônomo</h2>
                <dl className="mt-4 space-y-3 text-sm">
                  <div>
                    <dt className="font-bold text-slate-500">Nome</dt>
                    <dd className="text-slate-900">{autonomoSelecionado.nome || "—"}</dd>
                  </div>
                  <div>
                    <dt className="font-bold text-slate-500">E-mail de acesso</dt>
                    <dd className="text-slate-900">{autonomoSelecionado.email}</dd>
                  </div>
                  <div>
                    <dt className="font-bold text-slate-500">Empresa atualmente selecionada</dt>
                    <dd className="text-slate-900">{empresaAtual?.nome || "Nenhuma"}</dd>
                  </div>
                </dl>
                <div className="mt-6 flex justify-end">
                  <button type="button" onClick={() => setAutonomoSelecionado(null)} className="rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-teal-800">Fechar</button>
                </div>
              </section>
            </div>
          )}
          {!estaOnline && (
            <div role="status" aria-live="polite" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
              <strong>Sem conexão com a internet.</strong>{" "}
              {empresaDadosCarregadosId === empresaAtual?.id
                ? `Consulta disponível apenas para dados carregados nesta sessão. Não feche nem recarregue esta página; alterações estão desativadas.${entregasEpiPendentes.length ? ` ${entregasEpiPendentes.length} entrega(s) de EPI aguardando sincronização.` : ""}`
                : "Ainda não há dados desta empresa carregados nesta sessão. Reconecte-se para consultar o painel."}
            </div>
          )}
          {entregasEpiPendentes.length > 0 && (
            <section role="status" aria-live="polite" className="mb-4 rounded-xl border border-sky-300 bg-sky-50 p-4 text-sky-950">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-black">Entregas de EPI aguardando sincronização</h2>
                  <p className="mt-1 text-sm">As entregas ficam apenas na memória desta página. Não feche nem recarregue até a sincronização terminar.</p>
                </div>
                <button type="button" onClick={() => void sincronizarEntregasEpiPendentes()} disabled={!estaOnline || entregasEpiPendentes.some(item => item.syncing)} className="rounded-lg bg-sky-800 px-3 py-2 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">
                  {entregasEpiPendentes.some(item => item.syncing) ? "Sincronizando..." : "Sincronizar agora"}
                </button>
              </div>
              <ul className="mt-3 space-y-2 text-sm">
                {entregasEpiPendentes.map(entrega => (
                  <li key={entrega.id} className="rounded-lg bg-white/80 p-2">
                    <strong>{String(entrega.payload.nome || "EPI")} — {String(entrega.payload.funcionario || "Funcionário")}</strong>
                    <span className="ml-2">{entrega.syncing ? "Enviando..." : entrega.error || "Pendente"}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {erro && <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{erro}</div>}
          {erroAutonomos && <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{erroAutonomos}</div>}
          {mensagem && <div role="status" className="mb-4 rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-800">{mensagem}</div>}
          {pinGerado && (
            <section role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
              <p><b>PIN de {pinGerado.nome}:</b> <span className="font-mono text-lg font-black tracking-widest">{pinGerado.pin}</span> — anote agora; ele não será exibido novamente.</p>
              <button onClick={() => setPinGerado(null)} className="rounded-lg bg-amber-200 px-3 py-2 text-sm font-bold">Entendi</button>
            </section>
          )}
          {acessoTemporarioEmpresa && categoria === "empresas" && (
            <section role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
              <div>
                <p className="font-black">{acessoTemporarioEmpresa.tipo === "criada" ? `Acesso inicial ${acessoTemporarioEmpresa.categoria === "autonomo" ? "do profissional autônomo" : "da empresa"} — copie agora` : "Senha redefinida — copie agora"}</p>
                <p className="mt-1 text-sm">Login: <b>{acessoTemporarioEmpresa.login}</b> · E-mail: <b>{acessoTemporarioEmpresa.email}</b> · Senha: <b className="font-mono">{acessoTemporarioEmpresa.senha}</b></p>
                <p className="mt-1 text-xs">A nova senha aparece somente nesta sessão; o Supabase Auth não permite recuperar a senha anterior.</p>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => void copiarAcessoTemporarioEmpresa()} className="rounded-lg bg-amber-200 px-3 py-2 text-sm font-bold">Copiar acesso</button>
                <button type="button" onClick={() => setAcessoTemporarioEmpresa(null)} className="rounded-lg bg-white px-3 py-2 text-sm font-bold">Fechar</button>
              </div>
            </section>
          )}
          {acessoInicialAutonomo && categoria === "empresas" && (
            <section role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
              <div>
                <p className="font-black">Acesso inicial do profissional autônomo — copie agora</p>
                <p className="mt-1 text-sm">Login: <b>{acessoInicialAutonomo.login}</b> · E-mail: <b>{acessoInicialAutonomo.email}</b> · Senha: <b className="font-mono">{acessoInicialAutonomo.senha}</b></p>
                <p className="mt-1 text-xs">A senha aparece somente nesta sessão e não poderá ser recuperada depois.</p>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => void copiarAcessoInicialAutonomo()} className="rounded-lg bg-amber-200 px-3 py-2 text-sm font-bold">Copiar acesso</button>
                <button type="button" onClick={() => setAcessoInicialAutonomo(null)} className="rounded-lg bg-white px-3 py-2 text-sm font-bold">Fechar</button>
              </div>
            </section>
          )}

          {!empresaAtual && !carregandoEmpresas && categoria !== "empresas" ? (
            <section className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-8 text-center shadow-sm">
              <div className="text-4xl">🏢</div>
              <h1 className="mt-3 text-xl font-black">{ehAdm ? "Cadastre sua primeira empresa" : ehAutonomo ? "Nenhum cliente disponível" : "Empresa não vinculada"}</h1>
              <p className="mt-2 text-sm text-slate-500">{ehAdm
                ? "Use a seção Empresas para começar a organizar os dados."
                : ehAutonomo
                  ? "Peça ao administrador para vincular os clientes que você atende."
                  : "Peça ao administrador para vincular sua conta a uma empresa."}</p>
              {ehAdm && <button onClick={() => setCategoria("empresas")} className="mt-5 rounded-xl bg-teal-700 px-5 py-3 font-bold text-white">Abrir Empresas</button>}
              {ehAutonomo && <button onClick={() => setCategoria("empresas")} className="mt-5 rounded-xl bg-teal-700 px-5 py-3 font-bold text-white">Cadastrar empresa atendida</button>}
            </section>
          ) : !empresaAtual && categoria !== "empresas" ? (
            <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center font-bold text-slate-600">Carregando empresas...</p>
          ) : categoria === "inicio" ? (
            <div>
              <section className="rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50 via-teal-50 to-lime-50 p-6 shadow-sm md:p-8">
                <p className="text-sm font-black tracking-wide text-teal-700">PAINEL DE SST</p>
                <h1 className="mt-2 text-3xl font-black">Olá, {usuario.nome || "bem-vindo(a)"}! 👋</h1>
                <p className="mt-2 font-medium text-slate-600">{empresaAtual?.nome || ""}</p>
              </section>
              {ehAutonomo && (
                <section className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-teal-200 bg-gradient-to-r from-teal-50 via-emerald-50 to-lime-50 p-5 shadow-sm">
                  <div>
                    <h2 className="font-black">Gerencie seus clientes</h2>
                    <p className="mt-1 text-sm text-slate-600">Cadastre empresas e crie um login e senha para cada cliente.</p>
                  </div>
                  <button type="button" onClick={() => setCategoria("empresas")} className="rounded-xl bg-gradient-to-r from-teal-600 to-blue-600 px-5 py-3 text-sm font-bold text-white shadow-sm hover:from-teal-700 hover:to-blue-700">
                    Cadastrar meus clientes
                  </button>
                </section>
              )}
              {carregandoRegistros ? <p className="py-8 text-center font-bold text-slate-500">Carregando dados...</p> : (
                <>
                  <section className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <CardIndicador titulo="Funcionários" valor={contagens.funcionarios} icone="👷" cor="linear-gradient(135deg,#0f766e 0%,#06b6d4 58%,#2563eb 100%)" onClick={() => setCategoria("funcionarios")} />
                    <CardIndicador titulo="EPIs registrados" valor={contagens.epis} icone="🦺" cor="linear-gradient(135deg,#15803d 0%,#22c55e 58%,#84cc16 100%)" onClick={() => setCategoria("epis")} />
                    <CardIndicador titulo="Exames" valor={contagens.exames} icone="🩺" cor="linear-gradient(135deg,#7c3aed 0%,#2563eb 58%,#06b6d4 100%)" onClick={() => setCategoria("exames")} />
                    <CardIndicador titulo="Riscos PGR" valor={contagens.riscos} icone="⚠️" cor="linear-gradient(135deg,#d97706 0%,#f97316 55%,#dc2626 100%)" onClick={() => setCategoria("riscos")} />
                  </section>
                  <section className={`mt-5 grid gap-4 ${ehAdm ? "lg:grid-cols-2" : ""}`}>
                    <div className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-teal-50 p-5 shadow-sm">
                      <h2 className="font-black">👨‍🔧 Responsável técnico do laudo</h2>
                      <p className="mt-2 text-sm text-slate-500">{registros.tecnico[0]?.nome || "Cadastre os dados do responsável técnico."}</p>
                      {!ehClienteConsultoria && <button onClick={() => setCategoria("tecnico")} className="mt-4 rounded-lg bg-teal-50 px-4 py-2 text-sm font-bold text-teal-800">Editar dados técnicos</button>}
                    </div>
                    {ehAdm && <div className="rounded-2xl border border-lime-200 bg-gradient-to-br from-lime-50 to-emerald-50 p-5 shadow-sm">
                      <h2 className="font-black">💰 Financeiro</h2>
                      <p className="mt-2 text-sm text-slate-600">Total: <b>{contagens.totalFinanceiro.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</b></p>
                      <p className="text-sm text-slate-600">Recebido: <b>{contagens.totalRecebido.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</b></p>
                      <p className="text-sm text-slate-600">A receber: <b>{(contagens.totalFinanceiro - contagens.totalRecebido).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</b></p>
                      <p className="mt-2 text-xs text-slate-400">Exames vencidos: {contagens.examesVencidos} · Realizados: {contagens.examesRealizados}</p>
                    </div>}
                  </section>
                  <section className="mt-5 rounded-2xl border border-teal-200 bg-gradient-to-br from-teal-50 via-emerald-50 to-lime-50 p-5 shadow-sm">
                    <h2 className="font-black">Laudos em 1 clique</h2>
                    <p className="mt-1 text-xs text-slate-500">Gera uma versão para impressão com os registros atuais da empresa.</p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button onClick={() => imprimirRelatorio("Painel completo")} className="rounded-xl bg-gradient-to-r from-slate-800 to-blue-900 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:from-slate-900 hover:to-blue-950">Gerar relatório completo em PDF</button>
                      {["PGR", "LTCAT", "LIP", "PCMSO"].map(tipo => <button key={tipo} onClick={() => imprimirRelatorio(tipo)} className="rounded-xl px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md" style={{ background: tipo === "PGR" ? "linear-gradient(110deg,#0d9488,#06b6d4)" : tipo === "LTCAT" ? "linear-gradient(110deg,#2563eb,#4f46e5)" : tipo === "LIP" ? "linear-gradient(110deg,#ea580c,#f59e0b)" : "linear-gradient(110deg,#16a34a,#84cc16)" }}>Gerar {tipo}</button>)}
                    </div>
                  </section>
                </>
              )}
            </div>
          ) : categoria === "empresas" ? (
            ehAdm ? (
              <section>
                <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h1 className="text-2xl font-black">Empresas</h1>
                    <p className="mt-1 text-sm text-slate-500">Cadastre empresas e profissionais autônomos e gerencie os acessos ao PREVIX.</p>
                  </div>
                  <button type="button" onClick={cancelarEdicaoEmpresa} className="rounded-xl bg-teal-700 px-5 py-3 font-bold text-white hover:bg-teal-800">
                    + Cadastrar Empresa / Autônomo
                  </button>
                </div>
                <form ref={formularioEmpresaRef} onSubmit={salvarEmpresa} className="mb-5 grid gap-3 rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-5 shadow-sm sm:grid-cols-2">
                  {!empresaEdicaoId && (
                    <label className="text-xs font-bold text-slate-600 sm:col-span-2">Tipo de cadastro
                      <select value={tipoCadastroEmpresa} onChange={event => {
                        setTipoCadastroEmpresa(event.target.value === "autonomo" ? "autonomo" : "empresa");
                        setEmpresasAutonomoSelecionadas([]);
                        setErroCadastroEmpresa("");
                      }} className={`${INPUT_CLASS} mt-1`}>
                        <option value="empresa">Empresa</option>
                        <option value="autonomo">Profissional autônomo</option>
                      </select>
                    </label>
                  )}
                  <label className="text-xs font-bold text-slate-600 sm:col-span-2">{tipoCadastroEmpresa === "autonomo" ? "Nome do profissional *" : "Nome da empresa *"}
                    <input required value={empresaForm.nome} onChange={event => {
                      const nome = event.target.value;
                      setEmpresaForm(atual => ({
                        ...atual,
                        nome,
                        ...(!empresaLoginManual ? { login: nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "").slice(0, 40) } : {}),
                      }));
                    }} placeholder={tipoCadastroEmpresa === "autonomo" ? "Ex.: Maria Silva" : "Ex.: NORTE VIDROS"} className={`${INPUT_CLASS} mt-1`} />
                  </label>
                  {tipoCadastroEmpresa === "empresa" ? (
                    <>
                      <label className="text-xs font-bold text-slate-600">CNPJ
                        <input value={empresaForm.cnpj} onChange={event => {
                          const digits = event.target.value.replace(/\D/g, "").slice(0, 14);
                          const cnpj = digits
                            .replace(/^(\d{2})(\d)/, "$1.$2")
                            .replace(/^(\d{2})\.(\d{3})(\d)/, "$1.$2.$3")
                            .replace(/\.(\d{3})(\d)/, ".$1/$2")
                            .replace(/(\d{4})(\d)/, "$1-$2");
                          setEmpresaForm(atual => ({ ...atual, cnpj }));
                        }} placeholder="00.000.000/0001-00" inputMode="numeric" className={`${INPUT_CLASS} mt-1`} />
                      </label>
                      <label className="text-xs font-bold text-slate-600">Responsável
                        <input value={empresaForm.responsavel} onChange={event => setEmpresaForm(atual => ({ ...atual, responsavel: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                      </label>
                      <label className="text-xs font-bold text-slate-600">Telefone
                        <input type="tel" value={empresaForm.telefone} onChange={event => setEmpresaForm(atual => ({ ...atual, telefone: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                      </label>
                    </>
                  ) : (
                    <div className="rounded-xl border border-teal-200 bg-white/70 p-3 sm:col-span-2">
                      <p className="text-xs font-bold text-slate-700">Clientes atendidos *</p>
                      <p className="mt-1 text-xs text-slate-500">O profissional poderá acessar somente as empresas selecionadas aqui.</p>
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        {empresas.filter(empresa => empresa.status === "Ativa").map(empresa => (
                          <label key={empresa.id} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
                            <input
                              type="checkbox"
                              checked={empresasAutonomoSelecionadas.includes(empresa.id)}
                              onChange={event => setEmpresasAutonomoSelecionadas(atual => event.target.checked
                                ? [...atual, empresa.id]
                                : atual.filter(id => id !== empresa.id))}
                              className="h-4 w-4 accent-teal-700"
                            />
                            <span>{empresa.nome}</span>
                          </label>
                        ))}
                        {empresas.filter(empresa => empresa.status === "Ativa").length === 0 && (
                          <p className="text-xs text-amber-800 sm:col-span-2">Cadastre pelo menos uma empresa ativa antes de criar o acesso autônomo.</p>
                        )}
                      </div>
                    </div>
                  )}
                  <label className="text-xs font-bold text-slate-600">E-mail de acesso Supabase Auth *
                    <input required type="email" autoComplete="email" value={empresaForm.email} onChange={event => setEmpresaForm(atual => ({ ...atual, email: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                  </label>
                  {tipoCadastroEmpresa === "empresa" && (
                    <label className="text-xs font-bold text-slate-600">Login identificador *
                      <input required minLength={2} maxLength={40} pattern="[a-z0-9][a-z0-9._-]{1,39}" value={empresaForm.login} onChange={event => {
                        setEmpresaLoginManual(true);
                        setEmpresaForm(atual => ({ ...atual, login: event.target.value.toLowerCase().replace(/\s/g, "") }));
                      }} placeholder="nortevidros" className={`${INPUT_CLASS} mt-1`} />
                      <span className="mt-1 block font-normal text-slate-500">Use o e-mail e a senha no login; este identificador é exibido para referência.</span>
                    </label>
                  )}
                  <label className="text-xs font-bold text-slate-600">Senha {empresaEdicaoId ? "(opcional para redefinir)" : "inicial *"}
                    <span className="mt-1 flex gap-2">
                      <input required={!empresaEdicaoId} minLength={6} type={empresaSenhaVisivel ? "text" : "password"} autoComplete="new-password" value={empresaForm.senha} onChange={event => setEmpresaForm(atual => ({ ...atual, senha: event.target.value }))} className={INPUT_CLASS} />
                      <button type="button" onClick={() => setEmpresaSenhaVisivel(visivel => !visivel)} className="shrink-0 rounded-xl border border-slate-200 px-3 text-sm font-bold text-slate-700" aria-label={empresaSenhaVisivel ? "Ocultar senha" : "Mostrar senha"}>{empresaSenhaVisivel ? "Ocultar" : "Mostrar"}</button>
                    </span>
                  </label>
                  <div className="flex items-end gap-2">
                    <button type="button" onClick={gerarSenhaEmpresa} className="rounded-xl bg-sky-50 px-4 py-2.5 text-sm font-bold text-blue-700 hover:bg-sky-100">Gerar senha</button>
                    {tipoCadastroEmpresa === "empresa" && (
                      <label className="flex-1 text-xs font-bold text-slate-600">Status
                        <select value={empresaForm.status} onChange={event => setEmpresaForm(atual => ({ ...atual, status: event.target.value }))} className={`${INPUT_CLASS} mt-1`}>
                          <option>Ativa</option><option>Inativa</option>
                        </select>
                      </label>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 sm:col-span-2">{tipoCadastroEmpresa === "autonomo" ? "O acesso do profissional fica limitado aos clientes selecionados e a senha é gerenciada pelo Supabase Auth." : "A senha é gerenciada pelo Supabase Auth e nunca é gravada nem exibida na lista. Deixe vazia ao editar para mantê-la."}</p>
                  {erroCadastroEmpresa && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 sm:col-span-2">{erroCadastroEmpresa}</p>}
                  <div className="flex gap-2 sm:col-span-2">
                    <button type="submit" disabled={!estaOnline || salvandoEmpresa || (tipoCadastroEmpresa === "autonomo" && empresasAutonomoSelecionadas.length === 0)} className="rounded-xl bg-gradient-to-r from-teal-600 to-blue-600 px-5 py-3 font-bold text-white disabled:opacity-60">{salvandoEmpresa ? "Salvando..." : empresaEdicaoId ? "Salvar alterações" : tipoCadastroEmpresa === "autonomo" ? "Cadastrar Autônomo" : "Cadastrar Empresa"}</button>
                    {empresaEdicaoId && <button type="button" onClick={cancelarEdicaoEmpresa} className="rounded-xl bg-slate-100 px-5 py-3 font-bold text-slate-700">Cancelar</button>}
                  </div>
                </form>
                <input value={buscaEmpresas} onChange={event => setBuscaEmpresas(event.target.value)} placeholder="Buscar por nome ou CNPJ..." className={`${INPUT_CLASS} mb-4`} />
                {erroExclusaoEmpresa && <p role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{erroExclusaoEmpresa}</p>}
                {erroAcessoEmpresa && <p role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{erroAcessoEmpresa}</p>}
                {mensagemEmpresa && <p role="status" className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{mensagemEmpresa}</p>}
                <div className="space-y-3">
                  {empresas.filter(empresa => {
                    const termo = buscaEmpresas.trim().toLocaleLowerCase("pt-BR");
                    return `${empresa.nome} ${empresa.cnpj || ""}`.toLocaleLowerCase("pt-BR").includes(termo)
                      || (buscaEmpresas.replace(/\D/g, "").length > 0 && String(empresa.cnpj || "").replace(/\D/g, "").includes(buscaEmpresas.replace(/\D/g, "")));
                  }).map(empresa => (
                    <article key={empresa.id} className={`rounded-2xl border bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-5 shadow-sm ${empresaAtual?.id === empresa.id ? "border-emerald-600 ring-2 ring-emerald-100" : "border-emerald-200"}`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <button type="button" onClick={() => { selecionarEmpresa(empresa.id); setCategoria("inicio"); }} className="min-w-0 flex-1 text-left">
                          <span className="text-2xl">🏢</span>
                          <span className="mt-2 block font-black">{empresa.nome}</span>
                          <span className="mt-1 block text-sm text-slate-500">CNPJ: {empresa.cnpj || "—"} · Responsável: {empresa.responsavel || "—"}</span>
                        </button>
                        <span className={`rounded-full px-3 py-1 text-xs font-black ${empresa.status === "Inativa" ? "bg-red-100 text-red-700" : "bg-green-100 text-green-700"}`}>{empresa.status === "Inativa" ? "Acesso bloqueado" : "Acesso ativo"}</span>
                      </div>
                      <div className="mt-3 grid gap-1 text-sm text-slate-600 sm:grid-cols-2">
                        <p><b>Login:</b> {empresa.login || "—"}</p><p><b>E-mail:</b> {empresa.email || "—"}</p><p><b>Telefone:</b> {empresa.telefone || "—"}</p>
                        {empresa.status === "Inativa" && empresa.motivo_bloqueio && <p className="font-semibold text-red-700 sm:col-span-2"><b>Motivo do bloqueio:</b> {empresa.motivo_bloqueio}</p>}
                      </div>
                      <div className="mt-4 flex flex-wrap gap-2">
                        <button type="button" onClick={() => editarEmpresa(empresa)} className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700">Editar</button>
                        {empresa.status === "Inativa"
                          ? <button type="button" onClick={() => {
                            if (window.confirm(`Reativar o acesso de "${empresa.nome}"?`)) void atualizarAcessoEmpresa(empresa, "unblock");
                          }} disabled={empresaAcessoSalvandoId === empresa.id} className="rounded-lg bg-emerald-100 px-3 py-2 text-xs font-bold text-emerald-800 disabled:cursor-not-allowed disabled:opacity-60">{empresaAcessoSalvandoId === empresa.id ? "Reativando..." : "Reativar acesso"}</button>
                          : <button type="button" onClick={() => abrirBloqueioEmpresa(empresa)} disabled={empresaAcessoSalvandoId === empresa.id} className="rounded-lg bg-amber-100 px-3 py-2 text-xs font-bold text-amber-900 disabled:cursor-not-allowed disabled:opacity-60">Bloquear acesso</button>}
                        <button type="button" onClick={() => void excluirEmpresa(empresa)} disabled={!estaOnline || empresaExcluindoId === empresa.id} className="rounded-lg bg-red-50 px-3 py-2 text-xs font-bold text-red-700 disabled:cursor-not-allowed disabled:opacity-60">{empresaExcluindoId === empresa.id ? "Excluindo..." : "Excluir"}</button>
                        <button type="button" onClick={() => void copiarLoginEmpresa(empresa)} className="rounded-lg bg-teal-50 px-3 py-2 text-xs font-bold text-teal-800">Copiar login e e-mail</button>
                      </div>
                    </article>
                  ))}
                  {empresas.length === 0 && <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center text-sm text-slate-600">Nenhuma empresa cadastrada.</p>}
                </div>
                {empresaBloqueioAtual && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-labelledby="titulo-bloqueio-empresa">
                    <form onSubmit={event => void confirmarBloqueioEmpresa(event)} className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
                      <h2 id="titulo-bloqueio-empresa" className="text-xl font-black text-slate-900">Bloquear acesso</h2>
                      <p className="mt-2 text-sm text-slate-600">O cliente <strong>{empresaBloqueioAtual.nome}</strong> perderá o acesso ao sistema. Os dados serão preservados e você poderá reativá-lo depois.</p>
                      <label className="mt-4 block text-xs font-bold text-slate-600">Motivo do bloqueio
                        <select value={motivoBloqueioEmpresa} onChange={event => setMotivoBloqueioEmpresa(event.target.value)} className={`${INPUT_CLASS} mt-1`}>
                          {MOTIVOS_BLOQUEIO_EMPRESA.map(motivo => <option key={motivo}>{motivo}</option>)}
                        </select>
                      </label>
                      {motivoBloqueioEmpresa === "Outro" && (
                        <label className="mt-3 block text-xs font-bold text-slate-600">Detalhe
                          <textarea required maxLength={280} value={detalheBloqueioEmpresa} onChange={event => setDetalheBloqueioEmpresa(event.target.value)} className={`${INPUT_CLASS} mt-1 min-h-20`} />
                        </label>
                      )}
                      {erroAcessoEmpresa && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{erroAcessoEmpresa}</p>}
                      <div className="mt-5 flex justify-end gap-2">
                        <button type="button" onClick={() => setEmpresaBloqueioAtual(null)} className="rounded-xl bg-slate-100 px-4 py-2.5 text-sm font-bold text-slate-700">Cancelar</button>
                        <button type="submit" disabled={empresaAcessoSalvandoId === empresaBloqueioAtual.id || (motivoBloqueioEmpresa === "Outro" && !detalheBloqueioEmpresa.trim())} className="rounded-xl bg-amber-700 px-4 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-60">{empresaAcessoSalvandoId === empresaBloqueioAtual.id ? "Bloqueando..." : "Confirmar bloqueio"}</button>
                      </div>
                    </form>
                  </div>
                )}
              </section>
            ) : ehAutonomo ? (
              <section>
                <div className="mb-5">
                  <p className="text-xs font-bold uppercase tracking-wider text-teal-700">GESTÃO DA CONSULTORIA</p>
                  <h1 className="mt-1 text-2xl font-black">Meus clientes</h1>
                  <p className="mt-1 text-sm text-slate-500">Cadastre cada empresa atendida e crie um login e senha para ela.</p>
                </div>
                <form onSubmit={salvarEmpresaConsultoria} className="mb-5 grid gap-3 rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-5 shadow-sm sm:grid-cols-2">
                  <label className="text-xs font-bold text-slate-600 sm:col-span-2">Nome da empresa *
                    <input required maxLength={160} value={empresaClienteForm.nome} onChange={event => setEmpresaClienteForm(atual => ({ ...atual, nome: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                  </label>
                  <label className="text-xs font-bold text-slate-600">CNPJ
                    <input value={empresaClienteForm.cnpj} onChange={event => setEmpresaClienteForm(atual => ({ ...atual, cnpj: event.target.value }))} placeholder="00.000.000/0001-00" className={`${INPUT_CLASS} mt-1`} />
                  </label>
                  <label className="text-xs font-bold text-slate-600">Responsável
                    <input value={empresaClienteForm.responsavel} onChange={event => setEmpresaClienteForm(atual => ({ ...atual, responsavel: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                  </label>
                  <label className="text-xs font-bold text-slate-600">Telefone
                    <input type="tel" value={empresaClienteForm.telefone} onChange={event => setEmpresaClienteForm(atual => ({ ...atual, telefone: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                  </label>
                  <label className="text-xs font-bold text-slate-600">Login (e-mail exclusivo do cliente) *
                    <input required type="email" autoComplete="email" value={empresaClienteForm.email} onChange={event => setEmpresaClienteForm(atual => ({ ...atual, email: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                    <span className="mt-1 block font-normal text-slate-500">Use um e-mail diferente do seu login de autônomo. Cada conta precisa de um e-mail único.</span>
                  </label>
                  <label className="text-xs font-bold text-slate-600">Senha inicial *
                    <span className="mt-1 flex gap-2">
                      <input required minLength={6} type={empresaSenhaVisivel ? "text" : "password"} autoComplete="new-password" value={empresaClienteForm.senha} onChange={event => setEmpresaClienteForm(atual => ({ ...atual, senha: event.target.value }))} className={INPUT_CLASS} />
                      <button type="button" onClick={() => setEmpresaSenhaVisivel(visivel => !visivel)} className="shrink-0 rounded-xl border border-slate-200 px-3 text-sm font-bold text-slate-700">{empresaSenhaVisivel ? "Ocultar" : "Mostrar"}</button>
                    </span>
                  </label>
                  <div className="flex items-end">
                    <button type="button" onClick={() => setEmpresaClienteForm(atual => ({ ...atual, senha: gerarSenhaAleatoria() }))} className="rounded-xl bg-sky-50 px-4 py-2.5 text-sm font-bold text-blue-700 hover:bg-sky-100">Gerar senha segura</button>
                  </div>
                  <p className="text-xs text-slate-500 sm:col-span-2">O cliente poderá cadastrar funcionários e registrar entregas de EPI. Os demais dados e documentos ficam disponíveis somente para consulta.</p>
                  <div className="sm:col-span-2">
                    <button type="submit" disabled={!estaOnline || salvandoEmpresa} className="rounded-xl bg-gradient-to-r from-teal-600 to-blue-600 px-5 py-3 font-bold text-white disabled:opacity-60">{salvandoEmpresa ? "Cadastrando..." : "Cadastrar cliente e gerar acesso"}</button>
                  </div>
                </form>
                {mensagemEmpresa && <p role="status" className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{mensagemEmpresa}</p>}
                <div className="space-y-3">
                  {empresas.map(empresa => (
                    <article key={empresa.id} className={`rounded-2xl border bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-5 shadow-sm ${empresaAtual?.id === empresa.id ? "border-emerald-600 ring-2 ring-emerald-100" : "border-emerald-200"}`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <h2 className="font-black">{empresa.nome}</h2>
                          <p className="mt-1 text-sm text-slate-600">CNPJ: {empresa.cnpj || "—"} · Responsável: {empresa.responsavel || "—"}</p>
                          <p className="mt-1 text-sm text-slate-600">Login: {empresa.email || "—"} · Telefone: {empresa.telefone || "—"}</p>
                        </div>
                        <span className={`rounded-full px-3 py-1 text-xs font-black ${empresa.status === "Inativa" ? "bg-red-100 text-red-700" : "bg-green-100 text-green-700"}`}>{empresa.status === "Inativa" ? "Acesso bloqueado pelo administrador" : "Acesso ativo"}</span>
                      </div>
                    </article>
                  ))}
                  {empresas.length === 0 && <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center text-sm text-slate-600">Você ainda não cadastrou clientes.</p>}
                </div>
              </section>
            ) : (
              <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center text-sm text-slate-600">Esta área é exclusiva para administradores.</p>
            )
          ) : categoria === "exames" ? (
              <section>
                <div className="mb-5">
                  <p className="text-xs font-bold uppercase tracking-wider text-teal-700">{empresaAtual?.nome || ""}</p>
                  <h1 className="mt-1 text-2xl font-black">Exames ocupacionais</h1>
                  <p className="mt-1 text-sm text-slate-500">Agende exames e acompanhe os resultados da empresa.</p>
                </div>
                {carregandoRegistros ? (
                  <p className="rounded-2xl border border-emerald-200 bg-emerald-50 p-8 text-center font-bold text-slate-600">Carregando exames, funcionários e clínicas...</p>
                ) : (
                  <>
                    <div className="grid items-start gap-4 lg:grid-cols-5">
                      <section className={`rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-4 shadow-sm ${ehClienteConsultoria ? "lg:col-span-5" : "lg:col-span-2"}`}>
                        <div className="mb-4 flex items-center justify-between">
                          <h2 className="text-lg font-black">🗓️ Calendário</h2>
                          <span className="rounded-full bg-cyan-50 px-3 py-1 text-xs font-bold text-teal-800">{registrosExameEmDia.length} no dia</span>
                        </div>
                        <label className="block text-xs font-bold text-slate-600">Clínica parceira
                          <select value={clinicaSelecionadaExame?.id || ""} onChange={event => setClinicaExameId(event.target.value)} className={`${INPUT_CLASS} mt-1`} disabled={!registros.clinicas.length}>
                            {!registros.clinicas.length && <option value="">Nenhuma clínica cadastrada</option>}
                            {registros.clinicas.map(clinica => <option key={clinica.id} value={clinica.id}>{clinica.nome}</option>)}
                          </select>
                        </label>
                        {clinicaSelecionadaExame ? (
                          <div className="mt-3 rounded-xl bg-cyan-50 p-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <p className="font-black text-slate-800">{clinicaSelecionadaExame.nome}</p>
                              {convenioVigente(clinicaSelecionadaExame)
                                ? <span className="rounded-full bg-green-100 px-2.5 py-1 text-[10px] font-black text-green-800">Convênio Vigente</span>
                                : <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-black text-amber-800">Convênio a confirmar</span>}
                            </div>
                            <p className="mt-1 text-xs text-slate-600">{clinicaSelecionadaExame.telefone || "Telefone não informado"}</p>
                            <p className="mt-1 text-xs text-slate-600">{clinicaSelecionadaExame.endereco || "Endereço não informado"}</p>
                          </div>
                        ) : (
                          <div className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
                            Cadastre uma clínica na aba Clínicas para agendar.
                            <button type="button" onClick={() => setCategoria("clinicas")} className="ml-1 font-black underline">Abrir Clínicas</button>
                          </div>
                        )}

                        <div className="mt-5 flex items-center justify-between gap-2">
                          <button type="button" aria-label="Mês anterior" onClick={() => {
                            const anterior = new Date(dataMesCalendario.getFullYear(), dataMesCalendario.getMonth() - 1, 1, 12);
                            const novaData = dataLocalISO(anterior);
                            setMesCalendario(novaData.slice(0, 7));
                            setDiaExameSelecionado(novaData);
                          }} className="rounded-lg border border-slate-200 px-3 py-2 font-black text-slate-700 hover:bg-slate-50">‹</button>
                          <h3 className="text-center font-black capitalize text-slate-800">{mesCalendarioTitulo}</h3>
                          <button type="button" aria-label="Próximo mês" onClick={() => {
                            const proximo = new Date(dataMesCalendario.getFullYear(), dataMesCalendario.getMonth() + 1, 1, 12);
                            const novaData = dataLocalISO(proximo);
                            setMesCalendario(novaData.slice(0, 7));
                            setDiaExameSelecionado(novaData);
                          }} className="rounded-lg border border-slate-200 px-3 py-2 font-black text-slate-700 hover:bg-slate-50">›</button>
                        </div>
                        <div className="mt-3 grid grid-cols-7 gap-1 text-center text-[10px] font-black uppercase text-slate-500">
                          {["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"].map(dia => <span key={dia} className="py-2">{dia}</span>)}
                        </div>
                        <div className="grid grid-cols-7 gap-1">
                          {diasCalendario.map((dia, index) => {
                            if (!dia) return <span key={`vazio-${index}`} />;
                            const quantidade = registros.exames.filter(item => String(item.data || "").slice(0, 10) === dia).length;
                            const selecionado = dia === diaExameSelecionado;
                            const hoje = dia === dataLocalISO(new Date());
                            return (
                              <button key={dia} type="button" onClick={() => { setDiaExameSelecionado(dia); setMesCalendario(dia.slice(0, 7)); }} className={`min-h-[64px] rounded-lg border p-1 text-left transition ${selecionado ? "border-teal-700 bg-teal-700 text-white" : quantidade ? "border-teal-100 bg-teal-50 text-teal-900 hover:bg-teal-100" : "border-transparent text-slate-700 hover:bg-slate-50"} ${hoje && !selecionado ? "border-2 border-teal-600" : ""}`}>
                                <span className="block text-xs font-black">{Number(dia.slice(-2))}</span>
                                {quantidade > 0 && <span className={`mt-1 block text-[9px] leading-tight ${selecionado ? "text-teal-50" : "text-teal-800"}`}>{quantidade} exame(s)</span>}
                              </button>
                            );
                          })}
                        </div>
                        <div className="mt-5 border-t border-slate-100 pt-4">
                          <h3 className="font-black">Exames em {formatarData(diaExameSelecionado)} - {registrosExameEmDia.length}</h3>
                          {registrosExameEmDia.length ? (
                            <ul className="mt-3 space-y-2">
                              {registrosExameEmDia.map(exame => (
                                <li key={exame.id} className="flex items-start justify-between gap-2 rounded-xl bg-slate-50 p-3 text-sm">
                                  <span className="min-w-0">🩺 <b>{exame.funcionario || exame.nome}</b><span className="block pl-6 text-xs text-slate-500">{exame.tipo} · {exame.clinica || "Clínica não informada"}</span></span>
                                  {!ehClienteConsultoria && <button type="button" onClick={() => void excluirRegistro(exame)} disabled={!estaOnline} className="shrink-0 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-700 disabled:opacity-50">Excluir</button>}
                                </li>
                              ))}
                            </ul>
                          ) : <p className="mt-2 text-sm text-slate-500">Nenhum exame nesse dia.</p>}
                        </div>
                      </section>

                      {!ehClienteConsultoria && <section className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-4 shadow-sm lg:col-span-3 md:p-5">
                        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                          <h2 className="text-lg font-black">📋 Marcar Exame - {formatarData(diaExameSelecionado)}</h2>
                          <span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-black text-teal-800">{tiposExameSelecionados.length} selecionado(s)</span>
                        </div>
                        <label className="block text-sm font-bold text-slate-700">Passo 1 - Pesquisar funcionário / CPF
                          <div className="mt-1 flex gap-2">
                            <input disabled={!!funcionarioSelecionadoExame} value={buscaFuncionarioExame} onChange={event => setBuscaFuncionarioExame(event.target.value)} placeholder="🔍 Digite nome ou CPF do funcionário..." className={`${INPUT_CLASS} text-base`} />
                            {funcionarioSelecionadoExame && <button type="button" onClick={() => { setFuncionarioExameId(""); setBuscaFuncionarioExame(""); }} className="rounded-xl border border-slate-200 px-4 font-black text-slate-600" aria-label="Trocar funcionário">×</button>}
                          </div>
                        </label>
                        {funcionarioSelecionadoExame ? (
                          <div className="mt-2 rounded-xl border border-teal-200 bg-cyan-50 p-3 text-sm">
                            <p className="font-black text-slate-800">👷 {funcionarioSelecionadoExame.nome}</p>
                            <p className="mt-1 text-xs text-slate-600">CPF: {formatarCpf(funcionarioSelecionadoExame.cpf)} · Setor: {funcionarioSelecionadoExame.setor || "—"}</p>
                            <p className="mt-1 text-[11px] text-slate-500">O PIN não é exibido por segurança.</p>
                          </div>
                        ) : termoFuncionarioExame ? (
                          <div className="mt-1 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
                            {funcionariosSugeridosExame.length ? funcionariosSugeridosExame.map(funcionario => (
                              <button key={funcionario.id} type="button" onClick={() => { setFuncionarioExameId(funcionario.id); setBuscaFuncionarioExame(`${funcionario.nome}${funcionario.cpf ? ` · CPF ${formatarCpf(funcionario.cpf)}` : ""}`); }} className="block w-full rounded-lg px-3 py-2 text-left hover:bg-cyan-50">
                                <span className="block text-sm font-bold text-slate-800">👷 {funcionario.nome}</span>
                                <span className="mt-0.5 block text-xs text-slate-500">CPF: {formatarCpf(funcionario.cpf)} · Setor: {funcionario.setor || "—"}</span>
                              </button>
                            )) : <p className="p-3 text-sm text-slate-500">Nenhum funcionário encontrado pelo nome ou CPF.</p>}
                          </div>
                        ) : <p className="mt-1 text-xs text-slate-500">A seleção do funcionário é obrigatória para confirmar.</p>}

                        <div className="mt-5">
                          <div className="mb-3">
                            <h3 className="font-black text-slate-800">Passo 2 - Tipos de exame</h3>
                            <p className="mt-1 text-xs text-slate-500">Selecione os exames necessários</p>
                          </div>
                          <div className="grid gap-2 sm:grid-cols-2">
                            {TIPOS_EXAME.map(exame => {
                              const marcado = tiposExameSelecionados.includes(exame.tipo);
                              return (
                                <label key={exame.tipo} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition ${marcado ? "border-teal-500 bg-cyan-50" : "border-slate-200 bg-white hover:border-teal-200"}`}>
                                  <input type="checkbox" checked={marcado} onChange={() => setTiposExameSelecionados(atual => marcado ? atual.filter(tipo => tipo !== exame.tipo) : [...atual, exame.tipo])} className="mt-1 h-4 w-4 accent-teal-700" />
                                  <span className="min-w-0 flex-1">
                                    <span className="flex flex-wrap items-center justify-between gap-1">
                                      <b className="text-sm text-slate-800">{exame.tipo}</b>
                                      <span className={`rounded-full px-2 py-0.5 text-[9px] font-black ${exame.obrigatorio ? "bg-blue-100 text-blue-800" : "bg-slate-100 text-slate-600"}`}>{exame.obrigatorio ? "Obrigatório" : "Opcional"}</span>
                                    </span>
                                    <span className="mt-1 block text-xs text-slate-500">{exame.descricao}</span>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                        <button type="button" onClick={() => void confirmarAgendamentoExame()} disabled={!estaOnline || salvando || !funcionarioSelecionadoExame || !clinicaSelecionadaExame || tiposExameSelecionados.length === 0} className="mt-5 w-full rounded-xl bg-gradient-to-r from-teal-600 to-blue-600 px-4 py-4 text-sm font-black text-white shadow-sm disabled:cursor-not-allowed disabled:opacity-50">
                          {salvando ? "Agendando..." : `✅ Confirmar agendamento - ${formatarData(diaExameSelecionado)}`}
                        </button>
                      </section>}
                    </div>

                    <section className="mt-5 rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-4 shadow-sm md:p-5">
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                        <h2 className="text-lg font-black">Exames Agendados - Total: {registros.exames.length}</h2>
                        <span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-bold text-teal-800">{examesOrdenados.length} exibido(s)</span>
                      </div>
                      <input value={buscaExames} onChange={event => setBuscaExames(event.target.value)} placeholder="Buscar exame por nome, tipo ou CPF..." className={`${INPUT_CLASS} mb-4`} />
                      {examesOrdenados.length ? (
                        <div className="space-y-3">
                          {examesOrdenados.map(exame => {
                            const resultado = String(exame.resultado || "Aguardando");
                            const corResultado = /inapto/i.test(resultado) ? "bg-red-100 text-red-800" : /apto/i.test(resultado) ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-900";
                            return (
                              <article key={exame.id} className="rounded-xl border border-slate-200 p-4">
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                  <div className="min-w-0">
                                    <h3 className="font-black text-slate-800">🩺 {exame.funcionario || exame.nome} <span className="font-semibold text-slate-600">- {exame.tipo}</span></h3>
                                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
                                      <span>{formatarData(String(exame.data || ""))}</span>
                                      <span>{exame.clinica || "Clínica não informada"}</span>
                                      {exame.cpf && <span>CPF: {formatarCpf(exame.cpf)}</span>}
                                      <span className={`rounded-full px-2.5 py-1 text-xs font-black ${corResultado}`}>{resultado}</span>
                                    </div>
                                  </div>
                                  {!ehClienteConsultoria && <div className="flex gap-2">
                                    <button type="button" onClick={() => abrirEditar(exame)} disabled={!estaOnline} className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700 disabled:opacity-50">Editar</button>
                                    <button type="button" onClick={() => void excluirRegistro(exame)} disabled={!estaOnline} className="rounded-lg bg-red-50 px-3 py-2 text-xs font-bold text-red-700 disabled:opacity-50">Excluir</button>
                                  </div>}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      ) : <p className="rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-500">Nenhum exame agendado encontrado.</p>}
                    </section>
                  </>
                )}
              </section>
          ) : (
            <section>
              <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-teal-700">{empresaAtual?.nome || ""}</p>
                  <h1 className="mt-1 text-2xl font-black">{titulo}</h1>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => imprimirRelatorio(titulo)} className="rounded-xl border border-teal-700 px-4 py-2.5 text-sm font-bold text-teal-800 hover:bg-teal-50">📄 Gerar PDF</button>
                  {categoria === "funcionarios" && (
                    <>
                      <input
                        ref={funcionarioXmlInputRef}
                        type="file"
                        accept=".xml,application/xml,text/xml"
                        className="hidden"
                        onChange={event => {
                          const arquivo = event.target.files?.[0] || null;
                          event.target.value = "";
                          void importarFuncionarioXml(arquivo);
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => funcionarioXmlInputRef.current?.click()}
                        disabled={!estaOnline || importandoFuncionarioXml}
                        className="rounded-xl border border-teal-700 px-4 py-2.5 text-sm font-bold text-teal-800 hover:bg-teal-50 disabled:opacity-50"
                      >
                        {importandoFuncionarioXml ? "Lendo XML..." : "Importar S-2200 XML"}
                      </button>
                    </>
                  )}
                  {(!ehClienteConsultoria || categoria === "funcionarios" || categoria === "epis") && <button onClick={abrirNovo} disabled={!estaOnline && categoria !== "epis"} className="rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50">
                    {categoria === "epis" ? "＋ Registrar entrega de EPI" : categoria === "tecnico" ? "Editar dados técnicos" : `+ Cadastrar ${CATEGORIAS.find(item => item.id === categoria)?.singular}`}
                  </button>}
                </div>
              </div>

              {categoria === "funcionarios" && (
                <div className="mb-4">
                  <label className="mb-1 block text-xs font-bold text-slate-500">Filtrar por setor</label>
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => { setFiltroSetor("Todos"); setBusca(""); setListarTodosFuncionarios(true); }} className={`rounded-full px-3 py-1.5 text-xs font-bold ${filtroSetor === "Todos" && listarTodosFuncionarios ? "bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm" : "bg-gradient-to-r from-emerald-50 to-lime-50 text-slate-700"}`}>
                      Listar todos ({registros.funcionarios.length})
                    </button>
                    {SETORES.map(setor => {
                      const total = registros.funcionarios.filter(item => (item.setor || "Outro") === setor).length;
                      return <button key={setor} onClick={() => { setFiltroSetor(setor); setListarTodosFuncionarios(true); }} className={`rounded-full px-3 py-1.5 text-xs font-bold ${filtroSetor === setor ? "bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm" : "bg-gradient-to-r from-emerald-50 to-lime-50 text-slate-700"}`}>{setor} ({total})</button>;
                    })}
                  </div>
                </div>
              )}

              {categoria === "inspecoes" && (
                <label className="mb-3 block max-w-xl text-xs font-bold text-slate-500">Filtrar por Tipo NR
                  <select value={filtroTipoInspecao} onChange={event => setFiltroTipoInspecao(event.target.value)} className={`${INPUT_CLASS} mt-1`}>
                    <option>Todos</option>
                    {TIPOS_INSPECAO.map(tipo => <option key={tipo}>{tipo}</option>)}
                  </select>
                </label>
              )}

              {categoria === "riscos" && (
                <section className="mb-4 rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-4 shadow-sm">
                  <div className="mb-3 flex flex-wrap gap-2">
                    {["PGR", "LTCAT", "PCMSO"].map(tipo => (
                      <button key={tipo} onClick={() => imprimirRelatorio(tipo)} className="rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-teal-800">Gerar {tipo}</button>
                    ))}
                  </div>
                  <h2 className="font-black">Catálogo de riscos ocupacionais</h2>
                  <p className="mt-1 text-xs text-slate-500">Selecione um risco para preencher o cadastro. Revise e complete o GHE/setor e as medidas de controle conforme avaliação profissional.</p>
                  <div className="mt-3 divide-y divide-emerald-100 overflow-hidden rounded-xl border border-emerald-200 bg-white/50">
                    {CATALOGO_RISCOS.map(risco => (
                      <article key={risco.nome} className="flex flex-col gap-3 p-3 transition hover:bg-emerald-100/70 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="text-sm font-bold">{risco.nome}</p>
                          <p className="mt-0.5 text-xs text-slate-600">{risco.tipo} · {risco.agente}</p>
                        </div>
                        {!ehClienteConsultoria && <button
                          onClick={() => {
                            setEditando(null);
                            setForm({ nome: risco.nome, tipo: risco.tipo, agente: risco.agente, limite: risco.limite, ghe: "", epi: "" });
                            setModal(true);
                          }}
                          className="shrink-0 self-start rounded-lg bg-gradient-to-r from-emerald-100 to-teal-100 px-3 py-2 text-xs font-bold text-emerald-900 transition hover:from-emerald-200 hover:to-teal-200 sm:self-auto"
                        >+ Adicionar</button>}
                      </article>
                    ))}
                  </div>
                </section>
              )}

              {categoria === "documentos" && (
                <div className="mb-3 flex flex-wrap gap-2">
                  {!ehClienteConsultoria && <button type="button" onClick={() => {
                    setErro("");
                    setArquivoCatXml(null);
                    setCatXmlArquivado(false);
                    setMensagemCatXml("");
                    setCatForm(novoFormularioCAT());
                    setCatModalAberto(true);
                  }} className="rounded-lg bg-teal-700 px-3 py-2 text-sm font-bold text-white hover:bg-teal-800">📄 Gerar documento de CAT</button>}
                  <select value={pastaAtual} onChange={event => setPastaAtual(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                    {["Todas", "PGR", "PCMSO", "ASO / Exames", "Laudos", "Treinamentos", "Outros"].map(pasta => <option key={pasta}>{pasta}</option>)}
                  </select>
                  <select value={filtroStatus} onChange={event => setFiltroStatus(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                    {["Todos", "Vencido", "A vencer", "Em dia", "Sem data"].map(status => <option key={status}>{status}</option>)}
                  </select>
                </div>
              )}
              {categoria === "extintores" && (
                <div className="mb-3">
                  <select value={filtroStatus} onChange={event => setFiltroStatus(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                    {["Todos", "Vencido", "A vencer", "Em dia", "Sem data"].map(status => <option key={status}>{status}</option>)}
                  </select>
                </div>
              )}

              {categoria === "extintores" && (
                <>
                  <div className="mb-3 grid gap-2 sm:grid-cols-3">
                    <div className="flex items-center justify-between rounded-xl border border-red-200 bg-gradient-to-r from-red-50 to-rose-100 p-3 text-red-800">
                      <span className="text-xs font-black">🔴 Vencidos</span><strong className="text-2xl">{contagemExtintores.vencidos}</strong>
                    </div>
                    <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-gradient-to-r from-amber-50 to-orange-100 p-3 text-amber-900">
                      <span className="text-xs font-black">🟠 A vencer · 30 dias</span><strong className="text-2xl">{contagemExtintores.aVencer}</strong>
                    </div>
                    <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-green-100 p-3 text-emerald-900">
                      <span className="text-xs font-black">🟢 Em dia</span><strong className="text-2xl">{contagemExtintores.emDia}</strong>
                    </div>
                  </div>
                  <p className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">O status considera somente a data da próxima recarga. A última recarga fica registrada como histórico.</p>
                </>
              )}

              <div className="mb-4 flex flex-col gap-2 sm:flex-row">
                <input value={busca} onChange={event => setBusca(event.target.value)} placeholder={`Buscar ${titulo.toLocaleLowerCase("pt-BR")}...`} className="w-full flex-1 rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 via-teal-50 to-lime-50 px-3 py-3 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100" />
                {categoria === "funcionarios" && <button type="button" onClick={() => { setBusca(""); setFiltroSetor("Todos"); setListarTodosFuncionarios(true); }} className="rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 px-4 py-3 text-sm font-black text-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">Listar todos</button>}
              </div>

              {carregandoRegistros ? (
                <p className="rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-lime-50 p-6 text-center font-bold text-slate-600">Carregando dados...</p>
              ) : categoria === "funcionarios" && !busca.trim() && !listarTodosFuncionarios ? (
                <p className="rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 via-teal-50 to-lime-50 p-6 text-center text-sm font-semibold text-slate-600">Digite um nome na pesquisa ou use “Listar todos” para consultar os funcionários.</p>
              ) : listaAtual.length === 0 ? (
                <p className="rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-lime-50 p-6 text-center text-sm text-slate-600">Nenhum registro encontrado.</p>
              ) : (
                <div className="space-y-3">
                  {listaAtual.map(registro => {
                    const statusPrazoRegistro = categoria === "extintores"
                      ? statusPrazo(registro.proxima_recarga)
                      : categoria === "epis" && registro.validade
                        ? statusPrazo(registro.validade)
                        : null;
                    const classesStatusPrazo = statusPrazoRegistro === "Vencido"
                      ? "border-red-200 bg-red-100 text-red-800"
                      : statusPrazoRegistro === "A vencer"
                        ? "border-amber-200 bg-amber-100 text-amber-900"
                        : statusPrazoRegistro === "Em dia"
                          ? "border-emerald-200 bg-emerald-100 text-emerald-800"
                          : "border-slate-200 bg-slate-100 text-slate-600";
                    return (
                      <article key={registro.id} className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-4 shadow-sm shadow-emerald-900/10">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h2 className="font-extrabold">
                                {categoria === "epis" && <span className="mr-2" aria-hidden="true">{CATALOGO_EPIS.find(item => item.nome === registro.nome)?.icone || "🦺"}</span>}
                                {registro.nome || registro.titulo || registro.descricao || registro.localizacao || registro.ghe || "Registro"}
                              </h2>
                              {statusPrazoRegistro && <span className={`rounded-full border px-2.5 py-1 text-[10px] font-black uppercase tracking-wide ${classesStatusPrazo}`}>{statusPrazoRegistro}</span>}
                            </div>
                            {categoria === "extintores" && (
                              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                                <div className="rounded-xl border border-teal-200 bg-teal-100/70 px-3 py-2">
                                  <span className="block text-[10px] font-black uppercase tracking-wide text-teal-800">Última recarga</span>
                                  <strong className="mt-0.5 block text-sm text-slate-800">{registro.ultima_recarga ? formatarData(String(registro.ultima_recarga)) : "Não informada"}</strong>
                                </div>
                                <div className={`rounded-xl border px-3 py-2 ${classesStatusPrazo}`}>
                                  <span className="block text-[10px] font-black uppercase tracking-wide">Próxima recarga</span>
                                  <strong className="mt-0.5 block text-sm">{registro.proxima_recarga ? formatarData(String(registro.proxima_recarga)) : "Não informada"}</strong>
                                </div>
                              </div>
                            )}
                            <div className="mt-2 grid gap-x-6 gap-y-1 text-sm text-slate-600 sm:grid-cols-2">
                              {CAMPOS[categoria].filter(campo => (campo.chave !== "nome" || !registro.titulo) && (categoria !== "extintores" || (campo.chave !== "ultima_recarga" && campo.chave !== "proxima_recarga"))).map(campo => {
                                const valor = registro[campo.chave];
                                if (valor === undefined || valor === null || valor === "") return null;
                                return <p key={campo.chave}><span className="font-semibold text-slate-500">{campo.rotulo}:</span> {campo.tipo === "date" ? formatarData(String(valor)) : String(valor)}</p>;
                              })}
                              {(categoria === "documentos" || categoria === "epis") && registro.arquivo && (
                                <button type="button" onClick={() => void abrirDocumento(registro)} className="text-left font-bold text-teal-700 underline">
                                  📎 {categoria === "epis" ? "Nota fiscal de compra" : "Abrir arquivo"}: {registro.arquivo}
                                </button>
                              )}
                              {categoria === "epis" && registro.offline_registrado_em && (
                                <p className="font-semibold text-amber-800">
                                  Capturada offline no dispositivo em {new Date(String(registro.offline_registrado_em)).toLocaleString("pt-BR")}.
                                </p>
                              )}
                              {categoria === "epis" && registro.assinatura && (
                                <>
                                  <p className="font-semibold text-teal-800">
                                    Confirmação: {registro.assinatura.metodo === "pin_biometria_assinatura" ? "PIN + verificação WebAuthn + assinatura manuscrita" : registro.assinatura.metodo === "pin" ? "PIN" : registro.assinatura.metodo === "webauthn" ? "Autenticador do dispositivo" : registro.assinatura.metodo === "assinatura" || registro.assinatura.metodo === "punho" ? "Assinatura manuscrita" : registro.assinatura.metodo === "digitada" ? "Assinatura digitada + PIN" : "Sem confirmação verificável"}
                                    {registro.assinatura.confirmado_em ? ` · ${new Date(registro.assinatura.confirmado_em).toLocaleString("pt-BR")}` : ""}
                                  </p>
                                  {typeof (registro.assinaturaImg || registro.assinatura.imagem) === "string" && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(registro.assinaturaImg || registro.assinatura.imagem) && (
                                    <img src={registro.assinaturaImg || registro.assinatura.imagem} alt={`Assinatura de ${registro.assinatura.nome || "funcionário"}`} className="mt-2 max-h-24 max-w-xs rounded border border-slate-200 bg-white p-2" />
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                          {categoria === "epis" ? <button onClick={() => imprimirTermoEpi(registro)} className="rounded-lg bg-teal-50 px-3 py-2 text-xs font-bold text-teal-800">📄 Termo PDF</button> : <div className="flex gap-2">
                            {(!ehClienteConsultoria || categoria === "funcionarios") && <button onClick={() => abrirEditar(registro)} disabled={!estaOnline} className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200 disabled:opacity-50">Editar</button>}
                            {!ehClienteConsultoria && <button onClick={() => void excluirRegistro(registro)} disabled={!estaOnline} className="rounded-lg bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50">Excluir</button>}
                          </div>}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </main>
      </div>

      {modal && categoria !== "inicio" && categoria !== "empresas" && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-slate-950/50 p-0 sm:items-center sm:p-4" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setModal(false); }}>
          {categoria === "epis" ? (
            <form onSubmit={salvarEntregaEpi} className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-5 shadow-2xl sm:rounded-2xl">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-black">Registrar entrega de EPI</h2>
                <button type="button" onClick={() => setModal(false)} aria-label="Fechar" className="rounded-lg px-3 py-1 text-xl text-slate-500 hover:bg-slate-100">×</button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="relative text-xs font-bold text-slate-600 sm:col-span-2">Buscar funcionário por nome ou CPF
                  <input
                    required
                    value={buscaFuncionarioEpi}
                    onFocus={() => setListaFuncionariosEpiAberta(true)}
                    onChange={event => { setBuscaFuncionarioEpi(event.target.value); setEntregaEpi(atual => ({ ...atual, employeeId: "" })); setPinVerificado(false); setWebAuthnToken(""); setWebAuthnVerificadoEm(""); setNomeDigitadoAssinatura(""); limparAssinatura(); setListaFuncionariosEpiAberta(true); }}
                    placeholder="Digite nome ou CPF"
                    className={`${INPUT_CLASS} mt-1`}
                  />
                  {listaFuncionariosEpiAberta && (
                    <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-48 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
                      {funcionariosSugeridos.length ? funcionariosSugeridos.map(funcionario => (
                        <button key={funcionario.id} type="button" onMouseDown={event => event.preventDefault()} onClick={() => { setEntregaEpi(atual => ({ ...atual, employeeId: funcionario.id })); setBuscaFuncionarioEpi(`${funcionario.nome}${funcionario.cpf ? ` · ${funcionario.cpf}` : ""}`); setPinConfirmacao(""); setPinVerificado(false); setWebAuthnToken(""); setWebAuthnVerificadoEm(""); setNomeDigitadoAssinatura(""); limparAssinatura(); setListaFuncionariosEpiAberta(false); }} className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-teal-50">
                          <span className="font-bold">{funcionario.nome}</span>{funcionario.cpf && <span className="ml-2 text-slate-500">{funcionario.cpf}</span>}
                        </button>
                      )) : <p className="p-3 text-xs text-slate-500">Nenhum funcionário encontrado.</p>}
                    </div>
                  )}
                  {entregaEpi.employeeId && <span className="mt-1 block text-xs text-teal-700">Funcionário selecionado</span>}
                </label>
                <label className="relative text-xs font-bold text-slate-600">EPI entregue
                  <input
                    required
                    value={entregaEpi.nome}
                    onFocus={() => setCatalogoEpiAberto(true)}
                    onChange={event => { setEntregaEpi(atual => ({ ...atual, nome: event.target.value })); setCatalogoEpiAberto(true); }}
                    placeholder="Digite o EPI ou uma sigla (C, B, L...)"
                    disabled={pinVerificado}
                    className={`${INPUT_CLASS} mt-1`}
                  />
                  {catalogoEpiAberto && (
                    <div role="listbox" aria-label="Catálogo de EPIs" className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
                      {episSugeridos.length ? episSugeridos.map((item, index) => (
                        <button
                          key={`${item.nome}-${index}`}
                          type="button"
                          role="option"
                          aria-selected={entregaEpi.nome === item.nome}
                          onMouseDown={event => event.preventDefault()}
                          onClick={() => { setEntregaEpi(atual => ({ ...atual, nome: item.nome })); setCatalogoEpiAberto(false); }}
                          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-teal-50"
                        >
                          <span className="text-xl" aria-hidden="true">{item.icone}</span>
                          <span className="flex-1 font-semibold text-slate-800">{item.nome}</span>
                          <span className="rounded bg-slate-100 px-2 py-1 text-[10px] font-black text-slate-500">{item.codigo}</span>
                        </button>
                      )) : <p className="p-3 text-xs text-slate-500">Nenhum item encontrado. Você pode informar outro EPI no campo.</p>}
                    </div>
                  )}
                </label>
                <label className="text-xs font-bold text-slate-600">Certificado de Aprovação (CA)
                  <input disabled={pinVerificado} value={entregaEpi.ca} onChange={event => setEntregaEpi(atual => ({ ...atual, ca: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                </label>
                <label className="text-xs font-bold text-slate-600">Tipo / modelo
                  <input disabled={pinVerificado} value={entregaEpi.tipo} onChange={event => setEntregaEpi(atual => ({ ...atual, tipo: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                </label>
                <label className="text-xs font-bold text-slate-600">Quantidade
                  <input disabled={pinVerificado} required min="1" type="number" value={entregaEpi.quantidade} onChange={event => setEntregaEpi(atual => ({ ...atual, quantidade: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                </label>
                <label className="text-xs font-bold text-slate-600">Data de entrega
                  <input disabled={pinVerificado} required type="date" value={entregaEpi.data_entrega} onChange={event => setEntregaEpi(atual => ({ ...atual, data_entrega: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                </label>
                <label className="text-xs font-bold text-slate-600">Validade do EPI (opcional)
                  <input disabled={pinVerificado} type="date" value={entregaEpi.validade} onChange={event => setEntregaEpi(atual => ({ ...atual, validade: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
                  <span className="mt-1 block font-normal text-slate-500">Se informada, haverá alerta quando vencer ou estiver a até 30 dias do vencimento.</span>
                </label>
              </div>
              <fieldset className="mt-4 rounded-xl border border-slate-200 p-4">
                <legend className="px-1 text-sm font-bold text-slate-700">2. Escolha uma forma de validação</legend>
                <div className="grid gap-2 sm:grid-cols-3">
                  {([
                    ["pin", "PIN do funcionário"],
                    ["webauthn", "Autenticador WebAuthn"],
                    ["assinatura", "Assinatura manuscrita"],
                  ] as const).map(([metodo, rotulo]) => (
                    <label key={metodo} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-xs font-semibold ${metodoConfirmacaoEpi === metodo ? "border-teal-600 bg-teal-50 text-teal-900" : "border-slate-200 text-slate-600"}`}>
                      <input
                        type="radio"
                        name="metodoConfirmacaoEpi"
                        value={metodo}
                        checked={metodoConfirmacaoEpi === metodo}
                        disabled={!estaOnline && metodo !== "assinatura"}
                        onChange={() => {
                          setMetodoConfirmacaoEpi(metodo);
                          setPinConfirmacao("");
                          setPinVerificado(false);
                          setWebAuthnToken("");
                          setWebAuthnVerificadoEm("");
                          setNomeDigitadoAssinatura("");
                          limparAssinatura();
                        }}
                      />
                      {rotulo}
                    </label>
                  ))}
                </div>
                {!estaOnline && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Sem conexão: use assinatura manuscrita e confirmação de recebimento. A entrega ficará pendente até a internet voltar; PIN e WebAuthn exigem validação online.</p>}
                {metodoConfirmacaoEpi === "pin" && (
                  <>
                    <label className="mt-3 block text-xs font-bold text-slate-600">PIN de 4 dígitos
                      <input required inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" value={pinConfirmacao} onChange={event => { setPinConfirmacao(event.target.value.replace(/\D/g, "").slice(0, 4)); setPinVerificado(false); }} className={`${INPUT_CLASS} mt-1`} />
                    </label>
                    <button type="button" onClick={() => void verificarPinEntrega()} disabled={!estaOnline || verificandoPin || !entregaEpi.employeeId || pinConfirmacao.length !== 4} className="mt-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
                      {verificandoPin ? "Verificando..." : "Verificar PIN"}
                    </button>
                    {pinVerificado && <p role="status" className="mt-2 text-sm font-bold text-green-700">PIN verificado no Supabase.</p>}
                  </>
                )}
                {metodoConfirmacaoEpi === "webauthn" && (
                  <>
                    <label className="mt-3 block text-xs font-bold text-slate-600">PIN para primeiro cadastro do autenticador (se solicitado)
                      <input inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" value={pinConfirmacao} onChange={event => setPinConfirmacao(event.target.value.replace(/\D/g, "").slice(0, 4))} className={`${INPUT_CLASS} mt-1`} />
                    </label>
                    <button type="button" onClick={() => void coletarAutenticador()} disabled={!estaOnline || !entregaEpi.employeeId || coletandoBiometria || !!webAuthnToken} className="mt-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
                      {coletandoBiometria ? "Aguardando autenticador..." : webAuthnToken ? "Autenticador verificado" : "Cadastrar / autenticar"}
                    </button>
                    {webAuthnVerificadoEm && <p role="status" className="mt-2 text-sm font-bold text-green-700">Verificação local WebAuthn confirmada · {new Date(webAuthnVerificadoEm).toLocaleString("pt-BR")}</p>}
                    <p className="mt-2 text-xs text-slate-500">Pode usar autenticador integrado ou chave USB compatível com FIDO2/WebAuthn. Leitores USB genéricos sem esse suporte não funcionam diretamente pelo navegador. Após o cadastro inicial, o autenticador pode validar a entrega sozinho.</p>
                  </>
                )}
                {metodoConfirmacaoEpi === "assinatura" && (
                  <>
                    <p className="text-xs text-slate-500">Assine usando o dedo, caneta ou mouse.</p>
                    <label className="mt-3 block text-xs font-bold text-slate-600">Digite o nome completo do funcionário
                      <input required value={nomeDigitadoAssinatura} onChange={event => setNomeDigitadoAssinatura(event.target.value)} className={`${INPUT_CLASS} mt-1`} />
                    </label>
                    <canvas
                      ref={assinaturaCanvas}
                      width={500}
                      height={140}
                      onPointerDown={iniciarAssinatura}
                      onPointerMove={desenharAssinatura}
                      onPointerUp={() => { desenhandoAssinatura.current = false; }}
                      onPointerCancel={() => { desenhandoAssinatura.current = false; }}
                      className="mt-2 h-36 w-full touch-none rounded-lg border border-slate-300 bg-white"
                      aria-label="Campo de assinatura manuscrita"
                    />
                    <button type="button" onClick={limparAssinatura} className="mt-2 rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700">Limpar assinatura</button>
                  </>
                )}
              </fieldset>
              {!ehClienteConsultoria && <label className="mt-4 block text-xs font-bold text-slate-600">
                Nota fiscal de compra (opcional; PDF, imagem, Word ou Excel até 20 MB)
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx"
                  onChange={event => setArquivoNotaFiscalEpi(event.target.files?.[0] || null)}
                  className={`${INPUT_CLASS} mt-1`}
                />
                <span className="mt-1 block font-normal text-slate-500">
                  {arquivoNotaFiscalEpi?.name || "Será armazenada em área privada da empresa e vinculada a esta entrega."}
                </span>
              </label>}
              <label className="mt-4 flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
                <input required type="checkbox" checked={consentimento} onChange={event => setConsentimento(event.target.checked)} className="mt-0.5" />
                Confirmo que o funcionário recebeu o EPI descrito e autorizou o registro desta confirmação.
              </label>
              <p className="mt-3 rounded-lg bg-sky-50 p-3 text-xs text-sky-900">A entrega pode ser validada por uma única opção: PIN, autenticador do dispositivo ou assinatura manuscrita. A confirmação de recebimento continua obrigatória. Offline, somente assinatura manuscrita fica disponível.</p>
              <div className="mt-5 flex gap-2">
                <button type="submit" disabled={(!estaOnline && metodoConfirmacaoEpi !== "assinatura") || salvando || (metodoConfirmacaoEpi === "pin" && !pinVerificado) || (metodoConfirmacaoEpi === "webauthn" && !webAuthnToken) || (metodoConfirmacaoEpi === "assinatura" && (!assinaturaFeita || !entregaEpi.employeeId || nomeDigitadoAssinatura.trim().toLocaleLowerCase("pt-BR") !== (registros.funcionarios.find(item => item.id === entregaEpi.employeeId)?.nome || "").trim().toLocaleLowerCase("pt-BR"))) || !consentimento} className="flex-1 rounded-xl bg-teal-700 px-4 py-3 font-bold text-white disabled:opacity-60">{salvando ? "Registrando..." : !estaOnline ? "Guardar pendente" : "Salvar entrega"}</button>
                <button type="button" onClick={() => setModal(false)} className="rounded-xl bg-slate-100 px-4 py-3 font-bold text-slate-700">Cancelar</button>
              </div>
            </form>
          ) : (
          <form onSubmit={salvarRegistro} className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-5 shadow-2xl sm:rounded-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-black">{editando ? "Editar" : "Cadastrar"} {CATEGORIAS.find(item => item.id === categoria)?.singular}</h2>
              <button type="button" onClick={() => setModal(false)} aria-label="Fechar" className="rounded-lg px-3 py-1 text-xl text-slate-500 hover:bg-slate-100">×</button>
            </div>
            {categoria === "funcionarios" && mensagemFuncionarioXml && (
              <p role="status" className="mb-3 rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs font-medium text-teal-900">{mensagemFuncionarioXml}</p>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              {CAMPOS[categoria as Categoria].map(campo => (
                <label key={campo.chave} className={`block text-xs font-bold text-slate-600 ${campo.tipo === "textarea" ? "sm:col-span-2" : ""}`}>
                  {campo.rotulo}
                  {campo.tipo === "textarea" ? (
                    <textarea value={form[campo.chave] || ""} onChange={event => setForm(atual => ({ ...atual, [campo.chave]: event.target.value }))} className={`${INPUT_CLASS} mt-1 min-h-24`} />
                  ) : campo.tipo === "select" ? (
                    <select required={categoria === "funcionarios" && campo.chave === "setor"} value={form[campo.chave] || ""} onChange={event => setForm(atual => ({ ...atual, [campo.chave]: event.target.value }))} className={`${INPUT_CLASS} mt-1`}>
                      <option value="">Selecione</option>
                      {campo.opcoes?.map(opcao => <option key={opcao}>{opcao}</option>)}
                    </select>
                  ) : (
                    <input
                      type={campo.tipo || "text"}
                      required={campo.chave === "nome" || campo.chave === "titulo" || campo.chave === "descricao" || (categoria === "funcionarios" && campo.chave === "setor")}
                      value={form[campo.chave] || ""}
                      onChange={event => setForm(atual => ({ ...atual, [campo.chave]: event.target.value }))}
                      className={`${INPUT_CLASS} mt-1`}
                    />
                  )}
                </label>
              ))}
            </div>
            {categoria === "funcionarios" && !editando && (
              <fieldset className="mt-4 rounded-xl border border-slate-200 p-4">
                <legend className="px-1 text-sm font-bold text-slate-700">PIN para confirmação de EPI</legend>
                <label className="mr-5 inline-flex items-center gap-2 text-sm text-slate-700">
                  <input type="radio" checked={pinAutomatico} onChange={() => setPinAutomatico(true)} />
                  Gerar PIN automaticamente
                </label>
                <label className="mt-2 inline-flex items-center gap-2 text-sm text-slate-700 sm:mt-0">
                  <input type="radio" checked={!pinAutomatico} onChange={() => setPinAutomatico(false)} />
                  Definir PIN
                </label>
                {!pinAutomatico && <input required inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" aria-label="PIN de quatro dígitos" placeholder="4 dígitos" value={pinManual} onChange={event => setPinManual(event.target.value.replace(/\D/g, "").slice(0, 4))} className={`${INPUT_CLASS} mt-3`} />}
                <p className="mt-2 text-xs text-slate-500">O PIN será armazenado como hash e mostrado apenas uma vez após o cadastro.</p>
              </fieldset>
            )}
            {categoria === "documentos" && (
              <label className="mt-3 block text-xs font-bold text-slate-600">
                Arquivo da máquina (PDF, imagem, Word ou Excel; até 20 MB)
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx"
                  onChange={event => setArquivoDocumento(event.target.files?.[0] || null)}
                  className={`${INPUT_CLASS} mt-1`}
                />
                <span className="mt-1 block font-normal text-slate-500">
                  {arquivoDocumento?.name || (editando?.arquivo ? `Arquivo atual: ${editando.arquivo}. Selecione outro para substituir.` : "O documento será armazenado em área privada da empresa.")}
                </span>
              </label>
            )}
            <div className="mt-5 flex gap-2">
              <button type="submit" disabled={!estaOnline || salvando} className="flex-1 rounded-xl bg-teal-700 px-4 py-3 font-bold text-white disabled:opacity-60">{salvando ? "Salvando..." : "Salvar"}</button>
              <button type="button" onClick={() => setModal(false)} className="rounded-xl bg-slate-100 px-4 py-3 font-bold text-slate-700">Cancelar</button>
            </div>
          </form>
          )}
        </div>
      )}

      {catModalAberto && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 sm:items-center sm:p-4" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setCatModalAberto(false); }}>
          <form onSubmit={imprimirCAT} className="max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-t-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50 to-lime-50 p-5 shadow-2xl sm:rounded-2xl">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-black">Gerar documento de CAT</h2>
                <p className="mt-1 text-xs text-slate-600">Preencha os dados e revise antes de imprimir ou salvar como PDF.</p>
              </div>
              <button type="button" onClick={() => setCatModalAberto(false)} aria-label="Fechar" className="rounded-lg px-3 py-1 text-xl text-slate-500 hover:bg-slate-100">×</button>
            </div>
            <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
              Este documento é uma minuta de apoio. Ele não é transmitido ao eSocial e não substitui o evento oficial S-2210.
            </p>
            <section className="mb-4 rounded-xl border border-slate-200 bg-white/70 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={catXmlInputRef}
                  type="file"
                  accept=".xml,application/xml,text/xml"
                  className="hidden"
                  onChange={event => {
                    const arquivo = event.target.files?.[0] || null;
                    event.target.value = "";
                    void importarCatXml(arquivo);
                  }}
                />
                <button
                  type="button"
                  onClick={() => catXmlInputRef.current?.click()}
                  className="rounded-lg border border-teal-700 px-3 py-2 text-sm font-bold text-teal-800 hover:bg-teal-50"
                >
                  Importar XML S-2210
                </button>
                {arquivoCatXml && (
                  <>
                    <span className="max-w-full truncate text-xs text-slate-600">{arquivoCatXml.name}</span>
                    <button
                      type="button"
                      onClick={() => void salvarXmlCatEmDocumentos()}
                      disabled={!estaOnline || arquivandoCatXml || catXmlArquivado}
                      className="rounded-lg bg-slate-800 px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
                    >
                      {catXmlArquivado ? "XML arquivado" : arquivandoCatXml ? "Arquivando XML..." : "Salvar XML em Documentos"}
                    </button>
                  </>
                )}
              </div>
              {mensagemCatXml && <p role="status" className="mt-2 text-xs font-medium text-teal-800">{mensagemCatXml}</p>}
              <p className="mt-2 text-xs text-slate-500">Importação de evento oficial para preenchimento da minuta. Revise as informações; este sistema não transmite o evento ao eSocial.</p>
            </section>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-bold text-slate-600">Funcionário cadastrado (opcional)
                <select value={catForm.funcionarioId} onChange={event => {
                  const funcionario = registros.funcionarios.find(item => item.id === event.target.value);
                  setCatForm(atual => ({
                    ...atual,
                    funcionarioId: event.target.value,
                    nome: funcionario?.nome || "",
                    cpf: funcionario?.cpf || "",
                    cargo: funcionario?.cargo || "",
                    setor: funcionario?.setor || "",
                    dataAdmissao: funcionario?.admissao || "",
                  }));
                }} className={`${INPUT_CLASS} mt-1`}>
                  <option value="">Preencher manualmente</option>
                  {registros.funcionarios.map(funcionario => <option key={funcionario.id} value={funcionario.id}>{funcionario.nome}{funcionario.cpf ? ` · ${funcionario.cpf}` : ""}</option>)}
                </select>
              </label>
              <label className="text-xs font-bold text-slate-600">Tipo de comunicação
                <select value={catForm.tipo} onChange={event => setCatForm(atual => ({ ...atual, tipo: event.target.value }))} className={`${INPUT_CLASS} mt-1`}>
                  <option>Inicial</option><option>Reabertura</option><option>Comunicação de óbito</option>
                </select>
              </label>
              <label className="text-xs font-bold text-slate-600">Nome do trabalhador *
                <input required value={catForm.nome} onChange={event => setCatForm(atual => ({ ...atual, nome: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">CPF *
                <input required value={catForm.cpf} onChange={event => setCatForm(atual => ({ ...atual, cpf: event.target.value }))} maxLength={14} placeholder="000.000.000-00" className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Cargo
                <input value={catForm.cargo} onChange={event => setCatForm(atual => ({ ...atual, cargo: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Setor
                <input value={catForm.setor} onChange={event => setCatForm(atual => ({ ...atual, setor: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Matrícula no eSocial
                <input value={catForm.matricula} onChange={event => setCatForm(atual => ({ ...atual, matricula: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Data de admissão
                <input type="date" value={catForm.dataAdmissao} onChange={event => setCatForm(atual => ({ ...atual, dataAdmissao: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Data do acidente *
                <input required type="date" value={catForm.dataAcidente} onChange={event => setCatForm(atual => ({ ...atual, dataAcidente: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Horário do acidente *
                <input required type="time" value={catForm.horaAcidente} onChange={event => setCatForm(atual => ({ ...atual, horaAcidente: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Horas trabalhadas antes do acidente
                <input type="number" min="0" max="24" value={catForm.horasTrabalhadas} onChange={event => setCatForm(atual => ({ ...atual, horasTrabalhadas: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Natureza do acidente
                <select value={catForm.naturezaAcidente} onChange={event => setCatForm(atual => ({ ...atual, naturezaAcidente: event.target.value }))} className={`${INPUT_CLASS} mt-1`}>
                  <option>Típico</option><option>Trajeto</option><option>Doença ocupacional</option>
                </select>
              </label>
              <label className="text-xs font-bold text-slate-600">Tipo de local
                <select value={catForm.localTipo} onChange={event => setCatForm(atual => ({ ...atual, localTipo: event.target.value }))} className={`${INPUT_CLASS} mt-1`}>
                  <option>Estabelecimento do empregador</option><option>Estabelecimento de terceiros</option><option>Via pública</option><option>Área rural</option><option>Embarcação</option><option>Outros</option>
                </select>
              </label>
              <label className="text-xs font-bold text-slate-600">Endereço do local
                <input value={catForm.enderecoLocal} onChange={event => setCatForm(atual => ({ ...atual, enderecoLocal: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Município
                <input value={catForm.municipio} onChange={event => setCatForm(atual => ({ ...atual, municipio: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">UF
                <input maxLength={2} value={catForm.uf} onChange={event => setCatForm(atual => ({ ...atual, uf: event.target.value.toUpperCase() }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Agente causador
                <input value={catForm.agenteCausador} onChange={event => setCatForm(atual => ({ ...atual, agenteCausador: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Parte do corpo atingida
                <input value={catForm.parteCorpo} onChange={event => setCatForm(atual => ({ ...atual, parteCorpo: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Emitente da CAT
                <select value={catForm.emitente} onChange={event => setCatForm(atual => ({ ...atual, emitente: event.target.value }))} className={`${INPUT_CLASS} mt-1`}>
                  <option>Empregador</option><option>Trabalhador</option><option>Dependente</option><option>Sindicato</option><option>Médico</option><option>Autoridade pública</option>
                </select>
              </label>
              <label className="text-xs font-bold text-slate-600 sm:col-span-2">Descrição do acidente *
                <textarea required value={catForm.descricao} onChange={event => setCatForm(atual => ({ ...atual, descricao: event.target.value }))} className={`${INPUT_CLASS} mt-1 min-h-24`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Houve atendimento médico?
                <select value={catForm.houveAtendimento} onChange={event => setCatForm(atual => ({ ...atual, houveAtendimento: event.target.value }))} className={`${INPUT_CLASS} mt-1`}><option>Sim</option><option>Não</option></select>
              </label>
              <label className="text-xs font-bold text-slate-600">Houve internação?
                <select value={catForm.internacao} onChange={event => setCatForm(atual => ({ ...atual, internacao: event.target.value }))} className={`${INPUT_CLASS} mt-1`}><option>Não</option><option>Sim</option></select>
              </label>
              <label className="text-xs font-bold text-slate-600">Duração provável do tratamento (dias)
                <input type="number" min="0" value={catForm.duracaoTratamento} onChange={event => setCatForm(atual => ({ ...atual, duracaoTratamento: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Afastamento do trabalho?
                <select value={catForm.afastamento} onChange={event => setCatForm(atual => ({ ...atual, afastamento: event.target.value }))} className={`${INPUT_CLASS} mt-1`}><option>Não</option><option>Sim</option></select>
              </label>
              <label className="text-xs font-bold text-slate-600">Diagnóstico provável
                <input value={catForm.diagnostico} onChange={event => setCatForm(atual => ({ ...atual, diagnostico: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">CID-10
                <input value={catForm.cid} onChange={event => setCatForm(atual => ({ ...atual, cid: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Natureza da lesão
                <input value={catForm.naturezaLesao} onChange={event => setCatForm(atual => ({ ...atual, naturezaLesao: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Data do atendimento
                <input type="date" value={catForm.dataAtendimento} onChange={event => setCatForm(atual => ({ ...atual, dataAtendimento: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Médico / profissional de saúde
                <input value={catForm.medico} onChange={event => setCatForm(atual => ({ ...atual, medico: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Conselho e número de registro
                <input value={catForm.conselho} onChange={event => setCatForm(atual => ({ ...atual, conselho: event.target.value }))} placeholder="CRM, CRO etc." className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">UF do conselho
                <input maxLength={2} value={catForm.ufConselho} onChange={event => setCatForm(atual => ({ ...atual, ufConselho: event.target.value.toUpperCase() }))} className={`${INPUT_CLASS} mt-1`} />
              </label>
              <label className="text-xs font-bold text-slate-600">Houve óbito?
                <select value={catForm.obito} onChange={event => setCatForm(atual => ({ ...atual, obito: event.target.value }))} className={`${INPUT_CLASS} mt-1`}><option>Não</option><option>Sim</option></select>
              </label>
              {catForm.obito === "Sim" && <label className="text-xs font-bold text-slate-600">Data do óbito *
                <input required type="date" value={catForm.dataObito} onChange={event => setCatForm(atual => ({ ...atual, dataObito: event.target.value }))} className={`${INPUT_CLASS} mt-1`} />
              </label>}
            </div>
            {erro && <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{erro}</p>}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setCatModalAberto(false)} className="rounded-xl bg-slate-100 px-4 py-3 font-bold text-slate-700">Cancelar</button>
              <button type="submit" className="rounded-xl bg-teal-700 px-5 py-3 font-bold text-white hover:bg-teal-800">Gerar documento / Imprimir</button>
            </div>
          </form>
        </div>
      )}

    </div>
  );
}
