import type { ContextPii } from "@pluma/ai-pipeline";
import type { NativePatient } from "@pluma/contracts/native-patient";
import type { NativeClinicalRepository } from "./native-clinical";

export function patientPii(repo: NativeClinicalRepository, patient: NativePatient): ContextPii {
  const profile = repo.context.find("patientExtended", patient.id)?.entity;
  return {
    patientNames: [patient.fullName],
    clinicianNames: [repo.context.actor.name],
    contactNames: profile?.companions.map(({ name }) => name) ?? [],
    additionalPhones: [
      ...(profile?.additionalPhones.map(({ number }) => number) ?? []),
      ...(profile?.companions.map(({ phone }) => phone) ?? []),
    ],
    patientIdentifiers: {
      patientId: patient.id,
      cpf: patient.documentId,
      birthDate: patient.dateOfBirth,
      address: patient.address,
      phone: patient.phone,
      email: patient.email,
      ...(profile && { cns: profile.cns, cep: profile.cep }),
    },
  };
}
