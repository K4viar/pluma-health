import { expect, test } from "bun:test";
import { Effect, Layer, Schema } from "effect";
import { MockLanguageModelV4 } from "ai/test";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { scribeInsertionAllowed } from "@pluma/contracts/ai/scribe-decision";
import { EncounterId, PatientId, TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import { ScribeService, ScribeServiceLive, ModelRegistry, makeModelRegistry } from "../src";
import type { ScribeInput } from "../src/scribe";
import { createScribeGrounding, type ClaimSource } from "../src/scribe-grounding";

const turn = TranscriptTurnId.make("synthetic-turn");
const source = (text: string, locus?: string): ClaimSource => ({
  text,
  ...(locus && { locus }),
  ref: {
    sourceId: turn,
    sourceKind: "audio_transcript",
    speaker: "patient",
    timestampMs: 0,
    excerpt: text,
  },
});
const decide = (text: string, ...sources: ClaimSource[]) =>
  createScribeGrounding().add("História", text, sources);
test("only complete, contextual source claims can substantiate Scribe text", () => {
  for (const [original, proposed, excerpt] of [
    ["Nega febre.", "Apresenta febre.", "febre"],
    ["A mãe tem diabetes.", "Paciente tem diabetes.", "tem diabetes"],
    ["Usava losartana, mas suspendeu.", "Usa losartana.", "losartana"],
    ["Suspeita de pneumonia.", "Pneumonia confirmada.", "pneumonia"],
    ["Usa A 20 mg e B 50 mg.", "Usa B 20 mg.", "20 mg"],
    ["Planejar TC se persistir a dor.", "TC realizada.", "TC"],
    ["Resultado <5 mg/L.", "Resultado 5 mg.", "5 mg"],
    ["Alergia a A ou B.", "Alergia a A e B.", "Alergia"],
    ["Sem registro de febre.", "Nega febre.", "febre"],
    ["Não relata alergia.", "Nega alergia.", "alergia"],
    ["No passado:\nRefere síncope.", "Refere síncope.", "Refere síncope."],
    ["Tem dispneia?", "Tem dispneia.", "Tem dispneia"],
    ["Compareceu o avô.", "Compareceu a avó.", "Compareceu"],
    ["Ferida mede 25 mm.", "Ferida mede 25 mM.", "25"],
    ["Tem febre.", "Paciente tem febre.", "febre"],
  ] as const) {
    const c = decide(proposed, source(original, excerpt));
    expect(c).toMatchObject({ status: "held", reason: "insufficient_support" });
    expect(c?.evidence[0]).toMatchObject({
      excerpt: original,
      sourceId: turn,
      speaker: "patient",
      timestampMs: 0,
    });
  }
  expect(decide("Usa B 20 mg.", source("Usa A 20 mg."), source("Usa B 50 mg."))?.status).toBe(
    "held",
  );
  expect(
    decide("Tem diabetes.", {
      ...source("Tenho diabetes."),
      ref: { sourceId: turn, sourceKind: "audio_transcript", speaker: "companion" },
    })?.status,
  ).toBe("held");
  expect(decide("Nega cefaleia.", { ...source("Nega cefaleia."), uncertain: true })).toMatchObject({
    status: "held",
    reason: "acoustic_uncertainty",
  });
  for (const [original, proposed] of [
    ["Nega febre.", "Nega febre."],
    ["Tenho dispneia em repouso.", "Paciente refere falta de ar em repouso."],
    ["Eu não sinto dor de cabeça.", "Paciente nega cefaleia."],
    ["A mãe tem diabetes.", "A mãe tem diabetes."],
    ["Suspeita de pneumonia.", "Suspeita de pneumonia."],
    ["Ureia: <5 mmol/L.", "Ureia: <5 mmol/L."],
    ["Usa medicamento A 2,5 mg às 8 h.", "Usa medicamento A 2,5 mg às 8 h."],
  ] as const)
    expect(decide(proposed, source(original))?.status).toBe("supported");
});

test("a narrative lead-in is not independent evidence of a patient's condition", () => {
  const sentence = "Eu tenho asma.",
    proposed = "Paciente refere asma.";
  for (const lead of [
    "Eu vou repetir as palavras da minha vizinha.",
    "Paciente estava lendo as palavras de outra pessoa.",
    "Eu não disse isso.",
    "Paciente se lembra de uma fala de anos atrás.",
    "Eu tenho uma citação para ler.",
  ]) {
    const whole = lead + " " + sentence;
    expect(decide(proposed, source(whole, sentence))).toMatchObject({
      status: "held",
      reason: "insufficient_support",
      evidence: [{ excerpt: whole }],
    });
  }
  expect(decide(sentence, source(sentence))).toMatchObject({
    status: "supported",
    basis: "literal",
  });
  expect(decide(proposed, source(sentence))?.status).toBe("supported");
  // Bounded independent lists still permit selecting one complete proposition.
  expect(decide("Nega febre.", source("Nega febre. Refere tosse.", "Nega febre."))?.status).toBe(
    "supported",
  );
  expect(
    decide("Refere febre.", source("Nega febre. Refere febre.", "Refere febre."))?.status,
  ).toBe("held");
});

test("a bounded symptom qualifier stays attached in an independent clinical list", () => {
  const text = "Paciente refere tosse seca. Nega febre.";
  expect(
    decide("Paciente refere tosse seca.", source(text, "Paciente refere tosse seca.")),
  ).toMatchObject({ status: "supported", basis: "literal" });
  expect(decide("Nega febre.", source(text, "Nega febre."))?.status).toBe("supported");
  expect(
    decide("Paciente refere tosse produtiva.", source("Paciente refere tosse produtiva. Nega dor."))
      ?.status,
  ).toBe("supported");
  const respiratory = "Paciente relata dispneia em repouso. Paciente refere tosse seca.";
  expect(
    decide("Paciente refere tosse seca.", source(respiratory, "Paciente refere tosse seca.")),
  ).toMatchObject({ status: "supported", basis: "literal" });
  expect(
    decide(
      "Paciente relata dispneia em repouso.",
      source(respiratory, "Paciente relata dispneia em repouso."),
    ),
  ).toMatchObject({ status: "supported", basis: "literal" });
  expect(
    decide(
      "Paciente relata dispneia aos esforços.",
      source("Paciente relata dispneia aos esforços. Nega febre."),
    )?.status,
  ).toBe("supported");
  for (const unsafe of [
    "Paciente refere tosse produtiva.",
    "Paciente refere tosse.",
    "Apresenta febre.",
  ])
    expect(decide(unsafe, source(text))?.status).toBe("held");
  for (const unsafe of [
    "Paciente relata dispneia.",
    "Paciente relata dispneia aos esforços.",
    "Paciente refere tosse.",
    "Apresenta tosse seca relatada durante a consulta.",
  ])
    expect(decide(unsafe, source(respiratory))?.status).toBe("held");
  for (const contextual of [
    "Paciente refere tosse seca da vizinha. Nega febre.",
    "Eu estou repetindo outra pessoa. Paciente refere tosse seca.",
    "Paciente refere tosse seca. Nega tosse produtiva.",
    "Paciente refere tosse seca no passado. Nega febre.",
    "Paciente relata dispneia em repouso da vizinha. Paciente refere tosse seca.",
    "Paciente relata dispneia em repouso ontem. Paciente refere tosse seca.",
    "Paciente relata dispneia em repouso. Nega dispneia.",
    "Paciente relata dispneia em repouso. Nega dispneia aos esforços.",
  ])
    expect(
      decide(
        contextual.includes("Nega febre.")
          ? "Nega febre."
          : contextual.includes("tosse seca.")
            ? "Paciente refere tosse seca."
            : "Paciente relata dispneia em repouso.",
        source(contextual),
      )?.status,
    ).toBe("held");
});

test("bounded notation preserves the label, unit, qualifiers and number", () => {
  for (const [original, alternate, unsafe] of [
    ["Frequência cardíaca: 76 bpm.", "FC 76 bpm.", "FR 76 irpm."],
    ["FR 16 irpm.", "Frequência respiratória: 16 irpm.", "FR 16 bpm."],
    ["PA 104/68 mmHg.", "Pressão arterial: 104/68 mmHg.", "PA 104/86 mmHg."],
    ["Nega febre há quatro dias.", "Nega febre há 4 dias.", "Nega febre há 4 semanas."],
    [
      "Usa dois comprimidos se houver dor.",
      "Usa 2 comprimidos se houver dor.",
      "Usa 2 comprimidos.",
    ],
  ] as const) {
    expect(decide(alternate, source(original))).toMatchObject({
      status: "supported",
      basis: "bounded_paraphrase",
    });
    expect(decide(unsafe, source(original))?.status).toBe("held");
  }
  expect(decide("mg alterado.", source("Mg alterado."))?.status).toBe("held");
  expect(decide("Eu sinto dor.", source("Uma vizinha contou. Eu sinto dor."))?.status).toBe("held");
  expect(
    createScribeGrounding([
      { text: "Usa composto X 20 mg.", ref: { sourceKind: "manual_note", sourceId: "n" } },
    ]).add("História", "Usa composto X 20 g.", [source("Usa composto X 20 g.")]),
  ).toMatchObject({ status: "held", reason: "manual_precedence" });
});

function draft(input: Partial<ScribeInput>, ...outputs: unknown[]) {
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text" as const, text: JSON.stringify(outputs.shift()) }],
      finishReason: { unified: "stop" as const, raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      warnings: [],
    }),
  });
  return Effect.runPromise(
    Effect.flatMap(ScribeService, (service) =>
      service.draft({
        encounterId: EncounterId.make("synthetic-encounter"),
        patientId: PatientId.make("synthetic-patient"),
        manualSections: {},
        structuredChartSections: {},
        transcriptTurns: [],
        ...input,
      }),
    ).pipe(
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

test("Scribe charts the isolated patient's report but not the same sentence inside an attributed quotation", async () => {
  const sentence = "Eu tenho asma.",
    proposed = "Paciente refere asma.";
  for (const text of [sentence, "Eu vou repetir as palavras da minha vizinha. " + sentence]) {
    const d = await draft(
      { transcriptTurns: [{ turnId: turn, speaker: "patient", startedAtMs: 0, text }] },
      {
        sections: [
          {
            section: "História",
            content: proposed,
            citations: [{ turnIndex: 0, excerpt: sentence }],
          },
        ],
      },
    );
    const claim = d.grounding?.claims.find((c) => c.text === proposed);
    expect(claim?.status).toBe(text === sentence ? "supported" : "held");
    if (text !== sentence) expect(d.sections["História"]).toBeUndefined();
  }
});

test("direct Scribe results expose per-claim source fingerprints, non-promotable fallback and preassigned claims", async () => {
  const refTurn = {
    turnId: turn,
    text: "Nega febre.",
    startedAtMs: 42,
    speaker: "patient" as const,
  };
  const d = await draft(
    { transcriptTurns: [refTurn], manualSections: { nota: "Relato manual." } },
    {
      sections: [
        {
          section: "História",
          content: "Nega febre. Apresenta febre.",
          citations: [{ turnIndex: 0, excerpt: "febre" }],
        },
        { section: "Outro", content: "Hipótese sem citação.", citations: [] },
      ],
    },
  );
  expect(Schema.is(ScribeDraftProposal)(d)).toBe(true);
  expect(d.sections).toEqual({ nota: "Relato manual.", História: "Nega febre." });
  const byText = new Map(d.grounding?.claims.map((c) => [c.text, c]));
  expect(byText.get("Nega febre.")).toMatchObject({
    status: "supported",
    basis: "literal",
    evidence: [{ sourceId: turn, excerpt: "Nega febre.", timestampMs: 42, speaker: "patient" }],
  });
  expect(byText.get("Nega febre.")?.evidence[0]?.sourceSnapshot).toMatch(/^[0-9a-f]{64}$/u);
  expect(byText.get("Apresenta febre.")?.status).toBe("held");
  expect(byText.get("Hipótese sem citação.")).toMatchObject({
    status: "held",
    reason: "no_citation",
    evidence: [],
  });
  expect(byText.get("Relato manual.")).toMatchObject({
    status: "documented",
    basis: "existing_record",
  });
  expect(new Set(d.grounding?.claims.map((c) => c.id)).size).toBe(d.grounding?.claims.length ?? -1);
  const fallback = await draft({ transcriptTurns: [refTurn] }, { sections: [] });
  expect(fallback.grounding?.claims).toEqual([
    expect.objectContaining({ text: "Nega febre.", status: "held", reason: "transcript_fallback" }),
  ]);
  const assigned = await draft({ transcriptTurns: [{ ...refTurn, section: "História" }] });
  expect(assigned.grounding?.claims[0]?.status).toBe("supported");
  expect(assigned.generation).toBe("sources");
});

test("a second model's template verification is not independent proof of its assertion", async () => {
  const input = {
    templateFieldInstructions: { nota: "Descreva o relato." },
    transcriptTurns: [
      { turnId: turn, text: "A mãe teve diabetes.", startedAtMs: 0, speaker: "patient" as const },
    ],
  };
  for (const text of ["Paciente tem diabetes.", "A mãe teve diabetes."]) {
    const field = { id: 1, status: "filled", text, sources: [1] };
    const d = await draft(
      input,
      { fields: [field] },
      {
        fields: [
          {
            ...field,
            fulfillment: "complete",
            reason: "Modelo declarou suporte.",
            conflicts: [],
            uncertainties: [],
          },
        ],
      },
    );
    const verified = text === "A mãe teve diabetes.";
    expect(d.grounding?.claims[0]?.status).toBe(verified ? "supported" : "held");
    expect(d.fieldReviews?.nota?.status).toBe(verified ? "filled" : "uncertain");
    expect(d.sections.nota).toBe(verified ? text : undefined);
  }
});

test("limit exhaustion is visible; omitted claims never masquerade as verified", () => {
  const g = createScribeGrounding(),
    src = source("Nega febre.");
  for (let i = 0; i < 130; i++) g.add("História", "Nega febre.", [src]);
  g.add("História", "x".repeat(2401), [src]);
  expect(g.snapshot().claims).toHaveLength(128);
  expect(g.snapshot().omitted).toBe(3);
});

test("typed values cannot migrate to a different analyte, and a verifier cannot overrule the clinical record", async () => {
  const key = "Creatinina [campo:12345678-1234-4123-8123-123456789012]";
  for (const label of ["Sódio", "Creatinina"]) {
    const value = { kind: "measurement", measurements: [{ value: 1.5, unit: "mg/dL" }] } as const;
    const field = { id: 1, status: "filled", text: "1,5 mg/dL", sources: [1] };
    const d = await draft(
      {
        templateFieldInstructions: { [key]: "Registre creatinina." },
        templateFieldKinds: { [key]: "measurement" },
        structuredSources: [
          {
            title: "Resultado laboratorial",
            text: label + ": 1,5 mg/dL",
            ref: { sourceKind: "lab_result", sourceId: "lab-1", excerpt: label + ": 1,5 mg/dL" },
          },
        ],
      },
      { fields: [field] },
      {
        fields: [
          {
            ...field,
            fulfillment: "complete",
            observedKind: "measurement",
            typedValue: value,
            reason: "Citado pelo modelo",
            conflicts: [],
            uncertainties: [],
          },
        ],
      },
    );
    expect(d.grounding?.claims[0]?.status).toBe(label === "Creatinina" ? "supported" : "held");
    expect(d.fieldReviews?.[key]?.value).toEqual(label === "Creatinina" ? value : undefined);
  }
  const field = { id: 1, status: "filled", text: "Usa medicamento A 50 mg.", sources: [2] };
  const d = await draft(
    {
      templateFieldInstructions: { nota: "Descreva o uso de medicação." },
      manualSections: { historico: "Usa medicamento A 20 mg." },
      transcriptTurns: [{ turnId: turn, text: field.text, startedAtMs: 0, speaker: "patient" }],
    },
    { fields: [field] },
    {
      fields: [
        {
          ...field,
          fulfillment: "complete",
          reason: "Citado pelo modelo",
          conflicts: [],
          uncertainties: [],
        },
      ],
    },
  );
  expect(d.grounding?.claims[0]).toMatchObject({ status: "held", reason: "manual_precedence" });
  expect(d.sections.nota).toBeUndefined();
});

test("anaphoric medication follow-ups cannot split a turn and unrelated manual notes do not certify audio claims", async () => {
  // Independent dosed medication lists remain selectable.
  expect(
    decide(
      "Paciente usa captopril 25 mg.",
      source("Paciente usa captopril 25 mg. Paciente usa furosemida 40 mg."),
    ),
  ).toMatchObject({ status: "supported", basis: "literal" });
  // Follow-up discontinuation or adverbial/quantifier statements must keep the full turn together.
  for (const [original, unsafe] of [
    ["Usa captopril 25 mg. Não usa mais.", "Usa captopril 25 mg."],
    ["Paciente toma furosemida 40 mg. Não toma hoje.", "Paciente toma furosemida 40 mg."],
    ["Usa captopril 25 mg. Usa apenas 12,5 mg.", "Usa captopril 25 mg."],
    [
      "Paciente usa espironolactona 25 mg. Não usa mais 25 mg.",
      "Paciente usa espironolactona 25 mg.",
    ],
    ["Paciente toma sinvastatina 40 mg. Toma raramente.", "Paciente toma sinvastatina 40 mg."],
  ] as const)
    expect(decide(unsafe, source(original, unsafe))?.status).toBe("held");

  // Undosed manual denial vs dosed audio use (and vice versa) must still enforce manual precedence.
  for (const [manualText, audioText] of [
    ["Paciente não usa propranolol.", "Paciente usa propranolol 40 mg."],
    ["Paciente usa propranolol 40 mg.", "Paciente não usa propranolol."],
    ["Em uso de propranolol 40 mg.", "Paciente não usa propranolol."],
  ] as const) {
    const field = { id: 1, status: "filled", text: audioText, sources: [2] };
    const result = await draft(
      {
        templateFieldInstructions: { medicacoes: "Descreva medicações em uso." },
        manualSections: { historico: manualText },
        transcriptTurns: [{ turnId: turn, text: audioText, startedAtMs: 0, speaker: "patient" }],
      },
      { fields: [field] },
      {
        fields: [
          {
            ...field,
            fulfillment: "complete",
            reason: "Citado pelo modelo",
            conflicts: [],
            uncertainties: [],
          },
        ],
      },
    );
    expect(result.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "manual_precedence",
    });
    expect(result.sections.medicacoes).toBeUndefined();
  }

  // An existing manual section must remain non-insertable ("documented"), never promoted to an AI-supported insertion.
  const crossSection = await draft(
    {
      manualSections: { "Queixa principal": "Vertigem postural há 3 dias." },
      transcriptTurns: [
        { turnId: turn, text: "Tudo bem doutor.", startedAtMs: 0, speaker: "patient" },
      ],
    },
    {
      sections: [
        {
          section: "Avaliação",
          content: "Vertigem postural há 3 dias.",
          citations: [{ turnIndex: 0, excerpt: "Tudo bem doutor." }],
        },
      ],
    },
  );
  const crossClaim = crossSection.grounding?.claims.find((claim) => claim.section === "Avaliação");
  expect(crossClaim).toMatchObject({ status: "documented", basis: "existing_record" });
  expect(crossClaim ? scribeInsertionAllowed(crossSection, crossClaim) : true).toBe(false);
});

test("third-party speakers and cross-turn framing hold claims in prose and template modes", async () => {
  const turnTwo = TranscriptTurnId.make("synthetic-turn-2");
  for (const speaker of ["companion", "other"] as const) {
    const prose = await draft(
      {
        transcriptTurns: [
          { turnId: turn, speaker, startedAtMs: 0, text: "Paciente refere febre." },
        ],
      },
      {
        sections: [
          {
            section: "História",
            content: "Paciente refere febre.",
            citations: [{ turnIndex: 0, excerpt: "Paciente refere febre." }],
          },
        ],
      },
    );
    expect(prose.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "insufficient_support",
    });
    expect(prose.sections["História"]).toBeUndefined();
  }

  // Undiarized audio ("unknown") holds subjectless or first-person statements and typed
  // measurements, while still supporting explicitly patient-scoped dictation (e.g. Whisper).
  for (const unscoped of ["Nega alergia.", "Tem diabetes.", "Eu tenho diabetes."]) {
    const prose = await draft(
      {
        transcriptTurns: [{ turnId: turn, speaker: "unknown", startedAtMs: 0, text: unscoped }],
      },
      {
        sections: [
          {
            section: "História",
            content: unscoped,
            citations: [{ turnIndex: 0, excerpt: unscoped }],
          },
        ],
      },
    );
    expect(prose.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "insufficient_support",
    });
    expect(prose.sections["História"]).toBeUndefined();
  }
  const explicitDictation = await draft(
    {
      transcriptTurns: [
        {
          turnId: turn,
          speaker: "unknown",
          startedAtMs: 0,
          text: "Paciente relata dispneia em repouso. Paciente refere tosse seca.",
        },
      ],
    },
    {
      sections: [
        {
          section: "Exame",
          content: "Paciente refere tosse seca.",
          citations: [{ turnIndex: 0, excerpt: "Paciente refere tosse seca." }],
        },
      ],
    },
  );
  expect(explicitDictation.grounding?.claims[0]).toMatchObject({
    status: "supported",
    basis: "literal",
  });
  expect(explicitDictation.sections["Exame"]).toBe("Paciente refere tosse seca.");

  for (const speaker of ["companion", "other", "unknown"] as const) {
    const typedField = { id: 1, status: "filled", text: "120/80 mmHg", sources: [1] };
    const template = await draft(
      {
        templateFieldInstructions: { "Pressão arterial": "Registre a PA." },
        templateFieldKinds: { "Pressão arterial": "measurement" },
        transcriptTurns: [{ turnId: turn, speaker, startedAtMs: 0, text: "PA: 120/80 mmHg" }],
      },
      { fields: [typedField] },
      {
        fields: [
          {
            ...typedField,
            fulfillment: "complete",
            observedKind: "measurement",
            typedValue: { kind: "measurement", measurements: [{ value: 120, unit: "mmHg" }] },
            reason: "Citado pelo modelo",
            conflicts: [],
            uncertainties: [],
          },
        ],
      },
    );
    expect(template.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "insufficient_support",
    });
    expect(template.sections["Pressão arterial"]).toBeUndefined();
    expect(template.fieldReviews?.["Pressão arterial"]?.status).toBe("uncertain");
  }

  for (const lead of [
    "Vou falar da minha mãe:",
    "Lendo o relato da minha mãe:",
    "Um exemplo hipotético:",
  ]) {
    const followUp = "Eu tenho diabetes.";
    const prose = await draft(
      {
        transcriptTurns: [
          { turnId: turn, speaker: "patient", startedAtMs: 0, text: lead },
          { turnId: turnTwo, speaker: "patient", startedAtMs: 1000, text: followUp },
        ],
      },
      {
        sections: [
          {
            section: "História",
            content: followUp,
            citations: [{ turnIndex: 1, excerpt: followUp }],
          },
        ],
      },
    );
    expect(prose.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "insufficient_support",
    });
    expect(prose.sections["História"]).toBeUndefined();

    const field = { id: 1, status: "filled", text: followUp, sources: [2] };
    const template = await draft(
      {
        templateFieldInstructions: { historico: "Registre comorbidades." },
        transcriptTurns: [
          { turnId: turn, speaker: "patient", startedAtMs: 0, text: lead },
          { turnId: turnTwo, speaker: "patient", startedAtMs: 1000, text: followUp },
        ],
      },
      { fields: [field] },
      {
        fields: [
          {
            ...field,
            fulfillment: "complete",
            reason: "Citado pelo modelo",
            conflicts: [],
            uncertainties: [],
          },
        ],
      },
    );
    expect(template.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "insufficient_support",
    });
    expect(template.sections.historico).toBeUndefined();
  }

  // Extended third-party cues prevent splitting an attributed follow-up out of the same turn.
  for (const text of [
    "Acompanhante relatou febre. Eu nego dor.",
    "Minha esposa tem asma. Eu tenho tosse.",
    "Meu cônjuge teve cefaleia. Paciente refere náusea.",
    "Minha avó usa losartana. Nega febre.",
    "Meu tio teve síncope. Nega febre.",
    "Meu primo relatou dispneia. Nega febre.",
    "Cuidadora informou tosse. Nega febre.",
    "Vizinha relatou febre. Nega dor.",
  ])
    expect(decide("Nega febre.", source(text, "Nega febre."))?.status).toBe("held");
});

