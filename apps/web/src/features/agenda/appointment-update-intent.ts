import type { UpdateAppointmentInput } from "@pluma/contracts/appointment";
import { TransportError } from "@pluma/contracts/errors";
import { stableJsonStringify } from "@pluma/shared/json";

type Patch = Omit<UpdateAppointmentInput, "requestId">;
export type AppointmentUpdateCommand = {
  appointmentId: string;
  accessEpoch: number;
  intent: string;
  patch: Patch & { requestId: string };
};

/** A retry must address the exact submitted command, not a new render's review token. */
export function prepareAppointmentUpdate(
  previous: AppointmentUpdateCommand | null,
  appointmentId: string,
  patch: Patch,
  accessEpoch: number,
  newId = () => crypto.randomUUID(),
): AppointmentUpdateCommand {
  const intent = stableJsonStringify([appointmentId, patch]);
  return previous?.accessEpoch === accessEpoch && previous.intent === intent
    ? previous
    : { appointmentId, accessEpoch, intent, patch: { ...patch, requestId: newId() } };
}

export function isAppointmentUpdateCurrent(
  command: AppointmentUpdateCommand,
  epoch: number | null,
) {
  return command.accessEpoch === epoch;
}

// TanStack can keep retrying a mutation after the component or cache is removed.
// Check the submission's epoch, not a new request's freshly captured authorization.
export async function executeAppointmentUpdate<T>(
  command: AppointmentUpdateCommand,
  getEpoch: () => number | null,
  write: (appointmentId: string, patch: AppointmentUpdateCommand["patch"]) => Promise<T>,
) {
  const assertCurrent = () => {
    if (!isAppointmentUpdateCurrent(command, getEpoch()))
      throw new TransportError({
        status: 409,
        message: "O contexto de acesso mudou. Reabra o agendamento.",
      });
  };
  assertCurrent();
  const saved = await write(command.appointmentId, command.patch);
  assertCurrent();
  return saved;
}

export function retryUnconfirmedAppointmentUpdate(failureCount: number, error: Error) {
  return (
    failureCount === 0 &&
    error instanceof TransportError &&
    (error.status === undefined ||
      error.status === 0 ||
      (error.status >= 200 && error.status < 300) ||
      error.status >= 500)
  );
}

export function schedulingConflict(error: unknown) {
  return error instanceof TransportError && error.status === 409;
}
