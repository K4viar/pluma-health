import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cause, Effect, Exit, Schema } from "effect";
import { patientDocumentListOutputSchema } from "@pluma/contracts/patient-document";
import { NativePatientOutputSchema, type NativeActor } from "@pluma/contracts/native-patient";
import { prescriptionOutputSchema, type Prescription } from "@pluma/contracts/prescription";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { getClinicalRecord } from "@pluma/projections/record";
import { validateDeltaGraph } from "@pluma/projections/integrity";
import {
  applyDelta,
  exportDelta,
  inspectDelta,
  publishSnapshot,
  type Vault,
} from "@pluma/vault-store";
import type { ExternalPrescriptionProviderPort } from "@pluma/contracts/rx/provider";
import {
  makeHttpExternalPrescriptionProvider,
  readExternalPrescriptionProvidersConfig,
} from "@pluma/server-runtime/external-prescription-http";
import { ExternalPrescriptionRegistry } from "@pluma/server-runtime/prescription-provider";
import { authorize } from "../src/native-route-access";
import { readVaultSession, signOutSession } from "@pluma/server-runtime/native-auth";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import {
  attestSyntheticPatient,
  configureSyntheticProfessional,
  confirmSyntheticDocument,
  prepareSyntheticDocument,
  requireReviewableDocument,
  syntheticPrescriptionContent,
  syntheticReviewWarnings,
} from "../../../quality/fixtures/document-review";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

