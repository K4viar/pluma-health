import {
  requireReviewableDocument,
  syntheticPrescriptionContent,
  syntheticExamRequestContent,
  syntheticCertificateContent,
  syntheticReviewWarnings,
} from "../fixtures/document-review";
import type { PrepareDocumentReview } from "@pluma/contracts/clinical/document-review";
import { LocalSymbolicPrescriptionProvider } from "../../packages/server-runtime/src/services/prescription-provider";
import { ClinicalContext } from "../../packages/server-runtime/src/native-clinical/context";
import { NativeClinicalRepository } from "../../packages/server-runtime/src/services/native-clinical";
import type { Vault } from "../../packages/vault-store/src";
import type { ChaoticClinicManifest } from "./contract";

type Patient = ChaoticClinicManifest["patients"][number];

const reasons = ["Revisão de acompanhamento", "Retorno com exames", "Reavaliação longitudinal"];
const day = 86_400_000;

class HistoricalContext extends ClinicalContext {
  time = Date.UTC(2025, 8, 30, 12);
  override now(previous?: string): string {
    this.time = Math.max(this.time + 1, previous ? Date.parse(previous) + 1 : 0);
    return new Date(this.time).toISOString();
  }
}

function richText(lines: readonly string[]) {
  return {
    type: "doc",
    content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  };
}

function background(repo: NativeClinicalRepository, patient: Patient, index: number) {
  const label = index % 2 ? "Látex" : "Adesivo";
  repo.structured.createSafety({
    patientId: patient.id,
    category: "allergy",
    label,
    details: "Informação declarada em entrevista sintética.",
  });
  patient.allergies.push(label);
  repo.structured.saveSummary(patient.id, {
    expectedUpdatedAt: repo.structured.summary(patient.id).updatedAt,
    activeProblems: "Acompanhamento longitudinal sintético.",
    allergies: patient.allergies.join(", "),
    relevantHistory: "Revisões periódicas com exame físico e resultados estruturados.",
    importantNotes: "Registro fictício para ensaio de desempenho.",
  });
  // The fixture has explicitly recorded the same active allergy in the
  // narrative and structured list, so reconcile that exact synthetic revision
  // before the scenario issues prescriptions.
  const allergyReview = repo.structured
    .safetyChart(patient.id)
    .reviews.find(({ category }) => category === "allergy");
  if (!allergyReview?.hasActive) throw new Error("Alergia sintética ausente.");
  repo.structured.reviewSafety(patient.id, {
    requestId: crypto.randomUUID(),
    category: "allergy",
    expectedRevision: allergyReview.revision,
    disposition: "active_list",
  });
  repo.workspaceOps.upsertExtendedProfile(patient.id, {
    expectedUpdatedAt: repo.workspaceOps.getExtendedProfile(patient.id).updatedAt,
    familyHistory: "História familiar revisada em entrevista sintética.",
    companions: [{ name: "Acompanhante sintético " + index, relationship: "Familiar", phone: "" }],
    vaccines: [
      {
        id: crypto.randomUUID(),
        name: "Vacina de teste",
        dose: "Reforço",
        administeredOn: "2023-05-10",
        notes: "",
      },
    ],
    consentNotes: "Perfil inteiramente sintético.",
  });
  const carePlan = repo.workspaceOps.carePlan(patient.id);
  repo.workspaceOps.confirmCarePlan(patient.id, {
    confirmed: true,
    requestId: crypto.randomUUID(),
    expectedProfileHead: carePlan.profileHead,
    expectedProfileUpdatedAt: carePlan.profileUpdatedAt,
    changes: [
      {
        operation: "create",
        kind: "goal",
        reason: "Meta sintética para teste",
        item: {
          id: crypto.randomUUID(),
          title: "Revisar resultados no retorno",
          status: "active",
          targetDate: null,
          notes: "",
          course: {
            source: { kind: "manual", basis: "not_specified" },
            purpose: "",
            plan: "",
            effectiveStartDate: null,
            effectiveEndDate: null,
          },
        },
      },
    ],
  });
}

