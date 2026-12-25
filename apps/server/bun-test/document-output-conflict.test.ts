import { MockLanguageModelV4 } from "ai/test";
import { assistantThreadSchema } from "@pluma/contracts/ai/assistant";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import {
  VersionedEncounterLabResult,
  PatientLongitudinalContext,
} from "@pluma/contracts/realtime/encounter-api";
import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import {
  applyDelta,
  exportDelta,
  inspectDelta,
  publishSnapshot,
  type Vault,
} from "@pluma/vault-store";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { getClinicalRecord } from "@pluma/projections/record";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import {
  documentLayoutListSchema,
  documentOutputSchema,
  type DocumentLayoutSnapshot,
} from "@pluma/contracts/clinical/document-review";
import { NativePatientOutputSchema, type NativePatient } from "@pluma/contracts/native-patient";
import { clinicalSigningPrepared } from "@pluma/contracts/patient-document";
import {
  attestSyntheticPatient,
  confirmSyntheticDocument,
  prepareSyntheticDocument,
  requireReviewableDocument,
} from "../../../quality/fixtures/document-review";
import { configureSigningProfessional } from "./signing-review-helpers";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

const unexpectedEarlyReply = (response: Response) => {
  throw new Error("Operação terminou antes da alteração clínica: " + response.status);
};

type Fixture = Awaited<ReturnType<typeof createNativeHttpFixture>>;
const inVault = <A>(api: Fixture, run: (vault: Vault) => Promise<A> | A) =>
  api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (service) =>
      service.withVault((vault) => Effect.promise(async () => run(vault))),
    ),
  );

