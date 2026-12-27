import { expect, test } from "bun:test";
import { EncounterId, PatientId, ProposalId, ProtocolId } from "@pluma/contracts/primitives/ids";
import { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { RxProtocol } from "@pluma/contracts/rx/protocol";
import { Effect, Schema } from "effect";
import {
  evaluateProtocol,
  findCandidateProtocols,
  getProtocol,
  listProtocols,
  RxProtocolEngine,
  RxProtocolEngineLive,
  type RxPatientContext,
} from "../src";

const patient: RxPatientContext = {
  patientId: PatientId.make("patient-1"),
  encounterId: EncounterId.make("encounter-1"),
  ageYears: 65,
  sex: "female",
  pregnant: false,
  unstableCreatinine: false,
  kidneyReplacementTherapy: false,
  activeAllergies: [],
  activeMedications: [],
};

const now = "2026-11-22T12:00:00Z";
const proposalId = ProposalId.make("proposal-1");
const protocol = {
  metformin: "diabetes-tipo-2-inicial",
  cistitis: "cistite-nao-complicada",
  losartan: "hipertensao-inicial",
  pharyngitis: "faringoamigdalite-estreptococica",
  cellulitis: "celulite-erisipela",
  pain: "dor-musculoesqueletica",
  af: "fibrilacao-atrial-nao-valvar",
};

function evaluate(protocolId: string, values: Partial<RxPatientContext> = {}) {
  return Effect.runPromise(
    evaluateProtocol({ protocolId, patient: { ...patient, ...values }, proposalId, now }),
  );
}

function expectBlocked(proposal: PrescriptionProposal, code: string) {
  expect(proposal.blocked).toBe(true);
  expect(proposal.approvalRequired).toBe(true);
  expect(
    proposal.alerts.some((alert) => alert.code === code && alert.severity === "blocking"),
  ).toBe(true);
  expect(Schema.is(PrescriptionProposal)(proposal)).toBe(true);
}

test("catálogo Rx publica 15 protocolos validados, ordena candidatos, avalia via camada e recusa desconhecidos", async () => {
  const protocols = listProtocols().filter(({ issuanceEligible }) => issuanceEligible);
  expect(protocols).toHaveLength(15);
  expect(new Set(protocols.map(({ protocolId }) => protocolId)).size).toBe(15);
  for (const entry of protocols) {
    expect(Schema.is(RxProtocol)(entry)).toBe(true);
    expect(entry.references.length).toBeGreaterThanOrEqual(2);
    expect(getProtocol(entry.protocolId)).toEqual(entry);
  }
  expect(getProtocol(protocol.cistitis)?.drugs).toMatchObject([
    { dcb: "nitrofurantoína", renameSus: true },
    { dcb: "fosfomicina trometamol", renameSus: false },
  ]);
  expect(getProtocol(protocol.af)?.drugs).toMatchObject([{ dcb: "apixabana", renameSus: false }]);
  expect(getProtocol("inexistente")).toBeUndefined();

  const candidates = findCandidateProtocols({
    clinicalContext: "Suspeita de CISTITE",
    symptoms: ["DISURIA"],
    tags: ["ITU"],
    maxResults: 1,
  });
  expect(candidates.map(({ protocolId }) => protocolId)).toEqual([
    ProtocolId.make(protocol.cistitis),
  ]);
  expect(findCandidateProtocols({ tags: ["HAS"] })[0]?.protocolId).toBe(
    ProtocolId.make(protocol.losartan),
  );
  expect(findCandidateProtocols({ clinicalContext: "faringite", maxResults: 0 })).toEqual([]);
  expect(findCandidateProtocols({ clinicalContext: "sem correspondência" })).toEqual([]);

  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const rx = yield* RxProtocolEngine;
      return yield* rx.evaluateProtocol({
        protocolId: protocol.cistitis,
        patient: { ...patient, egfrMlMin173m2: 70 },
        now,
        proposalId,
      });
    }).pipe(Effect.provide(RxProtocolEngineLive)),
  );
  expect(Schema.is(PrescriptionProposal)(result)).toBe(true);
  expect(result).toMatchObject({
    patientId: patient.patientId,
    encounterId: patient.encounterId,
    protocolId: protocol.cistitis,
    proposalId,
    createdAt: now,
    blocked: false,
    approvalRequired: true,
    engineStamp: { engine: "rx-protocols", computedAt: now },
    medications: [{ dcb: "nitrofurantoína", dose: { value: 100, unit: "mg" } }],
  });

  const missing = evaluateProtocol({ protocolId: "inexistente", patient });
  expect(await Effect.runPromise(Effect.result(missing))).toMatchObject({
    _tag: "Failure",
    failure: { _tag: "ProtocolNotFoundError", protocolId: "inexistente" },
  });
});