const medicationExamples = [
  { medicationName: "Solução de cloreto de sódio 0,9%", route: "nasal" },
  { medicationName: "Creme emoliente", route: "tópica" },
  { medicationName: "Lubrificante ocular", route: "oftálmica" },
];
function issueReviewedDocument(
  repo: NativeClinicalRepository,
  patientId: string,
  consultationId: string,
  content: PrepareDocumentReview["content"],
) {
  const encounter = repo.encounters.get(consultationId);
  if (encounter.status !== "in_progress" || encounter.patientId !== patientId)
    throw new Error("Atendimento sintético inválido para a revisão.");
  const review = requireReviewableDocument(
    repo.documentReviews.prepare({
      target: { operation: "create" },
      editorScope: {
        kind: "active",
        patientId,
        consultationId,
        expectedEncounterUpdatedAt: encounter.updatedAt,
        expectedDraftRevision: null,
      },
      mode: "clinical_record",
      content,
    }),
  );
  const warnings = syntheticReviewWarnings(review);
  repo.documentReviews.confirm({
    kind: review.snapshot.kind,
    reviewId: review.reviewId,
    requestId: crypto.randomUUID(),
    approved: true,
    ...(warnings.length && {
      warningOverride: {
        acknowledged: true,
        reviewedWarnings: warnings,
        reason: "Conferência do prontuário inteiramente sintético da carga",
      },
    }),
  });
}

function issuePrescription(
  repo: NativeClinicalRepository,
  patientId: string,
  consultationId: string,
  variant: number,
) {
  issueReviewedDocument(
    repo,
    patientId,
    consultationId,
    syntheticPrescriptionContent({
      medications: Array.from({ length: 1 + (variant % medicationExamples.length) }, (_, i) => ({
        ...medicationExamples[(variant + i) % medicationExamples.length]!,
        dosage: "Dose simulada",
        frequency: "Frequência simulada",
        duration: "Período simulado",
        quantity: "Uma unidade simulada",
        instructions: "",
      })),
      notes: "Revisão e emissão simuladas pelo perfil clínico da carga.",
    }),
  );
}
function issueDocuments(
  repo: NativeClinicalRepository,
  patientId: string,
  consultationId: string,
  date: string,
) {
  issueReviewedDocument(
    repo,
    patientId,
    consultationId,
    syntheticExamRequestContent({
      requestedExams: ["Hemoglobina", "Creatinina sérica"],
      clinicalIndication: "Controle longitudinal da série sintética.",
    }),
  );
  issueReviewedDocument(
    repo,
    patientId,
    consultationId,
    syntheticCertificateContent({
      certificateType: "attendance",
      purpose: { kind: "attendance", attendanceDate: date, startTime: null, endTime: null },
      body: "",
      startDate: null,
      durationDays: null,
      outsideEncounterReason: null,
    }),
  );
}

