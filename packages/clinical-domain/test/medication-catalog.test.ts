import { expect, test } from "bun:test";
import { Schema } from "effect";
import {
  createPrescriptionInputSchema,
  type PrescriptionMedication,
} from "@pluma/contracts/prescription";
import {
  medicationPresentationSchema,
  medicationResolvedLineSchema,
  type PrescriptionClinicalEvidence,
} from "@pluma/contracts/rx/prescription-safety";
import {
  medicationCatalogVersion,
  medicationPresentations,
  normalizeCatalogIdentityText,
  normalizeMedicationRoute,
  resolveMedicationLines,
  searchMedicationPresentations,
} from "../src/medication-catalog";
import {
  assessCatalogPrescription,
  type CatalogSafetyPatient,
} from "../src/prescription-assessment";

const medication = (medicationName: string, route = "VO"): PrescriptionMedication => ({
  medicationName,
  route,
  dosage: "dose sintética informada pelo usuário",
  frequency: "frequência sintética",
  duration: "duração sintética",
  quantity: "quantidade sintética",
  instructions: "",
});
const resolve = (name: string, route = "VO") => {
  const [line] = resolveMedicationLines([medication(name, route)]);
  return Schema.decodeUnknownSync(medicationResolvedLineSchema)(line);
};
const baseEvidence: PrescriptionClinicalEvidence = {
  ageMonths: 500,
  pregnancy: "absent",
  lactation: "absent",
  unstableCreatinine: "absent",
  kidneyReplacementTherapy: "absent",
  renal: { status: "documented", value: 90, observation: null, followUp: "within_interval" },
  weight: { status: "same_day", valueKg: 70, observation: null },
};
const patient: CatalogSafetyPatient = {
  activeMedications: [],
  activeAllergies: [],
  clinicalEvidence: baseEvidence,
  egfrMlMin173m2: 90,
};
const assess = (names: readonly string[], overrides: Partial<CatalogSafetyPatient> = {}) =>
  assessCatalogPrescription(
    names.map((name) => medication(name)),
    { ...patient, ...overrides },
  );
const alert = (code: string, severity: "warning" | "blocking") =>
  expect.objectContaining({ code, severity });

test("curated presentations have unique IDs, source provenance and strength metadata but no therapeutic defaults", () => {
  expect(medicationPresentations).toHaveLength(16);
  expect(new Set(medicationPresentations.map(({ presentationId }) => presentationId)).size).toBe(
    medicationPresentations.length,
  );
  for (const presentation of medicationPresentations) {
    expect(
      Schema.decodeUnknownSync(medicationPresentationSchema, { onExcessProperty: "error" })(
        presentation,
      ),
    ).toEqual(presentation);
    expect(presentation.catalogVersion).toBe(medicationCatalogVersion);
    expect(presentation.source.url).toStartWith("https://");
    expect(presentation.source.section.length).toBeGreaterThan(0);
    expect(new Set(presentation.ingredients.map(({ ingredientId }) => ingredientId)).size).toBe(
      presentation.ingredients.length,
    );
    for (const ingredient of presentation.ingredients)
      expect(Number(ingredient.strength.value)).toBeGreaterThan(0);
    expect(presentation).not.toHaveProperty("commonDose");
    expect(presentation).not.toHaveProperty("frequency");
  }
  expect(
    searchMedicationPresentations("METFORMINA 500 mg", 20).map(
      ({ presentationId }) => presentationId,
    ),
  ).toContain("metformin-tablet-500");
  expect(searchMedicationPresentations("Glifage", 20)).toHaveLength(2);
  expect(searchMedicationPresentations("Hyzaar", 20)).toHaveLength(2);
  expect(searchMedicationPresentations("clonazepam", 20)).toEqual([]);
  expect(searchMedicationPresentations("dose habitual", 20)).toEqual([]);
});

