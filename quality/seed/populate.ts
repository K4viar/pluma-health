import {
  prepareSyntheticDocument,
  requireReviewableDocument,
  confirmSyntheticDocument,
  readActiveSyntheticEditorScope,
  syntheticPrescriptionContent,
  syntheticReviewWarnings,
} from "../fixtures/document-review";
import { scheduleConflictSchema } from "@pluma/contracts/clinical/schedule";
import { Effect, Schema } from "effect";
import { userListOutputSchema } from "@pluma/contracts/auth";
import { appointmentOutputSchema } from "@pluma/contracts/appointment";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import {
  PatientLongitudinalContext,
  VersionedEncounterLabResult,
} from "@pluma/contracts/realtime/encounter-api";
import { evaluateProtocol } from "@pluma/rx-protocols";
import type { ChaoticClinicManifest } from "./contract";
import { clinicRequest, sessionCookie, startSeedServer } from "./server";

type Patient = ChaoticClinicManifest["patients"][number];
type Send = ReturnType<typeof clinicRequest>;

function cpfFor(value: number) {
  let cpf = String(value).padStart(9, "0");
  while (cpf.length < 11) {
    const weighted = Array.from(cpf).reduce(
      (sum, digit, i) => sum + Number(digit) * (cpf.length + 1 - i),
      0,
    );
    cpf += String(((weighted * 10) % 11) % 10);
  }
  return cpf;
}

function account(label: string, name: string) {
  return {
    id: "",
    name,
    email: `chaotic-${label}@example.invalid` as const,
    password: `Sintética-apenas-testes-${label}-94`,
  };
}

function richText(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

async function patientsFor(send: Send, seed: number, sentinel: string, count: number) {
  const names = ["Áurea", "João", "Ômar", "Célia", "Luísa", "Conceição"];
  const register = async (index: number): Promise<Patient> => {
    const suffix = (seed >>> 0) + index;
    const fullName =
      index < 2
        ? "Ana Homônima Sintética"
        : index === 2
          ? "María " + "Conceição de Albuquerque ".repeat(7) + "Sintética"
          : `${names[suffix % names.length]} Pessoa Sintética ${index}`;
    const documentId = cpfFor(700000000 + ((seed >>> 0) % 1000000) * 60 + index);
    const response = await send("/api/patients", "POST", {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName,
        documentId,
        dateOfBirth: index === 3 ? "2000-02-29" : `${1950 + (suffix % 50)}-04-19`,
        sexGender: index === 0 ? "female" : index % 3 === 0 ? "male" : "not_disclosed",
        ...(index % 2 === 0 ? { email: `paciente-${index}@example.invalid` } : {}),
        notes: `Registro sintético [${documentId}] ${index === 0 ? sentinel : ""}`,
      },
    });
    const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await response.json());
    return {
      id: patient.id,
      fullName: patient.fullName,
      cpf: patient.documentId,
      allergies: [],
      blockingRx: [],
      encounterIds: { active: [], completed: [] },
    };
  };
  return Effect.runPromise(
    Effect.forEach(
      Array.from({ length: count }, (_, i) => i),
      (i) => Effect.tryPromise(() => register(i)),
      { concurrency: 8 },
    ),
  );
}

