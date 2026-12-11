import { describe, expect, it } from "bun:test";
import type { SimpleCalculatorField, SimpleFormState } from "@pluma/medcalc-presentation";
import { fields as alvaradoFields } from "@pluma/medcalc-presentation/forms/alvarado-apendicite";
import { fields as saagFields } from "@pluma/medcalc-presentation/forms/gradiente-de-abumina-soro-ascite-gasa";
import { gwtgHfFields } from "@pluma/medcalc-presentation/forms/risco-de-mortalidade-na-ic-gwtg";
import { patientTransferTargets as coronary } from "../../../apps/cardiovascular/acute-coronary-syndrome-risk/patientTransferTargets";
import { patientTransferTargets as lipids } from "../../../apps/cardiovascular/cardiovascular-risk-lipids/patientTransferTargets";
import { patientTransferTargets as heartFailure } from "../../../apps/cardiovascular/heart-failure-risk/patientTransferTargets";
import { patientTransferTargets as appendicitis } from "../../../apps/emergency-trauma/acute-appendicitis-risk/patientTransferTargets";
import { patientTransferTargets as pancreatitis } from "../../../apps/gastro-hepatology/acute-pancreatitis-risk/patientTransferTargets";
import { patientTransferTargets as cirrhosis } from "../../../apps/gastro-hepatology/liver-cirrhosis-assessment/patientTransferTargets";
import { patientTransferTargets as fibrosis } from "../../../apps/gastro-hepatology/liver-fibrosis-risk/patientTransferTargets";
import { patientTransferTargets as perioperative } from "../../../apps/perioperative-anesthesia/perioperative-cardiac-risk/patientTransferTargets";
import { patientTransferTargets as infusion } from "../../../apps/pharmacology-dosing-conversions/infusion-conversions/patientTransferTargets";
import { patientTransferTargets as vte } from "../../../apps/thrombosis-bleeding/vte-pe-risk/patientTransferTargets";
import { applyPatientTransfer, collectPatientInputs, reviewPatientTransfer } from "./patientInputs";
import { createPatientTransferStore } from "./patientTransfer";

const source: SimpleCalculatorField[] = [
  { kind: "integer", name: "ageYears", label: "Idade", unit: "anos", min: 18 },
  { kind: "number", name: "serumCreatinineMgDl", label: "Creatinina", unit: "mg/dL" },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    options: [
      { value: "male", label: "Homem" },
      { value: "female", label: "Mulher" },
    ],
  },
  { kind: "yes-no", name: "isPregnant", label: "Gestação" },
  { kind: "checkbox", name: "criterion", label: "Critério" },
  { kind: "number", name: "arterialHco3", label: "HCO3 arterial", unit: "mEq/L" },
];

const target: SimpleCalculatorField[] = [
  { kind: "integer", name: "ageYears", label: "Idade", unit: "anos" },
  { kind: "number", name: "serumCreatinine", label: "Creatinina", unit: "mg/dL" },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    options: [
      { value: "male", label: "Homem" },
      { value: "female", label: "Mulher" },
    ],
  },
  { kind: "yes-no", name: "isPregnant", label: "Gestação" },
  { kind: "checkbox", name: "criterion", label: "Critério" },
  { kind: "number", name: "bicarbonate", label: "Bicarbonato sérico", unit: "mEq/L" },
];

