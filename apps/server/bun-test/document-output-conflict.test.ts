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
