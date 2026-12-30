import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Effect } from "effect";
import { generateSemanticFields, type SemanticSource } from "../src/semantic-fields";
import { selectDraftEvidence } from "../src/draft-retrieval";

const manual: SemanticSource = {
  title: "Conduta",
  text: "Losartana cinquenta miligramas; retorno em quatorze dias.",
  ref: {
    sourceKind: "manual_note",
    sourceId: "note",
    excerpt: "Losartana cinquenta miligramas; retorno em quatorze dias.",
  },
};
const audio: SemanticSource = {
  title: "Áudio",
  text: 'Losartana <amb id="a" alt="50|100">100</amb> mg.',
  ref: { sourceKind: "audio_transcript", sourceId: "turn", excerpt: "Losartana 100 mg." },
  uncertaintyIds: ["a"],
};
const fields = [
  { key: "dose", label: "Medicamento", instruction: "Dose registrada" },
  { key: "return", label: "Retorno", instruction: "Prazo" },
  { key: "allergy", label: "Alergia", instruction: "Alergia documentada" },
];
function modelFor(draft: unknown, verified: unknown, rechecked?: unknown) {
  let calls = 0;
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const serialized = JSON.stringify(prompt);
      expect(serialized).toContain("Losartana cinquenta miligramas");
      if (calls < 2) expect(serialized).toContain("audio_transcript");
      else expect(serialized).not.toContain("Losartana 100 mg.");
      const value = [draft, verified, rechecked][calls++];
      return {
        content: [{ type: "text", text: JSON.stringify(value) }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 10, text: 10, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}
const field = (
  id: number,
  text: string,
  sources: number[],
  status = "filled",
  conflicts: unknown[] = [],
  uncertainties: string[] = [],
) => ({
  id,
  text,
  sources,
  status,
  fulfillment: status === "filled" ? "complete" : "absent",
  reason: "Revisado",
  conflicts,
  uncertainties,
});
test("single-pass experiment retains fail-closed citation checks and empty templates require no inference", async () => {
  const model = modelFor(
    {
      fields: [
        field(1, "Losartana 50 mg.", [99]),
        field(2, "Retorno em 14 dias.", [1]),
        field(3, "", [], "missing"),
      ],
    },
    undefined,
  );
  expect(
    await Effect.runPromise(generateSemanticFields(model, { fields: [], sources: [manual] })),
  ).toEqual([]);
  expect(model.doGenerateCalls).toHaveLength(0);
  const result = await Effect.runPromise(
    generateSemanticFields(model, {
      fields,
      sources: [manual, audio],
      experimentalSinglePass: true,
    }),
  );
  expect(result.map((item) => [item.status, item.text])).toEqual([
    ["uncertain", ""],
    ["filled", "Retorno em 14 dias."],
    ["missing", ""],
  ]);
  expect(model.doGenerateCalls).toHaveLength(1);
});
test("targeted draft retains manual evidence and original IDs; verifier still sees all sources", async () => {
  const target: SemanticSource = {
    title: "Resultado",
    text: "Potássio 4,2 mmol/L",
    ref: { sourceKind: "lab_result", sourceId: "potassium", excerpt: "Potássio 4,2 mmol/L" },
  };
  const irrelevant: SemanticSource[] = Array.from({ length: 24 }, (_, i) => ({
    title: "Resultado",
    text: `Hemoglobina ${12 + i / 10} g/dL; registro ${i}`,
    ref: {
      sourceKind: "lab_result",
      sourceId: `lab-${i}`,
      excerpt: `Hemoglobina ${12 + i / 10} g/dL; registro ${i}`,
    },
  }));
  const sources = [manual, ...irrelevant.slice(0, 8), target, ...irrelevant.slice(8), audio];
  const selected = selectDraftEvidence(
    sources.map((s) => ({ text: s.text, title: s.title, mandatory: s === manual || s === audio })),
    ["Potássio"],
  );
  expect(selected).toContain(0);
  expect(selected).toContain(9);
  expect(selected).toContain(sources.length - 1);
  expect(selected.length).toBeLessThan(sources.length);
  expect(selectDraftEvidence(sources, ["Pneumotórax"])).toHaveLength(sources.length);
  const model = modelFor({ fields: [] }, { fields: [field(1, "Potássio 4,2 mmol/L.", [10])] });
  const result = await Effect.runPromise(
    generateSemanticFields(model, {
      fields: [{ key: "potassium", label: "Potássio", instruction: "Potássio" }],
      sources,
      experimentalDraftRetrieval: true,
    }),
  );
  expect(result[0]?.sources).toEqual([target]);
  expect(result[0]?.status).toBe("filled");
  const draft = JSON.stringify(model.doGenerateCalls[0]?.prompt);
  const verification = JSON.stringify(model.doGenerateCalls[1]?.prompt);
  expect(draft).not.toContain(irrelevant[20]!.text);
  expect(draft).toContain(target.text);
  for (const source of sources)
    expect(verification).toContain(
      JSON.stringify(source.text).slice(1, -1).replaceAll("\\", "\\\\").replaceAll('"', '\\"'),
    );
});

test("semantic verification restores omitted facts and keeps numeric paraphrases instead of deleting clauses", async () => {
  const model = modelFor(
    { fields: [{ id: 1, status: "filled", text: "Losartana 100 mg.", sources: [2] }] },
    {
      fields: [
        field(1, "Losartana 50 mg.", [1], "filled", [{ preferred: 1, competing: 2 }]),
        field(2, "Retorno em 14 dias.", [1]),
        field(3, "", [], "missing"),
      ],
    },
  );
  const result = await Effect.runPromise(
    generateSemanticFields(model, { fields, sources: [audio, manual] }),
  );
  expect(result.map((x) => [x.status, x.text])).toEqual([
    ["filled", "Losartana 50 mg."],
    ["filled", "Retorno em 14 dias."],
    ["missing", ""],
  ]);
  expect(result[0]?.sources).toEqual([manual]);
  expect(result[0]?.conflicts).toEqual([{ preferred: manual, competing: audio }]);
});
test("invalid citations, competing lower-priority sources and unresolved uncertainty cannot fill fields", async () => {
  const model = modelFor(
    { fields: [] },
    {
      fields: [
        field(1, "Losartana 100 mg.", [2], "filled", [{ preferred: 2, competing: 1 }]),
        field(2, "Retorno em 14 dias.", [99]),
        field(3, "Alergia não registrada.", [2], "filled", [], ["a"]),
      ],
    },
  );
  const result = await Effect.runPromise(
    generateSemanticFields(model, { fields, sources: [manual, audio] }),
  );
  expect(result.map((x) => [x.status, x.text])).toEqual([
    ["conflicting", ""],
    ["uncertain", ""],
    ["uncertain", ""],
  ]);
  expect(result[2]?.uncertainties).toEqual(["a"]);
});

test("documentary recheck recovers a confirmed field without relying on ambiguous audio", async () => {
  const model = modelFor(
    { fields: [field(1, "Losartana 50 mg.", [1])] },
    {
      fields: [
        field(1, "Losartana 50 mg.", [1, 2], "filled", [], ["a"]),
        field(2, "Retorno em 14 dias.", [1]),
        field(3, "", [], "missing"),
      ],
    },
    { fields: [field(1, "Losartana 50 mg.", [1])] },
  );
  const result = await Effect.runPromise(
    generateSemanticFields(model, { fields, sources: [manual, audio] }),
  );
  expect(result.map((r) => [r.status, r.text])).toEqual([
    ["filled", "Losartana 50 mg."],
    ["filled", "Retorno em 14 dias."],
    ["missing", ""],
  ]);
  expect(result[0]?.sources).toEqual([manual]);
  expect(result[0]?.uncertainties).toEqual([]);
  expect(audio.uncertaintyIds).toEqual(["a"]);
});
test("documentary recheck cannot use excluded audio or fill a field without manual evidence", async () => {
  const model = modelFor(
    { fields: [] },
    {
      fields: [
        field(1, "", [1, 2], "uncertain", [], ["a"]),
        field(2, "", [1], "missing"),
        field(3, "", [1], "missing"),
      ],
    },
    { fields: [field(1, "Losartana 100 mg.", [2])] },
  );
  const result = await Effect.runPromise(
    generateSemanticFields(model, { fields, sources: [manual, audio] }),
  );
  expect(result[0]?.status).toBe("uncertain");
  expect(result[0]?.text).toBe("");
});

test("documentary recheck accepts a valid authority conflict even when verifier labels the field conflicting", async () => {
  const model = modelFor(
    { fields: [field(1, "Losartana 50 mg.", [1])] },
    {
      fields: [
        field(1, "", [1, 2], "conflicting", [{ preferred: 1, competing: 2 }], ["a"]),
        field(2, "Retorno em 14 dias.", [1]),
        field(3, "", [], "missing"),
      ],
    },
    { fields: [field(1, "Losartana 50 mg.", [1])] },
  );
  const result = await Effect.runPromise(
    generateSemanticFields(model, { fields, sources: [manual, audio] }),
  );
  expect(result[0]?.status).toBe("filled");
  expect(result[0]?.text).toBe("Losartana 50 mg.");
  expect(result[0]?.uncertainties).toEqual([]);
  expect(model.doGenerateCalls).toHaveLength(3);
});

test("documentary recheck does not erase same-authority disagreements", async () => {
  const other: SemanticSource = {
    title: "Outra nota",
    text: "Losartana 100 mg.",
    ref: { sourceKind: "manual_note", sourceId: "other-note", excerpt: "Losartana 100 mg." },
  };
  const model = modelFor(
    { fields: [] },
    {
      fields: [
        field(1, "", [1, 2, 3], "conflicting", [{ preferred: 1, competing: 2 }], ["a"]),
        field(2, "", [], "missing"),
        field(3, "", [], "missing"),
      ],
    },
  );
  const result = await Effect.runPromise(
    generateSemanticFields(model, { fields, sources: [manual, other, audio] }),
  );
  expect(result[0]?.status).toBe("conflicting");
  expect(result[0]?.text).toBe("");
  expect(model.doGenerateCalls).toHaveLength(2);
});

test("semantic fulfillment cannot mark absent or unrelated information as filled", async () => {
  const model = modelFor(
    { fields: [] },
    {
      fields: [
        { ...field(1, "Medicação não registrada.", [1]), fulfillment: "absent" },
        { ...field(2, "Losartana 50 mg.", [1]), fulfillment: "unrelated" },
        field(3, "", [], "missing"),
      ],
    },
  );
  const result = await Effect.runPromise(
    generateSemanticFields(model, { fields, sources: [manual, audio] }),
  );
  expect(result.map((r) => [r.status, r.text])).toEqual([
    ["missing", ""],
    ["missing", ""],
    ["missing", ""],
  ]);
});

test("typed fields render verified measurements and reject status masquerading as results", async () => {
  const model = modelFor(
    { fields: [] },
    {
      fields: [
        {
          ...field(1, "Losartana 999 mg.", [1]),
          observedKind: "measurement",
          typedValue: { kind: "measurement", measurements: [{ value: 50, unit: "mg" }] },
        },
        {
          ...field(2, "Não realizado", [1]),
          observedKind: "status",
          typedValue: { kind: "status", value: "Não realizado" },
        },
        {
          ...field(3, "Não realizado", [1]),
          observedKind: "status",
          typedValue: { kind: "status", value: "Não realizado" },
        },
      ],
    },
  );
  const result = await Effect.runPromise(
    generateSemanticFields(model, {
      fields: [
        { ...fields[0]!, kind: "measurement" },
        { ...fields[1]!, kind: "result" },
        { ...fields[2]!, kind: "status" },
      ],
      sources: [manual, audio],
    }),
  );
  expect(result[0]).toMatchObject({
    status: "filled",
    text: "50 mg",
    value: { kind: "measurement", measurements: [{ value: 50, unit: "mg" }] },
  });
  expect(result[1]).toMatchObject({ status: "missing", text: "" });
  expect(result[2]).toMatchObject({ status: "filled", text: "Não realizado" });
});

test("semantic draft and verification share an exact prefix and tolerate null typedValue without weakening fail-closed checks", async () => {
  const model = modelFor(
    {
      fields: [
        { id: 1, status: "filled", text: "50 mg", sources: [1] },
        { id: 2, status: "filled", text: "Retorno em 14 dias.", sources: [1] },
        { id: 3, status: "missing", text: "", sources: [] },
      ],
    },
    {
      fields: [
        {
          ...field(1, "Losartana 50 mg.", [1]),
          observedKind: "measurement",
          typedValue: null,
        },
        {
          ...field(2, "Retorno em 14 dias.", [1]),
          observedKind: null,
          typedValue: {},
        },
        {
          ...field(3, "", [], "missing"),
          observedKind: "absent",
          typedValue: null,
        },
      ],
    },
  );
  const result = await Effect.runPromise(
    generateSemanticFields(model, {
      fields: [
        { ...fields[0]!, kind: "measurement" },
        fields[1]!,
        { ...fields[2]!, kind: "status" },
      ],
      sources: [manual, audio],
    }),
  );
  // Typed measurement with null typedValue still fails closed to missing, while untyped & missing
  // fields with null/{} typedValue no longer crash the whole verification pass.
  expect(result[0]).toMatchObject({ status: "missing", text: "" });
  expect(result[1]).toMatchObject({ status: "filled", text: "Retorno em 14 dias." });
  expect(result[2]).toMatchObject({ status: "missing", text: "" });
  const [draftCall, verifyCall] = model.doGenerateCalls;
  expect(draftCall?.prompt[0]).toEqual(verifyCall?.prompt[0]);
  expect(draftCall?.responseFormat).toEqual(verifyCall?.responseFormat);
  const draftUser =
    draftCall?.prompt[1]?.role === "user" && draftCall.prompt[1].content[0]?.type === "text"
      ? draftCall.prompt[1].content[0].text
      : "";
  const verifyUser =
    verifyCall?.prompt[1]?.role === "user" && verifyCall.prompt[1].content[0]?.type === "text"
      ? verifyCall.prompt[1].content[0].text
      : "";
  const draftPrefix = draftUser.slice(0, draftUser.indexOf(',"etapa":'));
  expect(draftPrefix.length).toBeGreaterThan(100);
  expect(verifyUser.startsWith(draftPrefix + ',"etapa":"verificacao",')).toBe(true);
});

test("semantic verification defaults omitted conflicts/uncertainties, retries malformed non-empty typedValue, and survives draft failure", async () => {
  const omittedOptionals = modelFor(
    { fields: [{ id: 1, status: "filled", text: "Losartana 50 mg.", sources: [1] }] },
    {
      fields: [
        {
          id: 1,
          status: "filled",
          text: "Losartana 50 mg.",
          sources: [1],
          fulfillment: "complete",
          reason: "OK",
        },
        {
          id: 2,
          status: "filled",
          text: "Retorno em 14 dias.",
          sources: [1],
          fulfillment: "complete",
          reason: "OK",
        },
        {
          id: 3,
          status: "missing",
          text: "",
          sources: [],
          fulfillment: "absent",
          reason: "Ausente",
        },
      ],
    },
  );
  const omittedResult = await Effect.runPromise(
    generateSemanticFields(omittedOptionals, { fields, sources: [manual, audio] }),
  );
  expect(
    omittedResult.map((r) => [r.status, r.text, r.conflicts.length, r.uncertainties.length]),
  ).toEqual([
    ["filled", "Losartana 50 mg.", 0, 0],
    ["filled", "Retorno em 14 dias.", 0, 0],
    ["missing", "", 0, 0],
  ]);

  let calls = 0;
  const malformedAndDraftFail = new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = [
        // Draft fails twice (initial + schema repair) -> falls back to { fields: [] }
        "invalid draft json",
        "still invalid draft json",
        // First verification call returns non-empty malformed typedValue -> must fail decode and trigger repair!
        JSON.stringify({
          fields: [
            {
              ...field(1, "Losartana 50 mg.", [1]),
              observedKind: "measurement",
              typedValue: { kind: "measurement", measurements: "not-an-array" },
            },
            field(2, "Retorno em 14 dias.", [1]),
            field(3, "", [], "missing"),
          ],
        }),
        // Repaired verification call succeeds with valid typedValue and omitted empty arrays
        JSON.stringify({
          fields: [
            {
              id: 1,
              status: "filled",
              text: "50 mg",
              sources: [1],
              fulfillment: "complete",
              reason: "Medida verificada",
              observedKind: "measurement",
              typedValue: { kind: "measurement", measurements: [{ value: 50, unit: "mg" }] },
            },
            {
              id: 2,
              status: "filled",
              text: "Retorno em 14 dias.",
              sources: [1],
              fulfillment: "complete",
              reason: "Prazo verificado",
            },
            {
              id: 3,
              status: "missing",
              text: "",
              sources: [],
              fulfillment: "absent",
              reason: "Não documentado",
            },
          ],
        }),
      ][calls++];
      return {
        content: [{ type: "text", text: reply ?? "{}" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 10, text: 10, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  const repairedResult = await Effect.runPromise(
    generateSemanticFields(malformedAndDraftFail, {
      fields: [{ ...fields[0]!, kind: "measurement" }, fields[1]!, fields[2]!],
      sources: [manual, audio],
    }),
  );
  expect(malformedAndDraftFail.doGenerateCalls).toHaveLength(4);
  expect(repairedResult[0]).toMatchObject({
    status: "filled",
    text: "50 mg",
    value: { kind: "measurement", measurements: [{ value: 50, unit: "mg" }] },
  });
  expect(repairedResult[1]).toMatchObject({ status: "filled", text: "Retorno em 14 dias." });
  expect(repairedResult[2]).toMatchObject({ status: "missing", text: "" });
});
