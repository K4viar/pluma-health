import { clinicTimeZone } from "@pluma/shared/agenda-calendar";
import { Schema } from "effect";
import { requestJson, type RpcMethod, type RpcRequestInput } from "@pluma/client-runtime/rpc";
import { TransportError } from "@pluma/contracts/errors";
import {
  availableSlotSchema,
  clinicLocationSchema,
  clinicServiceSchema,
  createClinicLocationInputSchema,
  createClinicServiceInputSchema,
  createScheduleBlockInputSchema,
  createWaitlistEntryInputSchema,
  holidayOverrideSchema,
  holidayPreferenceSchema,
  scheduleAvailabilitySchema,
  scheduleBlockSchema,
  scheduleConflictSchema,
  updateClinicServiceInputSchema,
  updateHolidayPreferenceInputSchema,
  upsertScheduleAvailabilityInputSchema,
  waitlistEntrySchema,
} from "@pluma/contracts/clinical/schedule";
import type { WaitlistEntry } from "@pluma/contracts/clinical/schedule";
import { clientRuntime } from "../../connection/runtime";
import { getActiveApiBaseUrl } from "./client";
import { queryKeys } from "./query-keys";

export const scheduleKeys = {
  get root() {
    return queryKeys.scheduleRoot;
  },
  resource: (name: string, ...parameters: readonly unknown[]) =>
    [...scheduleKeys.root, name, ...parameters] as const,
};

type DeleteResult = { deleted: true };
const deleted = Schema.Struct({ deleted: Schema.Literal(true) });
const professional = Schema.Struct({ id: Schema.String, name: Schema.String });

const changed = () =>
  new TransportError({
    status: 409,
    message: "O contexto de acesso mudou. Tente novamente.",
  });

async function apiFetch<A>(
  resource: string,
  schema: Schema.Decoder<A>,
  method: RpcMethod = "$get",
  input?: RpcRequestInput,
): Promise<A> {
  const base = getActiveApiBaseUrl();
  const { accessEpoch, fetch, run } = clientRuntime.http;
  const epoch = accessEpoch();

  if (epoch === null) throw changed();
  const assertAccess = () => {
    if (getActiveApiBaseUrl() !== base || accessEpoch() !== epoch) throw changed();
  };
  const response = await requestJson(
    base,
    ["api", "schedule", ...resource.split("/")],
    method,
    input,
    fetch,
    undefined,
    run,
  ).catch((error: unknown) => {
    assertAccess();
    throw error;
  });
  assertAccess();
  const decoded = Schema.decodeUnknownResult(schema)(response);
  if (decoded._tag === "Success") return decoded.success;
  throw new TransportError({ status: 502, message: "Resposta inválida do servidor." });
}

export const listScheduleProfessionals = () =>
  apiFetch("professionals", Schema.Array(professional));
export type ScheduleProfessional = typeof professional.Type;
export const listClinicLocations = () => apiFetch("locations", Schema.Array(clinicLocationSchema));
export const createClinicLocation = (json: typeof createClinicLocationInputSchema.Encoded) =>
  apiFetch("locations", clinicLocationSchema, "$post", { json });
export const removeClinicLocation = (id: string): Promise<DeleteResult> =>
  apiFetch("locations/:id", deleted, "$delete", { param: { id } });

export const listClinicServices = () => apiFetch("services", Schema.Array(clinicServiceSchema));
export const createClinicService = (json: typeof createClinicServiceInputSchema.Encoded) =>
  apiFetch("services", clinicServiceSchema, "$post", { json });
export const updateClinicService = (
  id: string,
  json: typeof updateClinicServiceInputSchema.Encoded,
) => apiFetch("services/:id", clinicServiceSchema, "$patch", { param: { id }, json });
export const removeClinicService = (id: string) =>
  apiFetch("services/:id", deleted, "$delete", { param: { id } });

export const listScheduleAvailability = (clinicianUserId?: string) =>
  apiFetch("availability", Schema.Array(scheduleAvailabilitySchema), "$get", {
    query: { clinicianUserId },
  });
export const updateScheduleAvailability = (
  json: typeof upsertScheduleAvailabilityInputSchema.Encoded,
) => apiFetch("availability", scheduleAvailabilitySchema, "$put", { json });

export const listScheduleBlocks = (scope: "active" | "ended" | "all") =>
  apiFetch("blocks", Schema.Array(scheduleBlockSchema), "$get", {
    query: { scope, timeZone: clinicTimeZone },
  });
export const createScheduleBlock = (json: typeof createScheduleBlockInputSchema.Encoded) =>
  apiFetch("blocks", scheduleBlockSchema, "$post", { json });
export const removeScheduleBlock = (id: string) =>
  apiFetch("blocks/:id", deleted, "$delete", { param: { id } });

export const getHolidayPreference = () =>
  apiFetch("holidays", Schema.NullOr(holidayPreferenceSchema));
export const updateHolidayPreference = (json: typeof updateHolidayPreferenceInputSchema.Encoded) =>
  apiFetch("holidays", holidayPreferenceSchema, "$put", { json });
export const listUpcomingHolidays = (fromDate: string, days: number) =>
  apiFetch("holidays/upcoming", Schema.Array(holidayOverrideSchema), "$get", {
    query: { fromDate, days },
  });

export type ScheduleSlotQuery = {
  fromDate: string;
  toDate: string;
  clinicianUserId: string;
  locationId?: string;
  serviceId?: string;
  durationMinutes?: number;
};
export const listAvailableSlots = (query: ScheduleSlotQuery) =>
  apiFetch("slots", Schema.Array(availableSlotSchema), "$get", {
    query: { ...query, timeZone: clinicTimeZone },
  });
export type ScheduleConflictInput = {
  startsAt: string;
  durationMinutes: number;
  clinicianUserId?: string;
  status?: "scheduled" | "in_progress" | "completed";
  locationId?: string | null;
  serviceId?: string | null;
  appointmentId?: string;
};
export const checkScheduleConflicts = (input: ScheduleConflictInput) =>
  apiFetch("conflicts", Schema.Array(scheduleConflictSchema), "$post", {
    json: { ...input, timeZone: clinicTimeZone },
  });

export const listWaitlist = () => apiFetch("waitlist", Schema.Array(waitlistEntrySchema));
export const createWaitlistEntry = (json: typeof createWaitlistEntryInputSchema.Encoded) =>
  apiFetch("waitlist", waitlistEntrySchema, "$post", { json });
export type WaitlistPatch = Partial<
  Pick<WaitlistEntry, "clinicianUserId" | "serviceId" | "preferredPeriod" | "notes" | "status">
>;
export const updateWaitlistEntry = (id: string, json: WaitlistPatch) =>
  apiFetch("waitlist/:id", waitlistEntrySchema, "$patch", { param: { id }, json });
export const removeWaitlistEntry = (id: string) =>
  apiFetch("waitlist/:id", deleted, "$delete", { param: { id } });
