import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import {
  officialSncrNumberSyntaxSchema,
  type SimulatedSncrCommand,
  type SimulatedSncrConfiguration,
  type SimulatedSncrIntent,
  type SimulatedSncrScope,
} from "@pluma/contracts/rx/sncr";
import {
  applySncrSimulation,
  emptySncrSimulation,
  restoreSncrSimulation,
  simulateSncrGrant,
  sncrSimulationJournal,
  type SimulationState,
} from "../src/sncr-simulation";

const runId = "SIM:run";
const begin = "2026-12-24T12:00:00.000Z";
const nextDay = "2026-12-25T12:00:00.000Z";
const nextMonth = "2027-01-01T12:00:00.000Z";
const scope: SimulatedSncrScope = {
  prescriber: "SIM:physician",
  registration: "SIM:crm",
  service: "SIM:platform",
  regime: "NRA",
};
const config: SimulatedSncrConfiguration = {
  namespace: "simulation",
  runId,
  notificationQuotas: [
    { prescriber: scope.prescriber, regime: "NRA", capacity: 100 },
    { prescriber: scope.prescriber, regime: "NRB", capacity: 20 },
    { prescriber: "SIM:another", regime: "NRA", capacity: 50 },
  ],
};
const base = (operationId: string, selected = scope, at = begin) => ({
  namespace: "simulation" as const,
  operationId: `SIM:${operationId}`,
  scope: selected,
  at,
});
const batch = (id: string, count = 10, selected = scope, at = begin) => ({
  ...base(id, selected, at),
  kind: "request_batch" as const,
  count,
});
const receipt = (request: ReturnType<typeof batch>, id = request.operationId) => ({
  ...base(`receipt:${id}`, request.scope, request.at),
  kind: "receive_batch" as const,
  requestOperationId: request.operationId,
  outcome: simulateSncrGrant(runId, request),
});
function grant(state: SimulationState, request: ReturnType<typeof batch>) {
  const requested = applySncrSimulation(state, request).state;
  return applySncrSimulation(requested, receipt(request)).state;
}
const intent = (suffix: string): SimulatedSncrIntent => ({
  actor: scope.prescriber,
  patient: `SIM:patient:${suffix}`,
  source: `SIM:source:${suffix}`,
  sourceHead: `SIM:head:${suffix}`,
  review: `SIM:review:${suffix}`,
});
const reserve = (id: string, selected = scope) => ({
  ...base(id, selected),
  kind: "reserve" as const,
  intent: intent(id),
});

test("official SNCR number syntax is opaque, allows both lengths and rejects simulation IDs", () => {
  const schema = officialSncrNumberSyntaxSchema;
  const numbers = ["01234567891234", "0001234567891234"];
  for (const number of numbers) expect(Schema.decodeUnknownSync(schema)(number)).toBe(number);
  for (const invalid of [
    "0123456789123",
    "012345678912345",
    "01234567891234567",
    "01234567891234\n",
    " 01234567891234",
    "+1234567891234",
    "０1234567891234",
    12345678901234,
    "SIM:12345678901234",
  ])
    expect(Schema.is(schema)(invalid)).toBe(false);
});

test("notification quota is per prescriber and type across services; no default authority quota", () => {
  const empty = emptySncrSimulation(config);
  for (const qty of [9, 51, 0, 1])
    expect(() => applySncrSimulation(empty, batch("bad", qty))).toThrow();
  expect(() =>
    applySncrSimulation(empty, batch("none", 10, { ...scope, regime: "NRB2" })),
  ).toThrow();
  let state = grant(empty, batch("first", 10));
  state = grant(state, batch("other-platform", 40, { ...scope, service: "SIM:other-platform" }));
  expect(() => applySncrSimulation(state, batch("over-daily", 10))).toThrow();
  state = grant(state, batch("other-type", 20, { ...scope, regime: "NRB" }));
  state = grant(
    state,
    batch("other-person", 10, {
      ...scope,
      prescriber: "SIM:another",
      registration: "SIM:other-crm",
    }),
  );
  state = grant(state, batch("next-day", 50, scope, nextDay));
  expect(() =>
    applySncrSimulation(state, batch("over-authority", 10, scope, "2026-12-26T12:00:00.000Z")),
  ).toThrow();
  expect(state.tokens.length).toBe(130);
});

