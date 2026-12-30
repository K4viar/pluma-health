import { expect, test } from "bun:test";
import type {
  AcousticUncertainty,
  PendingReviewItem,
} from "@pluma/contracts/realtime/audio-stream";
import { EncounterId, PatientId, TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import { Effect, Layer } from "effect";
import { MockLanguageModelV4 } from "ai/test";
import {
  ModelRegistry,
  makeModelRegistry,
  reviewedTurnText,
  ScribeService,
  ScribeServiceLive,
  serializeAcousticTurn,
  validateAcousticReview,
} from "../src";
import type { ScribeInput } from "../src/scribe";

function span(
  id: string,
  surfaceText: string,
  alternative: string,
  startChar: number,
): AcousticUncertainty {
  return {
    id,
    kind: surfaceText ? "substitution" : "deletion",
    surfaceText,
    alternatives: [{ text: alternative, supportCount: 1, beamSize: 4, deltaScore: 0.05 }],
    wordConfidence: surfaceText ? 0.93 : null,
    triggerReasons: [surfaceText ? "tight_beam_tie" : "gap_candidate"],
    startMs: 240,
    endMs: 360,
    startChar,
    endChar: startChar + Array.from(surfaceText).length,
  };
}

const med = {
  turnId: TranscriptTurnId.make("t1"),
  text: "Uso hidralazina 25 mg.",
  startedAtMs: 0,
  uncertainties: [span("u1", "hidralazina", "hidroxizina", 4)],
};

test("serialization marks a repeated word and a zero-width omission without trusting markup in the transcript", () => {
  const turn = {
    text: "🗣 sim & sim<amb>",
    uncertainties: [span('u"1', "sim", '<a|"b">', 8), span("u2", "", "Consigo", 2)],
  };
  expect(serializeAcousticTurn(turn)).toBe(
    '🗣 <amb id="u2" kind="omission" alt="Consigo" />sim &amp; <amb id="u&quot;1" alt="&lt;a&#124;&quot;b&quot;&gt;" conf="0.93">sim</amb>&lt;amb&gt;',
  );
  const closed = {
    ...turn,
    uncertainties: turn.uncertainties.map((item) =>
      Object.assign({}, item, {
        status: "edited_manual" as const,
        chosenText: item.id === "u2" ? "Consigo" : "não",
      }),
    ),
  };
  expect(reviewedTurnText(closed)).toBe("🗣 Consigo sim & não<amb>");
  expect(serializeAcousticTurn(closed)).toBe("🗣 Consigo sim &amp; não&lt;amb&gt;");
});

function scribe(
  turn: typeof med,
  manualNote: string,
  content: string,
  citations: (string | { anchor: string })[],
  pendingReview: readonly unknown[] = [],
) {
  const output = {
    sections: [
      {
        section: "História",
        content,
        citations: citations.map((entry) =>
          typeof entry === "string" ? { turnIndex: 0, excerpt: entry } : entry,
        ),
        pendingReview,
        resolvedByDoctorNoteIds: ["inventado"],
      },
    ],
    resolvedByDoctorNoteIds: ["inventado", "u1"],
  };
  return runScribe(
    {
      manualSections: manualNote ? { nota: manualNote } : {},
      structuredChartSections: {},
      transcriptTurns: [turn],
      templateSections: ["História"],
    },
    output,
  );
}

function runScribe(input: Omit<ScribeInput, "encounterId" | "patientId">, output: unknown) {
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text" as const, text: JSON.stringify(output) }],
      finishReason: { unified: "stop" as const, raw: "stop" },
      usage: {
        inputTokens: { total: 25, noCache: 25, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 25, text: 25, reasoning: undefined },
      },
      warnings: [],
    }),
  });
  return Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* ScribeService;
      return yield* service.draft({
        encounterId: EncounterId.make("e"),
        patientId: PatientId.make("p"),
        ...input,
      });
    }).pipe(
      Effect.provide(
        ScribeServiceLive.pipe(
          Layer.provide(
            Layer.succeed(ModelRegistry, makeModelRegistry({}, { models: { scribe: model } })),
          ),
        ),
      ),
    ),
  );
}

