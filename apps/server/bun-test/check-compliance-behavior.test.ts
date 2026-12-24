import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { plaintextChartExportQuerySchema } from "@pluma/contracts/chart-export";
import { prescriptionDispensationNotice } from "@pluma/contracts/prescription";
import { LocalSymbolicPrescriptionProvider } from "@pluma/server-runtime/prescription-provider";

test("the local prescription path never offers a signed artifact or an SNCR number", () => {
  const provider = LocalSymbolicPrescriptionProvider;
  const id = "00000000-0000-4000-8000-000000000001";
  const at = "2026-01-01T12:00:00.000Z";
  const draft = Effect.runSync(
    provider.createDraft({
      issuer: { name: "Profissional fictício", role: "clinician" },
      prescription: {
        id,
        patientId: id,
        consultationId: id,
        createdByUserId: id,
        createdAt: at,
        updatedAt: at,
        outsideEncounterReason: null,
        notes: "",
        interactionWarnings: [],
        warningAcknowledgementReason: null,
        warningAcknowledgedAt: null,
        medications: [
          {
            medicationName: "Item fictício",
            dosage: "teste",
            route: "teste",
            frequency: "teste",
            duration: "teste",
            quantity: "teste",
            instructions: "",
          },
        ],
      },
    }),
  );
  expect(draft).toEqual({
    draftId: id,
    symbolicSignature: expect.stringContaining("sem validade ICP-Brasil"),
  });
  expect(provider.supportsDigitalSignature).toBe(false);
  expect(provider.requiresCloudTransmission).toBe(false);
  expect(Effect.runSync(provider.getStatus())).toBe("unavailable");
  expect(Effect.runSync(provider.fetchSignedArtifact())).toBeNull();
  expect(prescriptionDispensationNotice).toContain("não integra o SNCR");
});

test("plaintext chart export requires explicit confirmation and a purpose", () => {
  const parse = Schema.decodeUnknownResult(plaintextChartExportQuerySchema);
  const confirmation = "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA";
  const purpose = "Cópia sintética";
  expect(parse({ confirmation, purpose })._tag).toBe("Success");
  for (const input of [{ purpose }, { confirmation }, { confirmation: "sim", purpose }]) {
    expect(parse(input)._tag).toBe("Failure");
  }
});