test("bloqueios de segurança cobrem creatinina instável, gestação/lactação, alergias, duplicidade e interação hemorrágica", async () => {
  const unstable = await evaluate(protocol.metformin, {
    egfrMlMin173m2: 70,
    unstableCreatinine: true,
  });
  expectBlocked(unstable, "unstable_creatinine");
  expect(unstable.medications).toEqual([]);

  const { pregnant: _pregnant, ...patientWithoutPregnancyStatus } = patient;
  const unconfirmed = await Effect.runPromise(
    evaluateProtocol({
      protocolId: protocol.metformin,
      patient: { ...patientWithoutPregnancyStatus, ageYears: 35, egfrMlMin173m2: 70 },
    }),
  );
  expectBlocked(unconfirmed, "pregnancy_status_missing");
  expect(unconfirmed.alerts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "confirm_pregnancy_status", severity: "warning" }),
      expect.objectContaining({ code: "confirm_lactation_status", severity: "warning" }),
    ]),
  );

  const directAllergy = await evaluate(protocol.pharyngitis, {
    egfrMlMin173m2: 70,
    activeAllergies: [
      { substance: "Medicamento", normalizedDcb: "  AMOXICILINA ", severity: "anafilaxia" },
    ],
  });
  expectBlocked(directAllergy, "allergy");
  expect(directAllergy.medications).toEqual([]);

  for (const [protocolId, drugClass] of [
    [protocol.pharyngitis, "Penicilinas"],
    [protocol.cellulitis, "Beta-lactâmico"],
    [protocol.pain, "AINEs"],
  ] as const) {
    const result = await evaluate(protocolId, {
      egfrMlMin173m2: 70,
      activeAllergies: [{ substance: "Alergia de classe", drugClass }],
    });
    expectBlocked(result, "cross_reactive_allergy");
  }

  for (const protocolId of [protocol.losartan, "pielonefrite-aguda"]) {
    expectBlocked(await evaluate(protocolId, { pregnant: true, egfrMlMin173m2: 75 }), "pregnancy");
  }

  for (const [protocolId, medication] of [
    [protocol.metformin, { name: "Glifage XR 500 mg" }],
    [protocol.losartan, { name: "Atacand", dcb: "candesartana cilexetila" }],
    [protocol.losartan, { name: "Enalapril", drugClass: "IECA" }],
    [protocol.pain, { name: "Paracetamol + codeína" }],
    [protocol.pain, { name: "Naproxeno sódico" }],
    [protocol.pain, { name: "Alivium" }],
    [protocol.af, { name: "Xarelto", dcb: "rivaroxabana" }],
  ] as const) {
    const result = await evaluate(protocolId, {
      egfrMlMin173m2: 75,
      weightKg: 70,
      serumCreatinineMgDl: 1,
      activeMedications: [medication],
    });
    expectBlocked(result, "duplicate_therapy");
  }

  const bleeding = await evaluate(protocol.pain, {
    egfrMlMin173m2: 85,
    activeMedications: [{ name: "Losartana potássica" }, { name: "Varfarina sódica" }],
  });
  expectBlocked(bleeding, "bleeding_interaction");
  expect(bleeding.alerts.some(({ code }) => code === "duplicate_therapy")).toBe(false);

  expectBlocked(
    await evaluate(protocol.af, {
      egfrMlMin173m2: 75,
      weightKg: 70,
      serumCreatinineMgDl: 1,
      activeMedications: [{ name: "Advil" }],
    }),
    "bleeding_interaction",
  );
});

