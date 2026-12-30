import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeDeviceDelegationBroker, validateDeviceOutput } from "../src/device-delegation";

const owner = {
  sessionId: "session",
  actorId: "actor",
  encounterId: "encounter",
  choiceAt: "before",
};
const questions = { select: { type: "noul", instructions: "Synthetic decision" } } as const;
const answer = { kind: "decide", answers: { select: { type: "noul", noul: 0.5 } } } as const;

test("delegation binds task to exact clinical session and consumes replies once", async () => {
  const broker = makeDeviceDelegationBroker();
  const signal = new AbortController().signal;
  const job = broker.open("job", owner, signal);
  try {
    const waiting = broker.poll("job", owner, signal);
    const result = Effect.runPromise(job.overrides.decision.decide("Synthetic", questions));
    const task = (await waiting)!;
    expect(task.request.kind).toBe("decide");
    expect(await broker.poll("job", { ...owner, sessionId: "other" }, signal)).toBeNull();
    expect(await broker.poll("job", { ...owner, encounterId: "other" }, signal)).toBeNull();
    expect(await broker.poll("job", { ...owner, choiceAt: "after" }, signal)).toBeNull();
    expect(() => broker.reply("job", { ...owner, sessionId: "other" }, task.id, answer)).toThrow();
    broker.reply("job", owner, task.id, answer);
    expect(await result).toEqual(answer.answers);
    expect(() => broker.reply("job", owner, task.id, answer)).toThrow();
  } finally {
    job.finish();
  }
  expect(await broker.poll("job", owner, signal)).toBeNull();
});

test("device replies reject wrong question keys and invalid probabilities", () => {
  expect(() =>
    validateDeviceOutput(
      { kind: "decide", state: "Synthetic", questions },
      { kind: "decide", answers: { other: { type: "noul", noul: 0.5 } } },
    ),
  ).toThrow();
  expect(() =>
    validateDeviceOutput(
      { kind: "decide", state: "Synthetic", questions },
      { kind: "decide", answers: { select: { type: "noul", noul: 2 } } },
    ),
  ).toThrow();
});

test("a waiting delegation poll ends promptly on cancellation and job completion", async () => {
  const broker = makeDeviceDelegationBroker();
  const job = broker.open("job", owner, new AbortController().signal);
  try {
    const controller = new AbortController();
    const waiting = broker.poll("job", owner, controller.signal);
    controller.abort();
    expect(await waiting).toBeNull();
    const pending = broker.poll("job", owner, new AbortController().signal);
    job.finish();
    expect(await pending).toBeNull();
  } finally {
    job.finish();
  }
});

test("an already waiting device receives no payload after its dispatch grant is refused", async () => {
  const broker = makeDeviceDelegationBroker();
  const signal = new AbortController().signal;
  const job = broker.open("job", owner, signal);
  try {
    const waiting = broker.poll("job", owner, signal);
    const refused = Effect.runPromise(
      Effect.flip(
        job.overrides.decision.decide("Apenas sintético.", questions, async () => {
          throw new Error("Revogado");
        }),
      ),
    );
    expect(await waiting).toBeNull();
    expect((await refused)._tag).toBe("AiPipelineError");
  } finally {
    job.finish();
  }
});
