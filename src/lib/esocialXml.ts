export const MAX_ESOCIAL_XML_BYTES = 5 * 1024 * 1024;

export type EsocialEmployeeAdmission = {
  nome: string;
  cpf: string;
  cargo: string;
  telefone: string;
  admissao: string;
};

export type EsocialCatEvent = {
  tipo?: string;
  cpf: string;
  matricula: string;
  dataAcidente: string;
  horaAcidente: string;
  horasTrabalhadas: string;
  naturezaAcidente?: string;
  localTipo?: string;
  enderecoLocal: string;
  municipio: string;
  uf: string;
  descricao: string;
  parteCorpo: string;
  agenteCausador: string;
  houveAtendimento?: string;
  internacao?: string;
  duracaoTratamento: string;
  afastamento?: string;
  obito?: string;
  dataObito: string;
  diagnostico: string;
  cid: string;
  naturezaLesao: string;
  medico: string;
  conselho: string;
  ufConselho: string;
  dataAtendimento: string;
};

function elementsByLocalName(parent: ParentNode, localName: string): Element[] {
  return Array.from(parent.querySelectorAll("*")).filter(element => element.localName === localName);
}

function firstElement(parent: ParentNode, localName: string): Element | null {
  return elementsByLocalName(parent, localName)[0] || null;
}

function textValue(parent: ParentNode, ...localNames: string[]): string {
  for (const localName of localNames) {
    const element = firstElement(parent, localName);
    const value = element?.textContent?.trim();
    if (value) return value;
  }
  return "";
}

function parseXml(xmlText: string): Document {
  if (!xmlText.trim()) throw new Error("O arquivo XML está vazio.");
  if (xmlText.length > MAX_ESOCIAL_XML_BYTES) throw new Error("O XML excede o limite de 5 MB.");
  if (/<!DOCTYPE|<!ENTITY/i.test(xmlText)) {
    throw new Error("O XML contém declarações de entidades não permitidas.");
  }

  const documentXml = new DOMParser().parseFromString(xmlText, "application/xml");
  if (elementsByLocalName(documentXml, "parsererror").length > 0) {
    throw new Error("O arquivo não contém um XML válido.");
  }
  return documentXml;
}

function singleEvent(xmlText: string, eventName: "evtAdmissao" | "evtCAT"): Element {
  const documentXml = parseXml(xmlText);
  const events = elementsByLocalName(documentXml, eventName);
  if (events.length !== 1) {
    const expected = eventName === "evtAdmissao" ? "S-2200 (admissão)" : "S-2210 (CAT)";
    throw new Error(`O XML deve conter exatamente um evento eSocial ${expected}.`);
  }
  return events[0];
}

function formatCpf(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length !== 11) throw new Error("O evento XML não contém um CPF de trabalhador válido.");
  return digits.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
}

function dateInputValue(value: string): string {
  const iso = value.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const compact = value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const brazilian = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (brazilian) return `${brazilian[3]}-${brazilian[2]}-${brazilian[1]}`;
  return "";
}

function hoursInputValue(value: string): string {
  const time = value.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (time) return String(Number(time[1]) + Number(time[2]) / 60);
  const numeric = Number(value);
  return value && Number.isFinite(numeric) && numeric >= 0 ? String(numeric) : "";
}

function yesNo(value: string): "Sim" | "Não" | undefined {
  if (/^(s|1|true|sim|y)$/i.test(value)) return "Sim";
  if (/^(n|0|false|não|nao)$/i.test(value)) return "Não";
  return undefined;
}

