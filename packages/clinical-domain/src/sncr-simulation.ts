import { Schema } from "effect";
import {
  simulatedSncrCommandSchema,
  simulatedSncrConfigurationSchema,
  simulatedSncrJournalSchema,
  type SimulatedBatchOutcome,
  type SimulatedSncrCommand,
  type SimulatedSncrConfiguration,
  type SimulatedSncrIntent,
  type SimulatedSncrJournal,
  type SimulatedSncrNumber,
  type SimulatedSncrScope,
} from "@pluma/contracts/rx/sncr";
import { clinicDate } from "./clinic-calendar";

type Batch = {
  readonly id: string;
  readonly scope: SimulatedSncrScope;
  readonly count: number;
  readonly day: string;
  readonly state: "pending" | "unknown" | "denied" | "granted";
  readonly receipt?: string;
};

type TokenStatus =
  | { readonly kind: "available" }
  | {
      readonly kind: "reserved" | "issued_simulated" | "void_local" | "cancelled_local";
      readonly intent: SimulatedSncrIntent;
    }
  | {
      readonly kind: "authority_cancelled_observed";
      readonly prior: Exclude<TokenStatus, { kind: "authority_cancelled_observed" }>;
      readonly observation: string;
    };
type Token = {
  readonly number: SimulatedSncrNumber;
  readonly scope: SimulatedSncrScope;
  readonly batchId: string;
  readonly status: TokenStatus;
};
type SimulationReceipt =
  | {
      readonly kind: "batch_pending" | "batch_unknown" | "batch_denied" | "batch_granted";
      readonly batchId: string;
    }
  | {
      readonly kind:
        | "reserved"
        | "issued_simulated"
        | "void_local"
        | "cancelled_local"
        | "authority_cancelled_observed";
      readonly number: SimulatedSncrNumber;
    };
type JournalEntry = { readonly command: SimulatedSncrCommand; readonly receipt: SimulationReceipt };
export type SimulationState = {
  readonly configuration: SimulatedSncrConfiguration;
  readonly entries: readonly JournalEntry[];
  readonly batches: readonly Batch[];
  readonly tokens: readonly Token[];
};