test.each(["somente esse cansaço", "apenas o cansaço", "só o cansaço"])(
  "OAW01 reports the clinician's denial in a separately generated history with %s",
  async (fatigueClause) => {
    const motivo = "Consulta de rotina sem cansaço ou fadiga relatada.";
    const avaliação = "Paciente sem fadiga limitante e sem impacto em atividades domésticas.";
    const sections = {
      "História da doença atual": `Paciente refere que anda um pouco mais cansada que o normal, principalmente no fim da tarde; às vezes precisa parar para descansar antes de terminar as tarefas de casa. Não refere dor ao caminhar ou se movimentar, ${fatigueClause}.`,
      "Revisão de sistemas": "Paciente nega dor ao caminhar ou se movimentar.",
      observações:
        "Transcrição indica cansaço mais frequente no fim da tarde e descansar ocasionalmente antes de terminar tarefas de casa.",
    };
    const transcriptTurns = [
      "Anda um pouco mais cansada que o normal principalmente no fim da tarde",
      "Um pouco às vezes preciso parar para descansar antes de terminar as tarefas de casa",
      "Não dor não só mesmo esse cansaço",
      "Não sinto dor ao caminhar ou se movimentar.",
    ].map((text, index) => ({
      turnId: TranscriptTurnId.make(`oaw01-${index}`),
      speaker: "patient" as const,
      text,
      startedAtMs: index * 1000,
    }));
    const proposal = await runScribe(
      {
        manualSections: { motivo, avaliação, evolução: "Nega dor ao caminhar ou se movimentar." },
        structuredChartSections: {
          observações: "Paciente refere cansaço progressivo nas últimas semanas.",
        },
        transcriptTurns,
      },
      {
        sections: [
          {
            section: "História da doença atual",
            content: sections["História da doença atual"],
            citations: [0, 1, 2].map((index) => ({ anchor: `T${index}P0` })),
          },
          {
            section: "Revisão de sistemas",
            content: sections["Revisão de sistemas"],
            citations: [{ anchor: "T3P0" }],
          },
          {
            section: "observações",
            content: sections.observações,
            citations: [{ anchor: "T0P0" }, { anchor: "T1P0" }],
          },
        ],
      },
    );
    expect(proposal.sections).toEqual({
      motivo,
      avaliação,
      evolução: "Nega dor ao caminhar ou se movimentar.",
      "História da doença atual": "Não refere dor ao caminhar ou se movimentar.",
      "Revisão de sistemas": sections["Revisão de sistemas"],
    });
    expect(proposal.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "motivo",
          manualValue: motivo,
          competingSource: "audio_transcript",
          resolution: "kept_manual",
          evidence: expect.objectContaining({
            sourceId: "oaw01-0",
            excerpt: transcriptTurns[0]!.text,
          }),
        }),
        expect.objectContaining({
          field: "avaliação",
          manualValue: avaliação,
          competingSource: "audio_transcript",
          resolution: "kept_manual",
          evidence: expect.objectContaining({
            sourceId: "oaw01-1",
            excerpt: transcriptTurns[1]!.text,
          }),
        }),
        expect.objectContaining({
          field: "motivo",
          competingSource: "structured_chart",
          resolution: "kept_manual",
        }),
      ]),
    );
    expect(proposal.conflicts.some(({ field }) => field === "evolução")).toBe(false);
    expect(proposal.evidence).toContainEqual(
      expect.objectContaining({ sourceId: "oaw01-3", excerpt: transcriptTurns[3]!.text }),
    );
  },
);

