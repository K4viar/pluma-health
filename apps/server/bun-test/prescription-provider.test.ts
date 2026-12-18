import { expect, test } from "bun:test";
import { createPrivateKey, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { patientDocumentListOutputSchema } from "@pluma/contracts/patient-document";
import { prescriptionOutputSchema } from "@pluma/contracts/prescription";
import type { NativeActor } from "@pluma/contracts/native-patient";
import {
  ExternalPrescriptionFetchSignedOutput,
  type ExternalPrescriptionProviderPort,
} from "@pluma/contracts/rx/provider";
import {
  makeHttpExternalPrescriptionProvider,
  readExternalPrescriptionProvidersConfig,
} from "@pluma/server-runtime/external-prescription-http";
import { ExternalPrescriptionRegistry } from "@pluma/server-runtime/prescription-provider";
import { prepareClinicalPdf, renderClinicalSourcePdf } from "@pluma/vault-crypto/clinical-pdf";
import { createPadesCms, icpCertificateCpf } from "@pluma/vault-crypto/pades-cms";
import { authorize } from "../src/native-route-access";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import fixture from "./fixtures/synthetic-pades.json";
import { createNativeHttpFixture } from "./native-http-helpers";

test("external provider execution requires consent, a current patient and revision, and a durable preceding audit", async () => {
  const operations: string[] = [];
  let readFacts: Awaited<ReturnType<typeof createNativeHttpFixture>>["clinicalFacts"];
  const auditBefore = (operation: string) =>
    Effect.promise(async () => {
      const audit = (await readFacts()).filter(
        ({ content }) => content.type === "ExternalPrescriptionTransmissionAuthorized.v1",
      );
      expect(audit).toHaveLength(operations.length + 1);
      expect(audit.at(-1)?.content.payload).toMatchObject({ data: { operation, confirmed: true } });
      operations.push(operation);
    });
  const provider = {
    providerId: "synthetic-rx-provider",
    displayName: "Synthetic in-process provider",
    requiresCloudTransmission: true,
    supportsDigitalSignature: true,
    createDraft: ({ prescription, issuer }) => {
      expect(prescription).not.toHaveProperty("signatureDigital");
      expect(Object.keys(issuer).toSorted()).toEqual(["name", "role"]);
      return auditBefore("createDraft").pipe(Effect.as({ draftId: prescription.id }));
    },
    getStatus: () => auditBefore("getStatus").pipe(Effect.as("pending" as const)),
    fetchSignedArtifact: () => auditBefore("fetchSignedArtifact").pipe(Effect.as(null)),
  } satisfies typeof ExternalPrescriptionProviderPort.Service;
  const api = await createNativeHttpFixture({ externalPrescriptionProviders: [provider] });
  try {
    readFacts = api.clinicalFacts;
    const actor = await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) =>
          Effect.sync(() =>
            authorize(vault, new Headers({ Cookie: api.cookie }), "clinical:write"),
          ),
        ),
      ),
    );
    const patient = await api.patient();
    const response = await api.send("/api/prescriptions", "POST", {
      patientId: patient.id,
      outsideEncounterReason: "Validação sintética fora do atendimento",
      medications: [
        {
          medicationName: "Paracetamol",
          dosage: "dose sintética",
          route: "oral",
          frequency: "frequência sintética",
          duration: "período sintético",
          quantity: "quantidade sintética",
        },
      ],
    });
    expect(response.status).toBe(201);
    const { prescription } = Schema.decodeUnknownSync(prescriptionOutputSchema)(
      await response.json(),
    );
    expect(prescription.signatureDigital).toContain("simbólica");
    const input = {
      confirmed: true,
      providerId: provider.providerId,
      prescriptionId: prescription.id,
      patientId: patient.id,
      revision: prescription.updatedAt,
    };
    const transmit = (value: unknown, from: NativeActor = actor) =>
      api.runtime.runPromise(
        Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
          registry.createDraft(from, value),
        ),
      );
    const invalid = [
      { ...input, confirmed: false },
      { ...input, providerId: "disabled" },
      { ...input, patientId: crypto.randomUUID() },
      { ...input, revision: "2020-01-01T12:00:00Z" },
    ];
    await Promise.all(
      invalid.map(async (value) => {
        await expect(transmit(value)).rejects.toBeDefined();
      }),
    );
    await expect(transmit(input, { ...actor, role: "viewer" })).rejects.toBeDefined();
    expect(operations).toEqual([]);
    expect(await transmit(input)).toEqual({ draftId: prescription.id });
    await api.runtime.runPromise(
      Effect.gen(function* () {
        const registry = yield* ExternalPrescriptionRegistry;
        expect(yield* registry.getStatus(actor, input)).toBe("pending");
        expect(yield* registry.fetchSignedArtifact(actor, input)).toBeNull();
      }),
    );
    expect(operations).toEqual(["createDraft", "getStatus", "fetchSignedArtifact"]);
  } finally {
    await api.close();
  }
});

