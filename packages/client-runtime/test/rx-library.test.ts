import { expect, test } from "bun:test";
import { ProtocolId } from "@pluma/contracts/primitives/ids";
import type { RxProtocol } from "@pluma/contracts/rx/protocol";
import {
  extractProtocolDraftOptions,
  filterRxCatalog,
  formatRxConductText,
  splitProtocolEntries,
  suggestReferenceProtocols,
} from "../src/rx-library";

const allergiesProtocol: RxProtocol = {
  protocolId: ProtocolId.make("ref-alergias"),
  name: "Alergias",
  version: "reference-v1",
  protocolKind: "outpatient_prescription",
  careSetting: "both",
  specialties: ["Alergias e anafilaxia"],
  keywords: ["alergia", "reação alérgica", "rinite alérgica", "prurido alérgico"],
  indications: "Manejo sintomático de reações alérgicas leves a moderadas.",
  auditStatus: "draft",
  issuanceEligible: false,
  drugs: [],
  references: [],
  pediatricContent: false,
  medicationMentions: [
    { sourceId: "FRM-0083", dcb: "Loratadina" },
    { sourceId: "FRM-0071", dcb: "Hidroxizina" },
    { sourceId: "FRM-0044", dcb: "Dexametasona" },
  ],
  consultationEntries: [
    {
      id: "PRT-0078:1",
      title: "Anti-histamínicos por via oral",
      text: [
        "Loratadina 10 mg",
        "",
        "- Um comprimido à noite, por 5 a 7 dias.",
        "- O guia menciona a possibilidade de 10 mg duas vezes ao dia com cautela.",
        "",
        "Hidroxizina 25 mg",
        "",
        "- Um comprimido à noite.",
      ].join("\n"),
      sourcePages: [],
      quarantine: {
        code: "human_approval_missing",
        reason: "Conteúdo do guia sem aprovação clínica humana.",
      },
    },
    {
      id: "PRT-0078:2",
      title: "Medicações intramusculares ou intravenosas citadas",
      text: [
        "Prometazina 50 mg/2 mL",
        "",
        "- A fonte descreve 25 mg IM, repetível após duas horas.",
        "- Alerta expresso do guia: evitar administração EV pelo risco de lesão tecidual grave em caso de extravasamento.",
      ].join("\n"),
      sourcePages: [],
      quarantine: {
        code: "human_approval_missing",
        reason: "Conteúdo do guia sem aprovação clínica humana.",
      },
    },
    {
      id: "PRT-0078:3",
      title: "Anti-histamínicos pediátricos citados",
      text: "",
      sourcePages: [],
      quarantine: {
        code: "historical_or_conflicting_instruction",
        reason: "Trecho histórico ou divergente.",
      },
    },
  ],
};

const asthmaProtocol: RxProtocol = {
  protocolId: ProtocolId.make("ref-crise-asmatica"),
  name: "Crise asmática",
  version: "reference-v1",
  protocolKind: "emergency_order",
  careSetting: "emergency",
  specialties: ["Pneumologia"],
  keywords: ["asma", "crise asmática", "broncoespasmo agudo"],
  indications: "Manejo de broncoespasmo agudo no pronto-socorro.",
  auditStatus: "draft",
  issuanceEligible: false,
  drugs: [],
  references: [],
  medicationMentions: [{ sourceId: "FRM-01", dcb: "Salbutamol" }],
  consultationEntries: [
    {
      id: "ASMA:1",
      title: "Avaliação especializada",
      text: "Avaliação especializada\n\n- Encaminhar para acompanhamento pneumológico após alta.",
      sourcePages: [],
    },
    {
      id: "ASMA:2",
      title: "Trecho com erro aberto",
      text: "Salbutamol 100 mcg\n\n- Não usar até revisão.",
      sourcePages: [],
      quarantine: {
        code: "open_p0_review",
        reason: "Pendência P0 aberta.",
      },
    },
  ],
};

const afProtocol: RxProtocol = {
  protocolId: ProtocolId.make("ref-fibrilacao-atrial-e-flutter"),
  name: "Fibrilação atrial e flutter",
  version: "reference-v1",
  protocolKind: "emergency_order",
  careSetting: "emergency",
  specialties: ["Cardiologia e vascular"],
  keywords: ["FA", "fibrilação atrial", "flutter atrial"],
  indications: "Controle de ritmo e frequência na fibrilação atrial.",
  auditStatus: "draft",
  issuanceEligible: false,
  drugs: [],
  references: [],
  medicationMentions: [{ sourceId: "FRM-02", dcb: "Amiodarona" }],
  consultationEntries: [],
};

const validatedProtocol: RxProtocol = {
  protocolId: ProtocolId.make("cistite-nao-complicada"),
  name: "Cistite aguda não complicada",
  version: "1.1.0",
  protocolKind: "outpatient_prescription",
  careSetting: "outpatient",
  specialties: ["Urologia"],
  keywords: ["cistite", "ITU", "disúria"],
  indications: "Cistite não complicada em mulheres adultas.",
  auditStatus: "legacy_review",
  issuanceEligible: true,
  drugs: [
    {
      dcb: "nitrofurantoína",
      renameSus: true,
      dose: { value: 100, unit: "mg" },
      route: "oral",
      frequency: "a cada 6 horas",
      duration: "5 dias",
      renalAdjustments: [],
    },
  ],
  references: [],
};

