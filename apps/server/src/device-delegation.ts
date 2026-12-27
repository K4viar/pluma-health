import { Effect, Schema } from "effect";
import { AiPipelineError, type DecisionModel } from "@pluma/ai-pipeline";
import {
  DeviceDelegatedRequest,
  DeviceDelegatedOutput,
} from "@pluma/contracts/ai/device-execution";
import { AppError } from "@pluma/shared/errors";

type Request = typeof DeviceDelegatedRequest.Type;
type Output = typeof DeviceDelegatedOutput.Type;
export interface DeviceDelegationOwner {
  readonly sessionId: string;
  readonly actorId: string;
  readonly encounterId: string;
  readonly choiceAt: string | null;
}
type Task = {
  id: string;
  request: Request;
  resolve: (output: Output) => void;
  reject: (reason: Error) => void;
  beforeSend?: (signal: AbortSignal) => Promise<void>;
};
type Job = {
  owner: DeviceDelegationOwner;
  expires: number;
  controller: AbortController;
  task?: Task;
  wake?: () => void;
  calls: number;
};
const unavailable = () =>
  new AiPipelineError({ message: "Execução de IA no dispositivo indisponível." });
const sameOwner = (a: DeviceDelegationOwner, b: DeviceDelegationOwner) =>
  a.sessionId === b.sessionId &&
  a.actorId === b.actorId &&
  a.encounterId === b.encounterId &&
  a.choiceAt === b.choiceAt;
const decodeRequest = Schema.decodeUnknownSync(DeviceDelegatedRequest, {
  onExcessProperty: "error",
});
const decodeOutput = Schema.decodeUnknownSync(DeviceDelegatedOutput, { onExcessProperty: "error" });

export function validateDeviceOutput(request: Request, raw: unknown): Output {
  const output = decodeOutput(raw);
  const keys = Object.keys(request.questions);
  if (
    keys.length !== Object.keys(output.answers).length ||
    keys.some((key) => {
      const question = request.questions[key],
        answer = output.answers[key];
      return (
        !question ||
        !Object.hasOwn(output.answers, key) ||
        !answer ||
        answer.type !== question.type ||
        (question.type === "choice" &&
          answer.type === "choice" &&
          !Object.hasOwn(question.criteria, answer.choice))
      );
    })
  )
    throw unavailable();
  return output;
}

// Foreground requests only. Never put clinical state in persistent jobs, URLs,
// analytics or a global worker queue. Every poll/reply rechecks the exact session.
export function makeDeviceDelegationBroker(now = Date.now) {
  const jobs = new Map<string, Job>();
  function close(id: string, job: Job) {
    if (jobs.get(id) !== job) return;
    jobs.delete(id);
    job.controller.abort();
    job.task?.reject(unavailable());
    delete job.task;
    job.wake?.();
  }
  function prune() {
    for (const [id, job] of jobs) if (job.expires <= now()) close(id, job);
  }
  function find(id: string, owner: DeviceDelegationOwner) {
    prune();
    const job = jobs.get(id);
    return job && sameOwner(job.owner, owner) ? job : undefined;
  }
  function open(id: string, owner: DeviceDelegationOwner, signal: AbortSignal) {
    prune();
    if (
      signal.aborted ||
      jobs.has(id) ||
      jobs.size >= 16 ||
      [...jobs.values()].some((job) => job.owner.sessionId === owner.sessionId)
    )
      throw new AppError("Já existe uma execução de dispositivo ou ela está indisponível.", 409);
    const job: Job = {
      owner,
      expires: now() + 5 * 60_000,
      controller: new AbortController(),
      calls: 0,
    };
    jobs.set(id, job);
    const timer = setTimeout(() => close(id, job), 5 * 60_000);
    timer.unref();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      close(id, job);
    };
    signal.addEventListener("abort", finish, { once: true });
    let tail: Promise<void> = Promise.resolve();
    const askOne = async (
      raw: unknown,
      requestSignal?: AbortSignal,
      beforeSend?: (signal: AbortSignal) => Promise<void>,
    ): Promise<Output> => {
      const request = decodeRequest(raw);
      if (job.controller.signal.aborted || job.task || job.expires <= now()) throw unavailable();
      const abort = AbortSignal.any([
        job.controller.signal,
        requestSignal ?? new AbortController().signal,
        AbortSignal.timeout(180_000),
      ]);
      abort.throwIfAborted();
      const deferred = Promise.withResolvers<Output>();
      const task: Task = {
        id: crypto.randomUUID(),
        request,
        resolve: deferred.resolve,
        reject: deferred.reject,
        ...(beforeSend && { beforeSend }),
      };
      job.task = task;
      job.wake?.();
      const cancel = () => task.reject(unavailable());
      abort.addEventListener("abort", cancel, { once: true });
      try {
        return await deferred.promise;
      } finally {
        abort.removeEventListener("abort", cancel);
        if (job.task === task) delete job.task;
      }
    };
    const ask = (
      raw: unknown,
      requestSignal?: AbortSignal,
      beforeSend?: (signal: AbortSignal) => Promise<void>,
    ): Promise<Output> => {
      if (job.controller.signal.aborted || ++job.calls > 128) return Promise.reject(unavailable());
      const result = tail.then(() => askOne(raw, requestSignal, beforeSend));
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };
    const decision: DecisionModel = {
      decide: (state, questions, beforeSend) =>
        Effect.gen(function* () {
          const entries = Object.entries(questions);
          const output: Record<string, Output["answers"][string]> = {};
          for (let offset = 0; offset < entries.length; offset += 16) {
            const answer = yield* Effect.tryPromise({
              try: (abort) =>
                ask(
                  {
                    kind: "decide",
                    state,
                    questions: Object.fromEntries(entries.slice(offset, offset + 16)),
                  },
                  abort,
                  beforeSend,
                ),
              catch: unavailable,
            });
            Object.assign(output, answer.answers);
          }
          return output;
        }),
    };
    return { finish, overrides: { decision } };
  }
  return {
    open,
    async poll(id: string, owner: DeviceDelegationOwner, signal: AbortSignal) {
      const job = find(id, owner);
      if (!job || signal.aborted) return null;
      if (!job.task) {
        if (job.wake) throw new AppError("Já existe uma espera por tarefa.", 409);
        await new Promise<void>((resolve) => {
          const wake = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", wake);
            delete job.wake;
            resolve();
          };
          const timer = setTimeout(wake, 10_000);
          job.wake = wake;
          signal.addEventListener("abort", wake, { once: true });
        });
      }
      const task = signal.aborted ? undefined : find(id, owner)?.task;
      if (!task) return null;
      try {
        await task.beforeSend?.(signal);
      } catch {
        task.reject(unavailable());
        return null;
      }
      return !signal.aborted && find(id, owner)?.task === task
        ? { id: task.id, request: task.request }
        : null;
    },
    reply(id: string, owner: DeviceDelegationOwner, taskId: string, raw: unknown) {
      const job = find(id, owner),
        task = job?.task;
      if (!job || !task || task.id !== taskId)
        throw new AppError("Tarefa de dispositivo indisponível.", 404);
      delete job.task;
      if (raw === null) {
        task.reject(unavailable());
        return;
      }
      try {
        task.resolve(validateDeviceOutput(task.request, raw));
      } catch {
        task.reject(unavailable());
        throw new AppError("Resposta de dispositivo inválida.", 400);
      }
    },
  };
}