test("HTTP external prescription adapter enforces HTTPS config, verifies PAdES AD-RB PDFs, and rejects tampered artifacts", async () => {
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

  const certificate = Buffer.from(fixture.leaf, "base64");
  const privateKey = createPrivateKey({
    key: Buffer.from(fixture.testPrivateKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
  const cpf = icpCertificateCpf(certificate);
  expect(cpf).toMatch(/^\d{11}$/u);
  const trust = {
    roots: [Buffer.from(fixture.root, "base64")],
    intermediates: [],
    crls: [Buffer.from(fixture.fresh, "base64")],
  };

  const rendered = await renderClinicalSourcePdf(["Receita sintética externa", "Paracetamol"]);
  const prepared = await prepareClinicalPdf(rendered, "pbad-pades");
  const cms = await createPadesCms(prepared.content, certificate, cpf, trust, async (attrs) =>
    sign("sha256", attrs, privateKey),
  );
  const validPdf = prepared.embed(cms.cms);
  const tamperedPdf = Buffer.from(validPdf);
  tamperedPdf[tamperedPdf.length - 1] = (tamperedPdf[tamperedPdf.length - 1] ?? 0) ^ 0xff;
  prepared.clear();

  let artifactMode: "none" | "tampered" | "valid" = "none";
  const seenHeaders: string[] = [];
  const send: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      expect(url.origin).toBe("https://rx.example.invalid");
      expect(init?.redirect).toBe("error");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer SYNTHETIC_RX_BEARER");
      if (init?.method === "POST" && url.pathname === "/v1/drafts") {
        seenHeaders.push(headers.get("idempotency-key") ?? "");
        return Response.json({ draftId: "ext-draft-1" }, { status: 201 });
      }
      if (url.pathname.endsWith("/status")) {
        return Response.json({ status: artifactMode === "none" ? "pending" : "signed" });
      }
      if (url.pathname.endsWith("/signed-artifact")) {
        if (artifactMode === "none") return new Response(null, { status: 204 });
        return new Response(new Uint8Array(artifactMode === "valid" ? validPdf : tamperedPdf), {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        });
      }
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

  const api = await createNativeHttpFixture(
    { externalPrescriptionProviders: providers },
    undefined,
    {
      configuration: () => null,
      crm: "CRM-SP 123456",
      localSigningAdapter: {
        available: () => false,
        list: async () => [],
        sign: async () => {
          throw new Error("unused");
        },
        trust: async () => trust,
      },
    },
  );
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

    const patient = await api.patient();
    const rxRes = await api.send("/api/prescriptions", "POST", {
      patientId: patient.id,
      outsideEncounterReason: "Validação sintética provedor externo",
      medications: [
        {
          medicationName: "Paracetamol",
          dosage: "500 mg",
          route: "oral",
          frequency: "6/6h",
          duration: "3 dias",
          quantity: "1 caixa",
        },
      ],
    });
    expect(rxRes.status).toBe(201);
    const { prescription } = Schema.decodeUnknownSync(prescriptionOutputSchema)(await rxRes.json());
    const baseBody = { confirmed: true, patientId: patient.id, revision: prescription.updatedAt };

    const missingConsent = await api.send(
      `/api/prescriptions/${prescription.id}/external/sandbox-rx/draft`,
      "POST",
      { ...baseBody, confirmed: false },
    );
    expect(missingConsent.status).toBe(400);

    const draftRes = await api.send(
      `/api/prescriptions/${prescription.id}/external/sandbox-rx/draft`,
      "POST",
      baseBody,
    );
    expect(draftRes.status).toBe(201);
    expect(await draftRes.json()).toEqual({ draftId: "ext-draft-1" });
    expect(seenHeaders).toEqual([`${prescription.id}:${prescription.updatedAt}`]);

    const statusRes = await api.send(
      `/api/prescriptions/${prescription.id}/external/sandbox-rx/status`,
      "POST",
      baseBody,
    );
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ status: "pending" });

    const pendingFetch = await api.send(
      `/api/prescriptions/${prescription.id}/external/sandbox-rx/fetch-signed`,
      "POST",
      { ...baseBody, cpf },
    );
    expect(pendingFetch.status).toBe(200);
    expect(await pendingFetch.json()).toEqual({ status: "pending" });

    artifactMode = "tampered";
    const tamperedFetch = await api.send(
      `/api/prescriptions/${prescription.id}/external/sandbox-rx/fetch-signed`,
      "POST",
      { ...baseBody, cpf },
    );
    expect(tamperedFetch.status).toBe(409);

    artifactMode = "valid";
    const wrongCpf = await api.send(
      `/api/prescriptions/${prescription.id}/external/sandbox-rx/fetch-signed`,
      "POST",
      { ...baseBody, cpf: cpf === "00000000000" ? "11111111111" : "00000000000" },
    );
    expect(wrongCpf.status).toBe(409);

    const validFetch = await api.send(
      `/api/prescriptions/${prescription.id}/external/sandbox-rx/fetch-signed`,
      "POST",
      { ...baseBody, cpf },
    );
    expect(validFetch.status).toBe(201);
    const signedBody = Schema.decodeUnknownSync(ExternalPrescriptionFetchSignedOutput)(
      await validFetch.json(),
    );
    if (signedBody.status !== "signed") {
      throw new Error("Expected signed response from fetch-signed");
    }
    expect(signedBody.sha256).toMatch(/^[0-9a-f]{64}$/u);

    const duplicateFetch = await api.send(
      `/api/prescriptions/${prescription.id}/external/sandbox-rx/fetch-signed`,
      "POST",
      { ...baseBody, cpf },
    );
    expect(duplicateFetch.status).toBe(409);

    const docsRes = await api.send(`/api/patient-documents?patientId=${patient.id}`, "GET");
    const docs = Schema.decodeUnknownSync(patientDocumentListOutputSchema)(await docsRes.json());
    const archived = docs.patientDocuments.find(
      (entry) =>
        entry.patientId === patient.id &&
        entry.signedPdf?.sourceKind === "prescription" &&
        entry.signedPdf.sourceId === prescription.id &&
        entry.signedPdf.sourceUpdatedAt === prescription.updatedAt,
    );
    expect(archived?.id).toBe(signedBody.documentId);
    expect(archived?.signedPdf?.provider).toBe("externalProvider");
    expect(archived?.signedPdf?.sha256).toBe(signedBody.sha256);

    const audit = (await api.clinicalFacts()).filter(
      ({ content }) => content.type === "ExternalPrescriptionTransmissionAuthorized.v1",
    );
    expect(audit).toHaveLength(6);
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
