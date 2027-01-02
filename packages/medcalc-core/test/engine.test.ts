import { describe, expect, it } from "bun:test";
import { CalculatorId, EncounterId, PatientId, ProposalId } from "@pluma/contracts/primitives/ids";
import { Result, Effect, Schema } from "effect";
import {
  buildCanonicalScoreEvaluation,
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
  validateScoreAgainstSpec,
} from "../src";
import {
  resolveScoreTraceView,
  validateAcceptedScoreCoherence,
} from "@pluma/contracts/medcalc/score-trace";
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

  it("builds durable MedCalc traces and rejects unit, variant, selector, exclusive-input, failure and label tamper", async () => {
    const obs = { sourceKind: "vital_sign" as const, sourceId: "vital-1" };
    const labObs = { sourceKind: "lab_result" as const, sourceId: "lab-1" };
    const missing = {
      sourceKind: "manual_note" as const,
      sourceId: null,
      checkedSources: ["manual_note:note-1"] as [string, ...string[]],
    };

    // 1. PAM 93 mmHg: preserves explicit mmHg unit and rejects 93 mg/dL or swapped label.
    const pamSpec = (await getLeanCalculatorSpec(pressureId))!;
    const pamInput = { systolicBpMmHg: 120, diastolicBpMmHg: 80 };
    const pamEval = await Effect.runPromise(calculateEffect(pressureId, pamInput));
    const pamFields = {
      systolicBpMmHg: { state: "Confirmed" as const, value: 120, evidence: obs },
      diastolicBpMmHg: { state: "Confirmed" as const, value: 80, evidence: obs },
    };
    const pamCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make(pressureId),
      spec: pamSpec,
      fields: pamFields,
      values: pamInput,
      evaluated: pamEval,
    });
    expect(pamCanonical.scoreDisplay).toBe("93 mmHg");
    expect(pamCanonical.numericScore).toBe(93);
    expect(pamCanonical.trace.result.unit).toEqual({ kind: "explicit", unit: "mmHg" });
    expect(pamCanonical.trace.effectiveInputs).toEqual([
      expect.objectContaining({
        field: "systolicBpMmHg",
        origin: "explicit",
        value: 120,
        unit: { kind: "explicit", unit: "mmHg" },
      }),
      expect.objectContaining({
        field: "diastolicBpMmHg",
        origin: "explicit",
        value: 80,
        unit: { kind: "explicit", unit: "mmHg" },
      }),
    ]);
    const pamCandidate = {
      calculatorId: pressureId,
      calculatorName: pamCanonical.calculatorName,
      calculatorVersion: pamCanonical.calculatorVersion,
      inputs: pamFields,
      scoreDisplay: pamCanonical.scoreDisplay,
      numericScore: pamCanonical.numericScore,
      category: pamCanonical.category,
      severity: pamCanonical.severity,
      interpretation: pamCanonical.interpretation,
      engineStamp: pamCanonical.engineStamp,
      engineResult: pamCanonical.engineResult,
      trace: pamCanonical.trace,
    };
    expect(validateScoreAgainstSpec(pamCandidate, pamSpec)).toBeNull();
    // Counterexample: PAM 93 mmHg converted into 93 mg/dL must fail both coherence and spec validation.
    expect(
      validateAcceptedScoreCoherence({
        ...pamCandidate,
        scoreDisplay: "93 mg/dL",
        trace: {
          ...pamCanonical.trace,
          result: {
            ...pamCanonical.trace.result,
            display: "93 mg/dL",
            unit: { kind: "explicit", unit: "mg/dL" },
          },
        },
      }),
    ).not.toBeNull();
    // Counterexample: failure envelope in engineResult must be rejected.
    expect(
      validateAcceptedScoreCoherence({
        ...pamCandidate,
        engineResult: { ok: false, code: "INVALID_INPUT", reason: "Falha sintética" },
      }),
    ).not.toBeNull();
    // Counterexample: swapped document label must be rejected even if trace label was swapped too.
    expect(
      validateScoreAgainstSpec(
        {
          ...pamCandidate,
          calculatorName: "CURB-65",
          trace: { ...pamCanonical.trace, variantLabel: "CURB-65" },
        },
        pamSpec,
      ),
    ).not.toBeNull();

    // 2. CURB-65 vs CRB-65: distinct variants, unitless score, selector required, no urea in CRB-65 trace.
    const curbSpec = (await getLeanCalculatorSpec("curb-65"))!;
    const curbInput = {
      mode: "curb-65",
      confusion: false,
      urea: { value: 25, unit: "mg-dl" },
      respiratoryRate: 20,
      systolicBloodPressure: 120,
      diastolicBloodPressure: 80,
      ageYears: 50,
    };
    const curbFields = {
      mode: { state: "Confirmed" as const, value: "curb-65", evidence: obs },
      confusion: { state: "ExplicitlyDenied" as const, evidence: obs },
      urea: { state: "Confirmed" as const, value: { value: 25, unit: "mg-dl" }, evidence: labObs },
      respiratoryRate: { state: "Confirmed" as const, value: 20, evidence: obs },
      systolicBloodPressure: { state: "Confirmed" as const, value: 120, evidence: obs },
      diastolicBloodPressure: { state: "Confirmed" as const, value: 80, evidence: obs },
      ageYears: { state: "Confirmed" as const, value: 50, evidence: obs },
    };
    const curbCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("curb-65"),
      spec: curbSpec,
      fields: curbFields,
      values: curbInput,
      evaluated: await Effect.runPromise(calculateEffect("curb-65", curbInput)),
    });
    expect(curbCanonical.calculatorName).toBe("CURB-65");
    expect(curbCanonical.scoreDisplay).toBe("0");
    expect(curbCanonical.trace.variantId).toBe("curb-65");
    expect(curbCanonical.trace.result.unit).toEqual({ kind: "unitless" });
    expect(curbCanonical.trace.selectors).toEqual(
      expect.arrayContaining([
        { key: "mode", value: "curb-65", origin: "explicit" },
        { key: "urea.unit", value: "mg-dl", origin: "explicit" },
      ]),
    );
    expect(
      curbCanonical.trace.effectiveInputs.find((entry) => entry.field === "urea")?.unit,
    ).toEqual({ kind: "explicit", unit: "mg/dL" });

    const crbInput = {
      mode: "crb-65",
      confusion: true,
      respiratoryRate: 32,
      systolicBloodPressure: 85,
      diastolicBloodPressure: 55,
      ageYears: 70,
    };
    const crbFields = {
      mode: { state: "Confirmed" as const, value: "crb-65", evidence: obs },
      confusion: { state: "Confirmed" as const, value: true, evidence: obs },
      urea: { state: "Missing" as const, evidence: missing },
      respiratoryRate: { state: "Confirmed" as const, value: 32, evidence: obs },
      systolicBloodPressure: { state: "Confirmed" as const, value: 85, evidence: obs },
      diastolicBloodPressure: { state: "Confirmed" as const, value: 55, evidence: obs },
      ageYears: { state: "Confirmed" as const, value: 70, evidence: obs },
    };
    const crbCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("curb-65"),
      spec: curbSpec,
      fields: crbFields,
      values: crbInput,
      evaluated: await Effect.runPromise(calculateEffect("curb-65", crbInput)),
    });
    expect(crbCanonical.calculatorName).toBe("CRB-65");
    expect(crbCanonical.scoreDisplay).toBe("4");
    expect(crbCanonical.trace.variantId).toBe("crb-65");
    expect(crbCanonical.trace.result.unit).toEqual({ kind: "unitless" });
    expect(crbCanonical.trace.effectiveInputs.some((entry) => entry.field === "urea")).toBe(false);
    const crbCandidate = {
      calculatorId: "curb-65",
      calculatorName: crbCanonical.calculatorName,
      calculatorVersion: crbCanonical.calculatorVersion,
      inputs: crbFields,
      scoreDisplay: crbCanonical.scoreDisplay,
      numericScore: crbCanonical.numericScore,
      category: crbCanonical.category,
      severity: crbCanonical.severity,
      interpretation: crbCanonical.interpretation,
      engineStamp: crbCanonical.engineStamp,
      engineResult: crbCanonical.engineResult,
      trace: crbCanonical.trace,
    };
    expect(validateScoreAgainstSpec(crbCandidate, curbSpec)).toBeNull();
    // Counterexample: CRB-65 confused with CURB-65, missing selector, or invented unit.
    expect(
      validateAcceptedScoreCoherence({
        ...crbCandidate,
        calculatorName: "CURB-65",
        trace: { ...crbCanonical.trace, variantId: "curb-65", variantLabel: "CURB-65" },
      }),
    ).not.toBeNull();
    const { mode: _omittedMode, ...crbWithoutMode } = crbFields;
    expect(
      validateAcceptedScoreCoherence({
        ...crbCandidate,
        inputs: crbWithoutMode,
      }),
    ).not.toBeNull();
    expect(
      validateAcceptedScoreCoherence({
        ...crbCandidate,
        scoreDisplay: "4 mmHg",
        trace: {
          ...crbCanonical.trace,
          result: {
            ...crbCanonical.trace.result,
            display: "4 mmHg",
            unit: { kind: "explicit", unit: "mmHg" },
          },
        },
      }),
    ).not.toBeNull();

    // 3. SOFA legitimate with default omitted mode (recorded as origin: "default", source: null).
    const sofaSpec = (await getLeanCalculatorSpec("sofa"))!;
    const sofaInput = {
      respiratory: { pao2: 350, fio2: 0.4, respiratorySupport: false },
      coagulation: { platelets: 180 },
      hepatic: { bilirubin: 0.8 },
      cardiovascular: {
        map: 75,
        vasoactiveStatus: "none",
        dopamine: { inUse: false },
        dobutamine: { inUse: false },
        epinephrine: { inUse: false },
        norepinephrine: { inUse: false },
      },
      neurologic: { glasgow: 15 },
      renal: { creatinine: 0.9 },
    };
    const sofaFields = {
      respiratory: { state: "Confirmed" as const, value: sofaInput.respiratory, evidence: labObs },
      coagulation: { state: "Confirmed" as const, value: sofaInput.coagulation, evidence: labObs },
      hepatic: { state: "Confirmed" as const, value: sofaInput.hepatic, evidence: labObs },
      cardiovascular: {
        state: "Confirmed" as const,
        value: sofaInput.cardiovascular,
        evidence: obs,
      },
      neurologic: { state: "Confirmed" as const, value: sofaInput.neurologic, evidence: obs },
      renal: { state: "Confirmed" as const, value: sofaInput.renal, evidence: labObs },
    };
    const sofaCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("sofa"),
      spec: sofaSpec,
      fields: sofaFields,
      values: sofaInput,
      evaluated: await Effect.runPromise(calculateEffect("sofa", sofaInput)),
    });
    expect(sofaCanonical.calculatorName).toBe("SOFA clássico (SOFA-1)");
    expect(sofaCanonical.scoreDisplay).toBe("0");
    expect(sofaCanonical.trace.variantId).toBe("sofa");
    expect(sofaCanonical.trace.selectors).toEqual(
      expect.arrayContaining([
        { key: "mode", value: "sofa", origin: "default" },
        { key: "respiratory.fio2Unit", value: "fraction", origin: "explicit" },
      ]),
    );
    expect(sofaCanonical.trace.effectiveInputs).toEqual(
      expect.arrayContaining([
        {
          field: "mode",
          origin: "default",
          value: "sofa",
          unit: { kind: "unitless" },
          source: null,
        },
      ]),
    );
    expect(
      validateScoreAgainstSpec(
        {
          calculatorId: "sofa",
          calculatorName: sofaCanonical.calculatorName,
          calculatorVersion: sofaCanonical.calculatorVersion,
          inputs: sofaFields,
          scoreDisplay: sofaCanonical.scoreDisplay,
          numericScore: sofaCanonical.numericScore,
          category: sofaCanonical.category,
          severity: sofaCanonical.severity,
          interpretation: sofaCanonical.interpretation,
          engineStamp: sofaCanonical.engineStamp,
          engineResult: sofaCanonical.engineResult,
          trace: sofaCanonical.trace,
        },
        sofaSpec,
      ),
    ).toBeNull();

    // 4. QTc preserves HR-or-RR exclusive alternatives and rejects combining both.
    const qtcSpec = (await getLeanCalculatorSpec("qtc"))!;
    const qtcBase = {
      ageYears: 45,
      qtMs: 420,
      qrsDurationMs: 90,
      rhythmContext: "regular-unpaced",
      sex: "female",
    };
    const qtcBaseFields = {
      ageYears: { state: "Confirmed" as const, value: 45, evidence: obs },
      qtMs: { state: "Confirmed" as const, value: 420, evidence: obs },
      qrsDurationMs: { state: "Confirmed" as const, value: 90, evidence: obs },
      rhythmContext: { state: "Confirmed" as const, value: "regular-unpaced", evidence: obs },
      sex: { state: "Confirmed" as const, value: "female", evidence: obs },
    };
    const qtcRrFields = {
      ...qtcBaseFields,
      heartRate: { state: "Missing" as const, evidence: missing },
      rrMs: { state: "Confirmed" as const, value: 800, evidence: obs },
    };
    const qtcCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("qtc"),
      spec: qtcSpec,
      fields: qtcRrFields,
      values: { ...qtcBase, rrMs: 800 },
      evaluated: await Effect.runPromise(calculateEffect("qtc", { ...qtcBase, rrMs: 800 })),
    });
    expect(qtcCanonical.scoreDisplay).toBe("469.6 ms");
    expect(qtcCanonical.numericScore).toBe(469.6);
    expect(qtcCanonical.trace.result.unit).toEqual({ kind: "explicit", unit: "ms" });
    expect(qtcCanonical.trace.selectors).toEqual(
      expect.arrayContaining([
        { key: "rateInput", value: "rrMs", origin: "explicit" },
        { key: "primaryFormula", value: "bazett", origin: "engine_selected" },
      ]),
    );
    expect(
      validateAcceptedScoreCoherence({
        calculatorId: "qtc",
        calculatorName: qtcCanonical.calculatorName,
        calculatorVersion: qtcCanonical.calculatorVersion,
        inputs: {
          ...qtcRrFields,
          heartRate: { state: "Confirmed", value: 75, evidence: obs },
        },
        scoreDisplay: qtcCanonical.scoreDisplay,
        numericScore: qtcCanonical.numericScore,
        category: qtcCanonical.category,
        severity: qtcCanonical.severity,
        interpretation: qtcCanonical.interpretation,
        engineStamp: qtcCanonical.engineStamp,
        engineResult: qtcCanonical.engineResult,
        trace: qtcCanonical.trace,
      }),
    ).not.toBeNull();

    // 5. Historical facts without trace resolve explicitly as unrecorded (never fabricated).
    expect(resolveScoreTraceView({})).toEqual({ kind: "historical_unrecorded" });

    // 6. Derived-unit neonatal calculators (New Ballard, Capurro) preserve `value` + `unit`, not raw `score` + `unit`.
    const ballardSpec = (await getLeanCalculatorSpec("new-ballard-score"))!;
    const ballardInput = {
      postnatalHours: 12,
      posture: 0,
      squareWindow: -1,
      armRecoil: 0,
      poplitealAngle: -1,
      scarfSign: -1,
      heelToEar: -1,
      skin: -1,
      lanugo: -1,
      plantarSurface: -1,
      breast: -1,
      eyeEar: -1,
      genitals: -1,
    };
    const ballardFields = Object.fromEntries(
      Object.entries(ballardInput).map(([key, value]) => [
        key,
        { state: "Confirmed" as const, value, evidence: obs },
      ]),
    );
    const ballardCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("new-ballard-score"),
      spec: ballardSpec,
      fields: ballardFields,
      values: ballardInput,
      evaluated: await Effect.runPromise(calculateEffect("new-ballard-score", ballardInput)),
    });
    expect(ballardCanonical.scoreDisplay).toBe("20 semanas completas");
    expect(ballardCanonical.numericScore).toBe(20);
    expect(ballardCanonical.trace.result.unit).toEqual({
      kind: "explicit",
      unit: "semanas completas",
    });

    const capurroSpec = (await getLeanCalculatorSpec("idade-gestacional-por-capurro-somatico"))!;
    const capurroInput = {
      nipple: "raised-large-areola",
      skin: "thick-superficial-cracks",
      ear: "upper-curved",
      breast: "greater-than-10-mm",
      plantar: "grooves-anterior-half",
    };
    const capurroFields = Object.fromEntries(
      Object.entries(capurroInput).map(([key, value]) => [
        key,
        { state: "Confirmed" as const, value, evidence: obs },
      ]),
    );
    const capurroCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("idade-gestacional-por-capurro-somatico"),
      spec: capurroSpec,
      fields: capurroFields,
      values: capurroInput,
      evaluated: await Effect.runPromise(
        calculateEffect("idade-gestacional-por-capurro-somatico", capurroInput),
      ),
    });
    expect(capurroCanonical.scoreDisplay).toBe("40+0 semanas+dias");
    expect(capurroCanonical.numericScore).toBeUndefined();

    // 7. Normal NIHSS (no UNTESTABLE items) passes validateScoreAgainstSpec without untestableJustification.
    const nihssSpec = (await getLeanCalculatorSpec("nihss"))!;
    const nihssInput = {
      item1a: 0,
      item1b: 0,
      item1c: 0,
      item2: 0,
      item3: 0,
      item4: 0,
      item5a: 0,
      item5b: 0,
      item6a: 0,
      item6b: 0,
      item7: 0,
      item8: 0,
      item9: 0,
      item10: 0,
      item11: 0,
    };
    const nihssFields = Object.fromEntries(
      Object.entries(nihssInput).map(([key, value]) => [
        key,
        { state: "Confirmed" as const, value, evidence: obs },
      ]),
    );
    const nihssCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("nihss"),
      spec: nihssSpec,
      fields: nihssFields,
      values: nihssInput,
      evaluated: await Effect.runPromise(calculateEffect("nihss", nihssInput)),
    });
    expect(
      validateScoreAgainstSpec(
        {
          calculatorId: "nihss",
          calculatorName: nihssCanonical.calculatorName,
          calculatorVersion: nihssCanonical.calculatorVersion,
          inputs: nihssFields,
          scoreDisplay: nihssCanonical.scoreDisplay,
          numericScore: nihssCanonical.numericScore,
          category: nihssCanonical.category,
          severity: nihssCanonical.severity,
          interpretation: nihssCanonical.interpretation,
          engineStamp: nihssCanonical.engineStamp,
          engineResult: nihssCanonical.engineResult,
          trace: nihssCanonical.trace,
        },
        nihssSpec,
      ),
    ).toBeNull();

    // 8. Input unit inference & selector retention: bolusMlPerKg -> mL/kg, liquidStoolsSevenDays -> unitless, mode preserved.
    const pedFluidsSpec = (await getLeanCalculatorSpec("pediatric-fluids"))!;
    const pedFluidsInput = {
      ageMonths: 60,
      weightKg: 20,
      highRiskContext: false,
      bolusMlPerKg: 20,
    };
    const pedFluidsFields = Object.fromEntries(
      Object.entries(pedFluidsInput).map(([key, value]) => [
        key,
        value === false
          ? { state: "ExplicitlyDenied" as const, evidence: obs }
          : { state: "Confirmed" as const, value, evidence: obs },
      ]),
    );
    const pedFluidsCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("pediatric-fluids"),
      spec: pedFluidsSpec,
      fields: pedFluidsFields,
      values: pedFluidsInput,
      evaluated: await Effect.runPromise(calculateEffect("pediatric-fluids", pedFluidsInput)),
    });
    expect(
      pedFluidsCanonical.trace.effectiveInputs.find((item) => item.field === "bolusMlPerKg")?.unit,
    ).toEqual({ kind: "explicit", unit: "mL/kg" });

    const cdaiSpec = (await getLeanCalculatorSpec("atividade-da-doenca-de-crohn-cdai"))!;
    const cdaiInput = {
      isAdult: true,
      liquidStoolsSevenDays: 14,
      abdominalPainSevenDaySum: 7,
      wellbeingSevenDaySum: 7,
      complicationsCount: 0,
      hasAntidiarrhealUse: false,
      abdominalMass: "none",
      sex: "female",
      hematocritPercent: 40,
      currentWeightKg: 60,
      standardWeightKg: 60,
    };
    const cdaiFields = Object.fromEntries(
      Object.entries(cdaiInput).map(([key, value]) => [
        key,
        value === false
          ? { state: "ExplicitlyDenied" as const, evidence: obs }
          : { state: "Confirmed" as const, value, evidence: obs },
      ]),
    );
    const cdaiCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("atividade-da-doenca-de-crohn-cdai"),
      spec: cdaiSpec,
      fields: cdaiFields,
      values: cdaiInput,
      evaluated: await Effect.runPromise(
        calculateEffect("atividade-da-doenca-de-crohn-cdai", cdaiInput),
      ),
    });
    expect(
      cdaiCanonical.trace.effectiveInputs.find((item) => item.field === "liquidStoolsSevenDays")
        ?.unit,
    ).toEqual({ kind: "unitless" });

    const dropsSpec = (await getLeanCalculatorSpec("conversao-de-gotas-min-para-ml-h"))!;
    const dropsInput = {
      mode: "drops-to-rate",
      dropsPerMinute: 20,
      mlPerHour: 0,
      dropFactorGttPerMl: 20,
    };
    const dropsFields = Object.fromEntries(
      Object.entries(dropsInput).map(([key, value]) => [
        key,
        { state: "Confirmed" as const, value, evidence: obs },
      ]),
    );
    const dropsCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("conversao-de-gotas-min-para-ml-h"),
      spec: dropsSpec,
      fields: dropsFields,
      values: dropsInput,
      evaluated: await Effect.runPromise(
        calculateEffect("conversao-de-gotas-min-para-ml-h", dropsInput),
      ),
    });
    expect(dropsCanonical.trace.selectors).toEqual(
      expect.arrayContaining([{ key: "mode", value: "drops-to-rate", origin: "explicit" }]),
    );

    // 9. Four tampering counterexamples must fail BOTH coherence and spec validation:
    // (a) erased effectiveInputs on PAM
    const erasedInputsPam = {
      ...pamCandidate,
      trace: { ...pamCanonical.trace, effectiveInputs: [] },
    };
    expect(validateAcceptedScoreCoherence(erasedInputsPam)).not.toBeNull();
    expect(validateScoreAgainstSpec(erasedInputsPam, pamSpec)).not.toBeNull();

    // (b) mismatched Parkland protocol (4 mL/kg input vs 2 mL/kg result)
    const parklandSpec = (await getLeanCalculatorSpec("parkland-queimadura"))!;
    const parklandInput = {
      protocol: "aba-2024-2",
      ageYears: 35,
      hasRenalOrHeartFailure: false,
      weightKg: 70,
      tbsaPercent: 30,
      hoursSinceBurn: 1,
      fluidAlreadyGivenMl: 0,
    };
    const parklandFields = Object.fromEntries(
      Object.entries(parklandInput).map(([key, value]) => [
        key,
        value === false
          ? { state: "ExplicitlyDenied" as const, evidence: obs }
          : { state: "Confirmed" as const, value, evidence: obs },
      ]),
    );
    const parklandCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("parkland-queimadura"),
      spec: parklandSpec,
      fields: parklandFields,
      values: parklandInput,
      evaluated: await Effect.runPromise(calculateEffect("parkland-queimadura", parklandInput)),
    });
    const tamperedParkland = {
      calculatorId: "parkland-queimadura",
      calculatorName: parklandCanonical.calculatorName,
      calculatorVersion: parklandCanonical.calculatorVersion,
      inputs: {
        ...parklandFields,
        protocol: { state: "Confirmed" as const, value: "brazil-ms-4", evidence: obs },
      },
      scoreDisplay: parklandCanonical.scoreDisplay,
      numericScore: parklandCanonical.numericScore,
      category: parklandCanonical.category,
      severity: parklandCanonical.severity,
      interpretation: parklandCanonical.interpretation,
      engineStamp: parklandCanonical.engineStamp,
      engineResult: parklandCanonical.engineResult,
      trace: {
        ...parklandCanonical.trace,
        selectors: parklandCanonical.trace.selectors.filter((item) => item.key !== "protocol"),
        effectiveInputs: parklandCanonical.trace.effectiveInputs.filter(
          (item) => item.field !== "protocol",
        ),
      },
    };
    expect(validateAcceptedScoreCoherence(tamperedParkland)).not.toBeNull();
    expect(validateScoreAgainstSpec(tamperedParkland, parklandSpec)).not.toBeNull();

    // (c) mismatched revised-geneva variant (revised input vs simplified result)
    const genevaSpec = (await getLeanCalculatorSpec("revised-geneva"))!;
    const genevaInput = {
      variant: "simplified",
      ageYears: 70,
      heartRateBpm: 80,
      hemodynamicallyUnstable: false,
      previousVte: false,
      surgeryOrFracture: false,
      activeCancer: false,
      unilateralLegPain: false,
      hemoptysis: false,
      deepVeinPainAndEdema: false,
    };
    const genevaFields = Object.fromEntries(
      Object.entries(genevaInput).map(([key, value]) => [
        key,
        value === false
          ? { state: "ExplicitlyDenied" as const, evidence: obs }
          : { state: "Confirmed" as const, value, evidence: obs },
      ]),
    );
    const genevaCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("revised-geneva"),
      spec: genevaSpec,
      fields: genevaFields,
      values: genevaInput,
      evaluated: await Effect.runPromise(calculateEffect("revised-geneva", genevaInput)),
    });
    expect(genevaCanonical.trace.variantId).toBe("simplified");
    const tamperedGeneva = {
      calculatorId: "revised-geneva",
      calculatorName: genevaCanonical.calculatorName,
      calculatorVersion: genevaCanonical.calculatorVersion,
      inputs: {
        ...genevaFields,
        variant: { state: "Confirmed" as const, value: "revised", evidence: obs },
      },
      scoreDisplay: genevaCanonical.scoreDisplay,
      numericScore: genevaCanonical.numericScore,
      category: genevaCanonical.category,
      severity: genevaCanonical.severity,
      interpretation: genevaCanonical.interpretation,
      engineStamp: genevaCanonical.engineStamp,
      engineResult: genevaCanonical.engineResult,
      trace: {
        ...genevaCanonical.trace,
        selectors: genevaCanonical.trace.selectors.filter((item) => item.key !== "variant"),
        effectiveInputs: genevaCanonical.trace.effectiveInputs.filter(
          (item) => item.field !== "variant",
        ),
      },
    };
    expect(validateAcceptedScoreCoherence(tamperedGeneva)).not.toBeNull();
    expect(validateScoreAgainstSpec(tamperedGeneva, genevaSpec)).not.toBeNull();

    // (d) forged clinicalReview snapshot (old version + approved without humanReviewConfirmed)
    const forgedReviewPam = {
      ...pamCandidate,
      trace: {
        ...pamCanonical.trace,
        clinicalReview: {
          kind: "recorded" as const,
          status: "approved" as const,
          humanReviewConfirmed: false,
          itemVersion: "0.0.1-ancient",
        },
      },
    };
    expect(validateAcceptedScoreCoherence(forgedReviewPam)).not.toBeNull();
    expect(validateScoreAgainstSpec(forgedReviewPam, pamSpec)).not.toBeNull();
  });
});