export class SncrSimulationError extends Error {
  constructor(
    readonly code: "conflict" | "quota" | "unavailable" | "invalid",
    message: string,
  ) {
    super(message);
  }
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const notification = (scope: SimulatedSncrScope) =>
  scope.regime !== "RCE" && scope.regime !== "RET";
const sameQuota = (a: SimulatedSncrScope, b: SimulatedSncrScope) =>
  a.regime === b.regime &&
  a.prescriber === b.prescriber &&
  (notification(a) || a.registration === b.registration);
const sameScope = (a: SimulatedSncrScope, b: SimulatedSncrScope) => same(a, b);
const quotaKey = (prescriber: string, regime: string) => `${prescriber}\u0000${regime}`;

export function emptySncrSimulation(configuration: SimulatedSncrConfiguration): SimulationState {
  const config = Schema.decodeUnknownSync(simulatedSncrConfigurationSchema, {
    onExcessProperty: "error",
  })(configuration);
  if (
    new Set(config.notificationQuotas.map((q) => quotaKey(q.prescriber, q.regime))).size !==
    config.notificationQuotas.length
  )
    throw new SncrSimulationError("invalid", "Cotas sintéticas duplicadas.");
  return { configuration: config, entries: [], batches: [], tokens: [] };
}

function admittedBatch(
  state: SimulationState,
  command: Extract<SimulatedSncrCommand, { kind: "request_batch" }>,
): Batch {
  const { scope, count, operationId } = command;
  const day = clinicDate(command.at);
  const held = state.batches.filter(
    (batch) => sameQuota(batch.scope, scope) && batch.state !== "denied",
  );
  if (held.some((batch) => batch.state === "unknown" || batch.state === "pending"))
    throw new SncrSimulationError(
      "unavailable",
      "Aguarde reconciliação da solicitação sintética anterior.",
    );
  if (notification(scope)) {
    const quota =
      state.configuration.notificationQuotas.find(
        (q) => q.prescriber === scope.prescriber && q.regime === scope.regime,
      )?.capacity ?? 0;
    if (
      count < 10 ||
      count > 50 ||
      held.filter((batch) => batch.day === day).reduce((sum, batch) => sum + batch.count, count) >
        50 ||
      held.reduce((sum, batch) => sum + batch.count, count) > quota
    )
      throw new SncrSimulationError("quota", "Lote, limite diário ou cota sintética insuficiente.");
  } else if (
    count !== 1000 ||
    held.filter((batch) => batch.day.slice(0, 7) === day.slice(0, 7)).length >= 3
  ) {
    throw new SncrSimulationError(
      "quota",
      "Limite mensal sintético de três lotes por registro e classe.",
    );
  }
  return { id: operationId, scope, count, day, state: "pending" };
}

function batchReceipt(
  state: SimulationState,
  command: Extract<SimulatedSncrCommand, { kind: "receive_batch" }>,
): readonly [readonly Batch[], readonly Token[], SimulationReceipt] {
  const batch = state.batches.find(({ id }) => id === command.requestOperationId);
  if (!batch || !sameScope(batch.scope, command.scope))
    throw new SncrSimulationError("conflict", "Solicitação sintética ou escopo incompatível.");
  if (batch.state !== "pending" && batch.state !== "unknown")
    throw new SncrSimulationError("conflict", "Solicitação sintética já reconciliada.");
  const outcome = command.outcome;
  const valid =
    outcome.kind === "granted" &&
    outcome.numbers.length > 0 &&
    (notification(batch.scope)
      ? outcome.numbers.length <= batch.count
      : outcome.numbers.length === batch.count) &&
    new Set(outcome.numbers.map((number) => number.value)).size === outcome.numbers.length &&
    !state.batches.some((item) => item.receipt === outcome.receipt) &&
    outcome.numbers.every(
      (number) =>
        number.runId === state.configuration.runId &&
        !state.tokens.some((token) => token.number.value === number.value),
    );
  const next: Batch =
    valid && outcome.kind === "granted"
      ? { ...batch, count: outcome.numbers.length, state: "granted", receipt: outcome.receipt }
      : { ...batch, state: outcome.kind === "denied" ? "denied" : "unknown" };
  const tokens: readonly Token[] =
    valid && outcome.kind === "granted"
      ? [
          ...state.tokens,
          ...outcome.numbers.map((number): Token => ({
            number,
            scope: batch.scope,
            batchId: batch.id,
            status: { kind: "available" },
          })),
        ]
      : state.tokens;
  return [
    state.batches.map((item) => (item.id === batch.id ? next : item)),
    tokens,
    {
      kind:
        next.state === "granted"
          ? "batch_granted"
          : next.state === "denied"
            ? "batch_denied"
            : "batch_unknown",
      batchId: next.id,
    },
  ];
}

function tokenIntent(status: TokenStatus): SimulatedSncrIntent | undefined {
  const prior = status.kind === "authority_cancelled_observed" ? status.prior : status;
  return "intent" in prior ? prior.intent : undefined;
}

function reserve(
  state: SimulationState,
  command: Extract<SimulatedSncrCommand, { kind: "reserve" }>,
): readonly [readonly Token[], SimulationReceipt] {
  if (command.intent.actor !== command.scope.prescriber)
    throw new SncrSimulationError("conflict", "Titular sintético incompatível.");
  if (
    state.tokens.some((token) => {
      const intent = tokenIntent(token.status);
      return (
        intent?.source === command.intent.source && intent.sourceHead === command.intent.sourceHead
      );
    })
  )
    throw new SncrSimulationError(
      "conflict",
      "Esta revisão sintética já possui reserva ou consumo.",
    );
  const available = state.tokens.find(
    (token) => token.status.kind === "available" && sameScope(token.scope, command.scope),
  );
  if (!available)
    throw new SncrSimulationError("unavailable", "Sem numeração sintética disponível.");
  return [
    state.tokens.map((token): Token =>
      token === available
        ? { ...token, status: { kind: "reserved", intent: command.intent } }
        : token,
    ),
    { kind: "reserved", number: available.number },
  ];
}

type TokenCommand = Exclude<
  SimulatedSncrCommand,
  { kind: "request_batch" | "receive_batch" | "reserve" }
>;
function transitionToken(
  state: SimulationState,
  command: TokenCommand,
): readonly [readonly Token[], SimulationReceipt] {
  const current = state.tokens.find(
    (token) => same(token.number, command.number) && sameScope(token.scope, command.scope),
  );
  if (!current)
    throw new SncrSimulationError("conflict", "Número ou escopo sintético incompatível.");
  const status = current.status;
  let next: TokenStatus;
  if (command.kind === "observe_authority_cancellation") {
    if (status.kind === "authority_cancelled_observed")
      throw new SncrSimulationError("conflict", "Cancelamento sintético já registrado.");
    next = {
      kind: "authority_cancelled_observed",
      prior: status,
      observation: command.authorityObservation,
    };
  } else {
    if (
      command.intent.actor !== command.scope.prescriber ||
      !same(tokenIntent(status), command.intent)
    )
      throw new SncrSimulationError(
        "conflict",
        "A revisão, o paciente ou o titular da reserva mudou.",
      );
    if (command.kind === "cancel_local" && status.kind === "issued_simulated") {
      next = { kind: "cancelled_local", intent: command.intent };
    } else if (status.kind === "reserved" && command.kind !== "cancel_local") {
      next = {
        kind: command.kind === "issue_simulated" ? "issued_simulated" : "void_local",
        intent: command.intent,
      };
    } else {
      throw new SncrSimulationError("conflict", "Transição sintética indisponível.");
    }
  }
  return [
    state.tokens.map((token): Token => (token === current ? { ...token, status: next } : token)),
    { kind: next.kind, number: current.number },
  ];
}

export function applySncrSimulation(
  state: SimulationState,
  input: SimulatedSncrCommand,
): { readonly state: SimulationState; readonly receipt: SimulationReceipt } {
  const command = Schema.decodeUnknownSync(simulatedSncrCommandSchema, {
    onExcessProperty: "error",
  })(input);
  const replay = state.entries.find((entry) => entry.command.operationId === command.operationId);
  if (replay) {
    if (!same(replay.command, command))
      throw new SncrSimulationError(
        "conflict",
        "Identificador reutilizado para outra intenção sintética.",
      );
    return { state, receipt: replay.receipt };
  }
  const previous = state.entries.at(-1)?.command;
  if (previous && Date.parse(command.at) < Date.parse(previous.at))
    throw new SncrSimulationError("invalid", "O relógio da simulação não pode retroceder.");
  if (
    state.batches.some(
      ({ scope }) =>
        scope.registration === command.scope.registration &&
        scope.prescriber !== command.scope.prescriber,
    )
  )
    throw new SncrSimulationError(
      "conflict",
      "Registro profissional sintético pertence a outro titular.",
    );
  let batches = state.batches;
  let tokens = state.tokens;
  let receipt: SimulationReceipt;
  switch (command.kind) {
    case "request_batch": {
      const batch = admittedBatch(state, command);
      batches = [...batches, batch];
      receipt = { kind: "batch_pending", batchId: batch.id };
      break;
    }
    case "receive_batch":
      [batches, tokens, receipt] = batchReceipt(state, command);
      break;
    case "reserve":
      [tokens, receipt] = reserve(state, command);
      break;
    default:
      [tokens, receipt] = transitionToken(state, command);
  }
  return {
    state: {
      configuration: state.configuration,
      batches,
      tokens,
      entries: [...state.entries, { command, receipt }],
    },
    receipt,
  };
}

// Only the offline harness can compose this deterministic adapter. It has no network API,
// production provider registration, authentic number generator or PDF output.
export function simulateSncrGrant(
  runId: string,
  request: Extract<SimulatedSncrCommand, { kind: "request_batch" }>,
): SimulatedBatchOutcome {
  return {
    kind: "granted",
    receipt: `SIM:receipt:${runId}:${request.operationId}`,
    numbers: Array.from({ length: request.count }, (_, index): SimulatedSncrNumber => ({
      namespace: "simulation",
      runId,
      value: `SIM:number:${runId}:${request.operationId}:${index + 1}`,
    })),
  };
}
export function sncrSimulationJournal(state: SimulationState): SimulatedSncrJournal {
  return {
    version: 1,
    configuration: state.configuration,
    commands: state.entries.map(({ command }) => command),
  };
}
export function restoreSncrSimulation(input: unknown): SimulationState {
  const journal = Schema.decodeUnknownSync(simulatedSncrJournalSchema, {
    onExcessProperty: "error",
  })(input);
  if (
    new Set(journal.commands.map(({ operationId }) => operationId)).size !== journal.commands.length
  )
    throw new SncrSimulationError("invalid", "O diário sintético contém operações duplicadas.");
  return journal.commands.reduce(
    (state, command) => applySncrSimulation(state, command).state,
    emptySncrSimulation(journal.configuration),
  );
}
