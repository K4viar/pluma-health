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
  type PatientImportMapping,
  type PatientImportPreviewOutput,
  type PatientImportResolutionAction,
} from "@pluma/contracts/patient-import";
import { roleHasPermission, type Role } from "@pluma/contracts/permissions";
import { projectionKindNamespace } from "@pluma/projections/patient";
import { nativeSystemAuditReducer, nativeVaultReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import type { Vault } from "@pluma/vault-store";
import { currentVaultActor } from "../services/native-authority";

const decodePatient = Schema.decodeUnknownSync(NativePatientSchema);
const storedRowResultsSchema = Schema.Array(patientImportApplyRowResultSchema);

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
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
    Array.isArray(payload.data) ||
    payload.data.format !== format ||
    payload.data.sourceSha256 !== sourceSha256 ||
    payload.data.mappingSha256 !== mappingSha256 ||
    payload.data.resolutionsSha256 !== resolutionsSha256
  ) {
    throw new AppError("Chave de lote já utilizada para outra importação.", 409);
  }
  return payload.data;
}

function assertPatientImportNotesAuthorized(
  role: Role,
  mapping: PatientImportMapping | undefined,
  preview: PatientImportPreviewOutput,
): void {
  if (roleHasPermission(role, "clinical:write")) return;
  if (
    Boolean(mapping?.notes?.trim()) ||
    Boolean(preview.appliedMapping.notes?.trim()) ||
    preview.rows.some((row) => Boolean(row.normalized?.notes.trim()))
  ) {
    throw new AppError(
      "Seu perfil não tem permissão para importar notas clínicas. Remova ou desmapeie a coluna de observações para continuar.",
      403,
    );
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
  if (!roleHasPermission(current.role, "clinical:write") && input.mapping?.notes?.trim()) {
    throw new AppError(
      "Seu perfil não tem permissão para importar notas clínicas. Remova ou desmapeie a coluna de observações para continuar.",
      403,
    );
  }
  const existingPatients = listAllExistingPatientIdentities(vault);
  const preview = buildPatientImportPreview({
    format: input.format,
    content: input.content,
    ...(input.mapping !== undefined ? { mapping: input.mapping } : {}),
    existingPatients,
    hashSha256: sha256Hex,
  });
  assertPatientImportNotesAuthorized(current.role, input.mapping, preview);
  return Schema.decodeUnknownSync(patientImportPreviewOutputSchema)(preview);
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
  if (!roleHasPermission(current.role, "clinical:write") && input.mapping?.notes?.trim()) {
    throw new AppError(
      "Seu perfil não tem permissão para importar notas clínicas. Remova ou desmapeie a coluna de observações para continuar.",
      403,
    );
  }

  return vault.transaction(() => {
    const sourceSha256 = sha256Hex(input.content);
    const resolutionsSha256 = hashResolutions(input.resolutions);
    const existingPatients = listAllExistingPatientIdentities(vault);
    const preview = buildPatientImportPreview({
      format: input.format,
      content: input.content,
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
          batchRequestId: input.batchRequestId,
          sourceSha256,
          createdCount: 0,
          replayedCount,
          skippedCount,
          failedCount,
          results,
        });
      }
      throw new AppError("Chave de lote já utilizada para outra importação.", 409);
    }

    if (preview.previewDigest !== input.expectedPreviewDigest) {
      throw new AppError(
        "A lista de pacientes mudou desde a pré-visualização. Gere uma nova pré-visualização antes de aplicar.",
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
      if (row.status === "invalid" || !row.normalized) {
        failedCount++;
        return {
          rowIndex: row.rowIndex,
          outcome: "failed" as const,
          reason: row.errors.join(" ") || "Linha inválida.",
        };
      }
      if (row.status === "duplicate_cpf") {
        if (action === "create") {
          failedCount++;
          return {
            rowIndex: row.rowIndex,
            outcome: "failed" as const,
            reason:
              "CPF já cadastrado no cofre. Duplicatas de CPF não podem ser criadas ou mescladas automaticamente.",
          };
        }
        skippedCount++;
        return {
          rowIndex: row.rowIndex,
          outcome: "skipped" as const,
          reason: "CPF já cadastrado no cofre; linha ignorada.",
        };
      }
      if (action === "skip") {
        skippedCount++;
        return {
          rowIndex: row.rowIndex,
          outcome: "skipped" as const,
          reason:
            row.status === "homonym_warning"
              ? "Homônimo ignorado por decisão explícita."
              : "Linha ignorada por decisão explícita.",
        };
      }

      const rowRequestId = deriveRowRequestId(input.batchRequestId, row.rowIndex);
      const existingRow = vault.readRequest(rowRequestId);
      if (existingRow?.fact.header.scopeId) {
        replayedCount++;
        return {
          rowIndex: row.rowIndex,
          outcome: "replayed" as const,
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
          reason: message,
        };
      }
    });

    // Audit stores only batch metadata, counts, and non-PII row outcomes — never plaintext patient rows.
    const auditResults = results.map(({ rowIndex, outcome, patientId }) => ({
      rowIndex,
      outcome,
      ...(patientId ? { patientId } : {}),
    }));
    vault.appendSystem(
      prepareSystemAudit(
        {
          type: "PatientImportApplied.v1",
          actor: current,
          data: {
            batchRequestId: input.batchRequestId,
            format: input.format,
            sourceSha256,
            mappingSha256,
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
      batchRequestId: input.batchRequestId,
      sourceSha256,
      createdCount,
      replayedCount,
      skippedCount,
      failedCount,
      results,
    });
  });
}