type Fixture = Awaited<ReturnType<typeof createNativeHttpFixture>>;
async function setupProviderPatient(api: Fixture) {
  await configureSyntheticProfessional(api.send);
  const response = await api.send("/api/patients", "POST", {
    requestId: crypto.randomUUID(),
    demographics: {
      fullName: "Paciente exclusivamente sintético",
      documentId: "93541134780",
      dateOfBirth: "1990-01-01",
      sexGender: "not_disclosed",
      address: "Endereço residencial exclusivamente sintético",
    },
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return Schema.decodeUnknownSync(NativePatientOutputSchema)(await response.json()).patient;
}
async function prepareRx(
  api: Fixture,
  patientId: string,
  medicationName: string,
  mode: "electronic_candidate" | "paper" | "clinical_record",
) {
  return prepareSyntheticDocument(api.send, {
    target: { operation: "create" },
    editorScope: { kind: "outside", patientId, consultationId: null },
    mode,
    ...(mode === "clinical_record"
      ? {}
      : { identityCheck: await attestSyntheticPatient(api.send, patientId) }),
    content: syntheticPrescriptionContent({
      medications: [
        {
          medicationName,
          dosage: "Dose sintética",
          route: "oral",
          frequency: "Frequência sintética",
          duration: "Período sintético",
          quantity: "Quantidade sintética",
        },
      ],
      outsideEncounterReason: "Validação sintética fora do atendimento",
    }),
  });
}
async function reviewedRx(
  api: Fixture,
  patientId: string,
  medication: string,
  mode: "electronic_candidate" | "clinical_record" = "electronic_candidate",
): Promise<Prescription & { sourceHead: string }> {
  const review = requireReviewableDocument(await prepareRx(api, patientId, medication, mode));
  const warnings = syntheticReviewWarnings(review);
  const issued = await confirmSyntheticDocument(api.send, review, {
    requestId: crypto.randomUUID(),
    ...(warnings.length
      ? {
          warningOverride: {
            acknowledged: true,
            reviewedWarnings: warnings,
            reason: "Revisão clínica sintética documentada",
          },
        }
      : {}),
  });
  if (issued.kind !== "prescription") throw new Error("Unexpected synthetic document.");
  expect(issued.entity.issue?.mode).toBe(mode);
  return { ...issued.entity, sourceHead: issued.sourceHead };
}

test("external provider execution requires consent, a current patient and revision, and a durable preceding audit", async () => {
  const operations: string[] = [];
  let readFacts: Fixture["clinicalFacts"];
  const auditBefore = (operation: string) =>
    Effect.promise(async () => {
      const audit = (await readFacts()).filter(
        ({ content }) => content.type === "ExternalPrescriptionTransmissionAuthorized.v1",
      );
      expect(audit).toHaveLength(operations.length + 1);
      expect(audit.at(-1)?.content.payload).toMatchObject({
        data: {
          operation,
          confirmed: true,
          expectedSourceHead: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
          actorSessionId: expect.any(String),
        },
      });
      operations.push(operation);
    });
  const provider = {
    providerId: "synthetic-rx-provider",
    displayName: "Synthetic in-process provider",
    requiresCloudTransmission: true,
    supportsDigitalSignature: true,
    createDraft: ({ prescription, issuer, sourceHead }) => {
      expect(sourceHead).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(prescription).not.toHaveProperty("signatureDigital");
      expect(prescription).not.toHaveProperty("issue");
      expect(prescription.medications[0]).not.toHaveProperty("catalogSelection");
      expect(Object.keys(issuer).toSorted()).toEqual(["name", "role"]);
      return auditBefore("createDraft").pipe(Effect.as({ draftId: prescription.id }));
    },
    getStatus: () => auditBefore("getStatus").pipe(Effect.as("pending" as const)),
    fetchSignedArtifact: () => auditBefore("fetchSignedArtifact").pipe(Effect.as(null)),
  } satisfies typeof ExternalPrescriptionProviderPort.Service;
  const api = await createNativeHttpFixture({ externalPrescriptionProviders: [provider] });
  try {
    readFacts = api.clinicalFacts;
    const patient = await setupProviderPatient(api);
    const { actor, sessionId } = await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) =>
          Effect.sync(() => {
            const headers = new Headers({ Cookie: api.cookie });
            const active = readVaultSession(vault, headers);
            if (!active) throw new Error("Synthetic session unavailable");
            return {
              actor: authorize(vault, headers, "clinical:write"),
              sessionId: active.sessionId,
            };
          }),
        ),
      ),
    );
    const prescription = await reviewedRx(api, patient.id, "Paracetamol");
    expect(prescription.issue?.regimeAssessment).toMatchObject({
      kind: "single",
      regime: "ordinary",
    });
    const input = {
      confirmed: true,
      providerId: provider.providerId,
      prescriptionId: prescription.id,
      patientId: patient.id,
      revision: prescription.updatedAt,
      expectedSourceHead: prescription.sourceHead,
    };
    const transmit = (value: unknown, from: NativeActor = actor, fromSession = sessionId) =>
      api.runtime.runPromise(
        Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
          registry.createDraft(from, fromSession, value),
        ),
      );
    const invalid = [
      { ...input, confirmed: false },
      { ...input, providerId: "disabled" },
      { ...input, patientId: crypto.randomUUID() },
      { ...input, revision: "2020-01-01T12:00:00Z" },
      // A different head cannot reuse consent even with the exact same display timestamp.
      { ...input, expectedSourceHead: "Z".repeat(43) },
    ];
    await Promise.all(
      invalid.map(async (value) => {
        await expect(transmit(value)).rejects.toBeDefined();
      }),
    );
    await expect(transmit(input, { ...actor, role: "viewer" })).rejects.toBeDefined();
    await expect(transmit(input, actor, crypto.randomUUID())).rejects.toBeDefined();
    expect(operations).toEqual([]);
    expect(await transmit(input)).toEqual({ draftId: prescription.id });
    const status = await api.runtime.runPromise(
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
        registry.getStatus(actor, sessionId, input),
      ),
    );
    expect(status).toBe("pending");
    await expect(
      api.runtime.runPromise(
        Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
          registry.fetchSignedArtifact(actor, sessionId, input),
        ),
      ),
    ).rejects.toBeDefined();
    expect(operations).toEqual(["createDraft", "getStatus"]);

    // Confirmation is not an evergreen safety authorization. The prescription head is
    // unchanged but a newly recorded allergy must refuse fresh external transmission.
    const allergy = await api.send("/api/patient-safety", "POST", {
      patientId: patient.id,
      category: "allergy",
      label: "Paracetamol",
      details: "Alergia sintética registrada após a aprovação",
    });
    expect(allergy.status, await allergy.clone().text()).toBe(201);
    for (const operation of ["draft", "status"] as const) {
      const blocked = await api.send(
        `/api/prescriptions/${prescription.id}/external/${provider.providerId}/${operation}`,
        "POST",
        {
          confirmed: true,
          patientId: patient.id,
          revision: prescription.updatedAt,
          expectedSourceHead: prescription.sourceHead,
        },
      );
      expect(blocked.status, await blocked.clone().text()).toBe(409);
    }
    expect(operations).toEqual(["createDraft", "getStatus"]);
    expect(
      (await readFacts()).filter(
        ({ content }) => content.type === "ExternalPrescriptionTransmissionAuthorized.v1",
      ),
    ).toHaveLength(2);
    // Revoke the previously authenticated originating session without closing the test vault,
    // then replay a deferred operation with the exact old actor/session and consent.
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) =>
          Effect.sync(() => {
            expect(signOutSession(vault, new Headers({ Cookie: api.cookie }))?.sessionId).toBe(
              sessionId,
            );
          }),
        ),
      ),
    );
    const revoked = await api.runtime.runPromiseExit(
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
        registry.createDraft(actor, sessionId, input),
      ),
    );
    expect(Exit.isFailure(revoked)).toBe(true);
    if (Exit.isFailure(revoked)) expect(Cause.squash(revoked.cause)).toMatchObject({ status: 401 });
    expect(operations).toEqual(["createDraft", "getStatus"]);
  } finally {
    await api.close();
  }
});

