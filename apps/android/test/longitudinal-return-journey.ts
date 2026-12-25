import { expect } from "bun:test";
import { Schema } from "effect";
import { returnReviewSchema } from "@pluma/contracts/clinical/return-review";
import { carePlanViewSchema } from "@pluma/contracts/clinical/care-plan";
import { documentTemplateSchema } from "@pluma/contracts/clinical/library";
import type { createAndroidFixture } from "./hub-fixture";

// Continue the real, isolated Android HTTP encounter after the initial visit was completed.
// Every command uses the authenticated session; there is no in-memory shortcut or auto-review.
export async function verifyLongitudinalReturn(
  fixture: Awaited<ReturnType<typeof createAndroidFixture>>,
  patientId: string,
  initialConsultationId: string,
  orderId: string,
) {
  const { api, hub } = fixture;
  const send = (path: string, method = "GET", body?: unknown) =>
    api.send(path, method, body, fixture.cookie());
  const readOrder = () => hub.documents.listExamTracking(patientId);
  const atIssue = (await readOrder()).items.filter((item) => item.orderId === orderId);
  expect(atIssue.map((item) => item.label).toSorted()).toEqual(["Ferritina", "Hemograma"]);
  expect(atIssue.every((item) => item.open && item.evidence.length === 0)).toBe(true);
  const tracked = atIssue.find((item) => item.label === "Ferritina")!;
  const remaining = atIssue.find((item) => item.label === "Hemograma")!;
  expect(remaining.id).not.toBe(tracked.id);
  expect(remaining.issuedSourceHead).toBe(tracked.issuedSourceHead);

  const templateResponse = await send("/api/library/templates", "POST", {
    title: "Retorno sintético de exames",
    contentJson: {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Plano" }] },
        { type: "paragraph" },
      ],
    },
    workflow: { kind: "evolution", visitTypes: ["follow_up"] },
  });
  expect(templateResponse.status).toBe(201);
  const { template } = Schema.decodeUnknownSync(
    Schema.Struct({ template: documentTemplateSchema }),
  )(await templateResponse.json());
  if (!template.contentRevision) throw new Error("Modelo de retorno sem revisão");
  const { consultation: followup } = await hub.consultations.startConsultation({
    patientId,
    appointmentId: null,
    visitType: "follow_up",
    templateId: template.id,
    expectedTemplateContentRevision: template.contentRevision,
  });
  expect(followup.id).not.toBe(initialConsultationId);
  expect(followup.visitType).toBe("follow_up");
  expect(followup.plan).toBe("");
  const path = "/api/patients/" + patientId;
  const readReturn = async () => {
    const response = await send(path + "/return-review?consultationId=" + followup.id);
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(returnReviewSchema)(await response.json());
  };
  const initial = await readReturn();
  expect(initial.previous?.consultationId).toBe(initialConsultationId);
  expect(initial.previous?.plan).toBe("Conferir exames no retorno sintético.");
  expect(initial.pending.some((item) => item.id === tracked.id && item.status === "open")).toBe(
    true,
  );

  const measurement = { kind: "censored", operator: "<", threshold: 5 } as const;
  const command = {
    requestId: hub.newRequestId(),
    consultationId: followup.id,
    analyte: "Ferritina",
    value: measurement,
    unit: "ng/mL",
    measuredAt: "2025-05-22",
  };
  const lab = await hub.clinical.createLabResult(patientId, command);
  expect(await hub.clinical.createLabResult(patientId, command)).toEqual(lab);
  const listed = await readOrder();
  const candidate = listed.candidates.find(
    (item) => item.id === lab.id && item.kind === "labResult",
  );
  if (!candidate || !lab.sourceHead) throw new Error("Laudo confirmado não tem referência exata.");
  expect(candidate).toMatchObject({
    sourceHead: lab.sourceHead,
    measurement: { value: measurement, unit: "ng/mL" },
  });
  expect(listed.items.find((item) => item.id === tracked.id)?.evidence).toEqual([]);
  const evidence = [{ kind: candidate.kind, id: candidate.id, sourceHead: candidate.sourceHead }];
  const received = {
    kind: "receive",
    requestId: hub.newRequestId(),
    expectedSourceHead: tracked.sourceHead,
    reason: "Resultado sintético conferido.",
    evidence,
    receipt: "complete",
  } as const;
  await hub.documents.updateExamTracking(patientId, tracked.id, received);
  const beforeReview = (await readOrder()).items.find((item) => item.id === tracked.id)!;
  expect(beforeReview).toMatchObject({ trackingStatus: "awaiting_review", open: true });
  const review = {
    kind: "review",
    requestId: hub.newRequestId(),
    expectedSourceHead: beforeReview.sourceHead,
    evidence,
    receipt: "complete",
    note: "Revisto no retorno sintético.",
    completed: true,
    returnConsultationId: followup.id,
  } as const;
  await hub.documents.updateExamTracking(patientId, tracked.id, review);
  expect(await hub.documents.updateExamTracking(patientId, tracked.id, review)).toEqual({
    ok: true,
  });

  const course = {
    effectiveStartDate: "2025-05-22",
    effectiveEndDate: null,
    purpose: "Seguimento sintético",
    plan: "Aguardar o hemograma ainda pendente.",
    source: {
      kind: "encounter",
      consultationId: followup.id,
      sourceHead: initial.consultationSourceHead,
    },
  };
  const goal = {
    id: hub.newRequestId(),
    title: "Rever hemograma sintético",
    status: "active",
    targetDate: null,
    notes: "",
    course,
  };
  const care = {
    requestId: hub.newRequestId(),
    confirmed: true,
    expectedProfileHead: initial.carePlan.profileHead,
    expectedProfileUpdatedAt: initial.carePlan.profileUpdatedAt,
    changes: [
      { kind: "goal", operation: "create", reason: "Revisão expressa no retorno", item: goal },
    ],
  };
  const change = await send(path + "/care-plan", "POST", care);
  expect(change.status).toBe(200);
  const updated = Schema.decodeUnknownSync(carePlanViewSchema)(await change.json());
  expect(updated.goals.find((g) => g.id === goal.id)).toMatchObject({
    course: { source: course.source },
  });
  const final = await readReturn();
  expect(final.pending.some((item) => item.id === tracked.id)).toBe(false);
  expect(final.pending.find((item) => item.id === remaining.id)).toMatchObject({ status: "open" });
  expect(final.changes.find((item) => item.id === goal.id)).toMatchObject({
    kind: "goal",
    state: "created",
  });
  expect(await readReturn()).toEqual(final);

  // A repeat review cannot erase an unreviewed correction. The original lab is historical, not overwritten.
  const corrected = await hub.clinical.correctLabResult(patientId, lab.id, {
    requestId: hub.newRequestId(),
    expectedRevision: lab.revision,
    expectedSourceHead: lab.sourceHead,
    value: 0,
    reason: "Valor numérico confirmado pelo laboratório sintético.",
  });
  expect(corrected).toMatchObject({ id: lab.id, value: 0, measuredAt: lab.measuredAt });
  expect(corrected.sourceHead).not.toBe(lab.sourceHead);
  expect((await readOrder()).items.find((item) => item.id === tracked.id)).toMatchObject({
    trackingStatus: "needs_review",
    open: true,
  });
  const reopened = await readReturn();
  expect(reopened.pending.find((item) => item.id === tracked.id)?.status).toBe("open");
  expect(reopened.pending.find((item) => item.id === remaining.id)?.status).toBe("open");
}
