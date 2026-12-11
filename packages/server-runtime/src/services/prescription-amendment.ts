import { isDeepStrictEqual } from "node:util";
import { Effect } from "effect";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { Prescription, UpdatePrescriptionInput } from "@pluma/contracts/prescription";
import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { normalizeDrugName, sharedIngredient } from "@pluma/clinical-domain/medication-safety";
import { evaluateProtocol, getProtocol } from "@pluma/rx-protocols";
import { AppError } from "@pluma/shared/errors";
import { prescriptionAmendmentPatient } from "./encounter-ai";
import { vaultAccessId } from "./encounter-identity";
import { NativeClinicalService, type NativeClinicalRepository } from "./native-clinical";

export function withPrescriptionAmendment<A>(
  actor: NativeActor,
  id: string,
  command: UpdatePrescriptionInput,
  work: (
    documents: NativeClinicalRepository["documents"],
    current: Prescription,
    protocol: PrescriptionProposal | null,
  ) => A,
) {
  const read = (repo: NativeClinicalRepository) => {
    repo.context.writePermission();
    const current = repo.documents.prescription(id);
    if (current.updatedAt !== command.expectedUpdatedAt)
      throw new AppError("A receita foi alterada em outra aba. Recarregue antes de salvar.", 409);
    return current;
  };
  return Effect.gen(function* () {
    const clinical = yield* NativeClinicalService;
    const first = yield* clinical.perform(actor, (repo) => {
      const current = read(repo);
      if (current.protocolId) {
        const protocol = getProtocol(current.protocolId);
        if (!protocol || !current.consultationId)
          throw new AppError("Protocolo da receita indisponível para revisão.", 409);
        const medications = command.medications ?? current.medications;
        if (
          sharedIngredient(
            medications.map(({ medicationName }) => normalizeDrugName(medicationName)),
            protocol.drugs.map(({ dcb }) => normalizeDrugName(dcb)),
          )
        ) {
          repo.context.link(current.patientId, current.consultationId);
          return {
            kind: "protocol" as const,
            vault: vaultAccessId(repo.context.vault),
            protocolId: current.protocolId,
            encounterId: current.consultationId,
            patient: prescriptionAmendmentPatient(repo, current.consultationId),
          };
        }
      }
      return { kind: "manual" as const, result: work(repo.documents, current, null) };
    });
    if (first.kind === "manual") return first.result;
    const evaluated = yield* evaluateProtocol({
      protocolId: first.protocolId,
      patient: first.patient,
    });
    return yield* clinical.perform(actor, (repo) => {
      const current = read(repo);
      if (
        vaultAccessId(repo.context.vault) !== first.vault ||
        !isDeepStrictEqual(first.patient, prescriptionAmendmentPatient(repo, first.encounterId))
      )
        throw new AppError("O contexto da prescrição mudou. Revise novamente.", 409);
      return work(repo.documents, current, evaluated);
    });
  });
}