test("normalizes exact labels and dimensional mass, never conflating presentation, concentration or route", () => {
  expect(normalizeCatalogIdentityText("Novalgina 1 g")).toBe(
    normalizeCatalogIdentityText("novalgina 1000mg"),
  );
  expect(normalizeCatalogIdentityText("Novalgina 1.000 mg")).not.toBe(
    normalizeCatalogIdentityText("Novalgina 1000 mg"),
  );
  expect(normalizeMedicationRoute("V.O.")).toBe("oral");
  expect(normalizeMedicationRoute("Inalatória")).toBe("inhalation");
  expect(normalizeMedicationRoute("oral ou EV")).toBeNull();
  expect(resolve("NOVALGINA 1 g").presentation?.presentationId).toBe("novalgina-tablet-1000");
  const drops = resolve("Novalgina gotas 0,5 g/mL").presentation!;
  const solution = resolve("Novalgina solução oral 50 mg/mL").presentation!;
  expect(drops.presentationId).toBe("novalgina-drops-500");
  expect(solution.presentationId).toBe("novalgina-solution-50");
  expect(drops.ingredients[0].strength.per).toBe("mL");
  expect(drops.ingredients[0].strength.value).toBe("500");
  expect(solution.ingredients[0].strength.value).toBe("50");
  expect(resolve("Novalgina gotas 50 mg/mL").status).toBe("partial");
  expect(resolve("Hyzaar 50 mg + 12,5 mg").presentation?.presentationId).toBe(
    "hyzaar-tablet-50-12.5",
  );
  expect(resolve("Hyzaar 100 mg + 25mg").presentation?.presentationId).toBe("hyzaar-tablet-100-25");
  expect(resolve("Clavulin BD 875mg+125mg").presentation?.presentationId).toBe(
    "clavulin-bd-tablet-875-125",
  );
  const inhaler = resolve("Aerolin spray 100 µg/dose", "inalatória");
  expect(inhaler.presentation?.ingredients[0].strength).toMatchObject({
    value: "100",
    unit: "mcg",
    per: "actuation",
    basis: "moiety",
    equivalentSalt: { value: "120.5", unit: "mcg" },
  });
  expect(inhaler.ingredients).toHaveLength(1);
  expect(resolve("Aerolin spray 100mcg/dose", "VO").reason).toBe("incompatible_selection");
  expect(resolve("Aerolin spray 100mcg/mL", "inalatória").status).not.toBe("presentation");
});

test("identities are conservative exact aliases and known combination components; ambiguity never resolves by substring", () => {
  const ids = (name: string) => resolve(name).ingredients.map(({ ingredientId }) => ingredientId);
  expect(ids("Cloridrato de metformina 850mg")).toEqual(["metformin"]);
  expect(ids("cozaar")).toEqual(["losartan"]);
  expect(ids("Hyzaar")).toEqual(["losartan", "hydrochlorothiazide"]);
  expect(ids("Tylenol DC")).toEqual(["paracetamol", "caffeine"]);
  expect(ids("amoxicilina 500 mg + clavulanato de potássio 125 mg")).toEqual([
    "amoxicillin",
    "clavulanic-acid",
  ]);
  expect(ids("dipirona + dipirona monoidratada")).toEqual(["metamizole"]);
  expect(resolve("tylenol").status).toBe("partial");
  expect(resolve("cloridrato de metformina + substância desconhecida").status).toBe("partial");
  expect(resolve("metforminaX").status).toBe("unknown");
  expect(resolve("parecido com tylenol").status).toBe("unknown");
  expect(resolve("glifage xr").status).toBe("unknown");
  expect(resolve("paracetamol 100 mg creme", "VO").status).toBe("partial");
  expect(resolve("metformina 100 mg injetável", "VO").status).toBe("partial");
  expect(ids("metilfenidato")).toEqual(["methylphenidate"]);
  expect(ids("clonazepam 2mg")).toEqual(["clonazepam"]);
  expect(ids("sibutramina")).toEqual(["sibutramine"]);
  expect(ids("sertralina")).toEqual(["sertraline"]);
  expect(ids("isotretinoína")).toEqual(["isotretinoin"]);
  expect(ids("ftalimidoglutarimida (talidomida)")).toEqual(["thalidomide"]);
});