test("new formal output and a pending signing preview reject identity or layout peer conflicts even at the approved common ancestor", async () => {
  const api = await createNativeHttpFixture(undefined, undefined, {
    configuration: () => null,
    crm: "CRM-SP 12345",
  });
  let peer: Fixture | undefined;
  try {
    await configureSigningProfessional(api.send);
    const identityPatient = await api.patient();
    const layoutPatient = await api.patient("52998224725");
    expect(
      (
        await api.send("/api/letterheads", "POST", {
          name: "Timbrado sintético",
          clinicName: "Clínica exclusivamente sintética",
          sharedWithClinic: true,
          marginMm: 18,
        })
      ).status,
    ).toBe(201);
    const layouts = Schema.decodeUnknownSync(documentLayoutListSchema)(
      await (await api.send("/api/letterheads?view=review")).json(),
    );
    const layout = layouts.letterheads[0];
    if (!layout) throw Error("Missing synthetic layout");

    const issue = async (patient: NativePatient, selected?: DocumentLayoutSnapshot) => {
      const review = requireReviewableDocument(
        await prepareSyntheticDocument(api.send, {
          target: { operation: "create" },
          editorScope: { kind: "outside", patientId: patient.id, consultationId: null },
          mode: selected ? "electronic_candidate" : "paper",
          identityCheck: await attestSyntheticPatient(api.send, patient.id),
          ...(selected && {
            letterheadId: selected.letterheadId,
            expectedLetterheadSourceHead: selected.sourceHead,
          }),
          content: {
            kind: "examRequest",
            purpose: {
              kind: "exam_request",
              diagnosisDisclosure: { kind: "absent" },
              minimumNecessaryConfirmed: true,
            },
            requestedExams: ["Exame exclusivamente sintético"],
            clinicalIndication: "Indicação sintética",
            notes: "",
            outsideEncounterReason: "Solicitação sintética avulsa",
          },
        }),
      );
      const result = await confirmSyntheticDocument(api.send, review, {
        requestId: crypto.randomUUID(),
      });
      return {
        kind: result.kind,
        sourceId: result.entity.id,
        patientId: patient.id,
        expectedSourceHead: result.sourceHead,
        expectedUpdatedAt: result.entity.updatedAt,
      };
    };
    const identityIssue = await issue(identityPatient);
    const layoutIssue = await issue(layoutPatient, layout);
    const output = async ({ expectedUpdatedAt: _unused, ...input }: typeof identityIssue) =>
      Schema.decodeUnknownSync(documentOutputSchema)(
        await (await api.send("/api/document-output", "POST", input)).json(),
      );
    expect((await output(identityIssue)).status).toBe("paper");
    expect((await output(layoutIssue)).status).toBe("electronic_candidate");

    const pendingResponse = await api.send("/api/vidaas/prepare", "POST", {
      ...layoutIssue,
      provider: "externalPdf",
      confirmIdentityBinding: true,
      cpf: "12345678909",
    });
    expect(pendingResponse.status, await pendingResponse.clone().text()).toBe(201);
    const pending = Schema.decodeUnknownSync(clinicalSigningPrepared)(await pendingResponse.json());
    const previewPath = "/api/vidaas/attempts/" + pending.attemptId + "/preview-json";
    expect((await api.send(previewPath)).status).toBe(200);

    const snapshot = await inVault(api, (vault) =>
      publishSnapshot(vault, api.directory, api.directory),
    );
    peer = await createNativeHttpFixture(undefined, {
      snapshot: snapshot.path,
      passphrase: nativeSyntheticPassphrase,
    });
    for (const [fixture, name, margin] of [
      [api, "Nome sintético em dispositivo A", 20],
      [peer, "Nome sintético em dispositivo B", 24],
    ] as const) {
      const {
        id,
        createdAt: _created,
        updatedAt: _updated,
        revision,
        ...demographics
      } = identityPatient;
      const corrected = await fixture.send("/api/patients/" + id, "PATCH", {
        requestId: crypto.randomUUID(),
        expectedRevision: revision,
        reason: "Correção divergente sintética",
        demographics: { ...demographics, fullName: name },
      });
      expect(corrected.status, await corrected.clone().text()).toBe(200);
      expect(
        (
          await fixture.send("/api/letterheads/" + layout.letterheadId, "PATCH", {
            marginMm: margin,
          })
        ).status,
      ).toBe(200);
    }
    const delta = await inVault(peer, (vault) => exportDelta(vault, { directory: api.directory }));
    await inVault(api, async (vault) => {
      const reducers = { projection: nativeVaultReducer };
      await applyDelta(vault, delta.path, reducers, {
        ...inspectDelta(vault, delta.path, reducers),
        safetyDirectory: api.directory,
        confirmation: "APLICAR",
      });
      expect(vault.readStreamConflict(identityPatient.id)?.alternatives).toHaveLength(2);
      const layoutAncestor = getClinicalRecord(vault, "letterhead", layout.letterheadId);
      if (!layoutAncestor) throw Error("Missing synthetic layout ancestor");
      expect(layoutAncestor.revision.head).toBe(layout.sourceHead);
      expect(layoutAncestor.entity.marginMm).toBe(18);
      expect(vault.readStreamConflict(layoutAncestor.streamId)?.alternatives).toHaveLength(2);
    });
    const currentPatient = Schema.decodeUnknownSync(NativePatientOutputSchema)(
      await (await api.send("/api/patients/" + identityPatient.id)).json(),
    ).patient;
    expect(currentPatient.revision.head).toBe(identityPatient.revision.head);
    const [identityBlocked, layoutBlocked, pendingStatus] = await Promise.all([
      output(identityIssue),
      output(layoutIssue),
      api.send(previewPath).then((response) => response.status),
    ]);
    expect([identityBlocked.status, layoutBlocked.status, pendingStatus]).toEqual([
      "blocked",
      "blocked",
      409,
    ]);
  } finally {
    await peer?.close();
    await api.close();
  }
}, 45_000);