test("função renal usa CKD-EPI nativo, respeita limites de TFGe/população e propaga falhas tipadas da calculadora", async () => {
  for (const [scr, egfr, mg, blocked] of [
    [1.83, "40,4", 250, false],
    [3.03, "22,1", undefined, true],
  ] as const) {
    const result = await evaluate(protocol.metformin, { sex: "male", serumCreatinineMgDl: scr });
    expect(result.engineStamp).toEqual({
      engine: "medcalc-lean",
      engineVersion: "1.0.0",
      calculatorVersion: "2.0.0",
      computedAt: now,
    });
    expect(result.alerts.find(({ code }) => code === "renal_estimate")?.message).toContain(egfr);
    expect(result.medications[0]?.dose.value).toBe(mg);
    expect(result.blocked).toBe(blocked);
    if (blocked) expectBlocked(result, "renal_block");
  }

  const roundedBoundary = await evaluate(protocol.metformin, {
    sex: "male",
    serumCreatinineMgDl: 2.3499,
  });
  expect(roundedBoundary.alerts.find(({ code }) => code === "renal_estimate")?.message).toContain(
    "em 30 mL",
  );
  expectBlocked(roundedBoundary, "renal_block");

  for (const protocolId of [protocol.cistitis, protocol.pain]) {
    expectBlocked(await evaluate(protocolId, { egfrMlMin173m2: 29.99 }), "renal_block");
    const ok = await evaluate(protocolId, { egfrMlMin173m2: 30 });
    expect(ok.blocked).toBe(false);
    expect(ok.engineStamp.engine).toBe("rx-protocols");
  }

  const wrongSex = await evaluate(protocol.cistitis, { sex: "male", egfrMlMin173m2: 70 });
  expectBlocked(wrongSex, "protocol_population");
  expect(wrongSex.medications).toEqual([]);

  const nitro = await evaluate(protocol.cistitis, { serumCreatinineMgDl: 2.5 });
  expect(nitro.engineStamp.engine).toBe("medcalc-lean");
  expectBlocked(nitro, "renal_block");

  const providedEgfr = await evaluate(protocol.metformin, {
    egfrMlMin173m2: 45,
    serumCreatinineMgDl: 3.03,
  });
  expect(providedEgfr.medications[0]?.dose.value).toBe(500);
  expect(providedEgfr.engineStamp.engine).toBe("rx-protocols");
  expect(providedEgfr.blocked).toBe(false);

  expectBlocked(await evaluate(protocol.metformin), "renal_data_missing");
  expectBlocked(
    await evaluate(protocol.af, { egfrMlMin173m2: 75, serumCreatinineMgDl: 1 }),
    "apixaban_dose_data_missing",
  );
  const failure = await Effect.runPromise(
    Effect.result(
      evaluateProtocol({
        protocolId: protocol.metformin,
        patient: { ...patient, serumCreatinineMgDl: -1 },
      }),
    ),
  );
  expect(failure).toMatchObject({
    _tag: "Failure",
    failure: { _tag: "CalculatorDomainError", calculatorId: "clearance-de-creatinina-ckd-epi" },
  });
});