test("regulated and unresolved prescriptions stay internal and never reach even a provider named sncr", async () => {
  const seen: string[] = [];
  const provider = {
    providerId: "sncr",
    displayName: "Synthetic provider, not the SNCR",
    requiresCloudTransmission: true,
    supportsDigitalSignature: true,
    createDraft: () =>
      Effect.sync(() => {
        seen.push("draft");
        return { draftId: "synthetic" };
      }),
    getStatus: () =>
      Effect.sync(() => {
        seen.push("status");
        return "signed" as const;
      }),
    fetchSignedArtifact: () =>
      Effect.sync(() => {
        seen.push("fetch");
        return null;
      }),
  } satisfies typeof ExternalPrescriptionProviderPort.Service;
  const api = await createNativeHttpFixture({ externalPrescriptionProviders: [provider] });
  try {
    const patient = await setupProviderPatient(api);
    for (const [medication, regime] of [
      ["Metilfenidato", "NRA"],
      ["Clonazepam", "NRB"],
      ["Sibutramina", "NRB2"],
      ["Isotretinoína", "NRR"],
      ["Talidomida", "NRT"],
      ["Sertralina", "RCE"],
      ["Amoxicilina", "RET"],
      ["Substância sintética não classificada", "unknown"],
    ] as const) {
      for (const mode of ["paper", "electronic_candidate"] as const) {
        const review = await prepareRx(api, patient.id, medication, mode);
        expect(review.status).toBe("blocked");
        expect(review.reviewId).toBeNull();
        expect(review.issues).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              severity: "blocking",
              code:
                regime === "unknown"
                  ? "classification_required"
                  : mode === "paper"
                    ? "paper_model_not_supported"
                    : "sncr_not_supported",
            }),
          ]),
        );
        expect(review.snapshot.regimeAssessment).toMatchObject(
          regime === "unknown" ? { kind: "needs_review" } : { kind: "single", regime },
        );
      }
      const internal = await reviewedRx(api, patient.id, medication, "clinical_record");
      expect(internal.issue?.regimeAssessment).toMatchObject(
        regime === "unknown" ? { kind: "needs_review" } : { kind: "single", regime },
      );
      for (const operation of ["draft", "status", "fetch-signed"]) {
        const recovered = await api.send(
          `/api/prescriptions/${internal.id}/external/sncr/${operation}`,
          "POST",
          {
            confirmed: true,
            patientId: patient.id,
            revision: internal.updatedAt,
            expectedSourceHead: internal.sourceHead,
          },
        );
        expect(recovered.status, await recovered.clone().text()).toBe(409);
      }
    }
    expect(seen).toEqual([]);
    expect(
      (await api.clinicalFacts()).filter(
        ({ content }) => content.type === "ExternalPrescriptionTransmissionAuthorized.v1",
      ),
    ).toEqual([]);
    const docs = await api.send(`/api/patient-documents?patientId=${patient.id}`);
    expect(
      Schema.decodeUnknownSync(patientDocumentListOutputSchema)(await docs.json()).patientDocuments,
    ).toEqual([]);
  } finally {
    await api.close();
  }
}, 60000);