async function encounters(send: Send, patients: Patient[], sentinels: string[]) {
  await Promise.all(
    patients.slice(0, 6).map(async (patient, i) => {
      const started = await send("/api/consultations/start", "POST", {
        patientId: patient.id,
        title: `Revisão sintética ${i}`,
      });
      const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
        await started.json(),
      );
      const path = "/api/consultations/" + consultation.id;
      const note =
        `Registro sintético [${patient.cpf}] ${sentinels[1]} ` +
        "Evolução sintética com pontuação e acentuação. ".repeat(55);
      const patched = await send(path, "PATCH", {
        expectedUpdatedAt: consultation.updatedAt,
        consultationDate: "2025-10-21",
        reasonForEncounter: "Retorno sintético",
        assessment: note,
        plan: "Reavaliação sintética.",
        richTextContentJson: richText(note),
      });
      if (i >= 3) {
        const { consultation: updated } = Schema.decodeUnknownSync(consultationOutputSchema)(
          await patched.json(),
        );
        await send(path + "/complete", "POST", { expectedUpdatedAt: updated.updatedAt });
        patient.encounterIds.completed.push(consultation.id);
      } else {
        patient.encounterIds.active.push(consultation.id);
      }
    }),
  );
  const first = patients[0]!;
  first.allergies = ["Amoxicilina", "Ibuprofeno"];
  await Promise.all(
    [
      ...first.allergies.map((label) => ({ category: "allergy", label })),
      { category: "problem", label: "Gestante" },
    ].map((entry) => send("/api/patient-safety", "POST", { patientId: first.id, ...entry })),
  );
  const labs = `/api/patients/${first.id}/labs`;
  const lab = Schema.decodeUnknownSync(VersionedEncounterLabResult)(
    await (
      await send(labs, "POST", {
        requestId: crypto.randomUUID(),
        analyte: "creatinine",
        measuredAt: "2025-10-20T14:00:00Z",
        value: 1.8,
        unit: "mg/dL",
      })
    ).json(),
  );
  await send(labs + "/" + lab.id, "PATCH", {
    requestId: crypto.randomUUID(),
    expectedRevision: lab.revision,
    expectedSourceHead: lab.sourceHead,
    reason: "Retificação de laudo sintético",
    value: 2.1,
  });
  const chart = Schema.decodeUnknownSync(PatientLongitudinalContext)(
    await (await send(`/api/patients/${first.id}/longitudinal`)).json(),
  );
  const creatinine = chart.latestCreatinine?.value;
  if (typeof creatinine !== "number") throw new Error("Missing synthetic creatinine");
  const protocolId = "faringoamigdalite-estreptococica";
  const result = await Effect.runPromise(
    evaluateProtocol({
      protocolId,
      patient: {
        patientId: PatientId.make(first.id),
        encounterId: EncounterId.make(first.encounterIds.active[0]!),
        pregnant: true,
        sex: "female",
        activeAllergies: chart.activeAllergies.map(({ label }) => ({ substance: label })),
        activeMedications: [],
        serumCreatinineMgDl: creatinine,
      },
    }),
  );
  if (
    !result.blocked ||
    !result.alerts.some((alert) => alert.code === "allergy" && alert.severity === "blocking")
  )
    throw new Error("Missing synthetic allergy block");
  first.blockingRx = result.alerts
    .filter((alert) => alert.severity === "blocking")
    .map((alert) => ({ protocolId, alertCode: alert.code }));
  const second = patients[1]!;
  const review = requireReviewableDocument(
    await prepareSyntheticDocument(send, {
      target: { operation: "create" },
      editorScope: await readActiveSyntheticEditorScope(
        send,
        second.id,
        second.encounterIds.active[0]!,
        "prescription",
      ),
      mode: "clinical_record",
      content: syntheticPrescriptionContent({
        medications: [
          {
            medicationName: "Medicamento sintético",
            dosage: "Dose do cenário",
            route: "oral",
            frequency: "Frequência do cenário",
            duration: "Período do cenário",
            quantity: "Quantidade do cenário",
            instructions: "",
          },
        ],
      }),
    }),
  );
  const warnings = syntheticReviewWarnings(review);
  await confirmSyntheticDocument(send, review, {
    requestId: crypto.randomUUID(),
    ...(warnings.length && {
      warningOverride: {
        acknowledged: true,
        reviewedWarnings: warnings,
        reason: "Revisão do cenário estritamente sintético",
      },
    }),
  });
  const bytes = Buffer.from(sentinels[2]!);
  await send("/api/patient-documents", "POST", {
    patientId: first.id,
    documentType: "report",
    title: "Laudo arquivado sintético",
    fileName: "laudo.txt",
    mimeType: "text/plain",
    sizeBytes: bytes.length,
    contentBase64: bytes.toString("base64"),
  });
  await send("/api/library/templates", "POST", {
    title: "Modelo da Clínica Caótica",
    scope: "organization",
    contentJson: richText("Roteiro sintético"),
  });
}

