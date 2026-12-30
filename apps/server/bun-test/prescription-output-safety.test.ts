import { expect, test } from "bun:test";
import { Cause, Effect, Exit, Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { sessionStatusSchema } from "@pluma/contracts/auth";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
} from "@pluma/contracts/clinical/document-review";
import { medicationReferenceListOutputSchema } from "@pluma/contracts/clinical-reference";
import { NativeClinicalService } from "@pluma/server-runtime/native-clinical";
import { requirePrescriptionClinicalOutput } from "@pluma/server-runtime/prescription-output-safety";
import { AppError } from "@pluma/shared/errors";
import { createNativeHttpFixture } from "./native-http-helpers";

async function json(response: Response, status: number) {
  const body: unknown = await response.json();
  expect({ status: response.status, body }).toEqual({ status, body });
  return body;
}

test("new formal output checks current chart evidence, permits ordinary encounter closure, and blocks a newly documented allergy", async () => {
  const api = await createNativeHttpFixture();
  try {
    const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(
      await json(
        await api.send("/api/patients", "POST", {
          requestId: crypto.randomUUID(),
          demographics: {
            fullName: "Paciente saída sintética",
            documentId: "52998224725",
            dateOfBirth: "1990-01-01",
            sexGender: "not_disclosed",
            address: "Endereço residencial exclusivamente sintético",
          },
        }),
        201,
      ),
    );
    await json(
      await api.send("/api/auth/profile", "PATCH", {
        professionalDocumentProfile: {
          crmNumber: "123456",
          crmUf: "SP",
          rqe: { kind: "none_declared" },
          phone: "00000000000",
          email: null,
          address: "Endereço profissional exclusivamente sintético",
        },
      }),
      200,
    );
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await json(
        await api.send("/api/consultations/start", "POST", {
          patientId: patient.id,
          aiPreference: "manual",
        }),
        201,
      ),
    );
    const { consultation: filled } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await json(
        await api.send("/api/consultations/" + consultation.id, "PATCH", {
          expectedUpdatedAt: consultation.updatedAt,
          reasonForEncounter: "Motivo sintético",
          assessment: "Avaliação sintética",
          plan: "Plano sintético",
        }),
        200,
      ),
    );
    const catalog = Schema.decodeUnknownSync(medicationReferenceListOutputSchema)(
      await json(
        await api.send("/api/clinical-references/medications/search", "POST", {
          search: "Tylenol",
          limit: 20,
        }),
        200,
      ),
    );
    const presentation = catalog.items.find((item) => item.presentationId === "tylenol-tablet-500");
    if (!presentation) throw Error("Curated Tylenol presentation missing");
    const review = Schema.decodeUnknownSync(documentReviewResultSchema)(
      await json(
        await api.send("/api/document-reviews/prepare", "POST", {
          target: { operation: "create" },
          mode: "electronic_candidate",
          editorScope: {
            kind: "active",
            patientId: patient.id,
            consultationId: filled.id,
            expectedEncounterUpdatedAt: filled.updatedAt,
            expectedDraftRevision: null,
          },
          identityCheck: {
            patient: {
              expectedDemographicsHead: patient.revision.head,
              photoIdentityChecked: true,
              cpfChecked: true,
            },
            requester: { kind: "self" },
          },
          content: {
            kind: "prescription",
            purpose: { kind: "prescription" },
            outsideEncounterReason: null,
            notes: "Nota sintética",
            medications: [
              {
                medicationName: presentation.name,
                catalogSelection: {
                  presentationId: presentation.presentationId,
                  catalogVersion: presentation.catalogVersion,
                },
                dosage: "dose sintética",
                route: presentation.route,
                frequency: "frequência sintética",
                duration: "período sintético",
                quantity: "quantidade sintética",
                instructions: "orientação sintética",
              },
            ],
          },
        }),
        200,
      ),
    );
    if (review.status !== "reviewable") throw Error(JSON.stringify(review.issues));
    const warnings = [
      ...new Set(
        review.issues.filter((issue) => issue.severity === "warning").map((issue) => issue.message),
      ),
    ];
    const approved = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
      await json(
        await api.send("/api/document-reviews/confirm", "POST", {
          kind: "prescription",
          reviewId: review.reviewId,
          requestId: crypto.randomUUID(),
          approved: true,
          ...(warnings.length && {
            warningOverride: {
              acknowledged: true,
              reviewedWarnings: warnings,
              reason: "Revisão clínica exclusivamente sintética.",
            },
          }),
        }),
        201,
      ),
    );
    if (approved.kind !== "prescription") throw Error("Unexpected document");
    const { user } = Schema.decodeUnknownSync(sessionStatusSchema)(
      await json(await api.send("/api/session"), 200),
    );
    if (!user) throw Error("Synthetic clinician unavailable");
    const actor = { id: user.id, name: user.name, role: user.role };
    const gate = (tampered = false) =>
      api.runtime.runPromiseExit(
        Effect.flatMap(NativeClinicalService, (service) =>
          service.perform(actor, (repo) => {
            const current = repo.context.require("prescription", approved.entity.id);
            expect(current.revision.head).toBe(approved.sourceHead);
            requirePrescriptionClinicalOutput(
              repo.context,
              tampered ? { ...current.entity, notes: "Unreviewed replacement" } : current.entity,
            );
          }),
        ),
      );
    expect(Exit.isSuccess(await gate())).toBe(true);
    // Consultation closure changes its technical head/status, not the reviewed prescribing evidence.
    await json(
      await api.send("/api/consultations/" + filled.id + "/complete", "POST", {
        expectedUpdatedAt: filled.updatedAt,
      }),
      200,
    );
    expect(Exit.isSuccess(await gate())).toBe(true);
    const tampered = await gate(true);
    expect(Exit.isFailure(tampered)).toBe(true);
    if (Exit.isFailure(tampered)) expect(Cause.squash(tampered.cause)).toBeInstanceOf(AppError);
    await json(
      await api.send("/api/patient-safety", "POST", {
        patientId: patient.id,
        category: "allergy",
        label: "paracetamol",
        details: "Alergia exclusivamente sintética",
      }),
      201,
    );
    const refused = await gate();
    expect(Exit.isFailure(refused)).toBe(true);
    if (Exit.isFailure(refused)) {
      expect(Cause.squash(refused.cause)).toMatchObject({ status: 409 });
    }
    const original = await json(await api.send("/api/prescriptions/" + approved.entity.id), 200);
    expect(original).toEqual({ prescription: approved.entity });
  } finally {
    await api.close();
  }
}, 30000);
