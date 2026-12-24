import type { SncrRegime } from "@pluma/contracts/rx/regime";

const base =
  "https://www.gov.br/anvisa/pt-br/assuntos/medicamentos/controlados/sncr/receituario-eletronico/modelos-de-receituarios-eletronicos/";
const sharedFields = [
  "patientName",
  "patientDocument",
  "patientAddress",
  "prescriberName",
  "professionalRegistration",
  "prescriberAddress",
  "prescriberPhone",
  "medicationIdentity",
  "strength",
  "form",
  "quantity",
  "posology",
  "platformIdentity",
  "signatureEvidence",
  "issuedDate",
  "officialNumber",
  "numberVerification",
] as const;
const specialPatientFields = ["birthDate", "sex"] as const;
const sharedModel = (slug: string, sha256: string) => ({
  source: base + slug + "/@@display-file/file",
  sha256,
  page: 1,
  mandatoryFields: sharedFields,
  layout: "official" as const,
});
export const sncrModelReference = {
  NRA: sharedModel(
    "notificacao-de-receita-a-eletronica.pdf",
    "e72ddb49831615c4b4c652ee9ca0d4f01f131a3896e43512494b16dca6b9f001",
  ),
  NRB: sharedModel(
    "notificacao-de-receita-b-eletronica.pdf",
    "8c7db7622ef8eda963684409da4e0c70ebd7090d5834b7ed7b6f2c05d1f5c7c4",
  ),
  NRB2: sharedModel(
    "notificacao-de-receita-b2-eletronica.pdf",
    "9011a69630f9c42ad0b039aea5d46d05ea082b0a473f48be1445da8cab2c913b",
  ),
  NRR: {
    ...sharedModel(
      "notificacao-de-receita-retinoides-eletronica.pdf",
      "647eef5290cc87f13c328e4c4d00b4aa4c9777d3bda071c633a76690adbb9e0a",
    ),
    mandatoryFields: [...sharedFields, ...specialPatientFields, "teratogenicWarning"],
  },
  NRT: {
    ...sharedModel(
      "notificacao-de-receita-talidomida-eletronica.pdf",
      "fd1a72f1ca6058e395015ea1144be7766d052ab6bb85124ec49e0b11024531c7",
    ),
    mandatoryFields: [
      "patientName",
      "patientDocument",
      "patientAddress",
      ...specialPatientFields,
      "diagnosisCode",
      "prescriberName",
      "prescriberDocument",
      "professionalRegistration",
      "notificationRegistration",
      "specialty",
      "prescriberAddress",
      "prescriberPhone",
      "dosePerUnit",
      "quantityNumeric",
      "quantityInWords",
      "posology",
      "treatmentDuration",
      "platformIdentity",
      "signatureEvidence",
      "issuedDate",
      "officialNumber",
      "numberVerification",
      "teratogenicWarning",
    ],
  },
  RCE: {
    ...sharedModel(
      "receita-de-controle-especial-eletronica.pdf",
      "112946ead832ec07f9343f81b35b3571065eb51dea5526cf5c949e0259c11fde",
    ),
    layout: "complete_fields" as const,
  },
  RET: {
    source:
      "https://www.gov.br/anvisa/pt-br/assuntos/medicamentos/controlados/sncr/receituario-eletronico",
    mandatoryFields: [
      "patientName",
      "age",
      "sex",
      "medicationIdentity",
      "strength",
      "form",
      "quantity",
      "posology",
      "prescriberName",
      "professionalRegistration",
      "prescriberAddress",
      "prescriberPhone",
      "issuedDate",
      "signatureEvidence",
      "officialNumber",
      "numberVerification",
    ],
    layout: "no_specific_model" as const,
  },
} satisfies Record<
  SncrRegime,
  {
    readonly source: string;
    readonly sha256?: string;
    readonly page?: number;
    readonly mandatoryFields: readonly string[];
    readonly layout: "official" | "complete_fields" | "no_specific_model";
  }
>;

// Checklist of known fields only. It cannot render, create or certify a real model.
export function missingSncrModelFields(
  regime: SncrRegime,
  fieldNames: readonly string[],
  numbering: "required" | "transition",
): string[] {
  const fields = new Set(fieldNames);
  return sncrModelReference[regime].mandatoryFields.filter(
    (field) =>
      !(
        numbering === "transition" &&
        (regime === "RCE" || regime === "RET") &&
        (field === "officialNumber" || field === "numberVerification")
      ) && !fields.has(field),
  );
}
