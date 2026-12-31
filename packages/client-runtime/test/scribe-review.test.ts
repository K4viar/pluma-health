import { scribeSectionBlocks } from "../src/acoustic-review";
import { expect, test } from "bun:test";
import { TransportError } from "@pluma/contracts/errors";
import { Schema } from "effect";
import { Doc, XmlElement, XmlText } from "yjs";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { ScribeDecisionResult } from "@pluma/contracts/ai/scribe-decision";
import { richTextToPlainText } from "@pluma/shared/rich-text";
import { readYjsNote, yjsChildren } from "@pluma/realtime-sync/browser";
import {
  claimEvidenceLabel,
  createScribeClaimReview,
  insertScribeDecision,
  noteReceiptIds,
  scribeNoteVersion,
  scribeReviewHistory,
} from "../src/scribe-review";

function setup(section = "História") {
  const time = "2026-05-08T12:00:00.000Z";
  const grant = { epoch: 1, choiceAt: time };
  const evidence = [
    {
      sourceKind: "audio_transcript",
      sourceId: "turn-1",
      sourceSnapshot: "1".repeat(64),
      excerpt: "Texto de teste.",
    },
  ];
  const draft = Schema.decodeUnknownSync(ScribeDraftProposal)({
    encounterId: crypto.randomUUID(),
    patientId: crypto.randomUUID(),
    proposalId: crypto.randomUUID(),
    generation: "model",
    createdAt: time,
    aiChoiceAt: time,
    sections: { [section]: "Conteúdo legado que nunca deve ser inserido." },
    evidence: [],
    conflicts: [],
    grounding: {
      version: "scribe-claims-v1",
      claims: [
        {
          id: "s",
          section,
          status: "supported",
          basis: "literal",
          text: "Texto de teste.",
          evidence,
        },
        {
          id: "h",
          section,
          status: "held",
          reason: "no_citation",
          text: "Afirmação sem suporte.",
          evidence: [],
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
          claimId: "s",
          section,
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
    insertions: [{ claimId: "s", section, text: "Texto de teste." }],
  });
  return { draft, grant, result };
}
test("late decision or changed grant never reaches the editor, and a lost ACK retries the identical intent without insertion", async () => {
  const { draft, result } = setup();
  for (const scenario of ["unmounted", "changed", "retry"] as const) {
    const review = createScribeClaimReview(draft);
    review.choose("h", { claimId: "h", action: "edit", text: "Outra autoria" });
    expect(review.getSnapshot()).toEqual({ kind: "choose", choices: [] });
    review.choose("s", { claimId: "s", action: "accept" });
    const held = Promise.withResolvers<typeof result>();
    const entered = Promise.withResolvers<void>();
    let inserted = 0,
      valid = true,
      firstId = "";
    const options = {
      newId: () => crypto.randomUUID(),
      destination: {
        current: () => valid,
        insert: () => {
          inserted++;
          return true;
        },
      },
      authorize: async () => true,
    };
    const pending = review.submit({
      ...options,
      decide: async (c) => {
        firstId = c.requestId;
        entered.resolve();
        return held.promise;
      },
    });
    await entered.promise;
    if (scenario === "unmounted") review.cancel();
    if (scenario === "changed") valid = false;
    if (scenario === "retry") held.reject(new Error("Resposta não recebida"));
    else held.resolve(result);
    await pending;
    if (scenario === "retry") {
      review.choose("s", undefined);
      await review.submit({
        ...options,
        decide: async (c) => {
          expect(c.requestId).toBe(firstId);
          expect(c.decisions).toEqual([{ claimId: "s", action: "accept" }]);
          return { ...result, replayed: true, insertions: [] };
        },
      });
      expect(review.getSnapshot()).toMatchObject({
        kind: "receipt",
        message: "Decisão anterior recuperada. O texto não foi reaplicado.",
      });
    }
    expect(inserted).toBe(0);
  }
});
test("draft application does not replace manual content, reinsert a duplicate, or credit edited and retyped bytes", () => {
  const { draft, result, grant } = setup();
  const doc = new Doc();
  try {
    const root = doc.getXmlFragment("default");
    root.push(
      yjsChildren([
        {
          type: "paragraph",
          content: [{ type: "text", text: "Texto manual.", marks: [{ type: "bold" }] }],
        },
      ]),
    );
    expect(insertScribeDecision(doc, draft, result, { História: "Texto manual." }, grant)).toBe(
      false,
    );
    expect(noteReceiptIds(doc, grant)).toEqual([]);
    expect(insertScribeDecision(doc, draft, result, {}, grant)).toBe(true);
    expect(richTextToPlainText(readYjsNote(doc))).toBe("Texto manual.\nHistória\nTexto de teste.");
    expect(insertScribeDecision(doc, draft, result, {}, grant)).toBe(false);
    expect(noteReceiptIds(doc, grant)).toEqual([result.receipt.id]);

    const saved = root.get(2);
    expect(saved).toBeInstanceOf(XmlElement);
    if (!(saved instanceof XmlElement)) throw Error("Missing inserted paragraph");
    expect(saved.getAttributes()).toMatchObject({
      scribeClaimId: "s",
      scribeDecisionId: result.receipt.id,
    });
    const text = saved.get(0);
    if (!(text instanceof XmlText)) throw Error("Missing inserted text");
    text.delete(0, text.length);
    text.insert(0, "Texto de teste.");
    expect(noteReceiptIds(doc, grant)).toEqual([]);
  } finally {
    doc.destroy();
  }
});
test("semantic insertion replaces only the original placeholder and does not attribute an entire mixed paragraph", () => {
  const uuid = crypto.randomUUID(),
    field = {
      type: "clinicalTemplateField",
      attrs: { id: uuid, label: "Queixa", instruction: "Leia o relato" },
    };
  const { draft, result, grant } = setup("Queixa [campo:" + uuid + "]");
  const doc = new Doc();
  try {
    const root = doc.getXmlFragment("default");
    root.push(
      yjsChildren([
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Manual. ", marks: [{ type: "bold" }] },
            field,
            { type: "text", text: " Sufixo." },
          ],
        },
      ]),
    );
    expect(insertScribeDecision(doc, draft, result, {}, grant)).toBe(true);
    expect(readYjsNote(doc).content[0]).toMatchObject({
      content: [
        { text: "Manual. ", marks: [{ type: "bold" }] },
        { text: "Texto de teste." },
        { text: " Sufixo." },
      ],
    });
    expect(noteReceiptIds(doc, grant)).toEqual([]);
    const before = scribeNoteVersion(doc, {});
    expect(
      insertScribeDecision(
        doc,
        draft,
        { ...result, receipt: { ...result.receipt, id: crypto.randomUUID() } },
        {},
        grant,
      ),
    ).toBe(false);
    expect(scribeNoteVersion(doc, {})).toBe(before);
  } finally {
    doc.destroy();
  }
});

test("durable Scribe history never mistakes generation or draft acceptance for recording and isolates chart scope", () => {
  const { draft, result } = setup();
  const other = crypto.randomUUID();
  const r = result.receipt;
  const g = {
    id: draft.proposalId,
    patientId: r.patientId,
    consultationId: r.consultationId,
    actorId: r.actorId,
    createdAt: r.createdAt,
    generation: r.generation,
    configuredModel: r.configuredModel,
    noteSourceHead: r.noteSourceHead,
    evidenceDigest: r.evidenceDigest,
    claimCount: 2,
  };
  const history = {
    generations: [g, { ...g, id: "unreviewed" }, { ...g, id: "foreign", patientId: other }],
    receipts: [r, { ...r, id: "different", consultationId: other }],
  };
  const rows = scribeReviewHistory(history, r.patientId, r.consultationId);
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.id === "unreviewed")?.decision).toBeNull();
  const reviewed = rows.find((row) => row.id === r.id)?.decision;
  expect(reviewed).toMatchObject({ accepted: 1, edited: 0, rejected: 0, recordedAt: undefined });
  expect(reviewed?.status).toContain("não confirmada");
});