test("selection never trusts stale or mismatched name, route and strength or client-provided ingredients", () => {
  const chosen = {
    presentationId: "novalgina-drops-500",
    catalogVersion: medicationCatalogVersion,
  };
  const valid = { ...medication("Novalgina gotas 500 mg/mL"), catalogSelection: chosen };
  expect(resolveMedicationLines([valid])[0]?.status).toBe("presentation");
  for (const invalid of [
    { ...valid, catalogSelection: { ...chosen, catalogVersion: "old" } },
    { ...valid, medicationName: "Novalgina solução oral 50 mg/mL" },
    { ...valid, medicationName: "Novalgina gotas 500 mg" },
    { ...valid, route: "EV" },
  ]) {
    const assessment = assessCatalogPrescription([invalid], patient);
    expect(assessment.resolvedLines[0]?.status).toBe("unknown");
    expect(assessment.resolvedLines[0]?.ingredients).toEqual([]);
    expect(assessment.alerts).toContainEqual(alert("catalog_selection_invalid", "blocking"));
  }
  expect(() =>
    Schema.decodeUnknownSync(createPrescriptionInputSchema, { onExcessProperty: "error" })({
      patientId: crypto.randomUUID(),
      medications: [
        {
          ...valid,
          catalogSelection: { ...chosen, ingredients: [{ ingredientId: "paracetamol" }] },
        },
      ],
    }),
  ).toThrow();
  expect(assess(["Arbitrário", "metformina"]).coverage).toMatchObject({
    status: "partial",
    limitedRuleSet: true,
    unknownLineIndexes: [0],
  });
  expect(assess(["Arbitrário"]).alerts).toContainEqual(
    alert("catalog_coverage_incomplete", "warning"),
  );
  expect(assess(["metformina"]).coverage.status).toBe("ingredients_only");
});

test("duplicate exposure detects brand, DCB, association and active list without double-counting salts", () => {
  expect(assess(["paracetamol", "Tylenol DC 500 mg + 65 mg"]).alerts).toContainEqual(
    alert("duplicate_ingredient", "warning"),
  );
  expect(
    assess(["Cozaar 50 mg"], { activeMedications: [{ name: "Hyzaar 50 mg + 12,5 mg" }] }).alerts,
  ).toContainEqual(alert("duplicate_active_ingredient", "warning"));
  expect(
    assess(["cloridrato de metformina", "metformina"]).alerts.filter(
      ({ code }) => code === "duplicate_ingredient",
    ),
  ).toHaveLength(1);
  expect(
    assess(["dipirona + dipirona monoidratada"]).alerts.some(
      ({ code }) => code === "duplicate_ingredient",
    ),
  ).toBe(false);
  expect(
    assess(["Hyzaar 50mg+12,5mg"]).alerts.some(({ code }) => code === "duplicate_ingredient"),
  ).toBe(false);
});

test("preserves known allergies/interactions and expands brand combination exposure through existing engine", () => {
  expect(
    assess(["Clavulin BD 875mg+125mg"], { activeAllergies: [{ substance: "amoxicilina" }] }).alerts,
  ).toContainEqual(alert("allergy", "blocking"));
  expect(
    assess(["Tylenol DC 500mg+65mg"], { activeAllergies: [{ substance: "cafeína" }] }).alerts,
  ).toContainEqual(alert("allergy", "blocking"));
  expect(
    assess(["Ibuprofeno"], { activeMedications: [{ name: "Hyzaar 50mg+12,5mg" }] }).alerts,
  ).toContainEqual(alert("triple_whammy", "warning"));
  expect(
    assess(["Ibuprofeno"], { activeMedications: [{ name: "Xarelto" }] }).alerts,
  ).toContainEqual(alert("bleeding_interaction", "blocking"));
  expect(assess(["Metformina"], { requiresSafetyReview: true }).alerts).toContainEqual(
    alert("safety_reconciliation", "blocking"),
  );
});

test("reproductive status remains explicit and conflict with a positive fact is not treated as absent", () => {
  for (const pregnancy of ["present", "conflicting"] as const)
    for (const drug of [
      "Cozaar 50 mg",
      "Losartana 50 mg comprimido revestido",
      "Losartana 50 mg cp",
    ])
      expect(
        assess([drug], { clinicalEvidence: { ...baseEvidence, pregnancy } }).alerts,
      ).toContainEqual(alert("losartan_pregnancy", "blocking"));
  expect(
    assess(["Hyzaar 50mg+12,5mg"], { clinicalEvidence: { ...baseEvidence, pregnancy: "unknown" } })
      .alerts,
  ).toContainEqual(alert("losartan_pregnancy_unknown", "warning"));
  expect(assess(["losartana"]).alerts).not.toContainEqual(alert("losartan_pregnancy", "blocking"));
  for (const drug of ["Novalgina 1g", "Dipirona 500 mg cp"])
    expect(
      assess([drug], { clinicalEvidence: { ...baseEvidence, lactation: "unknown" } }).alerts,
    ).toContainEqual(alert("metamizole_lactation_review", "warning"));
  expect(
    assess(["Dipirona 500 mg cp"], { clinicalEvidence: { ...baseEvidence, pregnancy: "present" } })
      .alerts,
  ).toContainEqual(alert("metamizole_pregnancy_review", "warning"));
});

