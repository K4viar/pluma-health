import { createHash } from "node:crypto";
import { Result, Schema } from "effect";
import {
  buildPatientImportPreview,
  type ExistingPatientIdentity,
} from "@pluma/clinical-domain/patient-import";
import { preparePatientRegistration } from "@pluma/clinical-facts/patient";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { NativePatientSchema } from "@pluma/contracts/native-patient";
import {
  patientImportApplyInputSchema,
  patientImportApplyOutputSchema,
  patientImportApplyRowResultSchema,
  patientImportPreviewInputSchema,
  patientImportPreviewOutputSchema,
  type PatientImportApplyOutput,
  type PatientImportMappingOverride,
  type PatientImportPreviewOutput,
  type PatientImportResolutionAction,
} from "@pluma/contracts/patient-import";
import { roleHasPermission, type Role } from "@pluma/contracts/permissions";
import { projectionKindNamespace } from "@pluma/projections/patient";
import { nativeSystemAuditReducer, nativeVaultReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import type { Vault } from "@pluma/vault-store";
import { currentVaultActor } from "../services/native-authority";

export {
  commitHistoricalPdfImport,
  commitHistoricalPdfReassociation,
  previewHistoricalPdfImport,
  previewHistoricalPdfReassociation,
} from "./historical-pdf-import";

const decodePatient = Schema.decodeUnknownSync(NativePatientSchema);
const storedRowResultsSchema = Schema.Array(patientImportApplyRowResultSchema);
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

function sha256Hex(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function decodeImportContent(input: {
  readonly content?: string | undefined;
  readonly contentBase64?: string | undefined;
}): { readonly text: string; readonly sourceSha256: string } {
  if (input.contentBase64 !== undefined) {
    const raw = input.contentBase64;
    const padding = raw.endsWith("==") ? 2 : raw.endsWith("=") ? 1 : 0;
    if (raw.length % 4 !== 0 || /[^A-Za-z0-9+/]/u.test(raw.slice(0, raw.length - padding))) {
      throw new AppError("Conteúdo base64 do arquivo de importação inválido.", 400);
    }
    const bytes = Buffer.from(raw, "base64");
    if (bytes.byteLength === 0) {
      throw new AppError("O arquivo enviado está vazio.", 400);
    }
    if (bytes.byteLength > 2 * 1024 * 1024) {
      throw new AppError("O arquivo ultrapassa o limite máximo de 2 MB.", 400);
    }
    let text: string;
    try {
      text = strictUtf8Decoder.decode(bytes);
    } catch {
      throw new AppError("Arquivo com codificação UTF-8 inválida.", 400);
    }
    return { text, sourceSha256: sha256Hex(bytes) };
  }

  const text = input.content ?? "";
  if (!text) {
    throw new AppError("O arquivo enviado está vazio.", 400);
  }
  return { text, sourceSha256: sha256Hex(Buffer.from(text, "utf8")) };
}

function deriveRowRequestId(batchRequestId: string, rowIndex: number): string {
  const digest = createHash("sha256")
    .update(`pluma-patient-import-v1:${batchRequestId}:${rowIndex}`, "utf8")
    .digest();
  // Format as deterministic RFC 4122 v5-compatible UUID for idempotent per-row replay.
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x50;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function listAllExistingPatientIdentities(vault: Vault): ExistingPatientIdentity[] {
  // Include archived patients because the vault's unique CPF index spans all records.
  return vault.readProjections(projectionKindNamespace, "patient").map(({ projection }) => {
    const patient = decodePatient(projection.value);
    return {
      id: patient.id,
      fullName: patient.fullName,
      dateOfBirth: patient.dateOfBirth,
      documentId: patient.documentId,
    };
  });
}

function buildResolutionMap(
  resolutions: readonly {
    readonly rowIndex: number;
    readonly action: PatientImportResolutionAction;
  }[],
  totalRows: number,
): Map<number, PatientImportResolutionAction> {
  const map = new Map<number, PatientImportResolutionAction>();
  for (const item of resolutions) {
    if (item.rowIndex < 0 || item.rowIndex >= totalRows) {
      throw new AppError(`Índice de linha inválido nas decisões: ${item.rowIndex}.`, 400);
    }
    if (map.has(item.rowIndex)) {
      throw new AppError(`Decisão duplicada para a linha ${item.rowIndex + 1}.`, 400);
    }
    map.set(item.rowIndex, item.action);
  }
  return map;
}

function hashResolutions(
  resolutions: readonly {
    readonly rowIndex: number;
    readonly action: PatientImportResolutionAction;
  }[],
): string {
  const canonical = [...resolutions]
    .toSorted((a, b) => a.rowIndex - b.rowIndex)
    .map(({ rowIndex, action }) => [rowIndex, action]);
  return sha256Hex(JSON.stringify(canonical));
}

function readExistingBatchData(
  vault: Vault,
  batchRequestId: string,
  actorId: string,
  format: "csv" | "json",
  sourceSha256: string,
  mappingSha256: string,
  expectedPreviewDigest: string,
  resolutionsSha256: string,
): Record<string, unknown> | null {
  const saved = vault.readRequest(batchRequestId);
  if (!saved) return null;
  const payload = saved.fact.content.payload;
  if (
    saved.fact.content.type !== "PatientImportApplied.v1" ||
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    !payload.actor ||
    typeof payload.actor !== "object" ||
    Array.isArray(payload.actor) ||
    payload.actor.id !== actorId ||
    !payload.data ||
    typeof payload.data !== "object" ||
    Array.isArray(payload.data)
  ) {
    throw new AppError("Chave de lote já utilizada para outra importação.", 409);
  }
  const data = payload.data;
  // Legacy batch receipts lacking sufficient binding data must NEVER reconstruct
  // historical decisions by probing current CPFs in the vault.
  if (
    data.receiptVersion !== 2 ||
    typeof data.expectedPreviewDigest !== "string" ||
    typeof data.sourceSha256 !== "string" ||
    typeof data.mappingSha256 !== "string" ||
    typeof data.resolutionsSha256 !== "string" ||
    !Array.isArray(data.results)
  ) {
    throw new AppError(
      "Recibo legado de importação sem dados suficientes para replay seguro; não é possível reconstruir decisões históricas a partir do cadastro atual.",
      409,
    );
  }
  if (
    data.format !== format ||
    data.sourceSha256 !== sourceSha256 ||
    data.mappingSha256 !== mappingSha256 ||
    data.expectedPreviewDigest !== expectedPreviewDigest ||
    data.resolutionsSha256 !== resolutionsSha256
  ) {
    throw new AppError(
      "Chave de lote já utilizada para outra importação ou com bytes, mapeamento ou decisões divergentes.",
      409,
    );
  }
  return data;
}

const patientImportNotesForbiddenMessage =
  "Seu perfil não tem permissão para importar notas clínicas. Remova ou desmapeie a coluna de observações para continuar.";

function assertPatientImportMappingAuthorized(
  role: Role,
  mapping: PatientImportMappingOverride | undefined,
): void {
  if (!roleHasPermission(role, "clinical:write") && mapping?.notes?.trim()) {
    throw new AppError(patientImportNotesForbiddenMessage, 403);
  }
}

function assertPatientImportNotesAuthorized(
  role: Role,
  mapping: PatientImportMappingOverride | undefined,
  preview: PatientImportPreviewOutput,
): void {
  if (roleHasPermission(role, "clinical:write")) return;
  if (
    Boolean(mapping?.notes?.trim()) ||
    Boolean(preview.appliedMapping.notes?.trim()) ||
    preview.rows.some((row) => Boolean(row.normalized?.notes.trim()))
  ) {
    throw new AppError(patientImportNotesForbiddenMessage, 403);
  }
}

export function previewPatientImport(
  vault: Vault,
  actor: NativeActor,
  rawInput: unknown,
): PatientImportPreviewOutput {
  const current = currentVaultActor(vault, actor);
  if (!roleHasPermission(current.role, "patients:write")) {
    throw new AppError("Permissão insuficiente.", 403);
  }
  const input = Schema.decodeUnknownSync(patientImportPreviewInputSchema, {
    onExcessProperty: "error",
  })(rawInput);
  assertPatientImportMappingAuthorized(current.role, input.mapping);
  const { text, sourceSha256 } = decodeImportContent(input);
  return vault.readConsistently(() => {
    const existingPatients = listAllExistingPatientIdentities(vault);
    const preview = buildPatientImportPreview({
      format: input.format,
      content: text,
      sourceSha256,
      ...(input.mapping !== undefined ? { mapping: input.mapping } : {}),
      existingPatients,
      hashSha256: sha256Hex,
    });
    assertPatientImportNotesAuthorized(current.role, input.mapping, preview);
    return Schema.decodeUnknownSync(patientImportPreviewOutputSchema)(preview);
  });
}

export function applyPatientImport(
  vault: Vault,
  actor: NativeActor,
  rawInput: unknown,
): PatientImportApplyOutput {
  const current = currentVaultActor(vault, actor);
  if (!roleHasPermission(current.role, "patients:write")) {
    throw new AppError("Permissão insuficiente.", 403);
  }
  const input = Schema.decodeUnknownSync(patientImportApplyInputSchema, {
    onExcessProperty: "error",
  })(rawInput);
  assertPatientImportMappingAuthorized(current.role, input.mapping);
  const { text, sourceSha256 } = decodeImportContent(input);

  return vault.transaction(() => {
    const resolutionsSha256 = hashResolutions(input.resolutions);
    const existingPatients = listAllExistingPatientIdentities(vault);
    const preview = buildPatientImportPreview({
      format: input.format,
      content: text,
      sourceSha256,
      ...(input.mapping !== undefined ? { mapping: input.mapping } : {}),
      existingPatients,
      hashSha256: sha256Hex,
    });
    assertPatientImportNotesAuthorized(current.role, input.mapping, preview);
    const resolutionMap = buildResolutionMap(input.resolutions, preview.totalRows);
    const mappingSha256 = sha256Hex(JSON.stringify(preview.appliedMapping));
    const existingData = readExistingBatchData(
      vault,
      input.batchRequestId,
      current.id,
      input.format,
      sourceSha256,
      mappingSha256,
      input.expectedPreviewDigest,
      resolutionsSha256,
    );

    if (existingData) {
      const decodedStored = Schema.decodeUnknownResult(storedRowResultsSchema)(
        existingData.results,
      );
      if (Result.isSuccess(decodedStored)) {
        let replayedCount = 0;
        let skippedCount = 0;
        let failedCount = 0;
        const results = decodedStored.success.map((row) => {
          if (row.outcome === "created" || row.outcome === "replayed") {
            replayedCount++;
            return { ...row, outcome: "replayed" as const };
          }
          if (row.outcome === "skipped") skippedCount++;
          else failedCount++;
          return row;
        });
        return Schema.decodeUnknownSync(patientImportApplyOutputSchema)({
          receiptVersion: 2,
          batchRequestId: input.batchRequestId,
          sourceSha256,
          expectedPreviewDigest: input.expectedPreviewDigest,
          resolutionsSha256,
          createdCount: 0,
          replayedCount,
          skippedCount,
          failedCount,
          results,
        });
      }
      throw new AppError("Recibo de lote corrompido ou incompatível.", 409);
    }

    if (preview.previewDigest !== input.expectedPreviewDigest) {
      throw new AppError(
        "Os dados do arquivo, o mapeamento ou a lista de pacientes mudaram desde a pré-visualização. Gere uma nova pré-visualização antes de aplicar.",
        409,
      );
    }

    const unresolvedHomonyms = preview.rows.filter(
      (row) => row.status === "homonym_warning" && !resolutionMap.has(row.rowIndex),
    );
    if (unresolvedHomonyms.length > 0) {
      throw new AppError(
        "Defina explicitamente (criar novo ou ignorar) cada possível homônimo antes de aplicar.",
        400,
      );
    }

    let createdCount = 0;
    let replayedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    const results = preview.rows.map((row) => {
      const action = resolutionMap.get(row.rowIndex);
      const rowRequestId = deriveRowRequestId(input.batchRequestId, row.rowIndex);
      const rowSha256 = sha256Hex(
        JSON.stringify({
          rowIndex: row.rowIndex,
          status: row.status,
          action: action ?? "default",
          normalized: row.normalized,
          sourceSummary: row.sourceSummary,
        }),
      );

      if (row.status === "invalid" || !row.normalized) {
        failedCount++;
        return {
          rowIndex: row.rowIndex,
          outcome: "failed" as const,
          decision: "blocked" as const,
          rowRequestId,
          rowSha256,
          reason: row.errors.join(" ") || "Linha inválida.",
        };
      }
      if (row.status === "duplicate_cpf") {
        if (action === "create") {
          failedCount++;
          return {
            rowIndex: row.rowIndex,
            outcome: "failed" as const,
            decision: "blocked" as const,
            rowRequestId,
            rowSha256,
            reason:
              "CPF já cadastrado no cofre. Duplicatas de CPF não podem ser criadas ou mescladas automaticamente.",
          };
        }
        skippedCount++;
        return {
          rowIndex: row.rowIndex,
          outcome: "skipped" as const,
          decision: "skip" as const,
          rowRequestId,
          rowSha256,
          reason: "CPF já cadastrado no cofre; linha ignorada.",
        };
      }
      if (action === "skip") {
        skippedCount++;
        return {
          rowIndex: row.rowIndex,
          outcome: "skipped" as const,
          decision: "skip" as const,
          rowRequestId,
          rowSha256,
          reason:
            row.status === "homonym_warning"
              ? "Homônimo ignorado por decisão explícita."
              : "Linha ignorada por decisão explícita.",
        };
      }

      const existingRow = vault.readRequest(rowRequestId);
      if (existingRow?.fact.header.scopeId) {
        replayedCount++;
        return {
          rowIndex: row.rowIndex,
          outcome: "replayed" as const,
          decision: "create" as const,
          rowRequestId,
          rowSha256,
          patientId: existingRow.fact.header.scopeId,
        };
      }
      try {
        const command = preparePatientRegistration(current, {
          requestId: rowRequestId,
          demographics: row.normalized,
        });
        const appended = vault.append(command, nativeVaultReducer);
        createdCount++;
        return {
          rowIndex: row.rowIndex,
          outcome: "created" as const,
          decision: "create" as const,
          rowRequestId,
          rowSha256,
          patientId: appended.scopeId,
        };
      } catch (error) {
        failedCount++;
        const message =
          error instanceof Error && error.message
            ? error.message
            : "Falha ao cadastrar o paciente.";
        return {
          rowIndex: row.rowIndex,
          outcome: "failed" as const,
          decision: "blocked" as const,
          rowRequestId,
          rowSha256,
          reason: message,
        };
      }
    });

    // Durable non-PII batch/row receipt bound to exact bytes, mapping, preview digest, and decisions.
    const auditResults = results.map(
      ({ rowIndex, outcome, decision, rowRequestId, rowSha256, patientId }) => ({
        rowIndex,
        outcome,
        decision,
        rowRequestId,
        rowSha256,
        ...(patientId ? { patientId } : {}),
      }),
    );
    vault.appendSystem(
      prepareSystemAudit(
        {
          type: "PatientImportApplied.v1",
          actor: current,
          data: {
            receiptVersion: 2,
            batchRequestId: input.batchRequestId,
            format: input.format,
            sourceSha256,
            mappingSha256,
            expectedPreviewDigest: input.expectedPreviewDigest,
            resolutionsSha256,
            createdCount,
            replayedCount,
            skippedCount,
            failedCount,
            results: auditResults,
          },
        },
        input.batchRequestId,
      ),
      nativeSystemAuditReducer,
    );

    return Schema.decodeUnknownSync(patientImportApplyOutputSchema)({
      receiptVersion: 2,
      batchRequestId: input.batchRequestId,
      sourceSha256,
      expectedPreviewDigest: input.expectedPreviewDigest,
      resolutionsSha256,
      createdCount,
      replayedCount,
      skippedCount,
      failedCount,
      results,
    });
  });
}