export function seedStressChart(
  vault: Vault,
  manifest: ChaoticClinicManifest,
  index: number,
  clinicianSessions: ReadonlyMap<string, string>,
): void {
  const patient = manifest.patients[index]!;
  const clinician = manifest.accounts.clinicians[index % manifest.accounts.clinicians.length]!;
  const context = new HistoricalContext(vault, {
    id: clinician.id,
    name: clinician.name,
    role: "clinician",
  });
  const sessionId = clinicianSessions.get(clinician.id);
  if (!sessionId) throw new Error("Sessão sintética do profissional ausente.");
  const repo = new NativeClinicalRepository(context, LocalSymbolicPrescriptionProvider, sessionId);
  background(repo, patient, index);
  const previousActive = patient.encounterIds.active[0];
  if (previousActive) {
    const previous = repo.encounters.get(previousActive);
    repo.encounters.complete(previous.id, { expectedUpdatedAt: previous.updatedAt });
  }
  const visits = index % 50 === 0 ? 12 : 2 + (index % 3);
  for (let visit = 0; visit < visits; visit++) {
    context.time =
      Date.UTC(2025, 8, 30, 12) -
      ((index % 420) + (visits - 1 - visit) * 42) * day +
      (index % 32) * 900_000;
    const stamp = new Date(context.time).toISOString();
    const date = stamp.slice(0, 10);
    const title = reasons[visit % reasons.length]!;
    const candidate = { startsAt: stamp, durationMinutes: 30, clinicianUserId: clinician.id };
    const warnings = repo.schedule.checkConflicts(candidate);
    const reviewKey = warnings[0]?.reviewKey;
    const appointment = repo.agenda.create({
      ...candidate,
      ...(reviewKey && {
        conflictReview: { reviewKey, reason: "Encaixe do cenário sintético de volume" },
      }),
      patientId: patient.id,
      patientName: patient.fullName,
      reason: title,
    });
    const started = repo.encounters.start({
      patientId: patient.id,
      appointmentId: appointment.id,
      title,
    });
    context.time += (15 + ((index + visit) % 31)) * 60_000;
    const narrative = Array.from(
      { length: index % 50 === 0 ? 12 : 2 + (visit % 3) },
      (_, i) =>
        `Observação sintética ${i + 1} da consulta ${visit + 1}. Foram revistos os registros anteriores e a evolução relatada desde o último acompanhamento.`,
    );
    let current = repo.encounters.update(started.id, {
      expectedUpdatedAt: started.updatedAt,
      consultationDate: date,
      reasonForEncounter: title,
      assessment: narrative[0],
      plan: "Retorno programado para discussão dos exames.",
      richTextContentJson: richText(narrative),
    });
    if (visit === 0) {
      const addendum =
        "Adendo sintético: o antecedente informado foi conferido com o acompanhante.";
      current = repo.encounters.update(current.id, {
        expectedUpdatedAt: current.updatedAt,
        assessment: current.assessment + "\n" + addendum,
        richTextContentJson: richText([...narrative, addendum]),
      });
      issueDocuments(repo, patient.id, current.id, date);
    }
    if (visit === 0 || visit === visits - 1)
      issuePrescription(repo, patient.id, current.id, index + visit);
    repo.structured.createVitals({
      patientId: patient.id,
      consultationId: current.id,
      takenAt: stamp,
      heartRateBpm: 64 + ((index + visit) % 30),
      respiratoryRateBpm: 12 + (visit % 7),
      bloodPressure: `${110 + (index % 20)}/${70 + (visit % 12)}`,
      temperatureC: 36 + (visit % 9) / 10,
      oxygenSaturationPercent: 95 + (index % 5),
      weightKg: 55 + (index % 35) + visit / 10,
      heightCm: 150 + (index % 38),
    });
    const creatinine = repo.structured.createLab(patient.id, {
      consultationId: current.id,
      analyte: "creatinine",
      value: 0.68 + ((index + visit) % 9) / 10,
      unit: "mg/dL",
      measuredAt: stamp,
    });
    if (visit === 0) {
      repo.structured.correctLab(patient.id, creatinine.id, {
        expectedRevision: creatinine.revision,
        expectedSourceHead: creatinine.sourceHead,
        value: 1.01,
        reason: "Conferência do laudo sintético.",
      });
      repo.structured.createLab(patient.id, {
        consultationId: current.id,
        analyte: "hemoglobin",
        value: 12 + (index % 5) / 2,
        unit: "g/dL",
        measuredAt: stamp,
      });
    }
    if (!previousActive && index % 25 === 0 && visit === visits - 1)
      patient.encounterIds.active.push(current.id);
    else {
      repo.encounters.complete(current.id, { expectedUpdatedAt: current.updatedAt });
      patient.encounterIds.completed.push(current.id);
    }
  }
  if (previousActive) {
    repo.encounters.reopen(previousActive, {
      expectedUpdatedAt: repo.encounters.get(previousActive).updatedAt,
      reason: "Retomar a consulta sintética inicial após o cadastro do histórico.",
    });
  }
}
