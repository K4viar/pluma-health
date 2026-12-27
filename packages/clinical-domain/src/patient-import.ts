import { Result, Schema } from "effect";
import {
  createPatientInputSchema,
  isValidCpf,
  normalizeCpf,
  type CreatePatientInput,
} from "@pluma/contracts/patient";
import type {
  PatientImportFieldKey,
  PatientImportFormat,
  PatientImportMapping,
  PatientImportMatch,
  PatientImportPreviewOutput,
  PatientImportPreviewRow,
} from "@pluma/contracts/patient-import";
import { AppError } from "@pluma/shared/errors";

export const maxPatientImportRows = 500;

export const patientImportFieldKeys: readonly PatientImportFieldKey[] = [
  "fullName",
  "cpf",
  "birthDate",
  "sex",
  "phone",
  "email",
  "address",
  "notes",
];

export const patientImportFieldLabels: Record<PatientImportFieldKey, string> = {
  fullName: "Nome completo",
  cpf: "CPF",
  birthDate: "Data de nascimento",
  sex: "Sexo",
  phone: "Telefone",
  email: "E-mail",
  address: "Endereço",
  notes: "Observações",
};

const fieldAliases: Record<PatientImportFieldKey, readonly string[]> = {
  fullName: ["nome", "nomecompleto", "paciente", "fullname", "name", "patientname"],
  cpf: ["cpf", "documentid", "documento", "doc", "document"],
  birthDate: [
    "datanascimento",
    "nascimento",
    "dtnascimento",
    "datadenascimento",
    "birthdate",
    "dateofbirth",
    "dob",
    "birth",
  ],
  sex: ["sexo", "genero", "sex", "gender", "sexgender", "sexocadastrado"],
  phone: ["telefone", "tel", "celular", "fone", "whatsapp", "phone", "mobile"],
  email: ["email", "correioeletronico", "mail"],
  address: ["endereco", "logradouro", "address", "rua"],
  notes: ["observacoes", "obs", "notas", "anotacoes", "notes"],
};

function normalizeHeaderKey(value: string): string {
  return value
    .trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "");
}

export function normalizePersonName(value: string): string {
  return value
    .trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/\s+/gu, " ");
}

export function maskCpf(raw: string): string {
  const digits = normalizeCpf(raw);
  if (digits.length !== 11) return "***";
  return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

function detectDelimiter(text: string): "," | ";" {
  let commas = 0;
  let semicolons = 0;
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (commas > 0 || semicolons > 0) break;
      continue;
    }
    if (!inQuotes) {
      if (ch === ",") commas++;
      else if (ch === ";") semicolons++;
    }
  }
  return semicolons > commas ? ";" : ",";
}