test("splitProtocolEntries separates readable reference guidance from empty or quarantined items", () => {
  const splitAllergies = splitProtocolEntries(allergiesProtocol);
  expect(splitAllergies.readable).toHaveLength(2);
  expect(splitAllergies.quarantined).toHaveLength(1);
  expect(splitAllergies.quarantined[0]?.id).toBe("PRT-0078:3");

  const splitAsthma = splitProtocolEntries(asthmaProtocol);
  expect(splitAsthma.readable).toHaveLength(1);
  expect(splitAsthma.quarantined).toHaveLength(1);
  expect(splitAsthma.quarantined[0]?.quarantine?.code).toBe("open_p0_review");
});

test("extractProtocolDraftOptions parses structured regimens and excludes quarantined or narrative blocks", () => {
  const options = extractProtocolDraftOptions(allergiesProtocol);
  expect(options).toHaveLength(3);
  expect(options[0]).toMatchObject({
    medicationName: "Loratadina",
    dosage: "10 mg",
    route: "VO",
    duration: "5 a 7 dias",
    instructions: "Um comprimido à noite, por 5 a 7 dias.",
    caution: expect.stringContaining("cautela"),
    requiresManualReview: true,
  });
  expect(options[2]).toMatchObject({
    medicationName: "Prometazina",
    dosage: "50 mg/2 mL",
    route: "IM",
    instructions: "A fonte descreve 25 mg IM, repetível após duas horas.",
    caution: expect.stringContaining("evitar administração EV"),
  });

  expect(extractProtocolDraftOptions(asthmaProtocol)).toEqual([]);

  const validatedOptions = extractProtocolDraftOptions(validatedProtocol);
  expect(validatedOptions).toHaveLength(1);
  expect(validatedOptions[0]).toMatchObject({
    medicationName: "nitrofurantoína",
    dosage: "100 mg",
    route: "oral",
    frequency: "a cada 6 horas",
    duration: "5 dias",
    requiresManualReview: false,
  });
});

test("suggestReferenceProtocols enforces word boundaries and prioritizes chief complaint and assessment", () => {
  const catalog = [allergiesProtocol, asthmaProtocol, afProtocol, validatedProtocol];

  expect(
    suggestReferenceProtocols(catalog, {
      clinicalContext: "Paciente com lesão em face e plasma normal, sem queixas.",
    }),
  ).toEqual([]);

  const ranked = suggestReferenceProtocols(catalog, {
    chiefComplaint: "Prurido alérgico após contato",
    assessment: "Reação alérgica leve",
    clinicalContext: "História prévia de FA controlada em outro serviço.",
  });
  expect(ranked[0]?.protocol.protocolId).toBe(allergiesProtocol.protocolId);
  expect(ranked[0]?.matchedTerms.length).toBeGreaterThanOrEqual(1);
  expect(ranked.some((item) => item.protocol.protocolId === afProtocol.protocolId)).toBe(true);

  expect(
    suggestReferenceProtocols(catalog, {
      clinicalContext: "Em uso de amiodarona há anos.",
    }),
  ).toEqual([]);

  const anaphylaxisProtocol: RxProtocol = {
    ...allergiesProtocol,
    protocolId: ProtocolId.make("ref-anafilaxia"),
    name: "Anafilaxia",
    keywords: ["anafilaxia", "choque anafilático"],
  };
  const negated = suggestReferenceProtocols([anaphylaxisProtocol, allergiesProtocol], {
    chiefComplaint: "Prurido alérgico após contato",
    assessment: "Reação alérgica leve sem critérios de anafilaxia",
  });
  expect(negated.map((item) => item.protocol.protocolId)).toEqual([allergiesProtocol.protocolId]);
});

test("filterRxCatalog supports origin and favorites ordering while staying backwards compatible", () => {
  const catalog = [allergiesProtocol, asthmaProtocol, validatedProtocol];
  expect(
    filterRxCatalog(catalog, {
      setting: "",
      specialty: "",
      query: "",
      drug: "",
      origin: "validated",
    }).map((item) => item.protocolId),
  ).toEqual([validatedProtocol.protocolId]);

  const favorites = new Set([asthmaProtocol.protocolId]);
  expect(
    filterRxCatalog(catalog, {
      setting: "",
      specialty: "",
      query: "",
      drug: "",
      favoriteIds: favorites,
    })[0]?.protocolId,
  ).toBe(asthmaProtocol.protocolId);

  expect(
    filterRxCatalog(catalog, {
      setting: "",
      specialty: "",
      query: "",
      drug: "",
      favoriteIds: favorites,
      onlyFavorites: true,
    }).map((item) => item.protocolId),
  ).toEqual([asthmaProtocol.protocolId]);
});

test("formatRxConductText includes origin safety disclaimer and regimen fields", () => {
  const option = extractProtocolDraftOptions(allergiesProtocol)[0];
  const text = formatRxConductText(allergiesProtocol, option);
  expect(text).toContain("Alergias");
  expect(text).toContain("revisar antes de emitir");
  expect(text).toContain("Loratadina");
  expect(text).toContain("10 mg");
});