test("superseded measurements are held across turns, vitals and manual notes in prose and template modes", async () => {
  const turnTwo = TranscriptTurnId.make("synthetic-turn-correction");
  for (const [first, second] of [
    ["PA: 120/80 mmHg", "Correção: PA: 140/90 mmHg"],
    ["FC: 70 bpm", "FC: 120 bpm"],
  ] as const) {
    const prose = await draft(
      {
        transcriptTurns: [
          { turnId: turn, speaker: "patient", startedAtMs: 0, text: first },
          { turnId: turnTwo, speaker: "clinician", startedAtMs: 5000, text: second },
        ],
      },
      {
        sections: [
          {
            section: "Exame físico",
            content: first,
            citations: [{ turnIndex: 0, excerpt: first }],
          },
        ],
      },
    );
    expect(prose.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "insufficient_support",
    });
    expect(prose.sections["Exame físico"]).toBeUndefined();

    const field = { id: 1, status: "filled", text: first, sources: [1] };
    const template = await draft(
      {
        templateFieldInstructions: { sinais: "Registre o sinal vital atual." },
        transcriptTurns: [
          { turnId: turn, speaker: "patient", startedAtMs: 0, text: first },
          { turnId: turnTwo, speaker: "clinician", startedAtMs: 5000, text: second },
        ],
      },
      { fields: [field] },
      {
        fields: [
          {
            ...field,
            fulfillment: "complete",
            reason: "Citado pelo modelo",
            conflicts: [],
            uncertainties: [],
          },
        ],
      },
    );
    expect(template.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "insufficient_support",
    });
    expect(template.sections.sinais).toBeUndefined();
  }

  // Newer observedAt on vital_sign supersedes an older vital_sign regardless of input ordering.
  const staleVital = await draft(
    {
      templateFieldInstructions: { "Pressão arterial": "Registre a PA atual." },
      templateFieldKinds: { "Pressão arterial": "measurement" },
      structuredSources: [
        {
          title: "Sinais vitais recentes",
          text: "PA: 140/90 mmHg",
          ref: {
            sourceKind: "vital_sign",
            sourceId: "vital-new",
            observedAt: "2026-12-26T12:00:00.000Z",
            excerpt: "PA: 140/90 mmHg",
          },
        },
        {
          title: "Sinais vitais antigos",
          text: "PA: 120/80 mmHg",
          ref: {
            sourceKind: "vital_sign",
            sourceId: "vital-old",
            observedAt: "2026-12-26T08:00:00.000Z",
            excerpt: "PA: 120/80 mmHg",
          },
        },
      ],
    },
    { fields: [{ id: 1, status: "filled", text: "120/80 mmHg", sources: [2] }] },
    {
      fields: [
        {
          id: 1,
          status: "filled",
          text: "120/80 mmHg",
          sources: [2],
          fulfillment: "complete",
          observedKind: "measurement",
          typedValue: { kind: "measurement", measurements: [{ value: 120, unit: "mmHg" }] },
          reason: "Citado pelo modelo",
          conflicts: [],
          uncertainties: [],
        },
      ],
    },
  );
  expect(staleVital.grounding?.claims[0]).toMatchObject({
    status: "held",
    reason: "insufficient_support",
  });
  expect(staleVital.sections["Pressão arterial"]).toBeUndefined();

  // In template mode, an older manual note cannot be promoted over a later manual correction.
  const staleManual = await draft(
    {
      templateFieldInstructions: { pa: "Registre a PA atual." },
      manualSections: {
        triagem: "PA: 120/80 mmHg",
        nota: "Correção: PA: 140/90 mmHg",
      },
    },
    { fields: [{ id: 1, status: "filled", text: "PA: 120/80 mmHg", sources: [1] }] },
    {
      fields: [
        {
          id: 1,
          status: "filled",
          text: "PA: 120/80 mmHg",
          sources: [1],
          fulfillment: "complete",
          reason: "Citado pelo modelo",
          conflicts: [],
          uncertainties: [],
        },
      ],
    },
  );
  expect(staleManual.grounding?.claims[0]).toMatchObject({
    status: "held",
    reason: "insufficient_support",
  });
  expect(staleManual.sections.pa).toBeUndefined();
});