test("ajustes renais cobrem amoxicilina-clavulanato e critério 2-de-3 e bloqueio renal da apixabana", async () => {
  const amox = await evaluate("rinossinusite-bacteriana", {
    absoluteGfrMlMin: 24,
    egfrMlMin173m2: 45,
  });
  expect(amox.medications[0]).toMatchObject({
    dose: { value: 500, unit: "mg" },
    frequency: "a cada 12 horas",
    instructions: expect.stringContaining("confirmar a TFG absoluta"),
  });
  expect(amox.blocked).toBe(false);

  for (const [ageYears, weightKg, serumCreatinineMgDl, mg] of [
    [80, 60, 1.2, 2.5],
    [79, 61, 1.5, 5],
    [79, 60, 1.5, 2.5],
  ] as const) {
    const result = await evaluate(protocol.af, {
      ageYears,
      weightKg,
      sex: "male",
      heightCm: 160,
      serumCreatinineMgDl,
    });
    expect(result).toMatchObject({
      blocked: false,
      engineStamp: { engine: "medcalc-lean" },
      medications: [{ dose: { value: mg, unit: "mg" } }],
    });
  }

  const blockedAf = await evaluate(protocol.af, {
    egfrMlMin173m2: 45,
    creatinineClearanceMlMin: 17,
    weightKg: 60,
    serumCreatinineMgDl: 2.2,
  });
  expectBlocked(blockedAf, "renal_block");
  expect(blockedAf.medications).toEqual([]);
});

test("protocolos adultos exigem idade válida e funções renais específicas da bula", async () => {
  const { ageYears: _age, ...missingAge } = patient;
  for (const demographics of [
    missingAge,
    { ...patient, ageYears: -1 },
    { ...patient, ageYears: 17 },
    { ...patient, ageYears: 121 },
  ])
    expectBlocked(
      await Effect.runPromise(
        evaluateProtocol({ protocolId: "crise-asmatica", patient: demographics }),
      ),
      "adult_protocol",
    );
  const cipro = "pielonefrite-aguda";
  const base = {
    ageYears: 75,
    weightKg: 40,
    heightCm: 155,
    serumCreatinineMgDl: 1.1,
    egfrMlMin173m2: 55,
  };
  const estimated = await evaluate(cipro, base);
  expect(estimated.medications[0]?.frequency).toContain("18 horas");
  expect(estimated.alerts).toContainEqual(
    expect.objectContaining({
      code: "renal_estimate",
      message: expect.stringContaining("27,9 mL/min"),
    }),
  );
  expect(estimated.engineStamp.engine).toBe("medcalc-lean");
  expectBlocked(await evaluate(cipro, { egfrMlMin173m2: 60 }), "renal_data_missing");
  expectBlocked(
    await evaluate(cipro, {
      ...base,
      ageYears: 68,
      sex: "male",
      weightKg: 59.98,
      serumCreatinineMgDl: 2,
    }),
    "renal_data_missing",
  );
  expectBlocked(
    await evaluate(cipro, { ...base, activeMedications: [{ name: "tizanidina" }] }),
    "ciprofloxacin_tizanidine",
  );
  for (const [clearance, frequency] of [
    [14.99, null],
    [15, "18 horas"],
    [29.99, "18 horas"],
    [30, "12 horas"],
    [30.01, "12 horas"],
  ] as const) {
    const proposal = await evaluate(cipro, {
      egfrMlMin173m2: 85,
      creatinineClearanceMlMin: clearance,
    });
    if (frequency) expect(proposal.medications[0]?.frequency).toContain(frequency);
    else expectBlocked(proposal, "renal_block");
  }
  expectBlocked(
    await evaluate(cipro, { ...base, kidneyReplacementTherapy: true }),
    "kidney_replacement_therapy",
  );
  expectBlocked(
    await evaluate(cipro, { ...base, creatinineClearanceMlMin: null }),
    "renal_data_missing",
  );
  expectBlocked(await evaluate(protocol.cellulitis, { egfrMlMin173m2: 80 }), "renal_data_missing");
  for (const [clearance, frequency] of [
    [29.99, null],
    [30, "12 horas"],
    [59.99, "12 horas"],
    [60, "6 horas"],
  ] as const) {
    const proposal = await evaluate(protocol.cellulitis, { creatinineClearanceMlMin: clearance });
    if (frequency) expect(proposal.medications[0]?.frequency).toContain(frequency);
    else expectBlocked(proposal, "renal_block");
  }
  expectBlocked(await evaluate(protocol.pharyngitis, { egfrMlMin173m2: 80 }), "renal_data_missing");
  for (const [gfr, frequency] of [
    [9.99, null],
    [10, "12 horas"],
    [29.99, "12 horas"],
    [30, "12 horas"],
    [30.01, "8 horas"],
  ] as const) {
    const proposal = await evaluate("rinossinusite-bacteriana", { absoluteGfrMlMin: gfr });
    if (frequency) expect(proposal.medications[0]?.frequency).toContain(frequency);
    else expectBlocked(proposal, "renal_block");
  }
  const deindexed = await evaluate("rinossinusite-bacteriana", { ...base, egfrMlMin173m2: 35 });
  expect(deindexed.medications[0]?.frequency).toContain("12 horas");
  expect(deindexed.alerts).toContainEqual(
    expect.objectContaining({
      code: "renal_estimate",
      message: expect.stringContaining("TFG absoluta"),
    }),
  );
  const caution = await evaluate(protocol.pain, { egfrMlMin173m2: 45 });
  expect(caution.alerts.map((a) => a.code)).toContain("renal_caution");
  expect(caution.alerts.map((a) => a.code)).not.toContain("renal_adjustment");
});

