import { expect, setSystemTime, spyOn, test } from "bun:test";
import { appointmentOutputSchema } from "@pluma/contracts/appointment";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import { Schema } from "effect";
import { createNativeHttpFixture } from "../../apps/server/bun-test/native-http-helpers";

const idOrders = ["123", "132", "213", "231", "312", "321"];

test.each(idOrders)(
  "signed audit order for same-time commits %s and a retry",
  async (order) => {
    const api = await createNativeHttpFixture();
    const clock = new Date(Date.now() + 1000);
    try {
      const committed = new Map<string, string>();
      let serial = 0;
      setSystemTime(clock);
      async function appendAndCheck(rank: string) {
        using ids = spyOn(crypto, "randomUUID");
        ids.mockImplementation(
          () => `${rank}0000000-0000-4000-8000-${(++serial).toString(16).padStart(12, "0")}`,
        );
        // Keep the commit clock frozen without overlapping the actual appointment slots.
        const startsAt = new Date(clock.getTime() + Number(rank) * 60 * 60_000).toISOString();
        const response = await api.send("/api/appointments", "POST", {
          requestId: `f0000000-0000-4000-8000-00000000000${rank}`,
          patientName: `Sintético ${rank}`,
          startsAt,
          durationMinutes: 30,
        });
        expect(response.status).toBe(201);
        const { appointment } = Schema.decodeUnknownSync(appointmentOutputSchema)(
          await response.json(),
        );
        expect(appointment.startsAt).toBe(startsAt);
        const previous = committed.get(rank);
        if (previous === undefined) committed.set(rank, appointment.id);
        else expect(appointment.id).toBe(previous);

        const audit = await api.send("/api/audit-events?limit=100");
        expect(audit.status).toBe(200);
        const { auditEvents } = Schema.decodeUnknownSync(auditEventListOutputSchema)(
          await audit.json(),
        );
        const appointments = auditEvents.filter((entry) => entry.type === "appointment.created");
        expect(appointments.map((entry) => entry.entityId)).toEqual(
          [...committed.values()].toReversed(),
        );
        expect(
          appointments.toSorted((a, b) => a.id.localeCompare(b.id)).map((entry) => entry.entityId),
        ).toEqual([...committed].toSorted(([a], [b]) => a.localeCompare(b)).map(([, id]) => id));
        expect(appointments.every((entry) => entry.createdAt === clock.toISOString())).toBe(true);
        for (const [i, entry] of auditEvents.entries()) {
          expect(entry.previousHash).toBe(auditEvents[i + 1]?.hash ?? "");
        }
      }
      await appendAndCheck(order.charAt(0));
      await appendAndCheck(order.charAt(1));
      await appendAndCheck(order.charAt(2));
      await appendAndCheck(order.charAt(0));
    } finally {
      setSystemTime();
      await api.close();
    }
  },
  15000,
);
