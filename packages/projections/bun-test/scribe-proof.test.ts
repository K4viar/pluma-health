import { expect, test } from "bun:test";
import type { ScribeDecisionReceipt } from "@pluma/contracts/ai/scribe-decision";
import { provesScribeRecording, scribeTextDigest } from "../src/scribe-proof";

const selected = (claimId: string, text: string, action: "accept" | "edit") => ({
  claimId,
  section: "História",
  action,
  support: "supported" as const,
  proposedDigest: scribeTextDigest(text),
  insertion: { digest: scribeTextDigest(text), lines: 1 },
  evidence: [],
});

test("only unique, newly written and exactly marked clinician-reviewed text can prove Scribe use", () => {
  const id = crypto.randomUUID(),
    one = "Refere cefaleia.",
    two = "Sem náusea.";
  const receipt: ScribeDecisionReceipt = {
    id,
    proposalId: crypto.randomUUID(),
    consultationId: crypto.randomUUID(),
    patientId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    generation: "model",
    configuredModel: null,
    policy: "scribe-claims-v1",
    actorId: "synthetic",
    evidenceDigest: "synthetic",
    noteSourceHead: "a".repeat(43),
    status: "draft_only",
    items: [
      selected("a", one, "accept"),
      selected("b", two, "edit"),
      {
        ...selected("c", "Não aceita.", "edit"),
        action: "reject",
        insertion: null,
      },
    ],
  };
  const p = (text: string, claimId?: string, decision = id, type = "paragraph") => ({
    type,
    attrs:
      type === "heading"
        ? { level: 2 }
        : claimId
          ? { scribeClaimId: claimId, scribeDecisionId: decision }
          : {},
    content: [{ type: "text", text }],
  });
  const doc = (...content: ReturnType<typeof p>[]) => ({ type: "doc", content });
  const a = p(one, "a"),
    b = p(two, "b");
  const heading = p("História", undefined, id, "heading");
  const wrong = p("Plano", undefined, id, "heading");
  const note = (...content: ReturnType<typeof p>[]) => doc(heading, ...content);
  const check = (before: ReturnType<typeof doc>, after: ReturnType<typeof doc>) =>
    provesScribeRecording(receipt, before, after);
  expect(check(doc(), note(a, b))).toBe(true);
  expect(check(doc(), doc(a, b))).toBe(false);
  expect(check(doc(), doc(wrong, a, b))).toBe(false);
  expect(check(doc(), note(a, wrong, b))).toBe(false);
  expect(check(doc(), doc({ ...heading, attrs: { level: 3 } }, a, b))).toBe(false);
  for (const after of [
    note(a),
    note(b, a),
    note(p(one), b),
    note(a, p(two)),
    note(a, b, p(one)),
    note(a, p(two, "a")),
    note(p(one, "a", crypto.randomUUID()), b),
    note(a, p(two + "?", "b")),
    note(a, b, p("Não aceita.", "c")),
    note(a, b, p("Fragmento: " + one)),
  ])
    expect(check(doc(), after)).toBe(false);
  for (const before of [
    doc(p(one)),
    doc(p("Nota anterior: " + one)),
    doc(p(two, undefined, id, "heading")),
    doc(p("Texto diferente", "a")),
  ])
    expect(check(before, note(a, b))).toBe(false);
});