test("cross-section comparison requires the same factual scope and a grounded contradiction", async () => {
  const nota =
    "Nega fotofobia. Nega dor no joelho direito. Nega piora da tosse. Não usa varfarina nem dipirona.";
  const revisão =
    "Refere dor no joelho esquerdo. A mãe relata fotofobia. Teve fotofobia ontem. Refere tosse. Nega fotofobia.";
  const transcriptTurns = [
    revisão,
    "Refere fotofobia.",
    "Não usa varfarina. Dipirona 25 mg. Usa hidroclorotiazida 25 mg.",
    "Nega fotofobia.",
  ].map((text, index) => ({
    turnId: TranscriptTurnId.make(`clinical-scope-${index}`),
    text,
    startedAtMs: index * 1000,
  }));
  const input = { manualSections: { nota }, structuredChartSections: {}, transcriptTurns };
  const proposal = await runScribe(input, {
    sections: [
      {
        section: "Revisão de sistemas",
        content: revisão,
        citations: transcriptTurns[0]!.text
          .split(/(?<=\.)\s+/u)
          .map((_, index) => ({ anchor: `T0P${index}` })),
      },
      {
        section: "História da doença atual",
        content: "Refere fotofobia.",
        citations: [{ anchor: "T1P0" }],
      },
      {
        section: "Medicamentos em uso",
        content: transcriptTurns[2]!.text,
        citations: [0, 1, 2].map((index) => ({ anchor: `T2P${index}` })),
      },
      { section: "Motivo", content: "Refere fotofobia.", citations: [{ anchor: "T3P0" }] },
    ],
  });
  expect(proposal.sections).toEqual({
    nota,
    "Revisão de sistemas": revisão,
    "Medicamentos em uso": "Não usa varfarina. Usa hidroclorotiazida 25 mg.",
  });
  expect(
    proposal.conflicts.map(({ field, competingValue, evidence }) => [
      field,
      competingValue,
      evidence.sourceId,
    ]),
  ).toEqual([
    ["nota", "Refere fotofobia.", "clinical-scope-1"],
    ["nota", "Dipirona 25 mg.", "clinical-scope-2"],
  ]);
});

const invented: PendingReviewItem = {
  uncertaintyId: "inventado",
  targetDomain: "anamnesis",
  targetPath: "História",
  clinicalImpact: "high",
  reason: "Dúvida sintética.",
};

test("Scribe promotes clinical polarity and medication evidence even if the model omits the genuine IDs", async () => {
  const turn = {
    ...med,
    text: "Fico em segura para sair.",
    uncertainties: [span("u-pol", "em segura", "insegura", 5)],
  };
  const result = await scribe(
    turn,
    "",
    "Refere que se sente insegura para sair.",
    ["para sair"],
    [invented],
  );
  expect(result.pendingReview?.map((item) => [item.uncertaintyId, item.targetPath])).toEqual([
    ["u-pol", "História"],
  ]);
  expect(result.resolvedByDoctorNoteIds).toEqual([]);
  const drug = await scribe(
    med,
    "",
    "Relata uso de hidralazina 25 mg.",
    ["hidralazina 25 mg"],
    [invented],
  );
  expect(drug.pendingReview?.map((item) => item.uncertaintyId)).toEqual(["u1"]);
});

test("a manual medication note replaces a stale AI sentence without silently resolving another clinical fact", async () => {
  const note = "Usa hidroxizina 25 mg.";
  const result = await scribe(med, note, "Relata uso de hidralazina 25 mg.", ["hidralazina 25 mg"]);
  expect(result.sections.nota).toBe(note);
  expect(result.sections["História"]).toContain("hidroxizina");
  expect(result.sections["História"]).not.toContain("hidralazina");
  expect(result.resolvedByDoctorNoteIds).toEqual(["u1"]);
  expect(result.pendingReview).toEqual([]);
  const choose = (manualNotes: string[]) =>
    validateAcousticReview({ turns: [med], manualNotes, targets: [] }).noteChoices;
  expect(choose(["Não usa hidroxizina; usa hidralazina 25 mg."])).toEqual({ u1: "hidralazina" });
  for (const other of [
    "Mãe usa hidroxizina 25 mg.",
    "Talvez usa hidroxizina 25 mg.",
    "Usa hidroxizina 50 mg.",
    "Usa hidroxizina 25 mg. Não usa hidroxizina 25 mg.",
  ])
    expect(choose([other])).toEqual({});
});

