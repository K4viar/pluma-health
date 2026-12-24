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
    careGoals: [
      {
        id: crypto.randomUUID(),
        title: "Revisar resultados no retorno",
        status: "active",
        targetDate: null,
        notes: "",
      },
    ],
    consentNotes: "Perfil inteiramente sintético.",
  });
}

const medicationExamples = [
  { medicationName: "Solução de cloreto de sódio 0,9%", route: "nasal" },
  { medicationName: "Creme emoliente", route: "tópica" },
  { medicationName: "Lubrificante ocular", route: "oftálmica" },
];
function issuePrescription(
  repo: NativeClinicalRepository,
  patientId: string,
  consultationId: string,
  variant: number,
) {
  const input = {
    patientId,
    consultationId,
    medications: Array.from({ length: 1 + (variant % medicationExamples.length) }, (_, i) => ({
      ...medicationExamples[(variant + i) % medicationExamples.length]!,
      dosage: "Dose simulada",
      frequency: "Frequência simulada",
      duration: "Período simulado",
      quantity: "Uma unidade simulada",
    })),
    notes: "Revisão e emissão simuladas pelo perfil clínico da carga.",
  };
  const { blocked, interactionWarnings } = repo.documents.previewPrescription(input);
  if (blocked || interactionWarnings.length)
    throw new Error("Receita sintética requer revisão de segurança.");
  repo.documents.createPrescription(input);
}
function issueDocuments(
  repo: NativeClinicalRepository,
  patientId: string,
  consultationId: string,
  date: string,
) {
  const link = { patientId, consultationId };
  repo.documents.createExam({
    ...link,
    requestedExams: ["Hemoglobina", "Creatinina sérica"],
    clinicalIndication: "Controle longitudinal da série sintética.",
  });
  repo.documents.createCertificate({
    ...link,
    certificateType: "attendance",
    body: "Comparecimento registrado na consulta simulada.",
    startDate: date,
  });
}

export function seedStressChart(
  vault: Vault,
  manifest: ChaoticClinicManifest,
  index: number,
): void {
  const patient = manifest.patients[index]!;
  const clinician = manifest.accounts.clinicians[index % manifest.accounts.clinicians.length]!;
  const context = new HistoricalContext(vault, {
    id: clinician.id,
    name: clinician.name,
    role: "clinician",
  });
  const repo = new NativeClinicalRepository(context);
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