test("manual history remains reviewable while model/score/Rx and anonymized export reject disputed lab data before generation", async () => {
  const began = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  const beganDoc = Promise.withResolvers<void>(),
    beganExport = Promise.withResolvers<void>(),
    completeFirst = Promise.withResolvers<void>();
  const model = new MockLanguageModelV4({
    doGenerate: async ({ responseFormat }) => {
      const document = responseFormat?.type === "json";
      if (document) {
        beganDoc.resolve();
        await completeFirst.promise;
      } else {
        began.resolve();
        await resume.promise;
      }
      return {
        content: [
          {
            type: "text",
            text: document
              ? JSON.stringify({
                  proposedText: "Sugestão sintética.",
                  summary: "Pontuação.",
                  sourceNumbers: [],
                })
              : "Resposta sintética anterior à sincronização.",
          },
        ],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  const api = await createNativeHttpFixture({
    models: {
      models: { scribe: model },
      openMedPiiDetector: async () => {
        beganExport.resolve();
        await completeFirst.promise;
        return [];
      },
    },
  });
  let peer: Fixture | undefined;
  try {
    const patient = await api.patient();
    const start = await api.send("/api/consultations/start", "POST", {
      patientId: patient.id,
      aiPreference: "informed",
    });
    expect(start.status).toBe(201);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json());
    const labs = "/api/patients/" + patient.id + "/labs";
    const create = await api.send(labs, "POST", {
      requestId: crypto.randomUUID(),
      consultationId: consultation.id,
      analyte: "creatinine",
      unit: "mg/dL",
      value: 1.0,
      measuredAt: "2025-12-01",
    });
    expect(create.status).toBe(201);
    const lab = Schema.decodeUnknownSync(VersionedEncounterLabResult)(await create.json());
    const snapshot = await inVault(api, (v) => publishSnapshot(v, api.directory, api.directory));
    peer = await createNativeHttpFixture(undefined, {
      snapshot: snapshot.path,
      passphrase: nativeSyntheticPassphrase,
    });
    expect(
      (await api.send("/api/settings/ai", "PUT", { deidentifier: { kind: "openmed_pii" } })).status,
    ).toBe(200);
    const exportUrl = "/api/exports/patients/" + patient.id + "/anonymized-case";
    const pendingExport = api.send(exportUrl, "POST", {
      confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
    });
    const pendingDoc = api.send("/api/assistant/improve-document", "POST", {
      consultationId: consultation.id,
      documentTitle: "Evolução",
      currentText: "Texto sintético.",
      instruction: "Revise a pontuação.",
    });
    await Promise.race([
      Promise.all([beganExport.promise, beganDoc.promise]),
      pendingExport.then(unexpectedEarlyReply),
      pendingDoc.then(unexpectedEarlyReply),
    ]);
    for (const [client, value] of [
      [api, 1.2],
      [peer, 2.7],
    ] as const) {
      const r = await client.send(labs + "/" + lab.id, "PATCH", {
        requestId: crypto.randomUUID(),
        expectedRevision: lab.revision,
        expectedSourceHead: lab.sourceHead,
        value,
        reason: "Correção sintética do laudo",
      });
      expect(r.status, await r.clone().text()).toBe(200);
    }
    completeFirst.resolve();
    for (const response of await Promise.all([pendingExport, pendingDoc])) {
      expect({ status: response.status, body: await response.text() }).toEqual({
        status: 409,
        body: expect.stringContaining("resultados laboratoriais mudaram durante a geração"),
      });
    }
    const opened = await api.send("/api/assistant/threads", "POST", {
      title: "Discussão sintética",
      consultationId: consultation.id,
    });
    expect(opened.status).toBe(201);
    const thread = Schema.decodeUnknownSync(assistantThreadSchema)(await opened.json());
    const threadUrl = "/api/assistant/threads/" + thread.id;
    const pending = api.send(threadUrl + "/messages", "POST", {
      content: "Confira o contexto laboratorial.",
    });
    await Promise.race([
      began.promise,
      pending.then((response) => {
        throw new Error("Geração terminou antes da sincronização: " + response.status);
      }),
    ]);
    const delta = await inVault(peer, (v) => exportDelta(v, { directory: api.directory }));
    await inVault(api, (v) =>
      applyDelta(
        v,
        delta.path,
        { projection: nativeVaultReducer },
        {
          ...inspectDelta(v, delta.path, { projection: nativeVaultReducer }),
          safetyDirectory: api.directory,
          confirmation: "APLICAR",
        },
      ),
    );
    resume.resolve();
    const rejected = await pending;
    expect(rejected.status, await rejected.clone().text()).toBe(409);
    expect(
      Schema.decodeUnknownSync(assistantThreadSchema)(await (await api.send(threadUrl)).json())
        .messages,
    ).toHaveLength(0);
    const context = await api.send("/api/patients/" + patient.id + "/longitudinal");
    expect(context.status).toBe(200);
    const result = Schema.decodeUnknownSync(PatientLongitudinalContext)(await context.json());
    expect(result.latestCreatinine).toBeNull();
    expect(result.labs[0]?.pendingConflict?.alternativeHeads).toHaveLength(2);
    const prefix = "/api/encounters/" + consultation.id;
    for (const [path, body] of [
      [prefix + "/scores/propose", {}],
      [prefix + "/rx/propose", {}],
      [prefix + "/scribe/propose", {}],
      ["/api/assistant/patients/" + patient.id + "/overview-summary", {}],
      [
        "/api/exports/patients/" + patient.id + "/anonymized-case",
        { confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA" },
      ],
    ] as const) {
      const reply = await api.send(path, "POST", body),
        text = await reply.text();
      expect({ code: reply.status, body: text }, path).toEqual({
        code: 409,
        body: expect.stringContaining("resultados laboratoriais com versões divergentes"),
      });
    }
  } finally {
    completeFirst.resolve();
    resume.resolve();
    if (peer) await peer.close();
    await api.close();
  }
}, 60000);