export function parseCsvTable(
  raw: string,
  maxRows = maxPatientImportRows,
): { delimiter: "," | ";"; headers: string[]; rows: string[][] } {
  const text = raw.replace(/^\uFEFF/u, "");
  if (!text.trim()) {
    throw new AppError("O arquivo CSV está vazio.", 400);
  }
  const delimiter = detectDelimiter(text);
  const parsedRows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let afterQuote = false;
  let cellWasQuoted = false;

  const pushRow = () => {
    row.push(cell);
    cell = "";
    cellWasQuoted = false;
    afterQuote = false;
    const isEmpty = row.length === 1 && row[0]?.trim() === "";
    if (!isEmpty) {
      parsedRows.push(row);
      if (parsedRows.length > maxRows + 1) {
        throw new AppError(`Limite máximo de ${maxRows} pacientes por importação.`, 400);
      }
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (afterQuote) {
      if (ch === delimiter) {
        row.push(cell);
        cell = "";
        cellWasQuoted = false;
        afterQuote = false;
      } else if (ch === "\r") {
        if (text[i + 1] === "\n") i++;
        pushRow();
      } else if (ch === "\n") {
        pushRow();
      } else if (ch === " " || ch === "\t") {
        continue;
      } else {
        throw new AppError("Caractere inesperado após fechamento de aspas no arquivo CSV.", 400);
      }
      continue;
    }
    if (ch === '"') {
      if (cell.length > 0 && cell.trim().length > 0) {
        throw new AppError("Aspas inesperadas no arquivo CSV.", 400);
      }
      cell = "";
      inQuotes = true;
      cellWasQuoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
      cellWasQuoted = false;
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      pushRow();
    } else if (ch === "\n") {
      pushRow();
    } else {
      cell += ch;
    }
  }
  if (inQuotes) {
    throw new AppError("Arquivo CSV inválido: aspas não fechadas.", 400);
  }
  if (cell.length > 0 || row.length > 0 || cellWasQuoted) {
    pushRow();
  }

  const headerRow = parsedRows[0];
  if (!headerRow || headerRow.every((h) => !h.trim())) {
    throw new AppError("O arquivo CSV não contém cabeçalho válido.", 400);
  }
  const headers = headerRow.map((h) => h.trim());
  const seenHeaders = new Set<string>();
  for (const header of headers) {
    if (!header) continue;
    const normalizedHeader = normalizeHeaderKey(header);
    if (seenHeaders.has(normalizedHeader)) {
      throw new AppError(`Cabeçalho duplicado no arquivo CSV: "${header}".`, 400);
    }
    seenHeaders.add(normalizedHeader);
  }
  const dataRows = parsedRows.slice(1);
  if (dataRows.length === 0) {
    throw new AppError("O arquivo CSV não contém linhas de pacientes.", 400);
  }
  if (dataRows.length > maxRows) {
    throw new AppError(`Limite máximo de ${maxRows} pacientes por importação.`, 400);
  }
  return { delimiter, headers, rows: dataRows };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scalarToString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

export function parsePatientImportSource(
  format: PatientImportFormat,
  content: string,
  maxRows = maxPatientImportRows,
): { headers: string[]; records: Record<string, string>[] } {
  if (format === "csv") {
    const { headers, rows } = parseCsvTable(content, maxRows);
    const records = rows.map((cells) => {
      const record: Record<string, string> = {};
      for (let i = 0; i < headers.length; i++) {
        const key = headers[i];
        if (key) record[key] = cells[i] ?? "";
      }
      return record;
    });
    return { headers: headers.filter(Boolean), records };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content.replace(/^\uFEFF/u, ""));
  } catch {
    throw new AppError("Arquivo JSON inválido.", 400);
  }

  let rawItems: unknown[];
  if (Array.isArray(parsed)) {
    rawItems = parsed;
  } else if (isPlainRecord(parsed) && Array.isArray(parsed.patients)) {
    rawItems = parsed.patients;
  } else if (
    isPlainRecord(parsed) &&
    isPlainRecord(parsed.patient) &&
    ("fullName" in parsed.patient || "documentId" in parsed.patient)
  ) {
    rawItems = [parsed.patient];
  } else {
    throw new AppError(
      "Formato JSON não reconhecido. Use um array de pacientes, { patients: [...] } ou uma exportação de prontuário Pluma.",
      400,
    );
  }

  if (rawItems.length === 0) {
    throw new AppError("O arquivo JSON não contém pacientes para importar.", 400);
  }
  if (rawItems.length > maxRows) {
    throw new AppError(`Limite máximo de ${maxRows} pacientes por importação.`, 400);
  }

  const headerSet = new Set<string>();
  const records = rawItems.map((item, idx) => {
    if (!isPlainRecord(item)) {
      throw new AppError(`Linha ${idx + 1} do JSON não é um objeto válido.`, 400);
    }
    const record: Record<string, string> = {};
    for (const [key, value] of Object.entries(item)) {
      headerSet.add(key);
      record[key] = scalarToString(value);
    }
    return record;
  });
  return { headers: [...headerSet], records };
}

export function detectPatientImportMapping(headers: readonly string[]): PatientImportMapping {
  const normalizedHeaders = headers.map((header) => ({
    raw: header,
    norm: normalizeHeaderKey(header),
  }));
  const mapping: Record<PatientImportFieldKey, string> = {
    fullName: "",
    cpf: "",
    birthDate: "",
    sex: "",
    phone: "",
    email: "",
    address: "",
    notes: "",
  };
  const used = new Set<string>();

  for (const field of patientImportFieldKeys) {
    const aliases = fieldAliases[field];
    const match = normalizedHeaders.find(
      (header) => !used.has(header.raw) && aliases.includes(header.norm),
    );
    if (match) {
      mapping[field] = match.raw;
      used.add(match.raw);
    }
  }
  return mapping;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1850 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function normalizeImportDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(trimmed);
  if (br) {
    const day = Number(br[1]);
    const month = Number(br[2]);
    const year = Number(br[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2}))?$/u.exec(
      trimmed,
    );
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  return null;
}

export function normalizeImportSex(raw: string): CreatePatientInput["sexGender"] | null {
  const norm = normalizeHeaderKey(raw);
  if (!norm) return "not_disclosed";
  if (["f", "fem", "feminino", "female", "mulher"].includes(norm)) return "female";
  if (["m", "masc", "masculino", "male", "homem"].includes(norm)) return "male";
  if (["i", "intersexo", "intersex"].includes(norm)) return "intersex";
  if (["o", "outro", "outra", "other"].includes(norm)) return "other";
  if (["d", "desconhecido", "unknown", "ignorado"].includes(norm)) return "unknown";
  if (["naoinformado", "ni", "notdisclosed", "prefironaoresponder"].includes(norm))
    return "not_disclosed";
  return null;
}

export interface ExistingPatientIdentity {
  readonly id: string;
  readonly fullName: string;
  readonly dateOfBirth: string;
  readonly documentId: string;
}

function summarizeSource(name: string, cpf: string, birthDate: string): string {
  const parts = [
    name.trim() || "Sem nome",
    cpf.trim() || "sem CPF",
    birthDate.trim() || "sem data",
  ];
  return parts.join(" · ").slice(0, 200);
}

export function buildPatientImportPreview(input: {
  readonly format: PatientImportFormat;
  readonly content: string;
  readonly mapping?: PatientImportMapping;
  readonly existingPatients: readonly ExistingPatientIdentity[];
  readonly hashSha256: (text: string) => string;
}): PatientImportPreviewOutput {
  const { headers, records } = parsePatientImportSource(input.format, input.content);
  const detected = detectPatientImportMapping(headers);
  const appliedMapping: Record<PatientImportFieldKey, string> = {
    fullName: "",
    cpf: "",
    birthDate: "",
    sex: "",
    phone: "",
    email: "",
    address: "",
    notes: "",
  };

  for (const field of patientImportFieldKeys) {
    const override = input.mapping?.[field];
    const column = override !== undefined ? override.trim() : detected[field];
    if (!column) continue;
    if (!headers.includes(column)) {
      throw new AppError(`A coluna mapeada "${column}" não existe no arquivo enviado.`, 400);
    }
    appliedMapping[field] = column;
  }

  const byCpf = new Map<string, ExistingPatientIdentity[]>();
  const byName = new Map<string, ExistingPatientIdentity[]>();
  const existingSnapshot: [string, string, string, string][] = [];

  for (const patient of input.existingPatients) {
    const cpf = normalizeCpf(patient.documentId);
    const normName = normalizePersonName(patient.fullName);
    existingSnapshot.push([patient.id, cpf, normName, patient.dateOfBirth]);
    if (cpf) {
      const list = byCpf.get(cpf);
      if (list) list.push(patient);
      else byCpf.set(cpf, [patient]);
    }
    if (normName) {
      const list = byName.get(normName);
      if (list) list.push(patient);
      else byName.set(normName, [patient]);
    }
  }
  existingSnapshot.sort((a, b) => a[0].localeCompare(b[0]));

  const seenBatchCpf = new Map<string, number>();
  const counts = { ready: 0, duplicateCpf: 0, homonymWarning: 0, invalid: 0 };

  const rows: PatientImportPreviewRow[] = records.map((record, rowIndex) => {
    const read = (field: PatientImportFieldKey): string => {
      const col = appliedMapping[field];
      return col ? (record[col] ?? "").trim() : "";
    };

    const rawName = read("fullName");
    const rawCpf = read("cpf");
    const rawBirth = read("birthDate");
    const rawSex = read("sex");
    const rawPhone = read("phone");
    const rawEmail = read("email");
    const rawAddress = read("address");
    const rawNotes = read("notes");
    const sourceSummary = summarizeSource(rawName, rawCpf, rawBirth);

    const errors: string[] = [];
    if (rawName.length < 2) {
      errors.push("Nome completo obrigatório (mínimo 2 caracteres).");
    }

    const cpfDigits = normalizeCpf(rawCpf);
    if (!cpfDigits || !isValidCpf(cpfDigits)) {
      errors.push("CPF ausente ou inválido.");
    }

    const normalizedDate = normalizeImportDate(rawBirth);
    if (!normalizedDate) {
      errors.push("Data de nascimento ausente ou inválida (use DD/MM/AAAA ou AAAA-MM-DD).");
    }

    const normalizedSex = normalizeImportSex(rawSex);
    if (normalizedSex === null) {
      errors.push(`Sexo não reconhecido: "${rawSex}".`);
    }

    let normalized: CreatePatientInput | null = null;
    if (errors.length === 0 && normalizedDate && normalizedSex !== null) {
      const decoded = Schema.decodeUnknownResult(createPatientInputSchema)({
        fullName: rawName,
        documentId: cpfDigits,
        dateOfBirth: normalizedDate,
        sexGender: normalizedSex,
        phone: rawPhone,
        email: rawEmail,
        address: rawAddress,
        notes: rawNotes,
      });
      if (Result.isFailure(decoded)) {
        errors.push("Revise os campos cadastrais (data futura, e-mail ou tamanho inválido).");
      } else {
        normalized = decoded.success;
      }
    }

    if (!normalized || errors.length > 0) {
      counts.invalid++;
      return { rowIndex, status: "invalid", normalized: null, errors, matches: [], sourceSummary };
    }

    const cpfMatches = byCpf.get(normalized.documentId);
    if (cpfMatches && cpfMatches.length > 0) {
      counts.duplicateCpf++;
      const matches: PatientImportMatch[] = cpfMatches.map((patient) => ({
        patientId: patient.id,
        fullName: patient.fullName,
        birthDate: patient.dateOfBirth,
        cpfMasked: maskCpf(patient.documentId),
        matchKind: "cpf",
      }));
      return {
        rowIndex,
        status: "duplicate_cpf",
        normalized,
        errors: ["CPF já cadastrado no cofre."],
        matches,
        sourceSummary,
      };
    }

    const priorRow = seenBatchCpf.get(normalized.documentId);
    if (priorRow !== undefined) {
      counts.invalid++;
      return {
        rowIndex,
        status: "invalid",
        normalized: null,
        errors: [`CPF duplicado neste arquivo (mesmo CPF da linha ${priorRow + 1}).`],
        matches: [],
        sourceSummary,
      };
    }
    seenBatchCpf.set(normalized.documentId, rowIndex);

    const normName = normalizePersonName(normalized.fullName);
    const nameMatches = byName.get(normName);
    if (nameMatches && nameMatches.length > 0) {
      counts.homonymWarning++;
      const ordered = [...nameMatches].toSorted((a, b) => {
        const aSameDob = a.dateOfBirth === normalized.dateOfBirth ? 0 : 1;
        const bSameDob = b.dateOfBirth === normalized.dateOfBirth ? 0 : 1;
        return aSameDob - bSameDob || a.id.localeCompare(b.id);
      });
      const matches: PatientImportMatch[] = ordered.map((patient) => ({
        patientId: patient.id,
        fullName: patient.fullName,
        birthDate: patient.dateOfBirth,
        cpfMasked: maskCpf(patient.documentId),
        matchKind: "homonym",
      }));
      return {
        rowIndex,
        status: "homonym_warning",
        normalized,
        errors: [],
        matches,
        sourceSummary,
      };
    }

    counts.ready++;
    return {
      rowIndex,
      status: "ready",
      normalized,
      errors: [],
      matches: [],
      sourceSummary,
    };
  });

  const sourceSha256 = input.hashSha256(input.content);
  const previewDigest = input.hashSha256(
    JSON.stringify({
      sourceSha256,
      format: input.format,
      appliedMapping,
      rows,
      existingSnapshot,
    }),
  );

  return {
    format: input.format,
    detectedColumns: headers,
    appliedMapping,
    previewDigest,
    sourceSha256,
    totalRows: rows.length,
    counts,
    rows,
  };
}