test("Clínica Médica: referências consultivas permanecem inelegíveis e cenários prioritários respeitam contraindicações e limites", async () => {
  const consultative = listProtocols().filter((entry) => !entry.issuanceEligible);
  expect(consultative).toHaveLength(132);
  expect(
    findCandidateProtocols({
      clinicalContext: "anafilaxia emergência hipertensiva pancreatite aguda gota",
    }).every((entry) => entry.issuanceEligible),
  ).toBe(true);

  for (const id of ["ref-anafilaxia", "ref-emergencia-hipertensiva", "ref-gota"]) {
    const blockedRef = await evaluate(id, { egfrMlMin173m2: 80 });
    expectBlocked(blockedRef, "catalog_issuance_blocked");
    expect(blockedRef.medications).toEqual([]);
  }

  // PAC ambulatorial: amoxicilina respeita TFG absoluta 10 e 30 mL/min
  expectBlocked(await evaluate("pneumonia-comunitaria", { absoluteGfrMlMin: 9.9 }), "renal_block");
  const pacAdjusted = await evaluate("pneumonia-comunitaria", { absoluteGfrMlMin: 30 });
  expect(pacAdjusted.blocked).toBe(false);
  expect(pacAdjusted.medications[0]?.frequency).toBe("a cada 12 horas");
  const pacStandard = await evaluate("pneumonia-comunitaria", { absoluteGfrMlMin: 30.1 });
  expect(pacStandard.blocked).toBe(false);
  expect(pacStandard.medications[0]?.frequency).toBe("a cada 8 horas");

  // Gastroenterite: ondansetrona condicional bloqueia em gestação
  expectBlocked(
    await evaluate("gastroenterite-aguda", { pregnant: true, egfrMlMin173m2: 90 }),
    "pregnancy",
  );

  // Enxaqueca aguda: AINE bloqueado com TFGe < 30 ou em gestação
  expectBlocked(await evaluate("enxaqueca-aguda", { egfrMlMin173m2: 29 }), "renal_block");
  expectBlocked(
    await evaluate("enxaqueca-aguda", { pregnant: true, egfrMlMin173m2: 90 }),
    "pregnancy",
  );

  // Exacerbação de DPOC: seleção pelo cenário ambulatorial
  expect(
    findCandidateProtocols({ clinicalContext: "DPOC com escarro purulento e dispneia" })[0]
      ?.protocolId,
  ).toBe(ProtocolId.make("exacerbacao-dpoc"));
});