test("clinical context scopes numerical and medication reviews and leaves harmless inflection unmarked", () => {
  const turn = { ...med, text: "FR 32 irpm.", uncertainties: [span("u-fr", "32", "22", 3)] };
  const grammar = {
    ...med,
    turnId: TranscriptTurnId.make("t2"),
    text: "Fica em casa.",
    uncertainties: [span("u-g", "Fica", "Fico", 0)],
  };
  const review = validateAcousticReview({
    turns: [turn, med, grammar],
    manualNotes: ["FC 22 bpm."],
    resolvedByDoctorNoteIds: ["u-fr", "inventado"],
    targets: [
      {
        domain: "medcalc",
        path: "fields.fr",
        text: "32",
        sourceIds: ["t1"],
        criticalTerms: ["32"],
        evidenceText: "FR 32 irpm",
        pendingReview: [
          { ...invented, uncertaintyId: "u-fr", targetDomain: "medcalc", targetPath: "fields.pa" },
        ],
      },
      {
        domain: "prescription",
        path: "medications.0",
        text: "Hidralazina 25 mg",
        criticalTerms: ["hidralazina"],
      },
      { domain: "anamnesis", path: "História", text: "Fica em casa", sourceIds: ["t2"] },
    ],
  });
  expect(review.pendingReview.map((item) => [item.uncertaintyId, item.targetPath])).toEqual([
    ["u-fr", "fields.fr"],
    ["u1", "medications.0"],
  ]);
  expect(review.resolvedByDoctorNoteIds).toEqual([]);
  expect(
    validateAcousticReview({ turns: [turn], manualNotes: ["FR 22 irpm"], targets: [] }).noteChoices,
  ).toEqual({ "u-fr": "22" });
  expect(
    validateAcousticReview({ turns: [turn], manualNotes: ["FR 38 irpm."], targets: [] })
      .noteChoices,
  ).toEqual({ "u-fr": "38" });
  expect(
    validateAcousticReview({ turns: [turn], manualNotes: ["FR 38 bpm."], targets: [] }).noteChoices,
  ).toEqual({});
});

test("an explicit denial of the same symptom survives regeneration with the stored review", async () => {
  const gap = span("u-polar", "", "Não", 0);
  const turn = { ...med, text: "Tem febre.", uncertainties: [gap] };
  const note = "Nega febre.";
  const initial = await scribe(turn, note, "Apresenta febre.", ["febre"]);
  expect(initial.sections["História"]).toBe("Nega febre");
  expect(initial.pendingReview).toEqual([]);
  expect(initial.resolvedByDoctorNoteIds).toEqual(["u-polar"]);
  const confirmed = {
    ...turn,
    uncertainties: [{ ...gap, status: "resolved_by_note" as const, chosenText: "Não" }],
  };
  expect(reviewedTurnText(confirmed)).toBe("Não Tem febre.");
  const again = await scribe(confirmed, note, "Apresenta febre.", ["febre"]);
  expect(again.sections["História"]).toBe("Nega febre");
  expect(again.resolvedByDoctorNoteIds).toEqual([]);
  expect(
    validateAcousticReview({
      turns: [{ ...turn, text: "Não tem febre.", uncertainties: [span("sem-neg", "Não", "", 0)] }],
      manualNotes: ["Tem febre."],
      targets: [],
    }).noteChoices,
  ).toEqual({ "sem-neg": "" });
});

