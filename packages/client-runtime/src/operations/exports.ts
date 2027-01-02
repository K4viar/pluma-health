import { Schema } from "effect";
import { chartExportSchema, type ChartExportRecipient } from "@pluma/contracts/chart-export";
import { TransportError } from "@pluma/contracts/errors";
import { fetchPlatform, runHttpRequest, type Fetch, type RunHttpEffect } from "../rpc/http";
import type { RpcClientNode } from "../rpc/protocol";

const confirmationText = "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA";

export const chartExportRecipientLabels: Record<ChartExportRecipient, string> = {
  patient: "Cópia para o paciente",
  referral: "Encaminhamento clínico",
  legal_archive: "Arquivo legal",
  internal_full: "Interno completo",
};

export const chartExportRecipientSummaries: Record<
  ChartExportRecipient,
  { readonly includes: readonly string[]; readonly excludes: readonly string[] }
> = {
  patient: {
    includes: [
      "Dados cadastrais, perfil ampliado (vacinas, história familiar, consentimentos)",
      "Resumo clínico, alergias/segurança, sinais vitais, exames laboratoriais e escores aceitos",
      "Plano de cuidado, atendimentos, documentos, receitas, exames, atestados e revisões",
      "Manifesto de anexos com SHA-256 (originais assinados e PDFs históricos externos com verificação pendente)",
    ],
    excludes: [
      "Logs administrativos, metadados internos de IA e cadeias internas de auditoria",
      "Canal e detalhes de captação/marketing",
      "Telefones de terceiros/acompanhantes",
    ],
  },
  referral: {
    includes: [
      "Dados cadastrais essenciais e perfil ampliado clínico (vacinas, história familiar, metas)",
      "Resumo clínico, alergias/segurança, sinais vitais, exames laboratoriais e escores aceitos",
      "Plano de cuidado, atendimentos, documentos, receitas, exames, atestados e revisões",
      "Manifesto de anexos com SHA-256 (originais assinados e PDFs históricos externos com verificação pendente)",
    ],
    excludes: [
      "Logs administrativos, metadados internos de IA e cadeias internas de auditoria",
      "Canal/detalhes de captação, observações cadastrais internas e dados de acompanhantes/terceiros",
      "Gravações de áudio e termos de gravação",
    ],
  },
  legal_archive: {
    includes: [
      "Prontuário completo v2 e perfil ampliado sem omissões de captação ou acompanhantes",
      "Anexos originais assinados (PDF e .p7s destacado) com hashes SHA-256 no ZIP",
      "Logs de auditoria (quando o perfil possui permissão de auditoria)",
    ],
    excludes: ["Gravações de áudio volumosas em base64 (baixe o arquivo individual)"],
  },
  internal_full: {
    includes: [
      "Prontuário completo v2 e perfil ampliado integral",
      "Logs completos de auditoria e revisões clínicas (requer permissão de auditoria)",
      "Anexos originais assinados e manifesto SHA-256 no ZIP",
    ],
    excludes: ["Gravações de áudio volumosas em base64 (baixe o arquivo individual)"],
  },
};

function resolveBaseUrl(baseUrl: string | (() => string)): string {
  return typeof baseUrl === "function" ? baseUrl() : baseUrl;
}

function parseContentDispositionFilename(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;]+)/iu.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return fallback;
    }
  }
  const plainMatch = /filename="?([^";]+)"?/iu.exec(header);
  return plainMatch?.[1]?.trim() || fallback;
}

export async function exportPatientBundle(
  baseUrl: string | (() => string),
  http: { readonly fetch?: Fetch; readonly run?: RunHttpEffect },
  patientId: string,
  input: { readonly purpose: string; readonly recipient: ChartExportRecipient },
): Promise<{ bytes: Uint8Array; fileName: string; sha256: string }> {
  const fetchImpl = http.fetch ?? fetchPlatform;
  return runHttpRequest(
    async (signal) => {
      const url = new URL(
        `/api/exports/patients/${encodeURIComponent(patientId)}/bundle`,
        resolveBaseUrl(baseUrl),
      );
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          credentials: "include",
          redirect: "error",
          cache: "no-store",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            confirmation: confirmationText,
            purpose: input.purpose,
            recipient: input.recipient,
          }),
        });
      } catch (error) {
        if (error instanceof TransportError) throw error;
        throw new TransportError({
          message: "Não foi possível comunicar com o servidor.",
          status: 0,
        });
      }

      if (!response.ok) {
        let message = `Solicitação não concluída (${response.status}).`;
        try {
          const text = await response.text();
          if (text) {
            const parsed: unknown = JSON.parse(text);
            if (
              typeof parsed === "object" &&
              parsed !== null &&
              "error" in parsed &&
              typeof parsed.error === "string" &&
              parsed.error.length > 0
            ) {
              message = parsed.error;
            }
          }
        } catch {
          // Keep generic HTTP error message when body is not JSON.
        }
        throw new TransportError({ message, status: response.status });
      }

      const buffer = await response.arrayBuffer();
      const sha256 = response.headers.get("x-content-sha256") ?? "";
      const fileName = parseContentDispositionFilename(
        response.headers.get("content-disposition"),
        `prontuario-${patientId}-${input.recipient}.zip`,
      );
      return { bytes: new Uint8Array(buffer), fileName, sha256 };
    },
    { timeoutMs: 120_000 },
    http.run,
  );
}

export function createExportOperations(api: RpcClientNode) {
  async function exportPatientChart(
    patientId: string,
    purpose: string,
    recipient?: ChartExportRecipient,
  ) {
    const response = await api.api.exports.patients[":id"].chart.$post({
      param: { id: patientId },
      json: {
        confirmation: confirmationText,
        purpose,
        ...(recipient !== undefined ? { recipient } : {}),
      },
      timeoutMs: 120000,
    });
    return Schema.decodeUnknownSync(chartExportSchema)(response);
  }

  return {
    exportPatientChart,
  };
}
