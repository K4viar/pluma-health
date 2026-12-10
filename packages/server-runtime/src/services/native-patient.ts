import { Context, Effect, Layer } from "effect";
import type {
  NativeActor,
  NativePatient,
  NativePatientSearchInput,
  NativePatientSearchResult,
} from "@medsuite/contracts/native-patient";
import {
  ClinicalFactError,
  preparePatientCorrection,
  preparePatientRegistration,
  prepareRecordAccess,
} from "@medsuite/clinical-facts/patient";
import { listClinicalRecords } from "@medsuite/projections/record";
import { AppError } from "@medsuite/shared/errors";
import { readNativePatient } from "@medsuite/projections/patient";
import {
  nativeVaultReducer,
  searchNativePatientsWithAudit,
} from "@medsuite/projections/system-audit";
import { newId } from "@medsuite/shared/ids";
import { EventBusService } from "../events/event-bus";
import { VaultLifecycleService } from "./vault-lifecycle";
import { currentVaultActor } from "./native-authority";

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
                const command = patientId
                  ? preparePatientCorrection(current, patientId, input)
                  : preparePatientRegistration(current, input);
                const birth = command.payload.demographics.dateOfBirth;
                if (
                  patientId &&
                  birth !== readNativePatient(vault, patientId)?.dateOfBirth &&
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
                return record;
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
                const command = prepareRecordAccess(currentVaultActor(vault, actor), {
                  patientId,
                  requestId: newId(),
                  purpose: "chart",
                });
                const patient = readNativePatient(vault, patientId);
                if (!patient) throw new ClinicalFactError("not-found");
                vault.append(command, nativeVaultReducer);
                return patient;
              });
            },
            catch: (error) => error,
          }),
        ),
      search: (actor, input) =>
        lifecycle.withVault((vault) =>
          Effect.try({
            try: () =>
              vault.transaction(() =>
                searchNativePatientsWithAudit(vault, currentVaultActor(vault, actor), input),
              ),
            catch: (error) => error,
          }),
        ),
    } satisfies NativePatientServiceShape;
  }),
);