test("HTTP external adapter preserves consent and HTTPS transport but cannot furnish an approved signed artifact", async () => {
  expect(readExternalPrescriptionProvidersConfig(undefined)).toEqual([]);
  expect(() => readExternalPrescriptionProvidersConfig("relative/path.json")).toThrow();

  const dir = mkdtempSync(join(tmpdir(), "pluma-ext-rx-"));
  const badConfig = join(dir, "bad.json");
  const goodConfig = join(dir, "good.json");
  writeFileSync(
    badConfig,
    JSON.stringify({
      providers: [
        {
          providerId: "insecure",
          displayName: "Insecure",
          baseUrl: "http://rx.example.invalid",
        },
      ],
    }),
  );
  expect(() => readExternalPrescriptionProvidersConfig(badConfig)).toThrow();
  writeFileSync(
    goodConfig,
    JSON.stringify({
      providers: [
        {
          providerId: "sandbox-rx",
          displayName: "Sandbox Rx ICP-Brasil",
          baseUrl: "https://rx.example.invalid/v1/",
          authToken: "SYNTHETIC_RX_BEARER",
        },
      ],
    }),
  );

  let signed = false;
  const operations: string[] = [];
  const seenHeaders: string[] = [];
  const send: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      expect(url.origin).toBe("https://rx.example.invalid");
      expect(init?.redirect).toBe("error");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer SYNTHETIC_RX_BEARER");
      operations.push(url.pathname);
      if (init?.method === "POST" && url.pathname === "/v1/drafts") {
        seenHeaders.push(headers.get("idempotency-key") ?? "");
        if (typeof init.body !== "string") throw new Error("Expected JSON body.");
        const payload: unknown = JSON.parse(init.body);
        expect(payload).not.toHaveProperty("prescription.issue");
        expect(payload).toHaveProperty("sourceHead", expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u));
        return Response.json({ draftId: "ext-draft-1" }, { status: 201 });
      }
      if (url.pathname.endsWith("/status")) {
        expect(url.searchParams.get("sourceHead")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        return Response.json({ status: signed ? "signed" : "pending" });
      }
      if (url.pathname.endsWith("/signed-artifact"))
        throw new Error("The unsigned-source provider cannot prove canonical approved PDF bytes.");
      return new Response(null, { status: 404 });
    },
    { preconnect() {} },
  );

  const providers = readExternalPrescriptionProvidersConfig(goodConfig, { send });
  expect(providers).toHaveLength(1);
  expect(() =>
    makeHttpExternalPrescriptionProvider({
      providerId: "local-symbolic",
      displayName: "Reserved",
      baseUrl: "https://rx.example.invalid",
    }),
  ).toThrow();
  const api = await createNativeHttpFixture({ externalPrescriptionProviders: providers });
  try {
    const listRes = await api.send("/api/prescriptions/external-providers", "GET");
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toEqual({
      providers: [
        {
          providerId: "sandbox-rx",
          displayName: "Sandbox Rx ICP-Brasil",
          requiresCloudTransmission: true,
          supportsDigitalSignature: true,
        },
      ],
    });
    const patient = await setupProviderPatient(api);
    const prescription = await reviewedRx(api, patient.id, "Paracetamol");
    const baseBody = {
      confirmed: true,
      patientId: patient.id,
      revision: prescription.updatedAt,
      expectedSourceHead: prescription.sourceHead,
    };
    const prefix = `/api/prescriptions/${prescription.id}/external/sandbox-rx`;
    expect(
      (await api.send(prefix + "/draft", "POST", { ...baseBody, confirmed: false })).status,
    ).toBe(400);
    expect(
      (
        await api.send(prefix + "/draft", "POST", {
          ...baseBody,
          expectedSourceHead: "Z".repeat(43),
        })
      ).status,
    ).toBe(409);
    expect(operations).toEqual([]);
    const draftRes = await api.send(prefix + "/draft", "POST", baseBody);
    expect(draftRes.status).toBe(201);
    expect(await draftRes.json()).toEqual({ draftId: "ext-draft-1" });
    expect(seenHeaders).toEqual([`${prescription.id}:${prescription.sourceHead}`]);
    const pendingStatus = await api.send(prefix + "/status", "POST", baseBody);
    expect(pendingStatus.status).toBe(200);
    expect(await pendingStatus.json()).toEqual({ status: "pending" });
    expect((await api.send(prefix + "/fetch-signed", "POST", baseBody)).status).toBe(409);
    signed = true;
    const signedStatus = await api.send(prefix + "/status", "POST", baseBody);
    expect(signedStatus.status).toBe(200);
    expect(await signedStatus.json()).toEqual({ status: "signed" });
    expect((await api.send(prefix + "/fetch-signed", "POST", baseBody)).status).toBe(409);
    expect(operations).toHaveLength(3);
    expect(operations.some((path) => path.endsWith("/signed-artifact"))).toBe(false);
    const docsRes = await api.send(`/api/patient-documents?patientId=${patient.id}`, "GET");
    expect(
      Schema.decodeUnknownSync(patientDocumentListOutputSchema)(await docsRes.json())
        .patientDocuments,
    ).toEqual([]);
    const audit = (await api.clinicalFacts()).filter(
      ({ content }) => content.type === "ExternalPrescriptionTransmissionAuthorized.v1",
    );
    expect(audit).toHaveLength(3);
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("external provider refuses a prescription with pending peer amendments even when the projected ancestor matches consent", async () => {
  let calls = 0;
  const provider = {
    providerId: "synthetic-conflict-provider",
    displayName: "Synthetic data-consistency provider",
    requiresCloudTransmission: true,
    supportsDigitalSignature: true,
    createDraft: ({ prescription }) =>
      Effect.sync(() => {
        calls++;
        return { draftId: prescription.id };
      }),
    getStatus: () =>
      Effect.sync(() => {
        calls++;
        return "pending" as const;
      }),
    fetchSignedArtifact: () =>
      Effect.sync(() => {
        calls++;
        return null;
      }),
  } satisfies typeof ExternalPrescriptionProviderPort.Service;
  const api = await createNativeHttpFixture({ externalPrescriptionProviders: [provider] });
  let peer: Fixture | undefined;
  function inVault<A>(fixture: Fixture, work: (vault: Vault) => A | Promise<A>) {
    return fixture.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) => Effect.promise(async () => work(vault))),
      ),
    );
  }
  try {
    const patient = await setupProviderPatient(api);
    const original = await reviewedRx(api, patient.id, "Paracetamol");
    const snapshot = await inVault(api, (vault) =>
      publishSnapshot(vault, api.directory, api.directory),
    );
    peer = await createNativeHttpFixture(undefined, {
      snapshot: snapshot.path,
      passphrase: nativeSyntheticPassphrase,
    });
    const amend = async (fixture: Fixture, notes: string) => {
      const review = requireReviewableDocument(
        await prepareSyntheticDocument(fixture.send, {
          target: {
            operation: "amend",
            id: original.id,
            expectedUpdatedAt: original.updatedAt,
            expectedSourceHead: original.sourceHead,
          },
          editorScope: { kind: "outside", patientId: patient.id, consultationId: null },
          mode: "electronic_candidate",
          identityCheck: await attestSyntheticPatient(fixture.send, patient.id),
          content: syntheticPrescriptionContent({
            medications: original.medications,
            notes,
            outsideEncounterReason: original.outsideEncounterReason,
          }),
        }),
      );
      const warnings = syntheticReviewWarnings(review);
      return confirmSyntheticDocument(fixture.send, review, {
        requestId: crypto.randomUUID(),
        amendmentReason: "Alteração independente exclusivamente sintética",
        ...(warnings.length && {
          warningOverride: {
            acknowledged: true as const,
            reviewedWarnings: warnings,
            reason: "Revisão clínica sintética",
          },
        }),
      });
    };
    const left = await amend(api, "Alteração sintética do primeiro dispositivo");
    const right = await amend(peer, "Alteração sintética do segundo dispositivo");
    expect(left.sourceHead).not.toBe(right.sourceHead);
    const delta = await inVault(peer, (vault) =>
      exportDelta(vault, { directory: peer!.directory }),
    );
    await inVault(api, async (vault) => {
      const reducers = { projection: nativeVaultReducer, validate: validateDeltaGraph };
      const inspection = inspectDelta(vault, delta.path, reducers);
      await applyDelta(vault, delta.path, reducers, {
        ...inspection,
        confirmation: "APLICAR",
        safetyDirectory: api.directory,
      });
      const projected = getClinicalRecord(vault, "prescription", original.id);
      if (!projected) throw new Error("Expected common clinical ancestor.");
      expect(vault.readStreamConflict(projected.streamId)?.alternatives).toHaveLength(2);
    });
    const current = await api.send("/api/prescriptions/" + original.id);
    expect(current.status).toBe(200);
    expect(
      Schema.decodeUnknownSync(prescriptionOutputSchema)(await current.json()).prescription,
    ).toMatchObject({
      sourceHead: original.sourceHead,
      updatedAt: original.updatedAt,
    });
    const before = (await api.clinicalFacts()).filter(
      ({ content }) => content.type === "ExternalPrescriptionTransmissionAuthorized.v1",
    ).length;
    for (const operation of ["draft", "status"] as const) {
      const response = await api.send(
        `/api/prescriptions/${original.id}/external/${provider.providerId}/${operation}`,
        "POST",
        {
          confirmed: true,
          patientId: patient.id,
          revision: original.updatedAt,
          expectedSourceHead: original.sourceHead,
        },
      );
      expect(response.status, await response.clone().text()).toBe(409);
      expect(await response.json()).toMatchObject({
        error: "Há versões divergentes da receita aguardando revisão.",
      });
    }
    expect(calls).toBe(0);
    expect(
      (await api.clinicalFacts()).filter(
        ({ content }) => content.type === "ExternalPrescriptionTransmissionAuthorized.v1",
      ),
    ).toHaveLength(before);
  } finally {
    await peer?.close();
    await api.close();
  }
}, 60_000);