test("product-specific age and weight cautions use exact presentations and explicit unknowns", () => {
  expect(
    assess(["Tylenol 500mg"], { clinicalEvidence: { ...baseEvidence, ageMonths: 143 } }).alerts,
  ).toContainEqual(alert("presentation_age_contraindicated", "blocking"));
  expect(
    assess(["Tylenol 500mg"], { clinicalEvidence: { ...baseEvidence, ageMonths: 144 } }).alerts,
  ).toContainEqual(alert("presentation_age_review", "warning"));
  expect(
    assess(["Tylenol 500mg"], { clinicalEvidence: { ...baseEvidence, ageMonths: 145 } }).alerts,
  ).not.toContainEqual(alert("presentation_age_contraindicated", "blocking"));
  expect(
    assess(["paracetamol"], { clinicalEvidence: { ...baseEvidence, ageMonths: 30 } }).alerts,
  ).not.toContainEqual(alert("presentation_age_contraindicated", "blocking"));
  expect(
    assess(["Novalgina 1g"], { clinicalEvidence: { ...baseEvidence, ageMonths: 179 } }).alerts,
  ).toContainEqual(alert("presentation_age_review", "warning"));
  for (const [months, kg] of [
    [2, 5],
    [3, 4.99],
  ] as const)
    expect(
      assess(["Novalgina gotas 500mg/mL"], {
        clinicalEvidence: {
          ...baseEvidence,
          ageMonths: months,
          weight: { status: "same_day", valueKg: kg, observation: null },
        },
      }).alerts,
    ).toContainEqual(alert("presentation_age_weight_contraindicated", "blocking"));
  expect(
    assess(["Novalgina gotas 500mg/mL"], {
      clinicalEvidence: {
        ...baseEvidence,
        ageMonths: 3,
        weight: { status: "same_day", valueKg: 5, observation: null },
      },
    }).alerts,
  ).not.toContainEqual(alert("presentation_age_weight_contraindicated", "blocking"));
  expect(
    assess(["Novalgina gotas 500mg/mL"], {
      clinicalEvidence: {
        ...baseEvidence,
        ageMonths: 3,
        weight: { status: "previous_day", valueKg: 4.9, observation: null },
      },
    }).alerts,
  ).toContainEqual(alert("presentation_age_weight_review", "warning"));
});

test("metformin renal assessment keeps documented threshold, evidence gaps, and follow-up distinct", () => {
  for (const egfr of [29.9, 30, 44, 45, 60]) {
    const result = assess(["metformina"], {
      egfrMlMin173m2: egfr,
      clinicalEvidence: { ...baseEvidence, renal: { ...baseEvidence.renal, value: egfr } },
    });
    expect(
      result.alerts.some(
        ({ code, severity }) => code === "metformin_egfr" && severity === "blocking",
      ),
    ).toBe(egfr < 30);
  }
  expect(
    assess(["Glifage"], {
      egfrMlMin173m2: null,
      egfrNeedsReview: true,
      clinicalEvidence: {
        ...baseEvidence,
        renal: { ...baseEvidence.renal, status: "inconclusive", value: null, followUp: "unknown" },
      },
    }).alerts,
  ).toContainEqual(alert("renal_data_missing", "blocking"));
  expect(
    assess(["Metformina"], {
      egfrMlMin173m2: null,
      clinicalEvidence: {
        ...baseEvidence,
        renal: { ...baseEvidence.renal, status: "missing", value: null, followUp: "unknown" },
      },
    }).alerts,
  ).toContainEqual(alert("renal_measurement_review", "warning"));
  expect(
    assess(["Metformina"], {
      clinicalEvidence: { ...baseEvidence, renal: { ...baseEvidence.renal, followUp: "overdue" } },
    }).alerts,
  ).toContainEqual(alert("renal_follow_up_overdue", "warning"));
  expect(
    assess(["Metformina"], {
      clinicalEvidence: { ...baseEvidence, unstableCreatinine: "conflicting" },
    }).alerts,
  ).toContainEqual(alert("renal_context_unreliable", "blocking"));
});