test("conditional and hypothetical statements are held outside guidance sections in prose and template modes", async () => {
  for (const statement of [
    "Se tiver febre, procure o pronto-socorro.",
    "Caso apresente febre, retorne.",
  ]) {
    const proseHistory = await draft(
      {
        transcriptTurns: [{ turnId: turn, speaker: "clinician", startedAtMs: 0, text: statement }],
      },
      {
        sections: [
          {
            section: "História da doença atual",
            content: statement,
            citations: [{ turnIndex: 0, excerpt: statement }],
          },
        ],
      },
    );
    expect(proseHistory.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "insufficient_support",
    });
    expect(proseHistory.sections["História da doença atual"]).toBeUndefined();

    const proseGuidance = await draft(
      {
        transcriptTurns: [{ turnId: turn, speaker: "clinician", startedAtMs: 0, text: statement }],
      },
      {
        sections: [
          {
            section: "Conduta",
            content: statement,
            citations: [{ turnIndex: 0, excerpt: statement }],
          },
        ],
      },
    );
    expect(proseGuidance.grounding?.claims[0]?.status).toBe("supported");
    expect(proseGuidance.sections["Conduta"]).toBe(statement);

    const templateHistory = await draft(
      {
        templateFieldInstructions: { sintomas: "Registre sintomas atuais." },
        transcriptTurns: [{ turnId: turn, speaker: "clinician", startedAtMs: 0, text: statement }],
      },
      { fields: [{ id: 1, status: "filled", text: statement, sources: [1] }] },
      {
        fields: [
          {
            id: 1,
            status: "filled",
            text: statement,
            sources: [1],
            fulfillment: "complete",
            reason: "Citado pelo modelo",
            conflicts: [],
            uncertainties: [],
          },
        ],
      },
    );
    expect(templateHistory.grounding?.claims[0]).toMatchObject({
      status: "held",
      reason: "insufficient_support",
    });
    expect(templateHistory.sections.sintomas).toBeUndefined();

    const templateGuidance = await draft(
      {
        templateFieldInstructions: { Orientacoes: "Registre orientações." },
        transcriptTurns: [{ turnId: turn, speaker: "clinician", startedAtMs: 0, text: statement }],
      },
      { fields: [{ id: 1, status: "filled", text: statement, sources: [1] }] },
      {
        fields: [
          {
            id: 1,
            status: "filled",
            text: statement,
            sources: [1],
            fulfillment: "complete",
            reason: "Citado pelo modelo",
            conflicts: [],
            uncertainties: [],
          },
        ],
      },
    );
    expect(templateGuidance.grounding?.claims[0]?.status).toBe("supported");
    expect(templateGuidance.sections.Orientacoes).toBe(statement);
  }

  expect(
    createScribeGrounding().add("Conduta", "Um exemplo hipotético: paciente tem febre.", [
      source("Um exemplo hipotético: paciente tem febre."),
    ]),
  ).toMatchObject({ status: "held", reason: "insufficient_support" });
});

