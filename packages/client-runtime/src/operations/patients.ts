import type { CreatePatientInput, UpdatePatientInput, Patient } from "@pluma/contracts/patient";
import { patientListOutputSchema, createPatientInputSchema } from "@pluma/contracts/patient";
import { Schema } from "effect";
import { NativePatientOutputSchema, type NativeRevision } from "@pluma/contracts/native-patient";
import { TransportError } from "@pluma/contracts/errors";
import type { RpcBaseUrl, RpcClientNode } from "../rpc/protocol";
import { captureOperationAccess, type AccessEpoch } from "../authorization/request-access";

type PatientDetailOutput = { patient: Patient & { revision: NativeRevision } };

interface PatientOperationOptions {
  readonly baseUrl: RpcBaseUrl;
  readonly accessEpoch: AccessEpoch;
  readonly newRequestId: () => string;
}

export function createPatientOperations(
  api: RpcClientNode,
  { baseUrl, accessEpoch, newRequestId }: PatientOperationOptions,
) {
  async function listPatients(
    search: string,
    pagination: { limit?: number; offset?: number } = {},
    signal?: AbortSignal,
  ) {
    const response = await api.api.patients.search.$post({
      json: { search, limit: pagination.limit ?? 50, offset: pagination.offset ?? 0 },
      ...(signal ? { signal, timeoutMs: 15_000 } : {}),
    });
    return Schema.decodeUnknownSync(patientListOutputSchema)(response);
  }

  async function createPatient(input: CreatePatientInput): Promise<PatientDetailOutput> {
    const response = await api.api.patients.$post({
      json: { requestId: newRequestId(), demographics: input },
    });
    return Schema.decodeUnknownSync(NativePatientOutputSchema)(response);
  }

  async function getPatient(patientId: string): Promise<PatientDetailOutput> {
    const response = await api.api.patients[":id"].$get({ param: { id: patientId } });
    return Schema.decodeUnknownSync(NativePatientOutputSchema)(response);
  }

  async function updatePatient(
    patientId: string,
    input: UpdatePatientInput,
  ): Promise<PatientDetailOutput> {
    const scope = captureOperationAccess(baseUrl, accessEpoch);
    const current = await scope.run(
      async () =>
        Schema.decodeUnknownSync(NativePatientOutputSchema)(
          await api.api.patients[":id"].$get({ param: { id: patientId } }),
        ).patient,
    );
    if (current.updatedAt !== input.expectedUpdatedAt)
      throw new TransportError({
        status: 409,
        message: "Este cadastro foi alterado em outra sessão. Recarregue antes de salvar.",
      });
    const { expectedUpdatedAt: _, ...patch } = input;
    const demographics = Schema.decodeUnknownSync(createPatientInputSchema)({
      ...current,
      ...patch,
    });
    const json = {
      requestId: newRequestId(),
      demographics,
      expectedRevision: current.revision,
      reason: "Atualização cadastral conferida pelo profissional",
    };
    return scope.run(async () =>
      Schema.decodeUnknownSync(NativePatientOutputSchema)(
        await api.api.patients[":id"].$patch({ param: { id: patientId }, json }),
      ),
    );
  }

  return {
    listPatients,
    createPatient,
    getPatient,
    updatePatient,
  };
}
