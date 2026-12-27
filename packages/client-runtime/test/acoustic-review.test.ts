import { expect, test } from "bun:test";
import { Schema } from "effect";
import { Doc, XmlElement, XmlText } from "yjs";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { ScribeDecisionResult } from "@pluma/contracts/ai/scribe-decision";
import { TransportError } from "@pluma/contracts/errors";
import {
  AcousticUncertainty,
  type PendingReviewItem,
} from "@pluma/contracts/realtime/audio-stream";
import { yjsChildren } from "@pluma/realtime-sync/browser";
import {
  amendScribeReview,
  containsNormalizedText,
  openAudioReviewPoints,
  scribeSectionBlocks,
} from "../src/acoustic-review";
import {
  createScribeClaimReview,
  insertScribeDecision,
  noteReceiptIds,
  scribeClaimsMatchTranscripts,
  scribeSourceChangedMessage,
  syncedReceiptIds,
  transcriptSpeakerStamp,
  withheldScribeReceiptIds,
} from "../src/scribe-review";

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

test("insertScribeDecision refuses to duplicate a sentence already contained in an existing manual paragraph", () => {
  expect(containsNormalizedText("Nota prévia. Tosse seca.", "tosse   seca")).toBe(true);
  expect(containsNormalizedText("Sem edemaciado.", "edema")).toBe(false);
  expect(
    scribeSectionBlocks(
      { sections: { História: "Tosse seca." }, conflicts: [] },
      { evolução: "Nota prévia. Tosse seca." },
    ),
  ).toEqual([]);
  const time = "2026-05-08T12:00:00.000Z";
  const scope = { epoch: 1, choiceAt: time };
  const evidence = [
    {
      sourceKind: "audio_transcript" as const,
      sourceId: "turn-1",
      speaker: "patient" as const,
      sourceSnapshot: "1".repeat(64),
      excerpt: "Tosse seca.",
    },
  ];
  const draft = Schema.decodeUnknownSync(ScribeDraftProposal)({
    encounterId: crypto.randomUUID(),
    patientId: crypto.randomUUID(),
    proposalId: crypto.randomUUID(),
    generation: "model",
    createdAt: time,
    aiChoiceAt: time,
    sections: { História: "Tosse seca." },
    evidence: [],
    conflicts: [],
    grounding: {
      version: "scribe-claims-v1",
      claims: [
        {
          id: "c1",
          section: "História",
          status: "supported",
          basis: "literal",
          text: "Tosse seca.",
          evidence,
        },
      ],
      omitted: 0,
    },
  });
  const result = Schema.decodeUnknownSync(ScribeDecisionResult)({
    receipt: {
      id: crypto.randomUUID(),
      proposalId: draft.proposalId,
      consultationId: draft.encounterId,
      patientId: draft.patientId,
      actorId: "clinician",
      createdAt: time,
      generation: "model",
      configuredModel: null,
      policy: "scribe-claims-v1",
      evidenceDigest: "digest",
      noteSourceHead: "A".repeat(43),
      items: [
        {
          claimId: "c1",
          section: "História",
          action: "accept",
          support: "supported",
          proposedDigest: "1".repeat(64),
          insertion: { digest: "2".repeat(64), lines: 1 },
          evidence,
        },
      ],
      status: "draft_only",
    },
    replayed: false,
    insertions: [{ claimId: "c1", section: "História", text: "Tosse seca." }],
  });
  const doc = new Doc();
  try {
    doc
      .getXmlFragment("default")
      .push(
        yjsChildren([
          { type: "paragraph", content: [{ type: "text", text: "Nota prévia. Tosse seca." }] },
        ]),
      );
    expect(insertScribeDecision(doc, draft, result, {}, scope)).toBe(false);
    expect(noteReceiptIds(doc, scope)).toEqual([]);
  } finally {
    doc.destroy();
  }
});

