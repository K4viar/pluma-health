import { expect, test } from "bun:test";
import { Schema } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { prescriptionOutputSchema } from "@pluma/contracts/prescription";
import { manualFollowup as scenario } from "../../../quality/seed/fixtures/manual-followup";
import { createAndroidFixture } from "./hub-fixture";

test("manual follow-up: Android issues only the revised lines; a second clinician reads that exact record over HTTP", async () => {
  const fixture = await createAndroidFixture();
  const { api, hub } = fixture;
  try {
    await fixture.login();
    const { users } = await hub.users.listUsers();
    const issuer = users.find((user) => user.email === api.admin.email);
    if (!issuer) throw new Error("Synthetic issuer was not registered");

    const { patient } = await hub.patients.createPatient(scenario.patient);
    const { consultation } = await hub.consultations.startConsultation({
      patientId: patient.id,
      appointmentId: null,
    });
    const { consultation: saved } = await hub.consultations.updateConsultation(consultation.id, {
      ...scenario.consultation,
      expectedUpdatedAt: consultation.updatedAt,
    });
    const blockedCapture = await api.send(
      `/api/encounters/${saved.id}/capture-session`,
      "POST",
      {},
    );
    expect(blockedCapture.status).toBe(409);
    expect(await blockedCapture.text()).toContain("modo sem IA");
    await hub.records.createPatientSafetyEntry({ ...scenario.allergy, patientId: patient.id });

    const request = {
      patientId: patient.id,
      consultationId: saved.id,
      outsideEncounterReason: null,
      medications: [...scenario.medications],
      notes: "",
      warningOverride: null,
    };
    const preview = await hub.prescriptions.previewPrescription(request);
    expect(preview.blocked).toBe(true);
    expect(preview.alerts).toContainEqual(
      expect.objectContaining({ code: "allergy", severity: "blocking" }),
    );
    await expect(hub.prescriptions.createPrescription(request)).rejects.toMatchObject({
      status: 409,
    });
    expect((await hub.prescriptions.listPrescriptions(patient.id)).prescriptions).toEqual([]);

    const [first, , third] = scenario.medications;
    const corrected = {
      ...request,
      medications: [first, scenario.replacement, third],
      requestId: hub.newRequestId(),
    };
    const { prescription } = await hub.prescriptions.createPrescription(corrected);
    expect((await hub.prescriptions.createPrescription(corrected)).prescription.id).toBe(
      prescription.id,
    );
    expect((await hub.prescriptions.listPrescriptions(patient.id)).prescriptions).toHaveLength(1);
    const { examRequest } = await hub.documents.createExamRequest({
      patientId: patient.id,
      consultationId: saved.id,
      outsideEncounterReason: null,
      ...scenario.exam,
      requestedExams: [...scenario.exam.requestedExams],
    });
    expect(examRequest).toMatchObject({
      patientId: patient.id,
      consultationId: saved.id,
      ...scenario.exam,
    });
    const { appointment } = await hub.agenda.createAppointment({
      ...scenario.followup,
      patientName: patient.fullName,
      patientId: patient.id,
    });
    expect(appointment).toMatchObject({ patientId: patient.id, ...scenario.followup });
    await hub.consultations.completeConsultation(saved.id, { expectedUpdatedAt: saved.updatedAt });

    const password = crypto.randomUUID();
    const created = await hub.users.createUser({ ...scenario.secondClinician, password });
    const reader = created.users.find((user) => user.email === scenario.secondClinician.email);
    if (!reader) throw new Error("Synthetic second clinician was not registered");
    expect(reader.id).not.toBe(issuer.id);
    const login = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: reader.email, password },
      "",
    );
    expect(login.status).toBe(200);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const read = await api.send(`/api/prescriptions/${prescription.id}`, "GET", undefined, cookie);
    expect(read.status).toBe(200);
    const { prescription: stored } = Schema.decodeUnknownSync(prescriptionOutputSchema)(
      await read.json(),
    );
    expect(stored).toMatchObject({
      patientId: patient.id,
      consultationId: saved.id,
      createdByUserId: issuer.id,
    });
    expect(stored.medications).toEqual(corrected.medications);
    const final = await api.send(`/api/consultations/${saved.id}`, "GET", undefined, cookie);
    expect(final.status).toBe(200);
    const { consultation: closed } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await final.json(),
    );
    expect(closed).toMatchObject({
      ...scenario.consultation,
      patientId: patient.id,
      status: "completed",
    });
  } finally {
    await fixture.close();
  }
}, 30_000);