test("an omitted word never creates an empty audio citation; grammatical variation cannot promote itself as clinically irrelevant", async () => {
  const omitted = { ...med, text: "", uncertainties: [span("u-missing", "", "Não", 0)] };
  const proposal = await scribe(omitted, "", "Seção sem citação válida.", []);
  expect(proposal.evidence[0]).not.toHaveProperty("excerpt");
  expect(proposal.sections.transcricao).toContain("Possível omissão no áudio");
  expect(proposal.pendingReview?.map((item) => item.uncertaintyId)).toEqual(["u-missing"]);
  const grammar = {
    ...med,
    text: "Fica em casa.",
    uncertainties: [span("u-g", "Fica", "Fico", 0)],
  };
  const reported = {
    ...invented,
    uncertaintyId: "u-g",
    reason: "Variação de conjugação sem alteração de sentido clínico.",
  };
  const result = await scribe(grammar, "", "Fica em casa.", ["Fica em casa"], [reported]);
  expect(result.pendingReview).toEqual([]);
});

test("denial of every candidate replaces the entire medication assertion before and after persistence", async () => {
  const note = "Não usa hidralazina nem hidroxizina.";
  const turn = { ...med, text: "Uso hidralazina 25 mg. Hoje caminhou bem." };
  const initial = await scribe(turn, note, "Usa hidralazina 25 mg.", ["hidralazina"]);
  expect(initial.resolvedByDoctorNoteIds).toEqual(["u1"]);
  expect(initial.pendingReview).toEqual([]);
  expect(initial.sections["História"]).toBe("Não usa hidralazina nem hidroxizina");
  const verified = validateAcousticReview({ turns: [turn], manualNotes: [note], targets: [] });
  expect(verified.noteClauseIds).toEqual(["u1"]);
  const stored = {
    ...turn,
    uncertainties: turn.uncertainties.map((item) =>
      Object.assign({}, item, {
        status: "resolved_by_note" as const,
        chosenText: verified.noteChoices.u1!,
        noteScope: "clause" as const,
      }),
    ),
  };
  const expected = "Não usa hidralazina nem hidroxizina. Hoje caminhou bem.";
  expect(reviewedTurnText(stored)).toBe(expected);
  expect(serializeAcousticTurn(stored)).toBe(expected);
  const regenerated = await scribe(stored, note, "Usa hidroxizina.", [
    "Não usa hidralazina nem hidroxizina",
  ]);
  expect(regenerated.sections["História"]).toBe("Não usa hidralazina nem hidroxizina");
  expect(regenerated.evidence.find((ref) => ref.excerpt?.startsWith("Não usa"))?.sourceKind).toBe(
    "manual_note",
  );
  const partial = await scribe(turn, "Não usa hidralazina 25 mg.", "Usa hidralazina 25 mg.", [
    "hidralazina",
  ]);
  expect(partial.resolvedByDoctorNoteIds).toEqual([]);
  expect(partial.pendingReview?.map((item) => item.uncertaintyId)).toEqual(["u1"]);
});

test("server-issued passage citations ground clinical prose and retain both sources after a doctor's correction", async () => {
  const written = "Paciente relata uso de hidralazina, 25 mg.";
  const source = await scribe(med, "", written + " {", [
    { anchor: "Contexto" },
    { anchor: "T0P0" },
    { anchor: "Nota Manual" },
  ]);
  expect(source.sections["História"]).toBe(written);
  expect(source.sections.transcricao).toBeUndefined();
  expect(source.evidence).toContainEqual({
    sourceKind: "audio_transcript",
    sourceId: "t1",
    timestampMs: 0,
    excerpt: "Uso hidralazina 25 mg.",
  });
  const note = "Usa hidroxizina 25 mg.";
  const corrected = await scribe(med, note, "Relata uso de hidroxizina 25 mg.", [
    { anchor: "T0P0" },
  ]);
  expect(corrected.sections["História"]).toBe("Relata uso de hidroxizina 25 mg.");
  expect(corrected.evidence).toContainEqual({
    sourceKind: "manual_note",
    sourceId: "e",
    excerpt: "Usa hidroxizina 25 mg",
  });
  expect(corrected.evidence).toContainEqual({
    sourceKind: "audio_transcript",
    sourceId: "t1",
    timestampMs: 0,
    excerpt: med.text,
  });
  const quotedCorrection = await scribe(med, note, "Paciente usa hidroxizina 25 mg.", [
    "Uso hidroxizina 25 mg.",
  ]);
  expect(quotedCorrection.sections["História"]).toBe("Paciente usa hidroxizina 25 mg.");
  expect(quotedCorrection.resolvedByDoctorNoteIds).toEqual(["u1"]);
  const tagged = await scribe(med, "", written, [serializeAcousticTurn(med)]);
  expect(tagged.sections["História"]).toBe(written);
  const invalid = [
    ["Diabetes com neuropatia.", "T0P0"],
    ["Usa hidralazina 500 mg.", "T0P0"],
    ["Usa hidralazina 25 g.", "T0P0"],
    [written, "T99P99"],
  ] as const;
  const rejected = await Promise.all(
    invalid.map(([content, anchor]) => scribe(med, "", content, [{ anchor }])),
  );
  for (const draft of rejected) expect(draft.sections).toEqual({ transcricao: med.text });
});

