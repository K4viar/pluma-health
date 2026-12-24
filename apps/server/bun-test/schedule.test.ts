import { expect, test } from "bun:test";
import { Schema } from "effect";
import {
  availableSlotSchema,
  clinicLocationSchema,
  clinicServiceSchema,
  holidayPreferenceSchema,
  scheduleAvailabilitySchema,
  scheduleBlockSchema,
  scheduleConflictSchema,
  waitlistEntrySchema,
} from "@pluma/contracts/clinical/schedule";
import { userListOutputSchema } from "@pluma/contracts/auth";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

async function read<T>(response: Response, schema: Schema.Decoder<T>, status = 200) {
  const body: unknown = await response.json();
  if (response.status !== status)
    throw new Error(`HTTP ${response.status}: ${JSON.stringify(body)}`);
  return Schema.decodeUnknownSync(schema)(body);
}

function cookie(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

test("persists agenda configuration and waitlist, applies authority and computes slots over HTTP", async () => {
  const api = await createNativeHttpFixture();
  const path = "/api/schedule";
  try {
    const [admin] = (await read(await api.send("/api/users"), userListOutputSchema)).users;
    if (!admin) throw new Error("Administrador sintético ausente.");
    const account = {
      name: "Clínica Sintética",
      email: "schedule-staff@example.invalid",
      password: "SYNTHETIC_SCHEDULING_PASSWORD_31",
      role: "clinician",
    };
    const [staff] = (
      await read(await api.send("/api/users", "POST", account), userListOutputSchema, 201)
    ).users;
    if (!staff) throw new Error("Profissional sintético ausente.");
    const login = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: account.email, password: account.password },
      "",
    );
    expect(login.ok).toBe(true);
    const staffCookie = cookie(login);
    expect((await api.send(path + "/locations", "GET", undefined, "")).status).toBe(401);
    expect(
      (await api.send(path + "/locations", "POST", { name: "Vedado" }, staffCookie)).status,
    ).toBe(403);
    expect(
      (
        await api.send(
          path + "/holidays",
          "PUT",
          { blockNationalHolidaysByDefault: true },
          staffCookie,
        )
      ).status,
    ).toBe(403);
    const location = await read(
      await api.send(path + "/locations", "POST", { name: "Consultório sintético" }),
      clinicLocationSchema,
      201,
    );
    const service = await read(
      await api.send(path + "/services", "POST", {
        name: "Retorno sintético",
        durationMinutes: 30,
        clinicianUserIds: [staff.id],
      }),
      clinicServiceSchema,
      201,
    );
    expect((await api.send(path + "/services", "GET", undefined, staffCookie)).ok).toBe(true);

    const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const hours = {
      clinicianUserId: staff.id,
      maxBookingDaysAhead: 7,
      ranges: [
        {
          id: crypto.randomUUID(),
          weekdays: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
          startTime: "09:00",
          endTime: "10:00",
          locationIds: [location.id],
          serviceIds: [service.id],
        },
      ],
    };
    expect(
      (
        await api.send(
          path + "/availability",
          "PUT",
          { ...hours, clinicianUserId: admin.id },
          staffCookie,
        )
      ).status,
    ).toBe(403);
    const saved = await read(
      await api.send(path + "/availability", "PUT", hours, staffCookie),
      scheduleAvailabilitySchema,
    );
    expect(
      (await read(await api.send(path + "/availability", "PUT", hours), scheduleAvailabilitySchema))
        .id,
    ).toBe(saved.id);

    expect(
      await read(
        await api.send(path + "/availability", "GET", undefined, staffCookie),
        Schema.Array(scheduleAvailabilitySchema),
      ),
    ).toHaveLength(1);
    expect(
      (
        await api.send(
          path + "/availability?clinicianUserId=" + admin.id,
          "GET",
          undefined,
          staffCookie,
        )
      ).status,
    ).toBe(403);

    const slotsPath =
      path +
      "/slots?" +
      new URLSearchParams({
        fromDate: date,
        toDate: date,
        clinicianUserId: staff.id,
        serviceId: service.id,
        locationId: location.id,
        timeZone: "America/Sao_Paulo",
      });
    const slots = Schema.Array(availableSlotSchema);
    const listSlots = async () =>
      read(await api.send(slotsPath, "GET", undefined, staffCookie), slots);
    expect((await listSlots()).map(({ startsAt }) => startsAt)).toEqual(
      ["12:00", "12:15", "12:30"].map((time) => `${date}T${time}:00.000Z`),
    );
    const blockBody = {
      locationId: location.id,
      kind: "daily_window",
      startDate: date,
      endDate: date,
      weekdays: hours.ranges[0]?.weekdays,
      startTime: "09:00",
      endTime: "09:30",
      reason: "Reunião sintética",
    };
    expect((await api.send(path + "/blocks", "POST", blockBody, staffCookie)).status).toBe(403);
    const block = await read(
      await api.send(path + "/blocks", "POST", blockBody),
      scheduleBlockSchema,
      201,
    );
    expect((await listSlots()).map(({ startsAt }) => startsAt)).toEqual([`${date}T12:30:00.000Z`]);
    expect(
      (await api.send(path + "/blocks/" + block.id, "DELETE", undefined, staffCookie)).status,
    ).toBe(403);

    const patient = await api.patient();
    const start = `${date}T12:30:00.000Z`;
    expect(
      (
        await api.send("/api/appointments", "POST", {
          patientId: patient.id,
          patientName: patient.fullName,
          startsAt: start,
          durationMinutes: 30,
          clinicianUserId: staff.id,
          locationId: location.id,
          serviceId: service.id,
        })
      ).status,
    ).toBe(201);
    expect(await listSlots()).toEqual([]);
    const conflicts = await read(
      await api.send(
        path + "/conflicts",
        "POST",
        {
          clinicianUserId: staff.id,
          locationId: location.id,
          serviceId: service.id,
          startsAt: `${date}T12:15:00.000Z`,
          durationMinutes: 30,
        },
        staffCookie,
      ),
      Schema.Array(scheduleConflictSchema),
    );
    expect(conflicts.map(({ kind }) => kind)).toEqual(["appointment_overlap", "schedule_block"]);

    const entry = await read(
      await api.send(
        path + "/waitlist",
        "POST",
        {
          patientId: patient.id,
          patientName: "Nome forjado",
          clinicianUserId: staff.id,
          serviceId: service.id,
        },
        staffCookie,
      ),
      waitlistEntrySchema,
      201,
    );
    expect(entry.patientName).toBe(patient.fullName);
    const entryPath = path + "/waitlist/" + entry.id;
    for (const status of ["offered", "booked"] as const) {
      expect(
        (
          await read(
            await api.send(entryPath, "PATCH", { status }, staffCookie),
            waitlistEntrySchema,
          )
        ).status,
      ).toBe(status);
    }
    expect((await api.send(entryPath, "PATCH", { status: "offered" }, staffCookie)).status).toBe(
      409,
    );
    const holidays = await read(
      await api.send(path + "/holidays", "PUT", {
        blockNationalHolidaysByDefault: true,
        overrides: [{ date: "2026-11-20", name: "Não canônico", blocked: false }],
      }),
      holidayPreferenceSchema,
    );
    expect(holidays.overrides).toEqual([
      { date: "2026-11-20", name: "Dia da Consciência Negra", blocked: false },
    ]);

    expect((await api.send("/api/vault/lock", "POST", {})).status).toBe(200);
    expect(
      (await api.send("/api/vault/unlock", "POST", { passphrase: nativeSyntheticPassphrase }, ""))
        .status,
    ).toBe(200);
    const reopened = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: api.admin.email, password: api.admin.password },
      "",
    );
    expect(reopened.ok).toBe(true);
    const reopenedCookie = cookie(reopened);
    expect(
      await read(
        await api.send(path + "/locations", "GET", undefined, reopenedCookie),
        Schema.Array(clinicLocationSchema),
      ),
    ).toEqual([location]);
    expect(
      await read(
        await api.send(path + "/holidays", "GET", undefined, reopenedCookie),
        holidayPreferenceSchema,
      ),
    ).toEqual(holidays);
    expect(
      (
        await read(
          await api.send(path + "/waitlist", "GET", undefined, reopenedCookie),
          Schema.Array(waitlistEntrySchema),
        )
      )[0]?.status,
    ).toBe("booked");
    expect(
      (await api.send(path + "/blocks/" + block.id, "DELETE", undefined, reopenedCookie)).ok,
    ).toBe(true);
    expect(
      await read(
        await api.send(path + "/blocks?scope=all", "GET", undefined, reopenedCookie),
        Schema.Array(scheduleBlockSchema),
      ),
    ).toEqual([]);
    expect((await api.send(entryPath, "DELETE", undefined, reopenedCookie)).ok).toBe(true);
    expect(
      await read(
        await api.send(path + "/waitlist", "GET", undefined, reopenedCookie),
        Schema.Array(waitlistEntrySchema),
      ),
    ).toEqual([]);
  } finally {
    await api.close();
  }
}, 30_000);
