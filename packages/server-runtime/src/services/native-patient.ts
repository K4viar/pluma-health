import { Context, Effect, Layer } from "effect";
import type {
  NativeActor,
  NativePatient,
  NativePatientSearchInput,
  NativePatientSearchResult,
} from "@pluma/contracts/native-patient";
import { roleHasPermission, type Role } from "@pluma/contracts/permissions";
import {
  ClinicalFactError,
  preparePatientCorrection,
  preparePatientRegistration,
  prepareRecordAccess,
} from "@pluma/clinical-facts/patient";
import { listClinicalRecords } from "@pluma/projections/record";
import { AppError } from "@pluma/shared/errors";
import { readNativePatient } from "@pluma/projections/patient";
import { nativeVaultReducer, searchNativePatientsWithAudit } from "@pluma/projections/system-audit";
import { newId } from "@pluma/shared/ids";
import { maskCpf } from "@pluma/shared/patient-display";
import { EventBusService } from "../events/event-bus";
import { VaultLifecycleService } from "./vault-lifecycle";
import { currentVaultActor } from "./native-authority";

export function projectPatientForActor(
  patient: NativePatient,
  role: Role,
  scope: "detail" | "list",
): NativePatient {
  if (roleHasPermission(role, "records:read")) return patient;
  return {
    ...patient,
    notes: "",
    ...(scope === "list" ? { documentId: maskCpf(patient.documentId) } : {}),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizePatientWriteForRole(
  role: Role,
  input: unknown,
  existingNotes: string | null,
): unknown {
  if (roleHasPermission(role, "clinical:write")) return input;
  if (!isPlainRecord(input)) return input;
  const demographics = input.demographics;
  if (!isPlainRecord(demographics)) return input;
  const incomingNotes = demographics.notes;
  if (typeof incomingNotes === "string" && incomingNotes.trim().length > 0) {
    throw new AppError(
      "Permissão insuficiente para registrar ou alterar notas clínicas no cadastro.",
      403,
    );
  }
  if (existingNotes === null) return input;
  return {
    ...input,
    demographics: {
      ...demographics,
      notes: existingNotes,
    },
  };
}

export interface NativePatientServiceShape {
  readonly register: (actor: NativeActor, input: unknown) => Effect.Effect<NativePatient, unknown>;
  readonly correct: (
    actor: NativeActor,
    patientId: string,
    input: unknown,
  ) => Effect.Effect<NativePatient, unknown>;
  readonly get: (actor: NativeActor, patientId: string) => Effect.Effect<NativePatient, unknown>;
  readonly search: (
    actor: NativeActor,
    input: NativePatientSearchInput,
  ) => Effect.Effect<NativePatientSearchResult, unknown>;
}
export class NativePatientService extends Context.Service<
  NativePatientService,
  NativePatientServiceShape
>()("@pluma/NativePatientService") {}
export const NativePatientLive = Layer.effect(
  NativePatientService,
  Effect.gen(function* () {
    const lifecycle = yield* VaultLifecycleService;
    const events = yield* EventBusService;
    const mutate = (actor: NativeActor, input: unknown, patientId?: string) =>
      lifecycle.withVault((vault) =>
        Effect.gen(function* () {
          const patient = yield* Effect.try({
            try: () => {
              return vault.transaction(() => {
                const current = currentVaultActor(vault, actor);
                const existing = patientId ? readNativePatient(vault, patientId) : null;
                const sanitized = sanitizePatientWriteForRole(
                  current.role,
                  input,
                  existing?.notes ?? null,
                );
                const command = patientId
                  ? preparePatientCorrection(current, patientId, sanitized)
                  : preparePatientRegistration(current, sanitized);
                const birth = command.payload.demographics.dateOfBirth;
                if (
                  patientId &&
                  birth !== existing?.dateOfBirth &&
                  listClinicalRecords(vault, "consultation", patientId).some(
                    ({ entity }) => entity.consultationDate < birth,
                  )
                )
                  throw new AppError(
                    "A data de nascimento não pode ser posterior a um atendimento registrado.",
                    400,
                  );
                const result = vault.append(command, nativeVaultReducer);
                const record = readNativePatient(vault, result.scopeId);
                if (!record) throw new ClinicalFactError("not-found");
                return projectPatientForActor(record, current.role, "detail");
              });
            },
            catch: (error) => error,
          });
          yield* events.publish({
            type: "record.changed",
            entityType: "patient",
            entityId: patient.id,
            patientId: patient.id,
          });
          return patient;
        }),
      );
    return {
      register: (actor, input) => mutate(actor, input),
      correct: (actor, patientId, input) => mutate(actor, input, patientId),
      get: (actor, patientId) =>
        lifecycle.withVault((vault) =>
          Effect.try({
            try: () => {
              return vault.transaction(() => {
                const current = currentVaultActor(vault, actor);
                const command = prepareRecordAccess(current, {
                  patientId,
                  requestId: newId(),
                  purpose: "chart",
                });
                const patient = readNativePatient(vault, patientId);
                if (!patient) throw new ClinicalFactError("not-found");
                vault.append(command, nativeVaultReducer);
                return projectPatientForActor(patient, current.role, "detail");
              });
            },
            catch: (error) => error,
          }),
        ),
      search: (actor, input) =>
        lifecycle.withVault((vault) =>
          Effect.try({
            try: () =>
              vault.transaction(() => {
                const current = currentVaultActor(vault, actor);
                const result = searchNativePatientsWithAudit(vault, current, input);
                return {
                  ...result,
                  patients: result.patients.map((patient) =>
                    projectPatientForActor(patient, current.role, "list"),
                  ),
                };
              }),
            catch: (error) => error,
          }),
        ),
    } satisfies NativePatientServiceShape;
  }),
);
