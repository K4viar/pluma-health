import { describe, expect, it } from "bun:test";
import { CalculatorId, EncounterId, PatientId, ProposalId } from "@pluma/contracts/primitives/ids";
import { Result, Effect, Schema } from "effect";
import {
  calculate,
  calculateEffect,
  calculatorCategories,
  calculatorRegistry,
  evaluateLeanCalculator,
  evaluateLeanEnvelope,
  getCalculator,
  getCalculatorInputJsonSchema,
  getCalculatorInputSchema,
  getLeanCalculatorSpec,
  getLeanCatalog,
  priorityCalculators,
} from "../src";
import { conflictingInputs, missingInputs, reviewScoreFields } from "../src/calculator-fields";
import { evaluateLeanJson } from "../src/lean/index";
import { createLocalMedCalcMcpClient } from "../src/mcp/client";
import { createMedCalcMcpHandler } from "../src/mcp/handler";
import { calculatorRoutingPurpose } from "../src/mcp/catalog";
import {
  isAmbiguousThousandsGrouping,
  parseFiniteNumber,
  parseUnambiguousFiniteNumber,
} from "../src/shared/lib/numbers";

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
    expect(priorityCalculators).toHaveLength(19);
    for (const id of ["has-bled", "kdigo-ckd", "kdigo-aki", "meld-meld-na-cirrose"]) {
      expect(getCalculator(id)?.priority, id).toBe(true);
    }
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

  it("discovers the complete evidence-backed MCP catalog and evaluates directly", async () => {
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
    expect(isAmbiguousThousandsGrouping("3.200")).toBe(true);
    expect(isAmbiguousThousandsGrouping("1.200")).toBe(true);
    expect(parseUnambiguousFiniteNumber("3.200")).toEqual({ value: null, ambiguous: true });
    expect(parseUnambiguousFiniteNumber("3,2")).toEqual({ value: 3.2, ambiguous: false });
  });

  it("enforces QTc FC-or-RR mutual exclusion across Effect schema, JSON Schema and score review", async () => {
    const qtcSchema = getCalculatorInputSchema("qtc");
    const qtcJsonSchema = getCalculatorInputJsonSchema("qtc");
    const base = {
      ageYears: 52,
      qtMs: 420,
      qrsDurationMs: 90,
      rhythmContext: "regular-unpaced",
      sex: "male",
    } as const;
    expect(Schema.decodeUnknownResult(qtcSchema)({ ...base, heartRate: 70 })._tag).toBe("Success");
    expect(Schema.decodeUnknownResult(qtcSchema)({ ...base, rrMs: 857 })._tag).toBe("Success");
    expect(Schema.decodeUnknownResult(qtcSchema)(base)._tag).toBe("Failure");
    expect(Schema.decodeUnknownResult(qtcSchema)({ ...base, heartRate: 70, rrMs: 857 })._tag).toBe(
      "Failure",
    );
    expect(Array.isArray((qtcJsonSchema as Record<string, unknown>)["anyOf"])).toBe(true);
    expect(missingInputs(qtcJsonSchema as Record<string, unknown>, base)).toEqual([
      "heartRate",
      "rrMs",
    ]);
    expect(
      conflictingInputs(qtcJsonSchema as Record<string, unknown>, { ...base, heartRate: 70 }),
    ).toEqual([]);
    expect(
      conflictingInputs(qtcJsonSchema as Record<string, unknown>, { ...base, rrMs: 857 }),
    ).toEqual([]);
    expect(
      conflictingInputs(qtcJsonSchema as Record<string, unknown>, {
        ...base,
        heartRate: 70,
        rrMs: 857,
      }).toSorted(),
    ).toEqual(["heartRate", "rrMs"]);

    const leanSpec = await getLeanCalculatorSpec("qtc");
    expect(leanSpec?.id).toBe("qtc");
    expect(missingInputs(leanSpec!.inputSchema, base)).toEqual(["heartRate", "rrMs"]);
    expect(missingInputs(leanSpec!.inputSchema, { ...base, heartRate: 70 })).toEqual([]);
    expect(conflictingInputs(leanSpec!.inputSchema, { ...base, heartRate: 70 })).toEqual([]);
    expect(conflictingInputs(leanSpec!.inputSchema, { ...base, rrMs: 857 })).toEqual([]);
    expect(conflictingInputs(leanSpec!.inputSchema, { ...base, heartRate: 70, rrMs: 857 })).toEqual(
      ["heartRate", "rrMs"],
    );

    const missingEvidence = {
      sourceKind: "manual_note" as const,
      sourceId: null,
      checkedSources: ["manual_note:note-1"] as [string, ...string[]],
    };
    const obs = { sourceKind: "clinician_input" as const, sourceId: "prop-1" };
    const partialCard = {
      kind: "partial" as const,
      proposalId: ProposalId.make("prop-1"),
      encounterId: EncounterId.make("enc-1"),
      patientId: PatientId.make("pat-1"),
      calculatorId: CalculatorId.make("qtc"),
      calculatorName: "Intervalo QT corrigido",
      calculatorVersion: leanSpec!.clinicalVersion,
      missingFields: ["heartRate", "rrMs"] as [string, ...string[]],
      fields: {
        ageYears: { state: "Confirmed" as const, value: 52, evidence: obs },
        qtMs: { state: "Confirmed" as const, value: 420, evidence: obs },
        qrsDurationMs: { state: "Confirmed" as const, value: 90, evidence: obs },
        rhythmContext: { state: "Confirmed" as const, value: "regular-unpaced", evidence: obs },
        sex: { state: "Confirmed" as const, value: "male", evidence: obs },
        heartRate: { state: "Missing" as const, evidence: missingEvidence },
        rrMs: { state: "Missing" as const, evidence: missingEvidence },
      },
    };
    const bothReview = reviewScoreFields(partialCard, leanSpec!.inputSchema, {
      heartRate: { state: "Confirmed", value: 70, evidence: obs },
      rrMs: { state: "Confirmed", value: 857, evidence: obs },
    });
    expect(bothReview.conflicts).toEqual(["heartRate", "rrMs"]);
    const oneReview = reviewScoreFields(partialCard, leanSpec!.inputSchema, {
      rrMs: { state: "Confirmed", value: 857, evidence: obs },
    });
    expect(oneReview.conflicts).toEqual([]);
    expect(oneReview.missing).toEqual([]);
    expect(oneReview.values).toMatchObject({ rrMs: 857 });
    expect(oneReview.values).not.toHaveProperty("heartRate");
  });

  it("rejects mismatched calculatorId, stale versions and inconsistent catalogs in all Lean adapters", async () => {
    const catalog = await getLeanCatalog();
    const pamSpec = catalog.calculators.find((entry) => entry.id === pressureId)!;
    const cageSpec = catalog.calculators.find((entry) => entry.id === "cage")!;
    const spoofedEnvelope = {
      ok: true,
      calculatorId: "cage",
      clinicalVersion: cageSpec.clinicalVersion,
      engineVersion: "1.0.0",
      verification: cageSpec.verification,
      value: { mapMmHg: 93 },
    };
    const wrongIdAdapter = {
      runtime: "lean-native" as const,
      preload: async () => {},
      evaluate: async () => spoofedEnvelope,
      evaluateJson: async () => spoofedEnvelope,
      getCalculatorSpec: async () => ({ ok: true, calculator: cageSpec }),
      getCatalog: async () => ({ ...catalog, count: catalog.calculators.length + 1 }),
      getEngineInfo: async () => ({ engineVersion: "1.0.0", calculatorsCount: 151 }),
    };

    await expect(
      evaluateLeanEnvelope(
        pressureId,
        { systolicBpMmHg: 120, diastolicBpMmHg: 80 },
        undefined,
        wrongIdAdapter,
      ),
    ).rejects.toThrow("não corresponde");
    await expect(
      evaluateLeanJson(
        pressureId,
        '{"systolicBpMmHg":120,"diastolicBpMmHg":80}',
        {},
        wrongIdAdapter,
      ),
    ).rejects.toThrow("não corresponde");
    await expect(
      evaluateLeanCalculator(
        pressureId,
        { systolicBpMmHg: 120, diastolicBpMmHg: 80 },
        Schema.Unknown,
        undefined,
        wrongIdAdapter,
      ),
    ).rejects.toThrow("não corresponde");
    await expect(getLeanCalculatorSpec(pressureId, undefined, wrongIdAdapter)).rejects.toThrow(
      "não corresponde",
    );
    await expect(getLeanCatalog(undefined, wrongIdAdapter)).rejects.toThrow("inconsistente");

    const staleVersionAdapter = {
      ...wrongIdAdapter,
      getCatalog: async () => catalog,
      evaluate: async () => ({
        ok: true,
        calculatorId: pressureId,
        clinicalVersion: "0.0.1-stale",
        engineVersion: "1.0.0",
        verification: pamSpec.verification,
        value: { mapMmHg: 93 },
      }),
    };
    await expect(
      evaluateLeanEnvelope(
        pressureId,
        { systolicBpMmHg: 120, diastolicBpMmHg: 80 },
        { expectedClinicalVersion: pamSpec.clinicalVersion },
        staleVersionAdapter,
      ),
    ).rejects.toThrow("versão");
    const staleEffect = await calculate(
      pressureId,
      { systolicBpMmHg: 120, diastolicBpMmHg: 80 },
      staleVersionAdapter,
    );
    expect(Result.isFailure(staleEffect) && staleEffect.failure.code).toBe("engine_unavailable");

    const mcpAdapter = {
      ...wrongIdAdapter,
      getCatalog: async () => catalog,
    };
    const mcpHandler = createMedCalcMcpHandler(mcpAdapter);
    const mcpRes = await mcpHandler(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "pressao_arterial_media_pam",
          arguments: { systolicBpMmHg: 120, diastolicBpMmHg: 80 },
        },
      }),
    );
    expect(mcpRes.body).toMatchObject({ error: { code: -32603 } });
  });
});
