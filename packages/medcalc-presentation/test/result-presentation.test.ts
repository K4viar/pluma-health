import { Schema } from "effect";
import { expect, test } from "bun:test";

import { evaluateLeanEnvelope, getLeanCatalog } from "@pluma/medcalc-core/lean/index";
import { clinicalInterpretationSchema } from "@pluma/medcalc-core/shared/clinical/schema";
import { neonatalBilirubinResultSchema } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";
import { bmiUniversalResultSchema } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/schema";
import { fetalBiometryResultSchema } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/schema";
import { createPresentationCatalog } from "../src/registry";
import {
  hasSpecializedResult,
  presentInstrumentResult,
  type ResultPresentation,
} from "../src/resultPresentation";
import { specializedResultFixtures } from "./specialized-fixtures";
import { formatPercentile, formatZ } from "../src/instruments/fetal-biometry";

const groups = Object.entries(specializedResultFixtures);
const recordSchema = Schema.StructWithRest(
  Schema.Struct({ interpretation: Schema.NullOr(clinicalInterpretationSchema) }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

function uniqueIds(items: readonly { id: string }[]) {
  expect(new Set(items.map(({ id }) => id)).size).toBe(items.length);
}

function verifyPresentation(model: ResultPresentation) {
  expect(model.metrics.length).toBeGreaterThan(0);
  uniqueIds(model.metrics);
  uniqueIds(model.sections);
  for (const section of model.sections) {
    expect(section.title.trim()).not.toBe("");
    uniqueIds(section.metrics);
  }
  for (const metric of [
    ...model.metrics,
    ...model.sections.flatMap((section) => section.metrics),
  ]) {
    expect(metric.label.trim()).not.toBe("");
    expect(metric.value).not.toBeNull();
    expect(metric.value).not.toBeUndefined();
    if (typeof metric.value === "number") expect(Number.isFinite(metric.value)).toBe(true);
    else expect(metric.value.trim()).not.toBe("");
  }
}

test("every specialized engine instrument has a result presentation and synthetic coverage", async () => {
  const ids = createPresentationCatalog(await getLeanCatalog())
    .filter(({ renderer }) => renderer.kind === "specialized")
    .map(({ descriptor }) => descriptor.id)
    .toSorted();
  expect(ids).toEqual(groups.map(([id]) => id).toSorted());
  expect(ids.every(hasSpecializedResult)).toBe(true);
  expect(hasSpecializedResult("unknown-instrument")).toBe(false);
});

test("Lean fixture results retain their data, interpretation and incomplete totals", async () => {
  await Promise.all(
    groups.flatMap(([id, { fixtures }]) => {
      expect(fixtures.length).toBeGreaterThan(0);
      expect(presentInstrumentResult(id, {})).toBeNull();
      expect(presentInstrumentResult(id, null)).toBeNull();
      return fixtures.map(async (fixture) => {
        const evaluated = await evaluateLeanEnvelope(id, fixture.input);
        if (!evaluated.ok) throw new Error(evaluated.reason);
        const before = structuredClone(evaluated.value);
        const model = presentInstrumentResult(id, evaluated.value);
        expect(model, id + "/" + fixture.id).not.toBeNull();
        if (!model) throw new Error("Presentation missing for " + id + "/" + fixture.id);
        verifyPresentation(model);
        const source = Schema.decodeUnknownSync(recordSchema)(evaluated.value);
        expect(model.interpretation).toEqual(source.interpretation);
        if (source.totalScore === null || (id === "glasgow-pediatrica" && source.score === null)) {
          expect(model.metrics[0]?.value).toBe("Incompleto");
          expect(model.metrics[0]?.unit).toBeUndefined();
        }
        if (source.totalScore === 0) expect(model.metrics[0]?.value).toBe(0);
        expect(evaluated.value).toEqual(before);
      });
    }),
  );
});

test("live Lean results have the expected clinical header and unit for all 22 instruments", async () => {
  await Promise.all(
    groups.map(async ([id, { fixtures, header, unit }]) => {
      const fixture = fixtures[0];
      if (!fixture) throw new Error("Fixture missing for " + id);
      const evaluated = await evaluateLeanEnvelope(id, fixture.input);
      expect(evaluated.ok, id).toBe(true);
      if (!evaluated.ok) throw new Error(evaluated.reason);
      const model = presentInstrumentResult(id, evaluated.value);
      expect(model, id).not.toBeNull();
      if (!model) throw new Error("Presentation missing for " + id);
      verifyPresentation(model);
      expect(model.metrics[0]?.label).toContain(header);
      expect(model.metrics[0]?.unit).toBe(unit);
    }),
  );
});

test("optional renal estimates never become zero", () => {
  const renal = specializedResultFixtures["renal-drug-dosing"].fixtures[0];
  if (!renal) throw new Error("Renal fixture missing");
  const result = {
    ...renal.expected,
    adjustedBodyWeightKg: null,
    nonIndexedEgfr: null,
    cockcroftGault: { ...renal.expected.cockcroftGault, adjustedBodyWeight: null },
  };
  const model = presentInstrumentResult("renal-drug-dosing", result);
  expect(model?.metrics.find(({ id }) => id === "adjusted")).toMatchObject({
    value: "Não calculado",
    unit: undefined,
  });
  const metrics = model?.sections.flatMap((section) => section.metrics);
  expect(metrics?.find(({ id }) => id === "egfr")).toMatchObject({
    value: "Não calculado",
    unit: undefined,
  });
  expect(metrics?.find(({ id }) => id === "adjustedWeight")).toMatchObject({
    value: "Não calculado",
    unit: undefined,
  });
});

test("a non-testable NIHSS component preserves the incomplete assessment and its explanation", async () => {
  const fixture = specializedResultFixtures.nihss.fixtures[0];
  if (!fixture) throw new Error("NIHSS fixture missing");
  const evaluated = await evaluateLeanEnvelope("nihss", {
    ...fixture.input,
    item5a: "UNTESTABLE",
    untestableJustification: "Caso sintético: amputação do membro superior esquerdo.",
  });
  if (!evaluated.ok) throw new Error(evaluated.reason);
  const model = presentInstrumentResult("nihss", evaluated.value);
  expect(model?.metrics[0]?.value).toBe("Incompleto");
  expect(model?.metrics[0]?.unit).toBeUndefined();
  expect(model?.sections.find(({ id }) => id === "untestable")?.notes).toContain(
    "5a. Braço esquerdo",
  );
  expect(model?.interpretation).toEqual(
    Schema.decodeUnknownSync(recordSchema)(evaluated.value).interpretation,
  );
});

test("bilirubin deltas retain the engine text and identify the correct threshold for each protocol", async () => {
  const protocols = await Promise.all(
    specializedResultFixtures["neonatal-bilirubin"].fixtures.map(async (fixture) => {
      const evaluated = await evaluateLeanEnvelope("neonatal-bilirubin", fixture.input);
      if (!evaluated.ok) throw new Error(evaluated.reason);
      const source = Schema.decodeUnknownSync(neonatalBilirubinResultSchema)(evaluated.value);
      const model = presentInstrumentResult("neonatal-bilirubin", source);
      const metrics = model?.sections.find(({ id }) => id === "assessment")?.metrics;
      expect(metrics?.find(({ id }) => id === "primaryDelta")).toMatchObject({
        label:
          source.protocol === "bhutani" ? "Posição no nomograma" : "Diferença para fototerapia",
        value: source.primaryDeltaLabel,
      });
      const secondary = metrics?.find(({ id }) => id === "secondaryDelta");
      if (source.protocol === "bhutani") {
        expect(secondary).toBeUndefined();
        expect(model?.sections.some(({ id }) => id === "thresholds")).toBe(false);
      } else {
        expect(secondary).toMatchObject({
          label: "Diferença para exsanguineotransfusão",
          value: source.secondaryDeltaLabel,
        });
      }
      expect(model?.interpretation).toEqual(source.interpretation);
      return source.protocol;
    }),
  );
  expect(new Set(protocols)).toEqual(new Set(["aap", "bhutani", "sbp"]));
});

test("growth display precision leaves raw values and unavailable measurements intact", async () => {
  const fixture = specializedResultFixtures["bmi-universal"].fixtures.find(
    ({ id }) => id === "who-infant-bmi",
  );
  if (!fixture) throw new Error("Infant BMI fixture missing");
  const evaluated = await evaluateLeanEnvelope("bmi-universal", fixture.input);
  if (!evaluated.ok) throw new Error(evaluated.reason);
  const source = Schema.decodeUnknownSync(bmiUniversalResultSchema)(evaluated.value);
  if (source.measurementValue === null || source.growth?.zScore == null) {
    throw new Error("Infant fixture must include its measurement and growth assessment");
  }
  const model = presentInstrumentResult("bmi-universal", source);
  expect(model?.metrics[0]?.value).toBe(source.measurementValue);
  expect(model?.metrics[0]?.displayValue).toMatch(/^\d+,\d$/);
  const metrics = model?.sections.find(({ id }) => id === "growth")?.metrics;
  expect(metrics?.find(({ id }) => id === "percentile")).toMatchObject({
    value: source.growth?.percentile,
    displayValue: source.growth?.percentile?.toFixed(0),
  });
  expect(metrics?.find(({ id }) => id === "zScore")?.value).toBe(source.growth?.zScore);
  expect(metrics?.find(({ id }) => id === "zScore")?.displayValue).toMatch(/^-?\d+,\d{2}$/);
  expect(model?.interpretation).toEqual(source.interpretation);

  const unavailable = presentInstrumentResult("bmi-universal", {
    ...source,
    bmi: null,
    measurementValue: null,
    growth: source.growth ? { ...source.growth, percentile: null, zScore: null } : null,
  });
  expect(unavailable?.metrics[0]).toMatchObject({
    value: "Não calculado",
    displayValue: undefined,
    unit: undefined,
  });
  for (const item of unavailable?.sections.find(({ id }) => id === "growth")?.metrics ?? []) {
    expect(item.value).toBe("Não calculado");
    expect(item.displayValue).toBeUndefined();
  }
});

test("fetal numeric display shares Web formatting while retaining every unrounded engine value", async () => {
  const fixture = specializedResultFixtures["fetal-biometry"].fixtures[0];
  if (!fixture) throw new Error("Fetal biometry fixture missing");
  const evaluated = await evaluateLeanEnvelope("fetal-biometry", fixture.input);
  if (!evaluated.ok) throw new Error(evaluated.reason);
  const source = Schema.decodeUnknownSync(fetalBiometryResultSchema)(evaluated.value);
  const model = presentInstrumentResult("fetal-biometry", source);
  for (const measurement of source.results) {
    const metrics = model?.sections.find(({ id }) => id === measurement.id)?.metrics;
    expect(metrics?.find(({ id }) => id === "value")?.value).toBe(measurement.value);
    expect(metrics?.find(({ id }) => id === "mean")?.value).toBe(measurement.mean);
    expect(metrics?.find(({ id }) => id === "sd")?.value).toBe(measurement.sd);
    expect(metrics?.find(({ id }) => id === "percentile")).toMatchObject({
      value: measurement.percentile,
      displayValue: formatPercentile(measurement.percentile),
    });
    expect(metrics?.find(({ id }) => id === "zScore")).toMatchObject({
      value: measurement.zScore,
      displayValue: formatZ(measurement.zScore).replace(".", ","),
    });
  }
  expect(model?.interpretation).toEqual(source.interpretation);
  expect(formatPercentile(0.4)).toBe("<1");
  expect(formatPercentile(99.7)).toBe(">99");
  expect(formatZ(-4.1)).toBe("<-4");
  expect(formatZ(4.1)).toBe(">4");
});
