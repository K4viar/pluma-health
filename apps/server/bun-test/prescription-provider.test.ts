import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { prescriptionOutputSchema } from "@pluma/contracts/prescription";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { ExternalPrescriptionProviderPort } from "@pluma/contracts/rx/provider";
import { ExternalPrescriptionRegistry } from "@pluma/server-runtime/prescription-provider";
import { authorize } from "../src/native-route-access";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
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