async function appointments(send: Send, patients: Patient[], staffId: string) {
  const date = "2025-10-21";
  // The scenario intentionally includes overlapping appointments. Review each
  // against the current committed schedule; parallel previews become stale.
  for (const [i, patient] of patients.slice(0, 16).entries()) {
    const startsAt = new Date(Date.parse(date + "T12:00:00Z") + i * 900_000).toISOString();
    const candidate = { clinicianUserId: staffId, startsAt, durationMinutes: 30 };
    // eslint-disable-next-line no-await-in-loop -- Each review observes the previous committed booking.
    const preview = await send("/api/schedule/conflicts", "POST", candidate);
    const warnings = Schema.decodeUnknownSync(Schema.Array(scheduleConflictSchema))(
      // eslint-disable-next-line no-await-in-loop -- Decode the matching live preview.
      await preview.json(),
    );
    const reviewKey = warnings[0]?.reviewKey;
    // eslint-disable-next-line no-await-in-loop -- The acknowledgment belongs to the latest conflict set.
    const created = await send("/api/appointments", "POST", {
      ...candidate,
      ...(reviewKey && { conflictReview: { reviewKey, reason: "Encaixe do cenário sintético" } }),
      patientId: patient.id,
      patientName: patient.fullName,
      reason: "Retorno programado sintético",
    });
    // eslint-disable-next-line no-await-in-loop -- Decode this committed appointment before the next booking.
    const { appointment } = Schema.decodeUnknownSync(appointmentOutputSchema)(await created.json());
    if (i >= 12)
      // eslint-disable-next-line no-await-in-loop -- Exclude cancelled/missed appointments from the next live preview.
      await send("/api/appointments/" + appointment.id, "PATCH", {
        status: i % 2 ? "no_show" : "cancelled",
        statusReason: "Ocorrência sintética",
      });
  }
  await send("/api/schedule/blocks", "POST", {
    clinicianUserId: staffId,
    kind: "full_period",
    startDate: date,
    endDate: date,
    reason: "Bloqueio sintético",
  });
  const last = patients.at(-1)!;
  await send("/api/schedule/waitlist", "POST", {
    patientId: last.id,
    patientName: last.fullName,
    clinicianUserId: staffId,
  });
}

export async function populateClinic(
  vaultPath: string,
  seed: number,
  patientCount = 52,
): Promise<ChaoticClinicManifest> {
  const server = await startSeedServer(vaultPath);
  try {
    const admin = account("admin", "Administradora Sintética");
    const clinicians: ChaoticClinicManifest["accounts"]["clinicians"] = [
      account("clinico-a", "Clínico Sintético A"),
      account("clinica-b", "Clínica Sintética B"),
    ];
    const viewer = account("viewer", "Leitora Sintética");
    const recoveryPassphrase = "Recuperação-sintética-Clínica-Caótica-94";
    const sentinels = ["DEMOGRAFIA", "EVOLUCAO", "ARQUIVO"].map(
      (section) => `CLINICA_SINTETICA_${section}_${seed}_çã`,
    );
    const init = await clinicRequest(server.origin)("/api/vault/create", "POST", {
      passphrase: recoveryPassphrase,
      profile: { name: admin.name, email: admin.email, password: admin.password },
      enableOsUnlock: false,
    });
    const send = clinicRequest(server.origin, sessionCookie(init));
    await Promise.all(
      [...clinicians, viewer].map(({ name, email, password }) =>
        send("/api/users", "POST", {
          name,
          email,
          password,
          role: email === viewer.email ? "viewer" : "clinician",
        }),
      ),
    );
    const { users } = Schema.decodeUnknownSync(userListOutputSchema)(
      await (await send("/api/users")).json(),
    );
    for (const a of [admin, ...clinicians, viewer]) {
      const user = users.find(({ email }) => email === a.email);
      if (!user) throw new Error("Missing synthetic account " + a.email);
      a.id = user.id;
    }
    const patients = await patientsFor(send, seed, sentinels[0]!, patientCount);
    await encounters(send, patients, sentinels);
    await appointments(send, patients, clinicians[0].id);
    await send("/api/auth/sign-out", "POST", {});
    return {
      seed,
      vaultPath,
      accounts: { admin, clinicians, viewer },
      recoveryPassphrase,
      patients,
      sentinels,
    };
  } finally {
    await server.close();
  }
}