test("Scribe preserves the grounded sentence and its pending review when the model adds unsupported prose", async () => {
  const turn = {
    ...med,
    text: "Eu me sinto em segura com o tratamento.",
    uncertainties: [span("u1", "em segura", "insegura", 12)],
  };
  const grounded =
    'Paciente refere leitura discordante entre "segura" e "insegura" em relação ao tratamento.';
  const result = await scribe(
    turn,
    "",
    grounded.replace("tratamento.", "tratamento e conf 0.67.") +
      " O relato não incorpora outros dados clínicos não documentados.",
    [{ anchor: "T0P0" }],
    [
      {
        uncertaintyId: "u1",
        targetDomain: "anamnesis",
        targetPath: "História",
        clinicalImpact: "low",
        reason: "Variação de baixa relevância segundo o modelo.",
      },
    ],
  );
  expect(result.sections).toEqual({ História: grounded });
  expect(result.pendingReview).toMatchObject([
    { uncertaintyId: "u1", targetPath: "História", clinicalImpact: "medium" },
  ]);
});

test("a clinician acoustic correction never claims its replacement as a raw audio quote", async () => {
  const revised = "Uso hidroxizina 25 mg.";
  const turn = {
    ...med,
    speaker: "patient" as const,
    uncertainties: med.uncertainties.map((s) => ({
      ...s,
      status: "edited_manual" as const,
      chosenText: "hidroxizina",
    })),
  };
  const result = await scribe(turn, "", revised, [{ anchor: "T0P0" }]);
  const c = result.grounding?.claims.find((claim) => claim.text === revised);
  expect(c).toMatchObject({
    status: "supported",
    evidence: [
      {
        sourceKind: "clinician_input",
        sourceId: med.turnId,
        speaker: "clinician",
        excerpt: revised,
      },
      {
        sourceKind: "audio_transcript",
        sourceId: med.turnId,
        speaker: "patient",
        excerpt: med.text,
      },
    ],
  });
  expect(c?.evidence[0]?.sourceSnapshot).not.toEqual(c?.evidence[1]?.sourceSnapshot);
});

test("Scribe does not emit manually contradicted claims into draft sections even when the turn has uncertainty metadata", async () => {
  const turn = {
    ...med,
    speaker: "patient" as const,
    text: "Nega alergias e usa dipirona.",
    uncertainties: [span("u1", "dipirona", "ibuprofeno", 20)],
  };
  const result = await scribe(turn, "Alergia a dipirona.", "Nega alergias.", [{ anchor: "T0P0" }]);
  expect(result.sections["História"]).toBeUndefined();
  const held = result.grounding?.claims.find((claim) => claim.text === "Nega alergias.");
  expect(held).toMatchObject({ status: "held", reason: "manual_precedence" });
});

