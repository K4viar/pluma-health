import {
  localCalendarDay,
  parseClinicDateTime,
  shiftCalendarDays,
} from "@pluma/shared/agenda-calendar";
import type { CreateAppointmentInput } from "@pluma/contracts/appointment";
import type { CreatePatientSafetyEntryInput } from "@pluma/contracts/patient-safety";
import { Result, Schema, Struct } from "effect";
import {
  createVitalSignsInputSchema,
  type CreateVitalSignsInput,
} from "@pluma/contracts/clinical-summary";

export type OmniCommand =
  | { type: "vitals"; label: string; input: Omit<CreateVitalSignsInput, "patientId"> }
  | {
      type: "safety";
      label: string;
      input: Omit<CreatePatientSafetyEntryInput, "patientId">;
    }
  | {
      type: "returnVisit";
      label: string;
      input: Omit<CreateAppointmentInput, "patientName">;
    };

export type OmniParseResult = { ok: true; command: OmniCommand } | { ok: false; message: string };

export function parseOmniInput(value: string, now = new Date()): OmniParseResult {
  const text = value.trim();
  const normalized = normalize(text);

  if (!text) {
    return { ok: false, message: "Digite um comando clínico para pré-visualizar." };
  }

  if (/^(?:pa|fr)\s/u.test(normalized)) {
    return parseVitals(text);
  }

  if (normalized.startsWith("alergia ")) {
    return parseSafety(text, "allergy", "Alergia", "active");
  }

  if (normalized.startsWith("alerta ")) {
    return parseSafety(text, "alert", "Alerta", "active");
  }

  if (normalized.startsWith("problema ")) {
    return parseProblem(text);
  }

  if (normalized.startsWith("medicamento ") || normalized.startsWith("medicacao ")) {
    return parseCurrentMedication(text);
  }

  if (
    normalized.startsWith("med ") ||
    normalized.startsWith("exames ") ||
    normalized.startsWith("atestado ")
  ) {
    return {
      ok: false,
      message:
        "Receitas, exames e atestados exigem revisão estruturada. Use a área do atendimento.",
    };
  }

  if (/^retorno em \d+ dias?$/iu.test(text)) {
    const days = Number(text.match(/\d+/u)?.[0] ?? "0");
    const startsAt =
      Number.isSafeInteger(days) && days <= 3_650_000
        ? parseClinicDateTime(shiftCalendarDays(localCalendarDay(now), days) + "T09:00")
        : null;
    if (!startsAt)
      return { ok: false, message: "O prazo do retorno excede o intervalo de datas da agenda." };
    return {
      ok: true,
      command: {
        type: "returnVisit",
        label: `Retorno em ${days} dia(s)`,
        input: {
          patientId: null,
          startsAt: startsAt.toISOString(),
          durationMinutes: 30,
          reason: `Retorno em ${days} dia(s)`,
          notes: "Criado pelo Omni local.",
        },
      },
    };
  }

  return {
    ok: false,
    message: "Comando não reconhecido. Revise o texto antes de criar qualquer registro clínico.",
  };
}

const vitalFields = new Map([
  ["fc", "heartRateBpm"],
  ["fr", "respiratoryRateBpm"],
  ["sat", "oxygenSaturationPercent"],
  ["spo2", "oxygenSaturationPercent"],
  ["peso", "weightKg"],
  ["altura", "heightCm"],
  ["temp", "temperatureC"],
]);

const decodeVitals = Schema.decodeUnknownResult(
  createVitalSignsInputSchema.mapFields(Struct.omit(["patientId"])),
);

function parseVitals(text: string): OmniParseResult {
  const tokens = text.toLowerCase().split(/\s+/u);
  const fields: Record<string, number | string> = {};
  const invalid = {
    ok: false,
    message: "Revise os valores dos sinais vitais antes de confirmar.",
  } as const;
  for (let index = 0; index < tokens.length; index += 2) {
    const key = tokens[index];
    const value = tokens[index + 1];
    if (!value) return invalid;
    if (key === "pa") {
      if ("bloodPressure" in fields || !/^\d{2,3}\/\d{2,3}$/u.test(value)) return invalid;
      fields.bloodPressure = value;
    } else {
      const field = vitalFields.get(key ?? "");
      if (!field || field in fields || !/^\d+(?:[.,]\d+)?$/u.test(value)) return invalid;
      if ((key === "fc" || key === "fr") && !/^\d{1,3}$/u.test(value)) return invalid;
      fields[field] = Number(value.replace(",", "."));
    }
  }
  const result = decodeVitals({ ...fields, notes: "Criado pelo Omni local." });
  if (Result.isFailure(result)) return invalid;
  return { ok: true, command: { type: "vitals", label: "Sinais vitais", input: result.success } };
}

function parseSafety(
  text: string,
  category: "allergy" | "alert",
  title: string,
  status: "active",
): OmniParseResult {
  const body = text.replace(/^\S+\s+/u, "").trim();
  if (!body) {
    return { ok: false, message: `${title} sem nome reconhecível.` };
  }
  const separated = /^(.+?)\s*(?::|\s+[—-]\s+)\s*(.+)$/u.exec(body);
  let label: string;
  let details: string;
  if (separated) {
    label = (separated[1] ?? "").trim();
    details = (separated[2] ?? "").trim();
  } else if (category === "alert") {
    label = body;
    details = "";
  } else {
    const [first = "", ...rest] = body.split(/\s+/u);
    label = first;
    details = rest.join(" ");
  }
  if (!label) {
    return { ok: false, message: `${title} sem nome reconhecível.` };
  }
  return {
    ok: true,
    command: {
      type: "safety",
      label: `${title}: ${label}`,
      input: { category, label, details, status, onsetDate: null },
    },
  };
}

function parseProblem(text: string): OmniParseResult {
  const body = text.replace(/^problema\s+/iu, "").trim();
  const status = /\b(resolvido|resolvida|resolved)\b/iu.test(body) ? "resolved" : "active";
  const label = body.replace(/\b(ativo|ativa|resolvido|resolvida|resolved)\b/giu, "").trim();
  if (!label) {
    return { ok: false, message: "Problema sem nome reconhecível." };
  }
  return {
    ok: true,
    command: {
      type: "safety",
      label: `Problema: ${label}`,
      input: { category: "problem", label, details: "", status, onsetDate: null },
    },
  };
}

function parseCurrentMedication(text: string): OmniParseResult {
  const body = text.replace(/^\S+\s+/u, "").trim();
  const [label = "", ...detailsParts] = body.split(/\s+/u);
  const details = detailsParts.join(" ");
  if (!label) {
    return { ok: false, message: "Medicamento em uso sem nome reconhecível." };
  }
  return {
    ok: true,
    command: {
      type: "safety",
      label: `Medicamento em uso: ${label}`,
      input: { category: "medication", label, details, status: "active", onsetDate: null },
    },
  };
}

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}
