import { ClinicianId, ProposalId } from "@medsuite/contracts";
import { expect, test } from "bun:test";
import { replayApprovalModel } from "./inv-01-human-approval";
import { mergeScribeModel } from "./inv-02-manual-precedence";
import { evaluateScoreModel } from "./inv-03-tristate-missing";
import { wrapZdrModel } from "./inv-04-cloud-zdr-deid";
import { withLiveInvariantAdapters } from "./live-adapters";
import { evaluateRxModel } from "./inv-05-rx-blocking";
import {
  verifyAllInvariants,
  verifyCloudZdrDeidentification,
  verifyHumanApproval,
  verifyManualPrecedence,
  verifyRxBlocking,
  verifyTriStateMissing,
} from "./verify";

test("all finite models and live contract checks hold", async () => {
  const results = await withLiveInvariantAdapters(verifyAllInvariants);
  expect(results.map(({ id, counterexamples }) => ({ id, counterexamples }))).toEqual([
    { id: "INV-01", counterexamples: [] },
    { id: "INV-02", counterexamples: [] },
    { id: "INV-03", counterexamples: [] },
    { id: "INV-04", counterexamples: [] },
    { id: "INV-05", counterexamples: [] },
  ]);
  expect(results.map(({ counts }) => counts)).toEqual([
    {
      "architecture scans": 1,
      "reachable states": 1035,
      transitions: 67936,
      "live traces": 1,
      "live transitions": 39,
    },
    { "merge states": 64, "live merge states": 64, "resolution schema cases": 8 },
    {
      "evidence schema cases": 9,
      "3^4 matrices": 81,
      "3^5 matrices": 243,
      "live CAGE matrices": 81,
    },
    {
      "de-identification schema cases": 7,
      "transport cases": 528,
      "live transport cases": 528,
      "deidentifier failure cases": 4,
      "live deidentifier failure cases": 4,
    },
    {
      "alert subsets": 16,
      "prescription schema cases": 192,
      "issuance cases": 48,
      "live protocol cases": 9,
    },
  ]);
}, 20_000);

test("INV-01 detects a direct AI write before clinician approval", async () => {
  const result = await verifyHumanApproval({
    modelTrace: (trace) => {
      const chart = replayApprovalModel(trace);
      const last = trace.at(-1);
      if (last?.type !== "attempt_direct_ai_write" || last.kind !== "scribe") return chart;
      return {
        ...chart,
        facts: [
          ...chart.facts,
          {
            kind: "scribe",
            proposalId: ProposalId.make("ScribeDraftProposal"),
            clinicianId: ClinicianId.make("unauthorized-ai"),
            revision: chart.revision,
          },
        ],
      };
    },
  });
  expect(result.counterexamples[0]).toMatchObject({
    case: { trace: [{ type: "attempt_direct_ai_write", kind: "scribe" }] },
    violation: "Chart changed without valid explicit approval",
  });
});

test("INV-01 boundary policy rejects each forbidden AI import", async () => {
  const { analyzeSource }: { analyzeSource: (path: string, source: string) => string[] } =
    await import(import.meta.resolve("../../tooling/check-boundaries.mjs"));
  const file = "packages/ai-pipeline/src/invariant-probe.ts";
  expect(analyzeSource(file, 'import "@medsuite/contracts";')).toEqual([]);
  for (const specifier of [
    "@medsuite/vault-store",
    "@medsuite/clinical-facts",
    "@medsuite/projections",
    "bun:sqlite",
  ]) {
    expect(analyzeSource(file, `import "${specifier}";`)).toEqual([
      expect.stringContaining(`Found '${specifier}'`),
    ]);
  }
});

test("INV-02 detects a structured value overwriting a manual note", async () => {
  const result = await verifyManualPrecedence(async (input) => {
    const output = await mergeScribeModel(input);
    if (!input.manual || !input.structured) return output;
    return { ...output, value: input.structured.value };
  });
  expect(result.counterexamples[0]).toMatchObject({ violation: "Wrong winning value" });
});

test("INV-03 detects a missing input coerced to false at Lean ingress", async () => {
  const result = await verifyTriStateMissing(({ fields, evaluateLean }) =>
    evaluateScoreModel({
      fields: Object.fromEntries(
        Object.entries(fields).map(([name, field]) => [
          name,
          field.state === "Missing"
            ? {
                state: "ExplicitlyDenied",
                evidence: { sourceKind: "manual_note", sourceId: "note" },
              }
            : field,
        ]),
      ),
      evaluateLean,
    }),
  );
  expect(result.counterexamples).toContainEqual(
    expect.objectContaining({
      violation: "Missing reached the Lean evaluator",
    }),
  );
});

test("INV-04 detects a de-identification bypass on an allowlisted route", async () => {
  const result = await verifyCloudZdrDeidentification((input, transport) =>
    wrapZdrModel(
      input.provider.kind === "cloud_zdr" ? { ...input, identifiers: [] } : input,
      transport,
    ),
  );
  expect(result.counterexamples[0]).toMatchObject({
    case: { label: "allowlisted", input: { path: "generate" } },
    violation: expect.stringContaining("Raw identifier crossed the cloud boundary"),
  });
});

test("INV-05 detects a blocking alert with the hard lock removed", async () => {
  const result = await verifyRxBlocking(async (input, issue) => {
    const output = await evaluateRxModel(input, issue);
    return { ...output, proposal: { ...output.proposal, blocked: false } };
  });
  expect(result.counterexamples).toContainEqual(
    expect.objectContaining({
      violation: "Blocking alert did not hard-lock the prescription",
    }),
  );
});