test("a clinician correction and an original transcript can share the turn without attributing the correction to the patient", () => {
  const turn = { sourceId: "synthetic-turn", speaker: "patient" as const, timestampMs: 1250 };
  const corrected = {
    ...turn,
    sourceKind: "clinician_input" as const,
    excerpt: "Palavra revisada.",
    sourceSnapshot: "a".repeat(64),
  };
  const original = {
    ...turn,
    sourceKind: "audio_transcript" as const,
    excerpt: "Palavra original.",
    sourceSnapshot: "b".repeat(64),
  };
  expect(claimEvidenceLabel(corrected)).toBe("Entrada do profissional · 0:01");
  expect(claimEvidenceLabel(original)).toBe("Transcrição · Falante: paciente · 0:01");
});

test("a stale proposal cannot retry a rejected command or apply it to the latest note", async () => {
  const { draft } = setup();
  const review = createScribeClaimReview(draft);
  let calls = 0;
  review.choose("s", { claimId: "s", action: "accept" });
  const options = {
    newId: () => crypto.randomUUID(),
    destination: {
      current: () => true,
      insert: () => {
        throw new Error("unexpected insert");
      },
    },
    authorize: async () => true,
    decide: async () => {
      calls++;
      throw new TransportError({ status: 409, message: "A proposta mudou." });
    },
  };
  await review.submit(options);
  expect(review.getSnapshot().kind).toBe("stale");
  await review.submit(options);
  expect(calls).toBe(1);
});

test("Scribe insertion excludes conflicts, current manual values, and empty sections", () => {
  const proposal = {
    sections: {
      Avaliação: "Dor abdominal",
      " Evolução ": "Texto manual já presente",
      Nota: "Texto manual já presente",
      Conduta: "Conduta antiga",
      Antecedentes: "  Seção revisada\nTexto manual já presente\nSegunda linha  ",
      Observações: " ",
    },
    conflicts: [
      {
        field: "avaliacao",
        manualValue: "Dor abdominal",
        competingSource: "audio_transcript" as const,
        competingValue: "Dor lombar",
        resolution: "kept_manual" as const,
        evidence: { sourceKind: "audio_transcript" as const, sourceId: "turn-1" },
      },
    ],
  };
  const manual = { evolução: "Texto manual já presente", conduta: "Conduta atual" };
  expect(scribeSectionBlocks(proposal, manual)).toEqual([
    { title: "Antecedentes", paragraphs: ["Seção revisada", "Segunda linha"] },
  ]);
});