test("in-flight speaker correction blocks insertion, syncedReceiptIds skips edited paragraphs, and withheld IDs are surfaced", async () => {
  const time = "2026-05-08T12:00:00.000Z";
  const evidence = [
    {
      sourceKind: "audio_transcript" as const,
      sourceId: "turn-1",
      speaker: "patient" as const,
      sourceSnapshot: "1".repeat(64),
      excerpt: "Tosse seca.",
    },
  ];
  const draft = Schema.decodeUnknownSync(ScribeDraftProposal)({
    encounterId: crypto.randomUUID(),
    patientId: crypto.randomUUID(),
    proposalId: crypto.randomUUID(),
    generation: "model",
    createdAt: time,
    aiChoiceAt: time,
    sections: { História: "Tosse seca." },
    evidence: [],
    conflicts: [],
    grounding: {
      version: "scribe-claims-v1",
      claims: [
        {
          id: "c1",
          section: "História",
          status: "supported",
          basis: "literal",
          text: "Tosse seca.",
          evidence,
        },
      ],
      omitted: 0,
    },
  });
  const result = Schema.decodeUnknownSync(ScribeDecisionResult)({
    receipt: {
      id: crypto.randomUUID(),
      proposalId: draft.proposalId,
      consultationId: draft.encounterId,
      patientId: draft.patientId,
      actorId: "clinician",
      createdAt: time,
      generation: "model",
      configuredModel: null,
      policy: "scribe-claims-v1",
      evidenceDigest: "digest",
      noteSourceHead: "A".repeat(43),
      items: [
        {
          claimId: "c1",
          section: "História",
          action: "accept",
          support: "supported",
          proposedDigest: "1".repeat(64),
          insertion: { digest: "2".repeat(64), lines: 1 },
          evidence,
        },
      ],
      status: "draft_only",
    },
    replayed: false,
    insertions: [{ claimId: "c1", section: "História", text: "Tosse seca." }],
  });

  const beforeTurn = {
    turnId: "turn-1",
    speaker: "patient" as const,
    diarizationReconciled: false,
    text: "Tosse seca.",
  };
  const afterTurn = { ...beforeTurn, speaker: "companion" as const, diarizationReconciled: true };
  expect(scribeClaimsMatchTranscripts(draft, [beforeTurn])).toBe(true);
  expect(scribeClaimsMatchTranscripts(draft, [afterTurn])).toBe(false);
  expect(transcriptSpeakerStamp([beforeTurn])).not.toBe(
    transcriptSpeakerStamp([{ ...beforeTurn, diarizationReconciled: true }]),
  );

  let speaker: "patient" | "companion" = "patient";
  let inserted = 0;
  const review = createScribeClaimReview(draft);
  review.choose("c1", { claimId: "c1", action: "accept" });
  await review.submit({
    newId: () => crypto.randomUUID(),
    destination: {
      current: () => true,
      insert: () => {
        inserted++;
        return true;
      },
    },
    authorize: async () => {
      const current = [{ ...beforeTurn, speaker }];
      if (!scribeClaimsMatchTranscripts(draft, current))
        throw new TransportError({ status: 409, message: scribeSourceChangedMessage });
      return true;
    },
    decide: async () => {
      // Simulate speaker correction committed while decideScribe was in flight.
      speaker = "companion";
      return result;
    },
  });
  expect(inserted).toBe(0);
  expect(review.getSnapshot()).toMatchObject({
    kind: "receipt",
    message: scribeSourceChangedMessage,
  });

  // Synced receipt recovery finds untainted paragraphs on a fresh Doc, while rejecting locally edited ones.
  const scope = { epoch: 1, choiceAt: time };
  const doc = new Doc();
  const reopened = new Doc();
  try {
    expect(insertScribeDecision(doc, draft, result, {}, scope)).toBe(true);
    const paragraph = doc.getXmlFragment("default").get(1);
    if (!(paragraph instanceof XmlElement)) throw new Error("Expected tagged paragraph");
    const cloned = new XmlElement("paragraph");
    cloned.setAttribute("scribeDecisionId", result.receipt.id);
    cloned.setAttribute("scribeClaimId", "c1");
    const clonedText = new XmlText();
    clonedText.insert(0, "Tosse seca.");
    cloned.insert(0, [clonedText]);
    reopened.getXmlFragment("default").push([cloned]);
    expect(noteReceiptIds(reopened, scope)).toEqual([]);
    expect(syncedReceiptIds(reopened, scope)).toEqual([result.receipt.id]);
    const text = paragraph.get(0);
    if (!(text instanceof XmlText)) throw new Error("Expected XmlText");
    text.delete(0, 1);
    expect(noteReceiptIds(doc, scope)).toEqual([]);
    expect(syncedReceiptIds(doc, scope)).toEqual([]);
  } finally {
    doc.destroy();
    reopened.destroy();
  }

  expect(withheldScribeReceiptIds(["r1", "r2"], ["r1"])).toEqual(["r2"]);
  expect(withheldScribeReceiptIds(["r1"], ["r1"])).toEqual([]);
});
