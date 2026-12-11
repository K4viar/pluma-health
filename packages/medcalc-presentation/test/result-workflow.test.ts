import { Schema } from "effect";
import { expect, test } from "bun:test";

import { evaluateLeanEnvelope, getLeanCatalog } from "@pluma/medcalc-core/lean/index";
import { clinicalInterpretationSchema } from "@pluma/medcalc-core/shared/clinical/schema";
import {
  bmiGrowthChartSchema,
  bmiUniversalResultSchema,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/schema";
import {
  neonatalBilirubinChartSchema,
  neonatalBilirubinResultSchema,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";
import { formatInstrumentResultCopy } from "../src/resultCopy";
import {
  instrumentChartRequest,
  presentInstrumentChart,
  type ChartDisplayMode,
} from "../src/resultCharts";
import { presentInstrumentResult } from "../src/resultPresentation";
import { specializedResultFixtures } from "./specialized-fixtures";

const recordSchema = Schema.Record(Schema.String, Schema.Unknown);
const interpretedResultSchema = Schema.Struct({
  interpretation: Schema.NullOr(clinicalInterpretationSchema),
});

async function evaluate(id: string, input: unknown) {
  const result = await evaluateLeanEnvelope(id, input);
  if (!result.ok) throw new Error(id + ": " + result.reason);
  return result.value;
}

test("copy output includes every specialized result, its actual inputs, clinical version and complete engine guidance", async () => {
  const catalog = await getLeanCatalog();
  await Promise.all(
    Object.entries(specializedResultFixtures).map(async ([id, group]) => {
      const fixture = group.fixtures[0];
      const descriptor = catalog.calculators.find((item) => item.id === id);
      if (!fixture || !descriptor) throw new Error("Instrument fixture missing: " + id);
      const value = await evaluate(id, fixture.input);
      const source = Schema.decodeUnknownSync(interpretedResultSchema)(value);
      const presentation = presentInstrumentResult(id, value);
      const inputs = [{ label: "Identificação do caso sintético", value: fixture.id }];
      const text = formatInstrumentResultCopy({
        id,
        name: descriptor.name,
        version: descriptor.clinicalVersion,
        value,
        inputs,
        references: descriptor.references,
      });
      expect(text).not.toBeNull();
      if (!text || !presentation) throw new Error("Copy result missing: " + id);
      expect(text).toContain(descriptor.name + " — versão " + descriptor.clinicalVersion);
      expect(text).toContain("Identificação do caso sintético: " + fixture.id);
      expect(text).not.toContain("[object Object]");
      for (const metric of [
        ...presentation.metrics,
        ...presentation.sections.flatMap((section) => section.metrics),
      ]) {
        expect(text).toContain(metric.label + ": ");
        if (metric.unit) expect(text).toContain(metric.unit);
        if (metric.value === "Incompleto" || metric.value === "Não calculado")
          expect(text).toContain(metric.value);
      }
      if (source.interpretation) {
        expect(text).toContain(source.interpretation.summary);
        for (const warning of source.interpretation.warnings)
          expect(text).toContain(warning.message);
        for (const recommendation of source.interpretation.recommendations)
          expect(text).toContain(recommendation);
      }
      for (const reference of descriptor.references) expect(text).toContain(reference);
      expect(
        formatInstrumentResultCopy({
          id,
          name: descriptor.name,
          version: descriptor.clinicalVersion,
          value: {},
          inputs,
          references: [],
        }),
      ).toBeNull();
    }),
  );
});

test("growth chart requests and both display modes retain the engine's raw points and observed measurement", async () => {
  const fixture = specializedResultFixtures["bmi-universal"].fixtures[0];
  if (!fixture) throw new Error("Growth fixture missing");
  const input = Schema.decodeUnknownSync(recordSchema)(fixture.input);
  const value = await evaluate("bmi-universal", input);
  const result = Schema.decodeUnknownSync(bmiUniversalResultSchema)(value);
  const modes: readonly ChartDisplayMode[] = ["percentile", "zscore"];
  await Promise.all(
    modes.map(async (display) => {
      const request = instrumentChartRequest("bmi-universal", input, value, display);
      expect(request).toMatchObject({
        operation: "chart",
        displayMode: display,
        ageMonths: result.ageMonths,
        chartType: result.chartType,
        sex: input.sex,
      });
      const source = Schema.decodeUnknownSync(bmiGrowthChartSchema)(
        await evaluate("bmi-universal", request),
      );
      const model = presentInstrumentChart("bmi-universal", source, value);
      if (!model) throw new Error("Growth chart presentation missing");
      expect(model.series.length).toBe(source.curves.length);
      for (const series of model.series) {
        expect(series.points).toEqual(
          source.chartData.flatMap((point) => {
            const y = point[series.id];
            return typeof y === "number" ? [{ x: point.age, y }] : [];
          }),
        );
      }
      expect(model.observed).toMatchObject([{ x: result.ageMonths, y: result.measurementValue }]);
      expect(model.notes).toContain(source.ageRange.label);
    }),
  );
  const adult = specializedResultFixtures["bmi-universal"].fixtures[1];
  if (!adult) throw new Error("Adult fixture missing");
  expect(
    instrumentChartRequest(
      "bmi-universal",
      Schema.decodeUnknownSync(recordSchema)(adult.input),
      await evaluate("bmi-universal", adult.input),
      "percentile",
    ),
  ).toBeUndefined();
});

test("bilirubin charts preserve all three protocol curves and recorded measurements without converting nomogram points to treatment thresholds", async () => {
  const protocols = await Promise.all(
    specializedResultFixtures["neonatal-bilirubin"].fixtures.map(async (fixture) => {
      const input = Schema.decodeUnknownSync(recordSchema)(fixture.input);
      const value = await evaluate("neonatal-bilirubin", input);
      const result = Schema.decodeUnknownSync(neonatalBilirubinResultSchema)(value);
      const request = instrumentChartRequest("neonatal-bilirubin", input, value, "percentile");
      const curve = Schema.decodeUnknownSync(neonatalBilirubinChartSchema)(
        await evaluate("neonatal-bilirubin", request),
      );
      const earlier = { ...result.latestMeasurement, id: "prior", ageHours: 24, value: 8 };
      const history = [earlier, result.latestMeasurement];
      const before = structuredClone(history);
      const model = presentInstrumentChart("neonatal-bilirubin", curve, value, history);
      if (!model) throw new Error("Bilirubin chart presentation missing");
      expect(model.observed).toMatchObject([
        { id: "prior", x: 24, y: 8 },
        { id: "current", x: result.latestMeasurement.ageHours, y: result.latestMeasurement.value },
      ]);
      expect(history).toEqual(before);
      if (curve.protocol === "bhutani") {
        const keys = ["percentile40", "percentile75", "percentile95"] as const;
        expect(model.series.map((series) => series.id)).toEqual([...keys]);
        for (const key of keys)
          expect(model.series.find((series) => series.id === key)?.points).toEqual(
            curve.bhutaniData.map((point) => ({ x: point.hour, y: point[key] })),
          );
        expect(model.notes).toContain(curve.applicability);
      } else {
        const keys = ["phototherapy", "exchange"] as const;
        expect(model.series.map((series) => series.id)).toEqual([...keys]);
        for (const key of keys)
          expect(model.series.find((series) => series.id === key)?.points).toEqual(
            Object.entries(curve[key])
              .map(([x, y]) => ({ x: Number(x), y }))
              .toSorted((a, b) => a.x - b.x),
          );
      }
      return curve.protocol;
    }),
  );
  expect(new Set(protocols)).toEqual(new Set(["aap", "sbp", "bhutani"]));
});

test("chart adapters preserve structured risk information and reject invalid or unsupported source data", () => {
  const fixture = specializedResultFixtures["neonatal-bilirubin"].fixtures[0];
  if (!fixture) throw new Error("Bilirubin fixture missing");
  const risk = {
    factors: { albumin: false, isoimmune: true, sepsis: false, instability: false },
    confirmedAbsent: false,
  };
  const input = { ...Schema.decodeUnknownSync(recordSchema)(fixture.input), risk };
  expect(
    instrumentChartRequest("neonatal-bilirubin", input, fixture.expected, "percentile")?.risk,
  ).toEqual(risk);
  expect(instrumentChartRequest("neonatal-bilirubin", {}, {}, "percentile")).toBeUndefined();
  expect(instrumentChartRequest("bmi-universal", {}, {}, "percentile")).toBeUndefined();
  expect(presentInstrumentChart("neonatal-bilirubin", {}, fixture.expected)).toBeNull();
  expect(presentInstrumentChart("bmi-universal", {}, {})).toBeNull();
  expect(presentInstrumentChart("gcs", {}, {})).toBeNull();
});