describe("explicit patient input transfer", () => {
  it("reuses only valid, unit-matched measurements into blank destination fields", () => {
    const saved = collectPatientInputs(
      {
        ageYears: "60",
        serumCreatinineMgDl: "1,2",
        sex: "male",
        isPregnant: "no",
        criterion: false,
        arterialHco3: "24",
      },
      source,
    );
    const review = reviewPatientTransfer(target, saved);
    expect(review.map(({ name, displayValue }) => [name, displayValue])).toEqual([
      ["ageYears", "60 anos"],
      ["serumCreatinine", "1,2 mg/dL"],
      ["sex", "Homem"],
    ]);
    expect(applyPatientTransfer({}, target, review).updates).toEqual({
      ageYears: "60",
      serumCreatinine: "1,2",
      sex: "male",
    });
    expect(
      applyPatientTransfer({ ageYears: "", serumCreatinine: "0", sex: "female" }, target, review),
    ).toEqual({
      updates: { ageYears: "60" },
      appliedFields: [{ label: "Idade", displayValue: "60 anos" }],
    });
    expect(
      collectPatientInputs({ ageYears: "17", serumCreatinineMgDl: "abc", sex: "other" }, source),
    ).toEqual([]);
    expect(
      reviewPatientTransfer(target, [{ key: "creatinine", raw: "1", unit: "µmol/L" }]),
    ).toEqual([]);
    expect(
      reviewPatientTransfer(
        [
          {
            kind: "number",
            name: "serumCreatinine",
            label: "Creatinina",
            unitBy: { field: "unit", values: { a: "mg/dL" } },
          },
        ],
        saved,
      ),
    ).toEqual([]);
    expect(
      reviewPatientTransfer(
        [{ kind: "integer", name: "ageYears", label: "Idade", unit: "anos", max: 50 }],
        saved,
      ),
    ).toEqual([]);
    const alias = {
      kind: "number",
      name: "serumCreatinineMgDl",
      label: "Cr",
      unit: "mg/dL",
    } as const;
    expect(applyPatientTransfer({}, [alias, ...target], review).updates).toEqual({
      ageYears: "60",
      serumCreatinine: "1,2",
      sex: "male",
    });
  });

  it("enforces one-shot, scope-bound, cancellable transfer store and navigation lifecycle", async () => {
    const destination = { suite: "renal", target: "mdrd", caseId: "1" };
    const input = {
      name: "ageYears",
      input: { key: "ageYears", raw: "60", unit: "anos" },
    } as const;
    const request = { ...destination, source: "CKD-EPI", inputs: [input] };

    const store = createPatientTransferStore();
    for (const mismatched of [
      { ...destination, target: "other" },
      { ...destination, caseId: "2" },
    ]) {
      await store.navigate(request, async () => true);
      expect(store.consume(mismatched)).toBeNull();
      expect(store.consume(destination)).toBeNull();
    }
    await store.navigate(request, async () => true);
    expect(store.consume(destination)).toEqual(request);
    expect(store.consume(destination)).toBeNull();

    await store.navigate(request, async () => true);
    store.cancel();
    expect(store.consume(destination)).toBeNull();

    expect(await store.navigate(request, async () => false)).toBe(false);
    expect(store.consume(destination)).toBeNull();
    expect(
      await store.navigate(request, async () => {
        throw new Error("blocked");
      }),
    ).toBe(false);
    expect(store.consume(destination)).toBeNull();

    let finish!: (value: boolean) => void;
    const pending = store.navigate(
      request,
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const newer = { ...request, inputs: [{ ...input, input: { ...input.input, raw: "70" } }] };
    await store.navigate(newer, async () => true);
    finish(false);
    expect(await pending).toBe(false);
    expect(store.consume(destination)).toEqual(newer);
  });

  it("transfers shared patient measurements across multi-mode clinical suites", () => {
    const cases: readonly {
      source: Parameters<typeof collectPatientInputs>[1];
      destination: Parameters<typeof collectPatientInputs>[1];
      entered: SimpleFormState;
      expected: Readonly<Record<string, string>>;
    }[] = [
      {
        source: coronary["grace-escore-infarto-do-miocardio"],
        destination: coronary["crusade-sangramento-pos-iam"],
        entered: { heartRateBpm: "92", systolicBpMmHg: "105", creatinineMgDl: "1,2" },
        expected: { heartRateBpm: "92", systolicBpMmHg: "105" },
      },
      {
        source: gwtgHfFields,
        destination: heartFailure["maggic-insuficiencia-cardiaca"],
        entered: { ageYears: "68", systolicBpMmHg: "110", bloodUreaNitrogenMgDl: "30" },
        expected: { ageYears: "68" },
      },
      {
        source: lipids["framingham-risco-de-doenca-cardiovascular"],
        destination: lipids["friedewald-ldl-colesterol"],
        entered: { totalCholesterolMgDl: "210", hdlCholesterolMgDl: "52", systolicBpMmHg: "130" },
        expected: { totalCholesterolMgDl: "210", hdlMgDl: "52" },
      },
      {
        source: saagFields,
        destination: cirrhosis["child-pugh-cirrose"],
        entered: { serumAlbuminGdl: "3,2", ascitesAlbuminGdl: "1" },
        expected: { albuminGdl: "3,2" },
      },
      {
        source: pancreatitis["bisap-mortalidade-de-pancreatite"],
        destination: pancreatitis["ranson-pancreatite"],
        entered: { ageYears: "57", bunMgDl: "29", pleuralEffusion: true },
        expected: { ageYears: "57" },
      },
      {
        source: fibrosis["fib-4"],
        destination: fibrosis["fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica"],
        entered: {
          ageYears: "58",
          astUL: "38",
          altUL: "42",
          platelets10e9L: "190",
          hasAcuteIllness: "no",
        },
        expected: { ageYears: "58", astUL: "38", altUL: "42", platelets10e9L: "190" },
      },
      {
        source: vte["gravidade-do-tep-pesi"],
        destination: vte["pesi-simplificado-gravidade-do-tep"],
        entered: {
          ageYears: "82",
          heartRate: "112",
          systolicBp: "95",
          oxygenSaturationPercent: "88",
          cancer: "yes",
        },
        expected: {
          ageYears: "82",
          heartRate: "112",
          systolicBp: "95",
          oxygenSaturationPercent: "88",
        },
      },
      {
        source: perioperative["lee-vasc"],
        destination: perioperative["risco-cardiaco-de-detsky"],
        entered: { ageYears: "69", hasCreatinineGreaterThan1Point8MgDl: "yes" },
        expected: { ageYears: "69" },
      },
      {
        source: alvaradoFields,
        destination: appendicitis["appendicitis-risk"],
        entered: { temperatureC: "38,4", wbc: "11,5", nauseaOrVomiting: "yes" },
        expected: { wbc: "11,5" },
      },
      {
        source: infusion["conversao-entre-mcg-kg-min-e-ml-h"],
        destination: infusion["infusao-bi-mg-kg-hour"],
        entered: { weightKg: "12,5", drugAmountMg: "60", rateMlH: "8" },
        expected: { weightKg: "12,5" },
      },
    ];

    for (const { source: src, destination, entered, expected } of cases) {
      const review = reviewPatientTransfer(destination, collectPatientInputs(entered, src));
      expect(applyPatientTransfer({}, destination, review).updates).toEqual(expected);
    }
  });
});