test("contradictions against multi-line, prefixed and synonymous higher-priority records hold claims in prose and template modes", async () => {
  const cases = [
    {
      label: "multi-line vital sign",
      manualSections: { sinais: "PA: 140/90 mmHg\nFC: 88 bpm" },
      structuredSources: undefined,
      audio: "Pressão arterial: 120/80 mmHg.",
      expectManualConflict: true,
    },
    {
      label: "prefixed allergy",
      manualSections: { nota: "alergias: Alergia a penicilina." },
      structuredSources: undefined,
      audio: "Nega alergia a penicilina.",
      expectManualConflict: true,
    },
    {
      label: "multi-sentence manual denial and dose",
      manualSections: {
        nota: "Paciente em acompanhamento regular. Nega febre. Usa losartana 20 mg ao dia.",
      },
      structuredSources: undefined,
      audio: "Usa losartana 50 mg VO.",
      expectManualConflict: true,
    },
    {
      label: "synonym and predicate contradiction",
      manualSections: { nota: "Paciente está com falta de ar." },
      structuredSources: undefined,
      audio: "Nega dispneia.",
      expectManualConflict: true,
    },
    {
      label: "headache absent vs present",
      manualSections: { nota: "Dor de cabeça presente." },
      structuredSources: undefined,
      audio: "Cefaleia ausente.",
      expectManualConflict: true,
    },
    {
      label: "structured vital without manual note",
      manualSections: {},
      structuredSources: [
        {
          title: "Sinais vitais",
          text: "PA: 140/90 mmHg\nFC: 88 bpm",
          ref: {
            sourceKind: "vital_sign" as const,
            sourceId: "vital-1",
            excerpt: "PA: 140/90 mmHg\nFC: 88 bpm",
          },
        },
      ],
      audio: "Frequência cardíaca: 120 bpm.",
      expectManualConflict: false,
    },
  ];

  for (const item of cases) {
    const prose = await draft(
      {
        manualSections: item.manualSections,
        ...(item.structuredSources && { structuredSources: item.structuredSources }),
        transcriptTurns: [{ turnId: turn, speaker: "patient", startedAtMs: 0, text: item.audio }],
      },
      {
        sections: [
          {
            section: "História",
            content: item.audio,
            citations: [{ turnIndex: 0, excerpt: item.audio }],
          },
        ],
      },
    );
    const proseClaim = prose.grounding?.claims.find((claim) => claim.text === item.audio);
    expect(proseClaim).toMatchObject({ status: "held", reason: "manual_precedence" });
    expect(prose.sections["História"]).toBeUndefined();
    expect(proseClaim ? scribeInsertionAllowed(prose, proseClaim) : true).toBe(false);
    if (item.expectManualConflict) {
      expect(prose.conflicts).toContainEqual(
        expect.objectContaining({
          competingSource: "audio_transcript",
          resolution: "kept_manual",
        }),
      );
    } else {
      expect(prose.conflicts).toEqual([]);
    }

    const template = await draft(
      {
        templateFieldInstructions: { registro: "Registre o dado clínico." },
        manualSections: item.manualSections,
        ...(item.structuredSources && { structuredSources: item.structuredSources }),
        transcriptTurns: [{ turnId: turn, speaker: "patient", startedAtMs: 0, text: item.audio }],
      },
      { fields: [{ id: 1, status: "filled", text: item.audio, sources: [2] }] },
      {
        fields: [
          {
            id: 1,
            status: "filled",
            text: item.audio,
            sources: [2],
            fulfillment: "complete",
            reason: "Citado pelo modelo",
            conflicts: [],
            uncertainties: [],
          },
        ],
      },
    );
    const templateClaim = template.grounding?.claims[0];
    expect(templateClaim).toMatchObject({ status: "held", reason: "manual_precedence" });
    expect(template.sections.registro).toBeUndefined();
    expect(templateClaim ? scribeInsertionAllowed(template, templateClaim) : true).toBe(false);
    if (item.expectManualConflict) {
      expect(template.conflicts).toContainEqual(
        expect.objectContaining({
          field: "registro",
          competingSource: "audio_transcript",
          resolution: "kept_manual",
        }),
      );
    } else {
      expect(template.conflicts).toEqual([]);
    }
  }
});
