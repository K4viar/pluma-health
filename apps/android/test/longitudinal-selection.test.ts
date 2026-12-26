import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Schema } from "effect";
import {
  patientOverviewSummarySchema,
  patientOverviewVersionSchema,
} from "@pluma/contracts/ai/assistant";
import { carePlanViewSchema } from "@pluma/contracts/clinical/care-plan";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { examOrderListSchema } from "@pluma/contracts/clinical/exam-order-tracking";
import {
  prepareSyntheticDocument,
  confirmSyntheticDocument,
  requireReviewableDocument,
  syntheticReviewWarnings,
  syntheticExamRequestContent,
} from "../../../quality/fixtures/document-review";
import { createAndroidFixture } from "./hub-fixture";

test("a ranked overview quotes exact records and only suggests already documented open follow-ups", async () => {
  const allowed = "Resultado fictício de treinamento",
    foreign = "MARCADOR_DE_OUTRO_PACIENTE";
  let held = false,
    forged = false,
    calls = 0;
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      calls++;
      const body = JSON.stringify(prompt);
      expect(body).not.toContain(foreign);
      expect(body).toContain(allowed);
      if (held) {
        entered.resolve();
        await release.promise;
      }
      const content = forged
        ? { text: "Diagnóstico confirmado, retornar amanhã", sourceNumbers: [1] }
        : { sourceNumbers: [1] };
      return {
        content: [{ type: "text", text: JSON.stringify({ items: [content] }) }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 2, text: 2, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  const fixture = await createAndroidFixture({ models: { models: { scribe: model } } });
  try {
    const { api, hub } = fixture;
    await fixture.login();
    const patient = await api.patient(),
      other = await api.patient("52998224725");
    const path = "/api/assistant/patients/" + patient.id,
      planPath = "/api/patients/" + patient.id + "/care-plan",
      tracking = "/api/patients/" + patient.id + "/exam-tracking";
    for (const [id, label] of [
      [patient.id, allowed],
      [other.id, foreign],
    ])
      expect(
        (
          await api.send("/api/patient-safety", "POST", {
            patientId: id,
            category: "allergy",
            label,
          })
        ).status,
      ).toBe(201);
    const review = requireReviewableDocument(
      await prepareSyntheticDocument(api.send, {
        target: { operation: "create" },
        editorScope: { kind: "outside", patientId: patient.id, consultationId: null },
        mode: "clinical_record",
        content: syntheticExamRequestContent({
          requestedExams: ["Painel duplicado", "Painel duplicado"],
          clinicalIndication: "Indicação fictícia",
          outsideEncounterReason: "Revisão sintética",
          minimumNecessaryConfirmed: true,
        }),
      }),
    );
    const warnings = syntheticReviewWarnings(review);
    await confirmSyntheticDocument(api.send, review, {
      requestId: crypto.randomUUID(),
      ...(warnings.length
        ? {
            warningOverride: {
              reviewedWarnings: warnings,
              acknowledged: true,
              reason: "Teste sintético de conferência",
            },
          }
        : {}),
    });
    const readOrders = async () =>
      Schema.decodeUnknownSync(examOrderListSchema)(await (await api.send(tracking)).json());
    const orders = (await readOrders()).items;
    expect(orders).toHaveLength(2);
    const firstOrder = orders[0]!;
    const plan = Schema.decodeUnknownSync(carePlanViewSchema)(
      await (await api.send(planPath)).json(),
    );
    const goal = {
      id: crypto.randomUUID(),
      title: "Rever anotações",
      targetDate: null,
      notes: "",
      course: {
        source: { kind: "manual", basis: "clinician_observation" },
        purpose: "Exemplo",
        plan: "Rever registros",
        effectiveStartDate: null,
        effectiveEndDate: null,
      },
    };
    const changes = ["active", "paused"].map((status) => ({
      kind: "goal",
      operation: "create",
      reason: "Confirmado em teste",
      item: { ...goal, id: crypto.randomUUID(), status },
    }));
    expect(
      (
        await api.send(planPath, "POST", {
          requestId: crypto.randomUUID(),
          confirmed: true,
          expectedProfileHead: plan.profileHead,
          expectedProfileUpdatedAt: plan.profileUpdatedAt,
          changes,
        })
      ).status,
    ).toBe(200);
    const fetchSummary = () =>
      hub.request(path + "/overview-summary", patientOverviewSummarySchema, { method: "POST" });
    const marker = await hub.request(path + "/overview-version", patientOverviewVersionSchema);
    const summary = await fetchSummary();
    expect(marker.snapshot).toBe(summary.snapshot);
    expect(summary.selection).toBe("source-slots-v1");
    expect(summary.items[0]?.text).toContain(allowed);
    expect(summary.items[0]?.origin?.kind).toBe("patientSafetyEntry");
    expect(summary.items[0]?.origin?.sourceHead.length).toBe(43);
    const followUps = summary.followUps ?? [];
    expect(
      followUps.some((item) => item.origin.rowId === changes[0]?.item.id && item.due === null),
    ).toBe(true);
    expect(followUps.some((item) => item.origin.rowId === changes[1]?.item.id)).toBe(false);
    const linkedOrders = followUps.filter((item) => item.kind === "exam");
    expect(new Set(linkedOrders.map((item) => item.origin.sourceId)).size).toBe(2);
    expect(
      linkedOrders.map((item) => item.order?.occurrence).toSorted((a, b) => (a ?? 0) - (b ?? 0)),
    ).toEqual([0, 1]);
    expect((await readOrders()).items).toEqual(orders);
    const facts = await api.clinicalFacts();
    expect(facts.filter((f) => f.content.type === "OverviewSourcesSelected.v1")).toHaveLength(1);
    expect(
      JSON.stringify(facts.filter((f) => f.content.type === "OverviewSourcesSelected.v1")),
    ).not.toContain(allowed);
    forged = true;
    expect((await api.send(path + "/overview-summary", "POST")).ok).toBe(false);
    forged = false;
    held = true;
    const pending = api.send(path + "/overview-summary", "POST");
    await entered.promise;
    expect(
      (
        await api.send(tracking + "/items/" + firstOrder.id, "POST", {
          kind: "cancelled",
          requestId: crypto.randomUUID(),
          expectedSourceHead: firstOrder.sourceHead,
          reason: "Cancelado no teste sintético",
        })
      ).status,
    ).toBe(200);
    release.resolve();
    expect((await pending).status).toBe(409);
    held = false;
    const after = await fetchSummary();
    expect(after.snapshot).not.toBe(marker.snapshot);
    expect(after.followUps?.filter((f) => f.kind === "exam")).toHaveLength(1);
    const visit = Schema.decodeUnknownSync(consultationOutputSchema)(
      await (await api.send("/api/consultations/start", "POST", { patientId: patient.id })).json(),
    );
    expect(visit.consultation.aiPreference).not.toBe("informed");
    const before = calls;
    expect(
      (await api.send(path + "/overview-summary", "POST", { knownSnapshot: after.snapshot }))
        .status,
    ).toBe(409);
    expect(calls).toBe(before);
  } finally {
    release.resolve();
    await fixture.close();
  }
}, 30000);
