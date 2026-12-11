import { expect, test } from "bun:test";
import { Schema } from "effect";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import {
  AcousticUncertainty,
  type PendingReviewItem,
} from "@pluma/contracts/realtime/audio-stream";
import { amendScribeReview, openAudioReviewPoints } from "../src/acoustic-review";

test("audio review retains ambiguous prose for regeneration and updates only the linked section and occurrence", () => {
  const entry: PendingReviewItem = {
    uncertaintyId: "u-1",
    targetDomain: "anamnesis",
    targetPath: "Motivo",
    clinicalImpact: "medium",
    reason: "Alteração de polaridade.",
  };
  const original = "🙂 segura; segura.";
  const draft = Schema.decodeUnknownSync(ScribeDraftProposal)({
    proposalId: "proposal",
    encounterId: "encounter",
    patientId: "patient",
    generation: "model",
    createdAt: "2026-05-08T18:20:00Z",
    sections: { Motivo: original, Nota: "Paciente segura." },
    conflicts: [],
    evidence: [],
    pendingReview: [entry],
  });
  const point = Schema.decodeUnknownSync(AcousticUncertainty)({
    id: "u-1",
    kind: "substitution",
    surfaceText: "segura",
    alternatives: [{ text: "insegura", supportCount: 1, beamSize: 4, deltaScore: 0.05 }],
    startMs: 900,
    endMs: 1150,
    startChar: 10,
    endChar: 16,
    wordConfidence: 0.4,
    triggerReasons: ["beam_with_hesitation"],
  });
  expect(openAudioReviewPoints([{ uncertainties: [point] }], [])).toBeEmpty();
  expect(
    openAudioReviewPoints([{ uncertainties: [{ ...point, promoted: true }] }], []).map(
      ({ id }) => id,
    ),
  ).toEqual(["u-1"]);
  const chosen = { ...point, status: "replaced_with_alternative" as const, chosenText: "insegura" };
  expect(openAudioReviewPoints([{ uncertainties: [chosen] }], [entry])).toBeEmpty();
  expect(amendScribeReview(draft, chosen)).toBeUndefined();
  expect(amendScribeReview(draft, chosen, original)).toMatchObject({
    sections: { Motivo: "🙂 segura; insegura.", Nota: "Paciente segura." },
    pendingReview: [],
  });
  const omission = {
    ...point,
    kind: "deletion" as const,
    surfaceText: "",
    startChar: 0,
    endChar: 0,
    chosenText: "Não",
    status: "edited_manual" as const,
  };
  expect(
    amendScribeReview(
      { ...draft, sections: { Motivo: "Consigo dormir." } },
      omission,
      "Consigo dormir.",
    )?.sections["Motivo"],
  ).toBe("Não Consigo dormir.");
});
