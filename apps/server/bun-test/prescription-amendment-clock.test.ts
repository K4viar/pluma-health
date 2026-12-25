import { expect, spyOn, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Schema } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { prescriptionPreviewOutputSchema } from "@pluma/contracts/prescription";
import {
  confirmSyntheticDocument,
  confirmSyntheticDocumentResponse,
  prepareSyntheticAiReviewResponse,
  prepareSyntheticDocument,
  readActiveSyntheticEditorScope,
  readSyntheticReviewResponse,
  requireReviewableDocument,
  syntheticPrescriptionContent,
  syntheticReviewWarnings,
} from "../../../quality/fixtures/document-review";
import { createNativeHttpFixture } from "./native-http-helpers";

function urinarySelector() {
  return new MockLanguageModelV4({
    doGenerate: [{ ids: ["outpatient:urologia"] }, { ids: ["pielonefrite-aguda"] }].map(
      (value) => ({
        content: [{ type: "text" as const, text: JSON.stringify(value) }],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 10, text: 10, reasoning: undefined },
        },
        warnings: [],
      }),
    ),
  });
}

const acknowledge = (review: Awaited<ReturnType<typeof readSyntheticReviewResponse>>) => {
  const warnings = syntheticReviewWarnings(review);
  return {
    requestId: crypto.randomUUID(),
    ...(warnings.length && {
      warningOverride: {
        acknowledged: true as const,
        reviewedWarnings: warnings,
        reason: "Revisão estritamente sintética dos alertas.",
      },
    }),
  };
};

test("protocol amendment review refuses a newly effective contraindicating renal value without a source write", async () => {
  const date = new Date().toISOString().slice(0, 10);
  const base = Date.parse(date + "T12:00:00.000Z");
  let clock = base;
  const now = spyOn(Date, "now").mockImplementation(() => clock);
  let api: Awaited<ReturnType<typeof createNativeHttpFixture>> | undefined;
  try {
    api = await createNativeHttpFixture({ models: { models: { rx_selector: urinarySelector() } } });
    const fixture = api;
    const patient = await fixture.patient();
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await (
        await fixture.send("/api/consultations/start", "POST", {
          patientId: patient.id,
          aiPreference: "informed",
        })
      ).json(),
    );
    const visit = "/api/consultations/" + consultation.id;
    expect(
      (
        await fixture.send(visit, "PATCH", {
          expectedUpdatedAt: consultation.updatedAt,
          clinicalReviewDate: date,
          clinicalReview: {
            pregnancy: "absent",
            lactation: "absent",
            unstableCreatinine: "absent",
            kidneyReplacementTherapy: "absent",
          },
          reasonForEncounter: "Pielonefrite aguda sintética.",
        })
      ).status,
    ).toBe(200);
    // Seed at a clock where both measurements are valid, then evaluate an earlier review instant.
    clock = base + 120000;
    for (const [value, at] of [
      [80, base - 60000],
      [10, base + 120000],
    ] as const) {
      const result = await fixture.send("/api/patients/" + patient.id + "/labs", "POST", {
        consultationId: consultation.id,
        analyte: "creatinine_clearance",
        value,
        unit: "mL/min",
        measuredAt: new Date(at).toISOString(),
      });
      expect(result.status).toBe(201);
    }
    clock = base + 1000;
    const proposed = await fixture.send(
      "/api/encounters/" + consultation.id + "/rx/propose",
      "POST",
      {},
    );
    expect(proposed.status).toBe(200);
    const [proposal] = Schema.decodeUnknownSync(Schema.NonEmptyArray(PrescriptionProposal))(
      await proposed.json(),
    );
    expect(proposal.blocked).toBe(false);
    expect(proposal.medications[0]?.frequency).toContain("12 horas");
    const initialReview = await readSyntheticReviewResponse(
      await prepareSyntheticAiReviewResponse(fixture.send, patient.id, consultation.id, {
        proposalId: proposal.proposalId,
        quantities: ["1 embalagem"],
      }),
    );
    const created = await confirmSyntheticDocument(
      fixture.send,
      initialReview,
      acknowledge(initialReview),
    );
    assertPrescription(created);
    const amend = async (current: typeof created, notes: string) =>
      prepareSyntheticDocument(fixture.send, {
        target: {
          operation: "amend",
          id: current.entity.id,
          expectedUpdatedAt: current.entity.updatedAt,
          expectedSourceHead: current.sourceHead,
        },
        editorScope: await readActiveSyntheticEditorScope(
          fixture.send,
          patient.id,
          consultation.id,
          "prescription",
        ),
        mode: "clinical_record",
        content: syntheticPrescriptionContent({ medications: current.entity.medications, notes }),
      });

    clock = base + 2000;
    const ordinaryReview = requireReviewableDocument(
      await amend(created, "Controle: emenda normal antes da transição."),
    );
    const edited = await confirmSyntheticDocument(fixture.send, ordinaryReview, {
      ...acknowledge(ordinaryReview),
      amendmentReason: "Controle sintético antes da transição.",
    });
    assertPrescription(edited);
    clock = base + 3000;
    const waiting = requireReviewableDocument(
      await amend(edited, "Emenda preparada antes da nova coleta."),
    );
    expect(waiting.issues.some(({ code }) => code === "renal_block")).toBe(false);
    const prescriptionFacts = async () =>
      (await fixture.clinicalFacts())
        .filter(({ content }) =>
          ["PrescriptionCreated.v1", "PrescriptionUpdated.v1", "PrescriptionReviewed.v1"].includes(
            content.type,
          ),
        )
        .map(({ header }) => header.factId);
    const before = await prescriptionFacts();

    // The already persisted, future-dated observation enters the encounter cutoff.
    // No record or source head changes between review and confirmation.
    clock = base + 121000;
    const advisory = await fixture.send(
      "/api/prescriptions/" + edited.entity.id + "/preview",
      "POST",
      {
        expectedUpdatedAt: edited.entity.updatedAt,
        notes: "Revisão clínica depois da transição.",
      },
    );
    expect(advisory.status).toBe(200);
    expect(
      Schema.decodeUnknownSync(prescriptionPreviewOutputSchema)(await advisory.json()),
    ).toMatchObject({
      blocked: true,
      alerts: expect.arrayContaining([
        expect.objectContaining({ code: "renal_block", severity: "blocking" }),
      ]),
    });
    expect(await prescriptionFacts()).toEqual(before);
    const stale = await confirmSyntheticDocumentResponse(fixture.send, waiting, {
      ...acknowledge(waiting),
      amendmentReason: "Retificação que usa revisão expirada clinicamente.",
    });
    expect(stale.status, await stale.text()).toBe(409);
    expect(await prescriptionFacts()).toEqual(before);
    const fresh = await amend(edited, "Revisão após mudança efetiva do resultado renal.");
    expect(fresh.status).toBe("blocked");
    expect(fresh.issues).toContainEqual(
      expect.objectContaining({ code: "renal_block", severity: "blocking" }),
    );
  } finally {
    if (api) await api.close();
    now.mockRestore();
  }
}, 30000);

function assertPrescription<T extends { kind: string }>(
  value: T,
): asserts value is Extract<T, { kind: "prescription" }> {
  if (value.kind !== "prescription") throw new Error("Expected synthetic reviewed prescription.");
}
