import { expect, test } from "bun:test";
import { Schema } from "effect";
import { appointmentListOutputSchema, appointmentOutputSchema } from "@pluma/contracts/appointment";
import { userListOutputSchema } from "@pluma/contracts/auth";
import {
  scheduleAvailabilitySchema,
  scheduleConflictSchema,
} from "@pluma/contracts/clinical/schedule";
import { readJson, createNativeHttpFixture } from "./native-http-helpers";

test("booking conflicts are checked at commit; only the reviewed current set may be accepted", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    const booking = {
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: "2030-05-07T02:30:00.000Z",
      durationMinutes: 30,
    };
    const create = (body: object) => api.send("/api/appointments", "POST", body);
    const preview = async (body = booking) => {
      return await api.read(
        Schema.Array(scheduleConflictSchema),
        200,
        "/api/schedule/conflicts",
        "POST",
        body,
      );
    };
    const list = async (query = "") => {
      return await api.read(appointmentListOutputSchema, 200, "/api/appointments" + query);
    };
    expect(await preview()).toEqual([]);
    const attemptA = { ...booking, requestId: crypto.randomUUID() };
    const attemptB = { ...booking, requestId: crypto.randomUUID() };
    const [a, b] = await Promise.all([create(attemptA), create(attemptB)]);
    expect([a.status, b.status].toSorted((left, right) => left - right)).toEqual([201, 409]);
    const original = (await readJson(appointmentOutputSchema, a.ok ? a : b)).appointment;
    const stale = await preview();
    expect(stale.map((warning) => warning.kind)).toEqual(["appointment_overlap"]);
    const firstToken = stale[0]!.reviewKey!;
    expect(firstToken).toBeTruthy();
    const override = {
      ...booking,
      requestId: crypto.randomUUID(),
      conflictReview: { reviewKey: firstToken, reason: "Encaixe sintético para revisão" },
    };
    expect((await create(override)).status).toBe(201);
    expect((await create(override)).status).toBe(201);
    expect((await list()).total).toBe(2);
    const nextWarnings = await preview();
    expect(nextWarnings).toHaveLength(2);
    expect(new Set(nextWarnings.map((warning) => warning.reviewKey)).size).toBe(1);
    expect(nextWarnings[0]!.reviewKey).not.toBe(firstToken);
    expect((await create({ ...override, requestId: crypto.randomUUID() })).status).toBe(409);
    expect(
      (
        await create({
          ...booking,
          requestId: crypto.randomUUID(),
          conflictReview: { reviewKey: nextWarnings[0]!.reviewKey, reason: " " },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await create({
          ...booking,
          startsAt: "2030-05-07T02:40:00.000Z",
          requestId: crypto.randomUUID(),
          conflictReview: { reviewKey: nextWarnings[0]!.reviewKey, reason: "Horário diferente" },
        })
      ).status,
    ).toBe(409);
    expect((await list("?date=2030-05-06")).total).toBe(2);
    expect((await list("?date=2030-05-07")).total).toBe(0);
    await api.expectStatus(409, "/api/appointments/" + original.id, "PATCH", {
      patientName: "Outro paciente sem vínculo",
    });
    await api.expectStatus(200, "/api/appointments/" + original.id, "PATCH", {
      notes: "Nota sem mudança de horário",
    });
    const changed = { ...booking, startsAt: "2030-05-07T04:00:00.000Z" };
    await api.expectStatus(200, "/api/appointments/" + original.id, "PATCH", {
      startsAt: changed.startsAt,
    });
    expect((await create({ ...changed, requestId: crypto.randomUUID() })).status).toBe(409);
    const current = await preview(changed);
    await api.expectStatus(200, "/api/appointments/" + original.id, "PATCH", {
      status: "cancelled",
      statusReason: "Cancelamento sintético",
    });
    expect(await preview(changed)).toEqual([]);
    expect(
      (
        await create({
          ...changed,
          conflictReview: { reviewKey: current[0]!.reviewKey, reason: "Confirmação antiga" },
        })
      ).status,
    ).toBe(409);
    const created = (await readJson(appointmentOutputSchema, create(changed))).appointment;
    const move = { ...booking, startsAt: booking.startsAt, appointmentId: created.id };
    await api.expectStatus(409, "/api/appointments/" + created.id, "PATCH", {
      startsAt: booking.startsAt,
    });
    const moveReview = await readJson(
      Schema.Array(scheduleConflictSchema),
      api.send("/api/schedule/conflicts", "POST", move),
    );
    expect(moveReview).toHaveLength(1);
    const reschedule = {
      startsAt: booking.startsAt,
      requestId: crypto.randomUUID(),
      conflictReview: { reviewKey: moveReview[0]!.reviewKey, reason: "Remarcação confirmada" },
    };
    const updated = await api.send("/api/appointments/" + created.id, "PATCH", reschedule);
    expect(updated.status).toBe(200);
    const replayed = await api.send("/api/appointments/" + created.id, "PATCH", reschedule);
    expect(await replayed.json()).toEqual(await updated.json());
  } finally {
    await api.close();
  }
}, 30_000);

