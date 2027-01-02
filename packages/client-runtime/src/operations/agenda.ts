import { Schema } from "effect";
import type {
  AppointmentWindow,
  CreateAppointmentInput,
  UpdateAppointmentInput,
} from "@pluma/contracts/appointment";
import {
  appointmentListOutputSchema,
  appointmentListQuerySchema,
  appointmentOutputSchema,
  maxCalendarPageSize,
} from "@pluma/contracts/appointment";
import {
  returnRequestListOutputSchema,
  returnRequestOutputSchema,
  scheduleReturnRequestOutputSchema,
  type CancelReturnRequestInput,
  type CreateReturnRequestInput,
  type ReturnRequestListQuery,
  type ScheduleReturnRequestInput,
  type UpdateReturnRequestInput,
} from "@pluma/contracts/clinical/return-request";
import { dashboardOutputSchema, dashboardQueueOutputSchema } from "@pluma/contracts/dashboard";
import { captureOperationAccess, type AccessEpoch } from "../authorization/request-access";
import type { RpcBaseUrl, RpcClientNode } from "../rpc/protocol";

export function createAgendaOperations(
  api: RpcClientNode,
  { baseUrl, accessEpoch }: { baseUrl: RpcBaseUrl; accessEpoch: AccessEpoch },
) {
  async function getDashboard(query: AppointmentWindow = {}) {
    const response = await api.api.dashboard.$get({ query });
    return Schema.decodeUnknownSync(dashboardOutputSchema)(response);
  }

  async function getDashboardQueue(query: AppointmentWindow, signal?: AbortSignal) {
    const response = await api.api.dashboard.$get({
      query: { ...query, view: "queue" },
      ...(signal && { signal, timeoutMs: 15_000 }),
    });
    // Legacy hubs return the full dashboard; retain only the visible queue.
    return Schema.decodeUnknownSync(dashboardQueueOutputSchema)(response);
  }

  async function listAppointments(
    query: Partial<typeof appointmentListQuerySchema.Type> = {},
    signal?: AbortSignal,
  ) {
    const response = await api.api.appointments.$get({
      query,
      ...(signal && { signal, timeoutMs: 15_000 }),
    });
    return Schema.decodeUnknownSync(appointmentListOutputSchema)(response);
  }

  // Older hubs ignore windowLimit and honor the ordinary page limit. Advance
  // by the actual page length, not the advertised capacity or unique ID count.
  async function listCalendarAppointments(
    query: Parameters<typeof listAppointments>[0],
    signal?: AbortSignal,
  ) {
    const window = Schema.decodeUnknownSync(appointmentListQuerySchema)({
      ...query,
      windowLimit: maxCalendarPageSize,
      limit: 100,
      offset: 0,
    });
    const scope = captureOperationAccess(baseUrl, accessEpoch);
    const page = (offset: number) =>
      scope.run(() => listAppointments({ ...window, offset }, signal));
    const first = await page(0);
    const unique = new Map(first.appointments.map((item) => [item.id, item]));
    let offset = first.appointments.length;
    let total = first.total;
    while (offset > 0 && offset < total) {
      // eslint-disable-next-line no-await-in-loop -- The next offset depends on the number of rows the current hub actually returned.
      const next = await page(offset);
      if (!next.appointments.length) break;
      for (const item of next.appointments) unique.set(item.id, item);
      offset += next.appointments.length;
      // Do not keep chasing new bookings while the calendar is being read.
      total = Math.min(total, next.total);
    }
    return Array.from(unique.values());
  }

  async function createAppointment(input: CreateAppointmentInput) {
    const response = await api.api.appointments.$post({ json: input });
    return Schema.decodeUnknownSync(appointmentOutputSchema)(response);
  }

  async function updateAppointment(id: string, input: UpdateAppointmentInput) {
    const response = await api.api.appointments[":id"].$patch({ param: { id }, json: input });
    return Schema.decodeUnknownSync(appointmentOutputSchema)(response);
  }

  async function listReturnRequests(
    query: Partial<ReturnRequestListQuery> = {},
    signal?: AbortSignal,
  ) {
    const response = await api.api["return-requests"].$get({
      query,
      ...(signal && { signal, timeoutMs: 15_000 }),
    });
    return Schema.decodeUnknownSync(returnRequestListOutputSchema)(response);
  }

  async function createReturnRequest(input: CreateReturnRequestInput) {
    const response = await api.api["return-requests"].$post({ json: input });
    return Schema.decodeUnknownSync(returnRequestOutputSchema)(response);
  }

  async function updateReturnRequest(id: string, input: UpdateReturnRequestInput) {
    const response = await api.api["return-requests"][":id"].$patch({
      param: { id },
      json: input,
    });
    return Schema.decodeUnknownSync(returnRequestOutputSchema)(response);
  }

  async function scheduleReturnRequest(id: string, input: ScheduleReturnRequestInput) {
    const response = await api.api["return-requests"][":id"].schedule.$post({
      param: { id },
      json: input,
    });
    return Schema.decodeUnknownSync(scheduleReturnRequestOutputSchema)(response);
  }

  async function cancelReturnRequest(id: string, input: CancelReturnRequestInput) {
    const response = await api.api["return-requests"][":id"].cancel.$post({
      param: { id },
      json: input,
    });
    return Schema.decodeUnknownSync(returnRequestOutputSchema)(response);
  }

  return {
    getDashboard,
    getDashboardQueue,
    listAppointments,
    listCalendarAppointments,
    createAppointment,
    updateAppointment,
    listReturnRequests,
    createReturnRequest,
    updateReturnRequest,
    scheduleReturnRequest,
    cancelReturnRequest,
  };
}
