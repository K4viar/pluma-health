import { expect, test } from "bun:test";
import { TransportError } from "@pluma/contracts/errors";
import { QueryClient, MutationObserver } from "@tanstack/react-query";
import {
  executeAppointmentUpdate,
  isAppointmentUpdateCurrent,
  prepareAppointmentUpdate,
  retryUnconfirmedAppointmentUpdate,
} from "../src/features/agenda/appointment-update-intent";

test("a repeated appointment update preserves the complete reviewed command and request ID", () => {
  const id = crypto.randomUUID();
  const review = { reviewKey: "synthetic-review-key", reason: "Encaixe revisado" };
  const patch = {
    startsAt: "2030-05-07T10:30:00.000Z",
    durationMinutes: 30,
    conflictReview: review,
  };
  const first = prepareAppointmentUpdate(null, id, patch, 7);
  const retry = prepareAppointmentUpdate(first, id, { ...patch }, 7);
  expect(retry).toBe(first);
  expect(retry.patch).toEqual({ ...patch, requestId: first.patch.requestId });
  expect(
    prepareAppointmentUpdate(
      retry,
      id,
      {
        ...patch,
        conflictReview: { ...review, reviewKey: "changed-review" },
      },
      7,
    ).patch.requestId,
  ).not.toBe(first.patch.requestId);
  expect(prepareAppointmentUpdate(retry, crypto.randomUUID(), patch, 7).patch.requestId).not.toBe(
    first.patch.requestId,
  );
  expect(prepareAppointmentUpdate(null, id, patch, 7).patch.requestId).not.toBe(
    first.patch.requestId,
  );
  expect(prepareAppointmentUpdate(first, id, patch, 8).patch.requestId).not.toBe(
    first.patch.requestId,
  );
});

const error = (status: number) => new TransportError({ status, message: "Erro sintético" });

test("only one retry is made when the server response is uncertain, never on a known rejection", () => {
  expect(retryUnconfirmedAppointmentUpdate(0, error(0))).toBe(true);
  expect(retryUnconfirmedAppointmentUpdate(0, error(200))).toBe(true);
  expect(retryUnconfirmedAppointmentUpdate(0, error(502))).toBe(true);
  expect(retryUnconfirmedAppointmentUpdate(1, error(0))).toBe(false);
  expect(retryUnconfirmedAppointmentUpdate(0, error(409))).toBe(false);
  expect(retryUnconfirmedAppointmentUpdate(0, error(401))).toBe(false);
  expect(retryUnconfirmedAppointmentUpdate(0, error(400))).toBe(false);
});

test("an automatic mutation retry cannot execute under a new access epoch after cache removal", async () => {
  const client = new QueryClient();
  let epoch = 10;
  let attempts = 0;
  const writes: string[] = [];
  const command = prepareAppointmentUpdate(
    null,
    crypto.randomUUID(),
    { status: "cancelled", statusReason: "Teste sintético" },
    epoch,
  );
  const observer = new MutationObserver(client, {
    mutationFn: (submitted: typeof command) => {
      attempts++;
      return executeAppointmentUpdate(
        submitted,
        () => epoch,
        async (_id, patch) => {
          writes.push(patch.requestId);
          throw error(503);
        },
      );
    },
    retry: retryUnconfirmedAppointmentUpdate,
    retryDelay: (failureCount) => {
      if (failureCount === 0) {
        epoch++;
        client.getMutationCache().clear();
      }
      return 0;
    },
  });
  await expect(observer.mutate(command)).rejects.toThrow("O contexto de acesso mudou");
  expect(attempts).toBe(2);
  expect(writes).toEqual([command.patch.requestId]);
  expect(isAppointmentUpdateCurrent(command, epoch)).toBe(false);
});

test("late appointment success is not published after the access epoch changes", async () => {
  let epoch = 22;
  const command = prepareAppointmentUpdate(null, crypto.randomUUID(), { status: "no_show" }, epoch);
  await expect(
    executeAppointmentUpdate(
      command,
      () => epoch,
      async () => {
        epoch++;
        return "late success";
      },
    ),
  ).rejects.toThrow("O contexto de acesso mudou");
  expect(isAppointmentUpdateCurrent(command, epoch)).toBe(false);
});