test("a booking outside availability can only be confirmed using the current availability review", async () => {
  const api = await createNativeHttpFixture();
  try {
    const users = (await readJson(userListOutputSchema, api.send("/api/users"))).users;
    const clinician = users.find(({ name }) => name === api.admin.name)!;
    const availability = {
      clinicianUserId: clinician.id,
      maxBookingDaysAhead: 10,
      ranges: [
        {
          id: crypto.randomUUID(),
          weekdays: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
          startTime: "09:00",
          endTime: "10:00",
          locationIds: [],
          serviceIds: [],
        },
      ],
    };
    const setAvailability = async () => {
      return await api.read(
        scheduleAvailabilitySchema,
        200,
        "/api/schedule/availability",
        "PUT",
        availability,
      );
    };
    const saved = await setAvailability();
    const patient = await api.patient();
    const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const booking = {
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: `${date}T14:00:00.000Z`,
      durationMinutes: 30,
      requestId: crypto.randomUUID(),
    };
    const preview = async () => {
      return await api.read(
        Schema.Array(scheduleConflictSchema),
        200,
        "/api/schedule/conflicts",
        "POST",
        booking,
      );
    };
    const initial = await preview();
    expect(initial.map(({ kind, conflictingId }) => ({ kind, conflictingId }))).toEqual([
      { kind: "outside_availability", conflictingId: saved.id },
    ]);
    await api.expectStatus(409, "/api/appointments", "POST", booking);
    const stale = {
      ...booking,
      conflictReview: {
        reviewKey: initial[0]!.reviewKey,
        reason: "Encaixe intencional fora da disponibilidade",
      },
    };
    // Even if availability still conflicts, the old acknowledgment cannot survive a revision.
    availability.ranges[0]!.endTime = "10:30";
    await setAvailability();
    const latest = await preview();
    expect(latest[0]!.reviewKey).not.toBe(initial[0]!.reviewKey);
    await api.expectStatus(409, "/api/appointments", "POST", stale);
    const accepted = await api.send("/api/appointments", "POST", {
      ...stale,
      conflictReview: { ...stale.conflictReview, reviewKey: latest[0]!.reviewKey },
    });
    expect(accepted.status).toBe(201);
  } finally {
    await api.close();
  }
}, 30_000);

test("an explicit null professional assigns the authenticated professional, not a wildcard booking", async () => {
  const api = await createNativeHttpFixture();
  try {
    const userOutput = Schema.decodeUnknownSync(userListOutputSchema);
    const admin = userOutput(await (await api.send("/api/users")).json()).users.find(
      ({ name }) => name === api.admin.name,
    )!;
    const response = await api.send("/api/users", "POST", {
      name: "Clínica sintética da agenda",
      email: "agenda-null@example.invalid",
      password: "SYNTHETIC_AGENDA_321_password",
      role: "clinician",
    });
    expect(response.status).toBe(201);
    const staff = userOutput(await response.json()).users.find(({ id }) => id !== admin.id)!;
    const patient = await api.patient();
    const booking = {
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: "2030-05-07T12:00:00.000Z",
      durationMinutes: 30,
    };
    const create = async (body: object) => {
      return (await api.read(appointmentOutputSchema, 201, "/api/appointments", "POST", body))
        .appointment;
    };
    const first = await create({ ...booking, clinicianUserId: staff.id });
    expect(
      (
        await api.read(appointmentOutputSchema, 200, "/api/appointments/" + first.id, "PATCH", {
          clinicianUserId: null,
        })
      ).appointment.clinicianUserId,
    ).toBe(admin.id);
    // Another clinician can now occupy the freed slot; null must not become a wildcard.
    await create({ ...booking, clinicianUserId: staff.id });
    const conflicts = await api.read(
      Schema.Array(scheduleConflictSchema),
      200,
      "/api/schedule/conflicts",
      "POST",
      {
        ...booking,
        clinicianUserId: null,
      },
    );
    expect(conflicts.map(({ conflictingId }) => conflictingId)).toEqual([first.id]);
    await api.expectStatus(409, "/api/appointments", "POST", { ...booking, clinicianUserId: null });
  } finally {
    await api.close();
  }
}, 30_000);
