import { expect, test } from "bun:test";
import { Schema } from "effect";
import { waitlistEntrySchema } from "@pluma/contracts/clinical/schedule";
import type { CreateAppointmentInput } from "@pluma/contracts/appointment";
import { saveReviewedAppointment } from "../src/screens/appointment-save";
import { createAndroidFixture } from "./hub-fixture";

test("Android appointment confirmation cannot outlive its session or update the waiting list after access loss", async () => {
  const fixture = await createAndroidFixture();
  const { hub, api, login } = fixture;
  try {
    await login();
    const patient = await api.patient();
    const data: CreateAppointmentInput = {
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: "2030-05-07T12:15:00Z",
      durationMinutes: 30,
      reason: "Consulta sintética",
      notes: "",
      requestId: hub.newRequestId(),
    };
    await hub.agenda.createAppointment(data);
    const waitlist = await hub.request("/api/schedule/waitlist", waitlistEntrySchema, {
      method: "POST",
      body: { patientId: patient.id, patientName: patient.fullName },
    });
    await hub.request("/api/schedule/waitlist/" + waitlist.id, waitlistEntrySchema, {
      method: "PATCH",
      body: { status: "offered" },
    });
    const listStatus = async () =>
      (await hub.request("/api/schedule/waitlist", Schema.Array(waitlistEntrySchema))).find(
        ({ id }) => id === waitlist.id,
      )?.status;
    const sawReview = Promise.withResolvers<void>();
    const confirm = Promise.withResolvers<boolean>();
    const old = hub.http.accessEpoch();
    const attempt = saveReviewedAppointment(
      hub,
      { ...data, requestId: hub.newRequestId() },
      {
        status: "scheduled",
        statusReason: "",
        requiresReview: true,
        overlapReason: "Encaixe sintético",
        waitlistId: waitlist.id,
        accessEpoch: old,
        isCurrent: () => true,
        confirm: () => {
          sawReview.resolve();
          return confirm.promise;
        },
      },
    ).then(
      () => "saved",
      (error: unknown) => error,
    );
    await sawReview.promise;
    hub.invalidate();
    await login();
    expect(hub.http.accessEpoch()).not.toBe(old);
    confirm.resolve(true);
    const rejected = await attempt;
    expect((await hub.agenda.listAppointments()).total).toBe(1);
    expect(await listStatus()).toBe("offered");
    expect(rejected).toMatchObject({
      message: "O contexto de acesso mudou. Reabra o agendamento.",
    });

    // Exercise the actual write; revoke access exactly between its response and the waitlist patch.
    const interleavedHub = {
      ...hub,
      agenda: {
        ...hub.agenda,
        async createAppointment(input: CreateAppointmentInput) {
          const saved = await hub.agenda.createAppointment(input);
          hub.invalidate();
          return saved;
        },
      },
    };
    await expect(
      saveReviewedAppointment(
        interleavedHub,
        { ...data, requestId: hub.newRequestId() },
        {
          status: "scheduled",
          statusReason: "",
          requiresReview: true,
          overlapReason: "Encaixe sintético",
          waitlistId: waitlist.id,
          accessEpoch: hub.http.accessEpoch(),
          isCurrent: () => true,
          confirm: async () => true,
        },
      ),
    ).rejects.toThrow("O contexto de acesso mudou. Reabra o agendamento.");
    expect((await hub.agenda.listAppointments()).total).toBe(2);
    expect(await listStatus()).toBe("offered");

    const fresh = await saveReviewedAppointment(
      hub,
      { ...data, requestId: hub.newRequestId() },
      {
        status: "scheduled",
        statusReason: "",
        requiresReview: true,
        overlapReason: "Encaixe sintético",
        waitlistId: waitlist.id,
        accessEpoch: hub.http.accessEpoch(),
        isCurrent: () => true,
        confirm: async () => true,
      },
    );
    expect(fresh.appointment.patientId).toBe(patient.id);
    expect((await hub.agenda.listAppointments()).total).toBe(3);
    expect(await listStatus()).toBe("booked");
  } finally {
    await fixture.close();
  }
}, 30_000);