test("RCE and RET quotas are independent across registration and month, exactly 1,000 per lot", () => {
  const rce = { ...scope, regime: "RCE" as const };
  const ret = { ...scope, regime: "RET" as const };
  let state = emptySncrSimulation(config);
  for (const qty of [999, 1001])
    expect(() => applySncrSimulation(state, batch("bad", qty, rce))).toThrow();
  for (let i = 0; i < 3; i++) state = grant(state, batch(`rce-${i}`, 1000, rce));
  expect(() => applySncrSimulation(state, batch("fourth", 1000, rce))).toThrow();
  state = grant(state, batch("ret-first", 1000, ret));
  state = grant(
    state,
    batch("second-registration", 1000, { ...rce, registration: "SIM:another-registration" }),
  );
  state = grant(state, batch("next-month", 1000, rce, nextMonth));
  expect(state.tokens.length).toBe(6000);
  expect(new Set(state.tokens.map(({ number }) => number.value)).size).toBe(6000);
  expect(() => applySncrSimulation(state, batch("rewind", 1000, rce, begin))).toThrow();
});

test("durable replay after ambiguous grant and missing ACK never reuses quota or allocates twice", () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-sncr-synthetic-"));
  const journal = join(dir, "simulation.json");
  function restart(state: SimulationState) {
    writeFileSync(journal, JSON.stringify(sncrSimulationJournal(state)), { mode: 0o600 });
    return restoreSncrSimulation(JSON.parse(readFileSync(journal, "utf8")));
  }
  try {
    const request = batch("ambiguous", 50);
    let state = restart(applySncrSimulation(emptySncrSimulation(config), request).state);
    const pendingReplay = applySncrSimulation(state, request);
    expect(pendingReplay.state).toBe(state);
    expect(() => applySncrSimulation(state, { ...request, count: 40 })).toThrow();
    const timedOut = {
      ...receipt(request),
      operationId: "SIM:timeout",
      outcome: { kind: "unknown" as const, reason: "Resposta perdida" },
    };
    state = restart(applySncrSimulation(state, timedOut).state);
    expect(state.tokens).toHaveLength(0);
    expect(() => applySncrSimulation(state, batch("new-batch", 10, scope, nextDay))).toThrow();
    // A delayed response from the same simulated intent reconciles exactly once.
    const response = receipt(request);
    state = restart(applySncrSimulation(state, response).state);
    expect(state.tokens).toHaveLength(50);
    expect(applySncrSimulation(state, response).state).toBe(state);
    expect(() => applySncrSimulation(state, batch("more", 10))).toThrow();
    expect(restoreSncrSimulation(sncrSimulationJournal(state))).toEqual(state);
    const persisted = sncrSimulationJournal(state);
    expect(() =>
      restoreSncrSimulation({ ...persisted, commands: [...persisted.commands, request] }),
    ).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("malformed grant is quarantined, not partially admitted; definitive refusal releases only its commitment", () => {
  const request = batch("malformed", 10);
  let state = applySncrSimulation(emptySncrSimulation(config), request).state;
  const good = simulateSncrGrant(runId, request);
  if (good.kind !== "granted") throw new Error("fixture unavailable");
  state = applySncrSimulation(state, {
    ...receipt(request),
    operationId: "SIM:bad-response",
    outcome: { ...good, numbers: good.numbers.map(() => good.numbers[0]!) },
  }).state;
  expect(state.batches[0]?.state).toBe("unknown");
  expect(state.tokens).toHaveLength(0);
  expect(() => applySncrSimulation(state, reserve("cannot-reserve"))).toThrow();
  expect(() => applySncrSimulation(state, batch("another"))).toThrow();
  state = applySncrSimulation(state, {
    ...receipt(request),
    operationId: "SIM:definitive-no-allocation",
    outcome: { kind: "denied", reason: "Grant refused by fixture" },
  }).state;
  state = grant(state, batch("new-after-denial", 50));
  expect(state.tokens).toHaveLength(50);
});

test("reservation, issuance and cancellation are exact-intent operations and terminal numbers never return", async () => {
  let state = grant(emptySncrSimulation(config), batch("grant", 10));
  const command = reserve("rx-one");
  const reserved = applySncrSimulation(state, command);
  state = reserved.state;
  expect(reserved.receipt.kind).toBe("reserved");
  if (reserved.receipt.kind !== "reserved") throw new Error("not reserved");
  const number = reserved.receipt.number;
  expect(Schema.is(officialSncrNumberSyntaxSchema)(number.value)).toBe(false);
  expect(applySncrSimulation(state, command).state).toBe(state);
  expect(() => applySncrSimulation(state, { ...command, intent: intent("other") })).toThrow();
  expect(() =>
    applySncrSimulation(state, { ...reserve("duplicate"), intent: command.intent }),
  ).toThrow();
  const issue = {
    ...base("issue"),
    kind: "issue_simulated" as const,
    number,
    intent: command.intent,
  };
  expect(() =>
    applySncrSimulation(state, { ...issue, scope: { ...scope, regime: "NRB" } }),
  ).toThrow();
  expect(() =>
    applySncrSimulation(state, { ...issue, intent: { ...command.intent, review: "SIM:stale" } }),
  ).toThrow();
  state = applySncrSimulation(state, issue).state;
  state = restoreSncrSimulation(sncrSimulationJournal(state));
  expect(applySncrSimulation(state, issue).state).toBe(state);
  state = applySncrSimulation(state, {
    ...issue,
    operationId: "SIM:local-cancel",
    kind: "cancel_local",
    reason: "Cancelamento local",
  }).state;
  state = applySncrSimulation(state, {
    ...base("observed"),
    kind: "observe_authority_cancellation",
    number,
    authorityObservation: "SIM:authority-report",
  }).state;
  expect(state.tokens[0]?.status.kind).toBe("authority_cancelled_observed");
  expect(() =>
    applySncrSimulation(state, { ...reserve("reuse-revision"), intent: command.intent }),
  ).toThrow();
  for (let i = 0; i < 8; i++) {
    const next = reserve(`abandon-${i}`);
    const result = applySncrSimulation(state, next);
    if (result.receipt.kind !== "reserved") throw new Error("not reserved");
    state = applySncrSimulation(result.state, {
      ...base(`void-${i}`),
      kind: "abandon",
      intent: next.intent,
      number: result.receipt.number,
      reason: "No longer needed",
    }).state;
  }
  function atomic(commandToSend: SimulatedSncrCommand) {
    // No asynchronous work exists between checking the current journal and publishing the next state.
    const result = applySncrSimulation(state, commandToSend);
    state = result.state;
    return result.receipt;
  }
  const race = await Promise.allSettled([
    Promise.resolve().then(() => atomic(reserve("last-a"))),
    Promise.resolve().then(() => atomic(reserve("last-b"))),
  ]);
  expect(race.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(race.filter((result) => result.status === "rejected")).toHaveLength(1);
  expect(state.tokens.filter((token) => token.status.kind === "reserved")).toHaveLength(1);
  expect(state.tokens.filter((token) => token.status.kind === "available")).toHaveLength(0);
});

test("partial notification receipts are valid; a partial RCE/RET grant is quarantined", () => {
  const request = batch("partial-nr", 50);
  let state = applySncrSimulation(emptySncrSimulation(config), request).state;
  const response = receipt(request);
  if (response.outcome.kind !== "granted") throw new Error("synthetic fixture must grant");
  state = applySncrSimulation(state, {
    ...response,
    outcome: { ...response.outcome, numbers: response.outcome.numbers.slice(0, 20) },
  }).state;
  expect(state.batches[0]?.state).toBe("granted");
  expect(state.tokens).toHaveLength(20);
  state = grant(state, batch("remaining-daily", 30));
  expect(state.tokens).toHaveLength(50);
  expect(() => applySncrSimulation(state, batch("daily-exhausted", 10))).toThrow();

  const rce = batch("partial-rce", 1000, { ...scope, regime: "RCE" });
  state = applySncrSimulation(state, rce).state;
  const rceResponse = receipt(rce);
  if (rceResponse.outcome.kind !== "granted") throw new Error("synthetic fixture must grant");
  state = applySncrSimulation(state, {
    ...rceResponse,
    outcome: { ...rceResponse.outcome, numbers: rceResponse.outcome.numbers.slice(0, 999) },
  }).state;
  expect(state.batches.at(-1)?.state).toBe("unknown");
  expect(state.tokens).toHaveLength(50);
});