export function parseEsocialS2200(xmlText: string): EsocialEmployeeAdmission {
  const event = singleEvent(xmlText, "evtAdmissao");
  const worker = firstElement(event, "trabalhador");
  if (!worker) throw new Error("O evento S-2200 não contém os dados do trabalhador.");

  const nome = textValue(worker, "nmTrab");
  if (!nome) throw new Error("O evento S-2200 não contém o nome do trabalhador.");

  const contract = firstElement(event, "vinculo");
  const contractInfo = contract ? firstElement(contract, "infoContrato") : null;
  const contact = firstElement(worker, "contato");
  const cpf = formatCpf(textValue(worker, "cpfTrab"));
  const primaryPhone = textValue(contact || worker, "fonePrinc");
  const alternatePhone = textValue(contact || worker, "foneAlternat");
  const phone = primaryPhone
    ? `${textValue(contact || worker, "dddPrinc")}${primaryPhone}`
    : `${textValue(contact || worker, "dddAlternat")}${alternatePhone}`;

  return {
    nome,
    cpf,
    cargo: contractInfo ? textValue(contractInfo, "nmCargo") : "",
    telefone: phone,
    admissao: contract ? dateInputValue(textValue(contract, "dtAdm")) : "",
  };
}

export function parseEsocialS2210(xmlText: string): EsocialCatEvent {
  const event = singleEvent(xmlText, "evtCAT");
  const cat = firstElement(event, "cat") || event;
  const link = firstElement(event, "ideVinculo") || event;
  const medical = firstElement(cat, "atestado");
  const cpf = formatCpf(textValue(link, "cpfTrab"));

  const catType = textValue(cat, "tpCat");
  const accidentType = textValue(cat, "tpAcid");
  const locationType = textValue(cat, "tpLocal");
  const street = [
    textValue(cat, "dscLograd"),
    textValue(cat, "nrLograd"),
    textValue(cat, "complemento"),
    textValue(cat, "bairro"),
    textValue(cat, "cep"),
  ].filter(Boolean).join(", ");
  const registration = textValue(link, "matricula") || textValue(cat, "matricula");
  const medicalProvider = medical ? textValue(medical, "nmEmit", "nmProf", "nmMed") : "";
  const councilNumber = medical ? textValue(medical, "nrOC") : "";
  const councilType = medical ? textValue(medical, "ideOC") : "";

  return {
    tipo: ({ "1": "Inicial", "2": "Reabertura", "3": "Comunicação de óbito" } as Record<string, string>)[catType] || "Inicial",
    cpf,
    matricula: registration,
    dataAcidente: dateInputValue(textValue(cat, "dtAcid")),
    horaAcidente: textValue(cat, "hrAcid").slice(0, 5),
    horasTrabalhadas: hoursInputValue(textValue(cat, "hrsTrabAntesAcid")),
    naturezaAcidente: ({ "1": "Típico", "2": "Doença ocupacional", "3": "Trajeto" } as Record<string, string>)[accidentType] || "Típico",
    localTipo: ({
      "1": "Estabelecimento do empregador",
      "2": "Estabelecimento de terceiros",
      "3": "Via pública",
      "4": "Área rural",
      "5": "Embarcação",
      "6": "Outros",
    } as Record<string, string>)[locationType] || "Estabelecimento do empregador",
    enderecoLocal: street || textValue(cat, "dscLocal"),
    municipio: textValue(cat, "codMunic"),
    uf: textValue(cat, "uf").toUpperCase(),
    descricao: textValue(cat, "obsCAT", "dscAcid"),
    parteCorpo: textValue(cat, "dscParteAting", "codParteAting"),
    agenteCausador: textValue(cat, "dscAgntCausador", "codAgntCausador"),
    houveAtendimento: medical ? "Sim" : "Não",
    internacao: (medical ? yesNo(textValue(medical, "indInternacao")) : undefined) || "Não",
    duracaoTratamento: medical ? textValue(medical, "durTrat") : "",
    afastamento: (medical ? yesNo(textValue(medical, "indAfast")) : undefined) || "Não",
    obito: yesNo(textValue(cat, "indCatObito")) || "Não",
    dataObito: dateInputValue(textValue(cat, "dtObito")),
    diagnostico: medical ? textValue(medical, "diagProvavel") : "",
    cid: medical ? textValue(medical, "codCID") : "",
    naturezaLesao: medical ? textValue(medical, "dscLesao", "dscCompLesao", "codLesao") : "",
    medico: medicalProvider,
    conselho: [councilType, councilNumber].filter(Boolean).join(" "),
    ufConselho: medical ? textValue(medical, "ufOC").toUpperCase() : "",
    dataAtendimento: medical ? dateInputValue(textValue(medical, "dtAtendimento")) : "",
  };
}
