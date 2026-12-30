import { expect, test } from "bun:test";
import replay from "../../quality/fixtures/transcription/pt-br-text-replay.json";
import { evaluateTranscriptReplay } from "./transcript-ptbr";

test("PT-BR replay measures annotated slots in order, preserving attribution, abstention, omissions and timing", () => {
  const result = evaluateTranscriptReplay(replay);
  expect(result).toMatchObject({
    acousticAsrMeasured: false,
    clock: "fixture",
    cases: 8,
    families: 8,
    finalization: { n: 13, p50Ms: 110, p95Ms: 132 },
    afterFinal: { n: 0, p50Ms: null, p95Ms: null },
    turns: {
      extra: 1,
      missing: 1,
      unknownRole: 1,
      roleMismatches: 2,
      extraTokensInUnmatchedTurns: 3,
    },
  });
  expect(result.criticalSlots.negation).toMatchObject({ omitted: 2, abstained: 1, exact: 2 });
  expect(result.criticalSlots.unit).toMatchObject({ substituted: 1 });
  expect(result.criticalSlots.amount).toMatchObject({ substituted: 2 });
  expect(result.criticalSlots.comparator).toMatchObject({ omitted: 1, exact: 1 });
  expect(result.annotatedSlotAlerts.truePositive).toBe(1);
  expect(result.wordErrors.microWer).toBeGreaterThan(0);
  expect(result.wordErrors.cpReferenceWords).toBeLessThan(result.wordErrors.words);
});

test("stage timing and alert denominators do not manufacture scores for unobserved labels", () => {
  const first = {
    turnId: "t",
    speaker: "patient",
    speakerId: "s",
    text: "Nega dor",
    endedAtMs: 300,
    slots: [{ category: "negation", quote: "Nega", occurrence: 0 }],
  };
  const event = {
    turnId: "t",
    speaker: "unknown",
    speakerId: null,
    text: "Dor",
    confidence: null,
    finalAtMs: 340,
    availableAtMs: 600,
    alerts: [{ from: 0, to: 0 }],
    abstained: false,
  };
  const item = {
    caseId: "q",
    family: "f",
    condition: "ruído anotado",
    reference: [first],
    observed: [event],
  };
  const report = evaluateTranscriptReplay({
    version: 1,
    stage: "refined",
    clock: "fixture",
    cases: [item],
  });
  expect(report).toMatchObject({
    criticalSlots: { negation: { references: 1, omitted: 1 } },
    annotatedSlotAlerts: { truePositive: 1, precision: 1, recall: 1 },
    turns: { roleErrorRate: null },
    finalization: { p95Ms: 40 },
    afterFinal: { p50Ms: 260 },
    wordErrors: { cpWer: null },
  });
  expect(() =>
    evaluateTranscriptReplay({ version: 1, stage: "final", clock: "fixture", cases: [item] }),
  ).toThrow("Ordem temporal");
  expect(() =>
    evaluateTranscriptReplay({
      version: 1,
      stage: "reviewed",
      clock: "fixture",
      cases: [{ ...item, observed: [event, event] }],
    }),
  ).toThrow("duplicado");
  expect(() =>
    evaluateTranscriptReplay({
      version: 1,
      stage: "refined",
      clock: "fixture",
      cases: [
        {
          ...item,
          reference: [
            { ...first, slots: [{ category: "negation", quote: "nega", occurrence: 1 }] },
          ],
        },
      ],
    }),
  ).toThrow("ausente");

  // Adjacent filler words ("é né") do not distort slot alignment.
  const adjacent = evaluateTranscriptReplay({
    version: 1,
    stage: "final",
    clock: "fixture",
    cases: [
      {
        caseId: "fillers",
        family: "f",
        condition: "fillers adjacentes",
        reference: [
          {
            turnId: "t1",
            speaker: "patient",
            speakerId: "s",
            text: "é né nega febre",
            endedAtMs: 100,
            slots: [{ category: "negation", quote: "nega", occurrence: 0 }],
          },
        ],
        observed: [
          {
            turnId: "t1",
            speaker: "patient",
            speakerId: "s",
            text: "nega febre",
            confidence: 0.99,
            finalAtMs: 150,
            availableAtMs: 150,
            alerts: [],
            abstained: false,
          },
        ],
      },
    ],
  });
  expect(adjacent.criticalSlots.negation).toMatchObject({ references: 1, exact: 1, omitted: 0 });
});
