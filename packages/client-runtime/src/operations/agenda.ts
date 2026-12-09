import { Schema } from "effect";
import type {
  AppointmentStatus,
  AppointmentWindow,
  CreateAppointmentInput,
  UpdateAppointmentInput,
} from "@medsuite/contracts/appointment";
import {
  appointmentListOutputSchema,
  appointmentOutputSchema,
} from "@medsuite/contracts/appointment";
import { dashboardOutputSchema } from "@medsuite/contracts/dashboard";
import type { RpcClientNode } from "../rpc/protocol";

export function createAgendaOperations(api: RpcClientNode) {
  async function getDashboard(query: AppointmentWindow = {}) {
    const response = await api.api.dashboard.$get({ query });
    return Schema.decodeUnknownSync(dashboardOutputSchema)(response);
  }

  async function listAppointments(
    query: AppointmentWindow & {
      clinicianUserId?: string;
      patientId?: string;
      date?: string;
      from?: string;
      to?: string;
      status?: AppointmentStatus;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    const response = await api.api.appointments.$get({ query });
    return Schema.decodeUnknownSync(appointmentListOutputSchema)(response);
  }

  async function createAppointment(input: CreateAppointmentInput) {
    const response = await api.api.appointments.$post({ json: input });
    return Schema.decodeUnknownSync(appointmentOutputSchema)(response);
  }

  async function updateAppointment(id: string, input: UpdateAppointmentInput) {
    const response = await api.api.appointments[":id"].$patch({ param: { id }, json: input });
    return Schema.decodeUnknownSync(appointmentOutputSchema)(response);
  }

  return {
    getDashboard,
    listAppointments,
    createAppointment,
    updateAppointment,
  };
}
