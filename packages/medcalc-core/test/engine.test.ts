import { describe, expect, it } from "bun:test";
import { Result, Effect, Schema } from "effect";
import {
  calculate,
  calculateEffect,
  calculatorCategories,
  calculatorRegistry,
  getCalculator,
  getCalculatorInputJsonSchema,
  getCalculatorInputSchema,
  getLeanCatalog,
  priorityCalculators,
} from "../src";
import { createLocalMedCalcMcpClient } from "../src/mcp/client";
import { calculatorRoutingPurpose } from "../src/mcp/catalog";
import { parseFiniteNumber } from "../src/shared/lib/numbers";

const pressureId = "pressao-arterial-media-pam";

describe("MedCalc core", () => {
  it("evaluates a reference case through native Lean and stamps its versions", async () => {
    const result = await Effect.runPromise(
      calculateEffect(pressureId, {
        systolicBpMmHg: 120,
        diastolicBpMmHg: 80,
      }),
    );
    expect(result).toMatchObject({
      value: { mapMmHg: 93 },
      engineRuntime: "lean-native",
      engineStamp: {
        engine: "medcalc-lean",
        engineVersion: "1.0.0",
        calculatorVersion: getCalculator(pressureId)?.version,
      },
    });
  });

  it("fails on unknown calculators and invalid inputs without producing a result", async () => {
    const unknown = await calculate("unknown", {});
    const invalid = await calculate(pressureId, { systolicBpMmHg: 80, diastolicBpMmHg: 120 });
    const inherited: unknown = Object.create({ unexpected: true });
    const invalidStrict = await calculate("kdigo-ckd", inherited);
    expect(Result.isFailure(unknown) && unknown.failure.code).toBe("unknown_calculator");
    expect(Result.isFailure(invalid) && invalid.failure.code).toBe("invalid_input");
    expect(Result.isFailure(invalidStrict) && invalidStrict.failure.code).toBe("invalid_input");
  });

  it("routes a supported Lean auxiliary operation without falling through to scoring", async () => {
    const result = await calculate("bmi-universal", {
      operation: "applicability",
      population: "standard",
      ageMonths: 240,
    });
    expect(result).toMatchObject({
      _tag: "Success",
      success: { value: { ageMonths: 240, isPediatric: false, headCircumferenceAvailable: false } },
    });
  });

  it("exposes every Lean descriptor, including metadata and priority routing hints", async () => {
    const catalog = await getLeanCatalog();
    expect(calculatorCategories).toHaveLength(17);
    expect(calculatorRegistry.map(({ id }): string => id).toSorted()).toEqual(
      catalog.calculators.map(({ id }) => id).toSorted(),
    );
    expect(priorityCalculators).toHaveLength(15);
    for (const calculator of catalog.calculators) {
      expect(getCalculator(calculator.id)).toMatchObject({
        category: calculator.category,
        version: calculator.clinicalVersion,
      });
    }
    for (const calculator of priorityCalculators) {
      expect(calculator.priority).toBe(true);
      expect(calculator.clinicalTriggers[0]?.keywords.length).toBeGreaterThan(0);
      expect(calculator.clinicalTriggers[0]?.contexts.length).toBeGreaterThan(0);
    }
  });

  it("discovers the complete evidence-backed catalog and evaluates through MCP JSON-RPC", async () => {
    const mcp = createLocalMedCalcMcpClient();
    const [tools, catalog] = await Promise.all([mcp.listTools(), getLeanCatalog()]);
    expect(tools).toHaveLength(calculatorRegistry.length);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    for (const calc of catalog.calculators) {
      expect(calc.evidence?.publicDocs?.length).toBeGreaterThan(0);
      expect(calculatorRoutingPurpose(calc)).toContain(calc.description);
      expect(
        tools.find((tool) => tool.name === calc.id.replaceAll("-", "_"))?.description,
      ).toContain(calc.description);
    }
    const envelope = await mcp.callCalculator(pressureId, {
      systolicBpMmHg: 120,
      diastolicBpMmHg: 60,
    });
    expect(envelope).toMatchObject({ ok: true, calculatorId: pressureId, value: { mapMmHg: 80 } });
    expect(
      await mcp.callCalculator(pressureId, { systolicBpMmHg: 80, diastolicBpMmHg: 80 }),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    await expect(mcp.callCalculator("invalid", {})).rejects.toThrow();

    let releaseCatalog: (() => void) | undefined;
    const delayed = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    const slowAdapter = {
      runtime: "lean-native" as const,
      preload: async () => {},
      evaluate: async () => ({}),
      getCalculatorSpec: async () => ({}),
      getCatalog: async () => {
        await delayed;
        return catalog;
      },
    };
    const concurrentMcp = createLocalMedCalcMcpClient(slowAdapter);
    const abortA = new AbortController();
    const callA = concurrentMcp.listTools({ signal: abortA.signal });
    const callB = concurrentMcp.listTools();
    abortA.abort(new DOMException("Cancelled", "AbortError"));
    await expect(callA).rejects.toThrow("Cancelled");
    releaseCatalog?.();
    expect(await callB).toHaveLength(calculatorRegistry.length);
  });

  it("advertises object input JSON Schemas and keeps clinical refinements in Effect validation", () => {
    for (const { id } of calculatorRegistry) {
      expect(getCalculatorInputJsonSchema(id).type).toBe("object");
    }
    expect(getCalculatorInputJsonSchema(pressureId, "draft-07")).toMatchObject({
      $schema: "http://json-schema.org/draft-07/schema#",
      required: ["systolicBpMmHg", "diastolicBpMmHg"],
    });
    const schema = getCalculatorInputSchema(pressureId);
    const valid = { systolicBpMmHg: 120, diastolicBpMmHg: 80 };
    const invalid = { systolicBpMmHg: 80, diastolicBpMmHg: 120 };
    const decoded = Schema.decodeUnknownSync(schema)(valid);
    expect(decoded).toEqual(valid);
    expect(Schema.encodeSync(schema)(decoded)).toEqual(valid);
    expect(Schema.decodeUnknownResult(schema)(invalid)._tag).toBe("Failure");
    expect(Schema.encodeUnknownResult(schema)(invalid)._tag).toBe("Failure");
  });

  it("parses complete finite decimals and rejects incomplete or non-finite numeric drafts", () => {
    for (const value of [
      "",
      "-",
      ".",
      "6e",
      "6e-",
      "1e309",
      "Infinity",
      "NaN",
      "0x10",
      "0b10",
      "12mg",
      "1,2,3",
    ]) {
      expect(parseFiniteNumber(value), value).toBeNull();
    }
    for (const [value, expected] of [
      [" 12,5 ", 12.5],
      [".5", 0.5],
      ["-12.5", -12.5],
      ["0", 0],
      ["6.32e2", 632],
    ] as const) {
      expect(parseFiniteNumber(value), value).toBe(expected);
    }
  });
});
