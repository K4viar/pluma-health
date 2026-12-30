import { resolveMedicationLines } from "@pluma/clinical-domain/medication-catalog";
import { isDeepStrictEqual } from "node:util";
import { Effect } from "effect";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { Prescription, UpdatePrescriptionInput } from "@pluma/contracts/prescription";
import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { normalizeDrugName, sharedIngredient } from "@pluma/clinical-domain/medication-safety";
import { evaluateProtocol, getProtocol } from "@pluma/rx-protocols";
import { AppError } from "@pluma/shared/errors";
import { prescriptionAmendmentPatientFromContext } from "../native-clinical/prescription-context";
import { vaultAccessId } from "./encounter-identity";
import { NativeClinicalService, type NativeClinicalRepository } from "./native-clinical";
import type { ClinicalContext } from "../native-clinical/context";

interface ProtocolAmendmentSource {
  readonly protocol: PrescriptionProposal;
  readonly protocolContextRevision: string;
  readonly verifyProtocolAmendment: (context: ClinicalContext) => void;
}

export function withPrescriptionAmendment<A>(
  actor: NativeActor,
  id: string,
  command: UpdatePrescriptionInput,
  work: (
    documents: NativeClinicalRepository["documents"],
    current: Prescription,
    source: ProtocolAmendmentSource | null,
    repository: NativeClinicalRepository,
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
        const lines = resolveMedicationLines(medications);
        if (
          lines.some((line) => line.status === "unknown" || line.status === "partial") ||
          sharedIngredient(
            medications
              .map(({ medicationName }) => normalizeDrugName(medicationName))
              .concat(
                lines.flatMap((line) =>
                  line.ingredients.map((ingredient) => normalizeDrugName(ingredient.dcb)),
                ),
              ),
            protocol.drugs.map(({ dcb }) => normalizeDrugName(dcb)),
          )
        ) {
          repo.context.link(current.patientId, current.consultationId);
          return {
            kind: "protocol" as const,
            vault: vaultAccessId(repo.context.vault),
            protocolId: current.protocolId,
            sourceHead: current.sourceHead,
            encounterId: current.consultationId,
            patient: prescriptionAmendmentPatientFromContext(repo.context, current.consultationId),
          };
        }
      }
      return { kind: "manual" as const, result: work(repo.documents, current, null, repo) };
    });
    if (first.kind === "manual") return first.result;
    const evaluated = yield* evaluateProtocol({
      protocolId: first.protocolId,
      patient: first.patient,
    });
    const verifyProtocolAmendment = (context: ClinicalContext) => {
      context.writePermission("prescription");
      const current = context.require("prescription", id);
      if (
        vaultAccessId(context.vault) !== first.vault ||
        current.revision.head !== first.sourceHead ||
        current.entity.updatedAt !== command.expectedUpdatedAt ||
        !isDeepStrictEqual(
          first.patient,
          prescriptionAmendmentPatientFromContext(context, first.encounterId),
        )
      )
        throw new AppError("O contexto da prescrição mudou. Revise novamente.", 409);
    };
    return yield* clinical.perform(actor, (repo) => {
      verifyProtocolAmendment(repo.context);
      const current = read(repo);
      return work(
        repo.documents,
        current,
        {
          protocol: evaluated,
          protocolContextRevision: repo.context.intent(first.patient),
          verifyProtocolAmendment,
        },
        repo,
      );
    });
  });
}
