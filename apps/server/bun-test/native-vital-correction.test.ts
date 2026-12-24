import { expect, test } from "bun:test";
import {
  prepareSyntheticDocument,
  requireReviewableDocument,
  confirmSyntheticDocumentResponse,
  readActiveSyntheticEditorScope,
  syntheticPrescriptionContent,
  syntheticReviewWarnings,
} from "../../../quality/fixtures/document-review";
import { Effect, Schema } from "effect";
import { publishSnapshot } from "@pluma/vault-store";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import { clinicalRevisionListOutputSchema } from "@pluma/contracts/revision";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import {
  vitalSignsOutputSchema,
  vitalSignsListOutputSchema,
} from "@pluma/contracts/clinical-summary";
import { PatientLongitudinalContext } from "@pluma/contracts/realtime/encounter-api";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

const decode = async (r: Response) =>
  Schema.decodeUnknownSync(vitalSignsOutputSchema)(await r.json()).vitalSigns;

test("vital corrections survive encrypted restore and affect future views, not issued records", async () => {
  const api = await createNativeHttpFixture();
  let copy: typeof api | undefined;
  try {
    const patient = await api.patient(),
      other = await api.patient("52998224725");
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await (await api.send("/api/consultations/start", "POST", { patientId: patient.id })).json(),
    );
    const scope = { patientId: patient.id, consultationId: consultation.id };
    const create = (data: object) => api.send("/api/vital-signs", "POST", { ...scope, ...data });

    const firstTime = "2021-01-01T09:00:00-03:00",
      startTime = "2021-02-02T09:00:00-03:00";
    expect((await create({ weightKg: 33, takenAt: firstTime })).status).toBe(201);
    const initial = {
      requestId: crypto.randomUUID(),
      weightKg: 44,
      heightCm: 160,
      takenAt: startTime,
    };
    const first = await decode(await create(initial));
    expect(first).toMatchObject({ ...scope, revision: 1, bmi: 17.2 });
    const endpoint = "/api/patients/" + patient.id + "/vital-signs/" + first.id;
    const patch = (body: object) => api.send(endpoint, "PATCH", body);
    const archive = await api.send("/api/patient-documents", "POST", {
      ...scope,
      documentType: "report",
      title: "Teste sintético",
      fileName: "fixture.txt",
      mimeType: "text/plain",
      sizeBytes: 3,
      contentBase64: "YWJj",
    });
    expect(archive.status).toBe(201);
    const review = requireReviewableDocument(
      await prepareSyntheticDocument(api.send, {
        target: { operation: "create" },
        editorScope: await readActiveSyntheticEditorScope(
          api.send,
          patient.id,
          consultation.id,
          "prescription",
        ),
        mode: "clinical_record",
        content: syntheticPrescriptionContent({
          medications: [
            {
              medicationName: "Medicamento sintético",
              dosage: "Original",
              route: "sintética",
              frequency: "sintética",
              duration: "sintética",
              quantity: "sintética",
              instructions: "",
            },
          ],
        }),
      }),
    );
    const warnings = syntheticReviewWarnings(review);
    const rx = await confirmSyntheticDocumentResponse(api.send, review, {
      requestId: crypto.randomUUID(),
      ...(warnings.length && {
        warningOverride: {
          acknowledged: true,
          reviewedWarnings: warnings,
          reason: "Conferência do cenário sintético, apenas registro clínico",
        },
      }),
    });
    expect(rx.status).toBe(201);
    const chart = async (f: typeof api) =>
      Schema.decodeUnknownSync(chartExportSchema)(
        await (
          await f.send("/api/exports/patients/" + patient.id + "/chart", "POST", {
            confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
            purpose: "Teste sintético de retificação",
          })
        ).json(),
      );
    const originalChart = await chart(api);
    const command = {
      expectedRevision: 1,
      requestId: crypto.randomUUID(),
      reason: "Conferência sintética",
      weightKg: 48,
    };
    for (const invalid of [
      { reason: " " },
      { weightKg: -3 },
      { oxygenSaturationPercent: 101 },
      { respiratoryRateBpm: 2 },
      { takenAt: "2021-02-30T12:00:00Z" },
      { takenAt: "2021-02-03T12:00:00" },
      { takenAt: "2099-01-01T00:00:00Z" },
      { takenAt: "1990-01-01T01:59:59Z" },
      { bmi: 42 },
      { patientId: other.id },
      { consultationId: null },
      { createdAt: first.createdAt },
      { weightKg: 44 },
      { requestId: null },
    ])
      expect((await patch({ ...command, ...invalid })).status, JSON.stringify(invalid)).toBe(400);
    expect((await api.send(endpoint.replace(patient.id, other.id), "PATCH", command)).status).toBe(
      409,
    );
    const alternate = { ...command, weightKg: 52, requestId: crypto.randomUUID() };
    const race = await Promise.all([patch(command), patch(alternate)]);
    expect(race.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([200, 409]);
    const winner = race[0].ok ? command : alternate,
      second = await decode(race.find((r) => r.ok)!);
    expect(second).toMatchObject({
      ...scope,
      revision: 2,
      weightKg: winner.weightKg,
      id: first.id,
      bmi: Math.round((winner.weightKg / 2.56) * 10) / 10,
      createdAt: first.createdAt,
      takenAt: first.takenAt,
    });
    const finalCommand = {
      ...command,
      expectedRevision: 2,
      requestId: crypto.randomUUID(),
      weightKg: 50,
      reason: "Conferência do original sintético",
      takenAt: "2021-02-10T08:25:00-03:00",
    };
    const third = await decode(await patch(finalCommand));
    expect(third).toMatchObject({ revision: 3, bmi: 19.5 });
    expect(await decode(await patch(winner))).toEqual(second);
    expect(await decode(await create(initial))).toEqual(first);
    expect((await patch({ ...winner, weightKg: 53 })).status).toBe(409);
    const snapshot = await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (service) =>
        service.withVault((vault) =>
          Effect.promise(() => publishSnapshot(vault, api.directory, api.directory)),
        ),
      ),
    );
    copy = await createNativeHttpFixture(undefined, {
      snapshot: snapshot.path,
      passphrase: nativeSyntheticPassphrase,
    });
    for (const f of [api, copy]) {
      const current = Schema.decodeUnknownSync(vitalSignsListOutputSchema)(
        await (await f.send("/api/patients/" + patient.id + "/vital-signs")).json(),
      ).vitalSigns;
      expect(current).toHaveLength(2);
      expect(current[0]).toEqual(third);
      const longitudinal = Schema.decodeUnknownSync(PatientLongitudinalContext)(
        await (await f.send("/api/patients/" + patient.id + "/longitudinal")).json(),
      );
      expect(longitudinal.vitals.map((row) => [row.weightKg, row.revision])).toEqual([
        [33, 1],
        [50, 3],
      ]);
      expect(
        await (
          await f.send(
            "/api/prescriptions/pediatric-weight?patientId=" +
              patient.id +
              "&consultationId=" +
              consultation.id,
          )
        ).json(),
      ).toEqual({ weightKg: 50, measuredAt: finalCommand.takenAt });
      const history = Schema.decodeUnknownSync(clinicalRevisionListOutputSchema)(
        await (await f.send("/api/revisions?entityType=vitalSigns&entityId=" + first.id)).json(),
      ).revisions;
      expect(history).toHaveLength(3);
      expect(history[0]?.nextSnapshot).toMatchObject({ weightKg: 44, bmi: 17.2 });
      expect(history[1]?.previousSnapshot).toEqual(history[0]?.nextSnapshot ?? null);
      expect(history[2]?.previousSnapshot).toEqual(history[1]?.nextSnapshot ?? null);
      expect(history[2]).toMatchObject({
        ...scope,
        entityId: first.id,
        reason: finalCommand.reason,
        actorUserId: expect.any(String),
        nextSnapshot: { weightKg: 50, bmi: 19.5 },
      });
      const exported = await chart(f);
      expect(exported.clinicalRevisions.filter((row) => row.entityId === first.id)).toEqual(
        history,
      );
      expect(exported.vitalSigns[0]).toEqual(third);
      expect(exported.prescriptions).toEqual(originalChart.prescriptions);
      expect(exported.patientDocuments).toEqual(originalChart.patientDocuments);
      expect(exported.patientDocuments[0]?.contentBase64).toBe("YWJj");
      expect(
        exported.auditEvents.filter((row) => row.type === "vitalSigns.corrected"),
      ).toHaveLength(2);
    }
  } finally {
    try {
      await copy?.close();
    } finally {
      await api.close();
    }
  }
}, 30000);