test("concise manual medication note resolves verbose transcript dose errors and guards wrong-drug, wrong-unit, and comma-scoped contexts", () => {
  const turn = {
    turnId: TranscriptTurnId.make("t-apix"),
    text: "A anticoagulação confirmada é apixabana 50 mg duas vezes ao dia, com varfarina suspensa.",
    startedAtMs: 0,
    uncertainties: [span("amb-dose", "50 mg", "5 mg", 40)],
  };
  const resolved = validateAcousticReview({
    turns: [turn],
    manualNotes: ["Apixabana 5 mg duas vezes ao dia."],
    targets: [],
  });
  expect(resolved.noteChoices).toEqual({ "amb-dose": "5 mg" });

  // Historical, third-party, comma-listed, generic-anchor, wrong-unit, or concentration contexts
  // must NOT auto-resolve open acoustic spans.
  for (const [label, testTurn, manualNote] of [
    [
      "historical clause",
      {
        turnId: TranscriptTurnId.make("t-hist"),
        text: "Antes usava apixabana 50 mg, hoje iniciou varfarina.",
        uncertainties: [span("amb-hist", "50 mg", "5 mg", 22)],
      },
      "Apixabana 5 mg duas vezes ao dia.",
    ],
    [
      "comma-listed historical transcript",
      {
        turnId: TranscriptTurnId.make("t-hist-list"),
        text: "Antes usava losartana 50 mg, apixabana 50 mg.",
        uncertainties: [span("amb-hist-list", "50 mg", "5 mg", 39)],
      },
      "Apixabana 5 mg duas vezes ao dia.",
    ],
    [
      "family clause",
      {
        turnId: TranscriptTurnId.make("t-fam"),
        text: "Mãe usa apixabana 50 mg, paciente nega uso.",
        uncertainties: [span("amb-fam", "50 mg", "5 mg", 18)],
      },
      "Apixabana 5 mg duas vezes ao dia.",
    ],
    [
      "comma-listed family manual note",
      {
        turnId: TranscriptTurnId.make("t-fam-list"),
        text: "Paciente usa apixabana 50 mg.",
        uncertainties: [span("amb-fam-list", "50 mg", "5 mg", 23)],
      },
      "Mãe usa losartana 50 mg, apixabana 5 mg.",
    ],
    [
      "comma-listed suspended manual note",
      {
        turnId: TranscriptTurnId.make("t-susp-list"),
        text: "Paciente usa apixabana 50 mg.",
        uncertainties: [span("amb-susp-list", "50 mg", "5 mg", 23)],
      },
      "Suspendeu varfarina 5 mg, apixabana 5 mg.",
    ],
    [
      "generic verb anchor across different drugs",
      {
        turnId: TranscriptTurnId.make("t-verb"),
        text: "Mantém 50 mg de losartana.",
        uncertainties: [span("amb-verb", "50 mg", "5 mg", 7)],
      },
      "Mantém 5 mg de apixabana.",
    ],
    [
      "generic salt anchor across different drugs",
      {
        turnId: TranscriptTurnId.make("t-salt"),
        text: "Levotiroxina sódica 50 mcg pela manhã.",
        uncertainties: [span("amb-salt", "50 mcg", "500 mg", 20)],
      },
      "Dipirona sódica 500 mg se dor.",
    ],
    [
      "wrong unit satisfied by another drug in same subclause",
      {
        turnId: TranscriptTurnId.make("t-unit"),
        text: "Levotiroxina 50 mcg pela manhã.",
        uncertainties: [span("amb-unit", "50", "5", 13)],
      },
      "Levotiroxina 5 mg e vitamina B12 1000 mcg.",
    ],
    [
      "concentration ratio vs absolute dose",
      {
        turnId: TranscriptTurnId.make("t-conc"),
        text: "Usou dipirona 500 mg/mL em casa.",
        uncertainties: [span("amb-conc", "500 mg", "1000 mg", 14)],
      },
      "Dipirona 1000 mg a cada 6 horas.",
    ],
  ] as const) {
    expect(
      validateAcousticReview({
        turns: [testTurn],
        manualNotes: [manualNote],
        targets: [],
      }).noteChoices,
      label,
    ).toEqual({});
  }
});
