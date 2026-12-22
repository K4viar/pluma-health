import { AppError } from "@pluma/shared/errors";
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Scope, Semaphore } from "effect";

export type GpuSlotId =
  "nemotron" | "openmed_pii" | "d1_2b" | "heavy_llm" | "ocr" | "resource_test";

export interface GpuSlotRegistration {
  readonly id: GpuSlotId;
  readonly vramMib: number;
  readonly resolveVramMib?: () => Effect.Effect<number, unknown>;
  readonly exclusive?: boolean;
  readonly idleUnloadMs?: number;
  readonly isResident?: () => boolean;
  readonly load: () => Effect.Effect<void, unknown>;
  readonly unload: () => Effect.Effect<void>;
}

export interface GpuVramSnapshot {
  readonly freeMib: number;
  readonly totalMib: number;
}

export interface GpuSlotStatus {
  readonly id: GpuSlotId;
  readonly loaded: boolean;
  readonly activeLeases: number;
  readonly vramMib: number;
  readonly exclusive: boolean;
  readonly lastUsedAt: number;
}

export interface GpuSchedulerSnapshot {
  readonly vram: GpuVramSnapshot | null;
  readonly swaps: number;
  readonly evictions: number;
  readonly slots: readonly GpuSlotStatus[];
}

export interface GpuSchedulerOptions {
  readonly safetyMarginMib?: number;
  readonly defaultIdleUnloadMs?: number;
  readonly fallbackTotalVramMib?: number;
  readonly handoffTimeoutMs?: number;
  readonly readVram?: () => Effect.Effect<GpuVramSnapshot | null>;
}

type BeforeGpuLoad = (timeoutMs: number) => Effect.Effect<void, unknown>;

export class GpuVramUnavailableError extends AppError {
  constructor(requiredMib: number) {
    super(
      `GPU indisponível. Esta operação precisa de pelo menos ${requiredMib} MiB livres na GPU.`,
      503,
    );
  }
}

export class GpuScheduler extends Context.Service<
  GpuScheduler,
  {
    readonly register: (slot: GpuSlotRegistration) => Effect.Effect<void>;
    readonly unregister: (id: GpuSlotId) => Effect.Effect<void>;
    readonly acquire: (
      id: GpuSlotId,
      beforeLoad?: BeforeGpuLoad,
    ) => Effect.Effect<void, unknown, Scope.Scope>;
    readonly withLease: <A, E, R>(
      id: GpuSlotId,
      work: Effect.Effect<A, E, R>,
      beforeLoad?: BeforeGpuLoad,
    ) => Effect.Effect<A, unknown, R>;
    readonly evictAllIdle: () => Effect.Effect<void>;
    readonly evict: (id: GpuSlotId) => Effect.Effect<boolean>;
    readonly status: () => Effect.Effect<GpuSchedulerSnapshot>;
  }
>()("@pluma/server-runtime/GpuScheduler") {}

interface SlotState {
  registration: GpuSlotRegistration;
  reservedVramMib: number;
  loaded: boolean;
  activeLeases: number;
  lastUsedAt: number;
  idleFiber: Fiber.Fiber<void> | undefined;
  loading: Deferred.Deferred<void, unknown> | undefined;
  generation: number;
}

function queryNvidiaSmiVram(): Effect.Effect<GpuVramSnapshot | null> {
  return Effect.acquireUseRelease(
    Effect.try(() =>
      Bun.spawn(
        ["nvidia-smi", "--query-gpu=memory.free,memory.total", "--format=csv,noheader,nounits"],
        { stdout: "pipe", stderr: "ignore" },
      ),
    ),
    (proc) =>
      Effect.tryPromise(async () => {
        const [output, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
        if (code !== 0) return null;
        const firstLine = output.trim().split(/\r?\n/u)[0];
        if (!firstLine) return null;
        const [freeRaw, totalRaw] = firstLine.split(",").map((part) => Number(part.trim()));
        if (
          freeRaw === undefined ||
          totalRaw === undefined ||
          !Number.isFinite(freeRaw) ||
          !Number.isFinite(totalRaw) ||
          totalRaw <= 0
        )
          return null;
        return { freeMib: freeRaw, totalMib: totalRaw } satisfies GpuVramSnapshot;
      }),
    (proc) =>
      Effect.gen(function* () {
        if (proc.exitCode !== null || proc.signalCode !== null) return;
        yield* Effect.try(() => proc.kill("SIGKILL")).pipe(Effect.ignore);
        const exited = yield* Effect.tryPromise(() => proc.exited).pipe(
          Effect.ignore,
          Effect.timeoutOption("1 second"),
        );
        if (exited._tag === "None") proc.unref();
      }),
  ).pipe(
    Effect.timeout("2 seconds"),
    Effect.catch(() => Effect.succeed(null)),
  );
}

export function makeGpuScheduler(options: GpuSchedulerOptions = {}) {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const operations = yield* Scope.make("parallel");
    const safetyMarginMib = options.safetyMarginMib ?? 768;
    const defaultIdleUnloadMs = options.defaultIdleUnloadMs ?? 60_000;
    const fallbackTotalVramMib = options.fallbackTotalVramMib ?? 11_200;
    const configuredTimeoutMs = Number(process.env.PLUMA_GPU_HANDOFF_TIMEOUT_MS);
    const handoffTimeoutMs =
      options.handoffTimeoutMs ??
      (Number.isInteger(configuredTimeoutMs) && configuredTimeoutMs > 0
        ? Math.min(configuredTimeoutMs, 90_000)
        : 30_000);
    const readVram = options.readVram ?? queryNvidiaSmiVram;

    const slots = new Map<GpuSlotId, SlotState>();
    const gate = yield* Semaphore.make(1);
    const exclusive = gate.withPermits(1);
    let released = yield* Deferred.make<void>();
    let closed = false;
    let swaps = 0;
    let evictions = 0;

    const signalReleased = () =>
      Effect.gen(function* () {
        const previous = released;
        released = yield* Deferred.make<void>();
        yield* Deferred.succeed(previous, undefined);
      });

    const cancelIdleTimer = (state: SlotState) =>
      Effect.gen(function* () {
        const fiber = state.idleFiber;
        state.idleFiber = undefined;
        if (fiber) yield* Fiber.interrupt(fiber);
      });

    const unloadSlot = (state: SlotState) =>
      Effect.gen(function* () {
        yield* cancelIdleTimer(state);
        if (!state.loaded) return;
        yield* state.registration.unload();
        state.loaded = false;
        evictions += 1;
      }).pipe(Effect.uninterruptible);

    const scheduleIdleUnload = (state: SlotState) =>
      Effect.gen(function* () {
        yield* cancelIdleTimer(state);
        const timeoutMs = state.registration.idleUnloadMs ?? defaultIdleUnloadMs;
        if (timeoutMs === 0) {
          yield* unloadSlot(state);
          return;
        }
        const fiber = yield* Effect.sleep(`${timeoutMs} millis`).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              yield* exclusive(
                Effect.gen(function* () {
                  state.idleFiber = undefined;
                  if (state.activeLeases === 0) yield* unloadSlot(state);
                }),
              );
            }),
          ),
          Effect.forkIn(scope),
        );
        state.idleFiber = fiber;
      });

    const loadedVramMib = () => {
      let total = 0;
      for (const state of slots.values()) {
        if (state.loaded) total += state.reservedVramMib;
      }
      return total;
    };

    const conflictingLoaded = (target: SlotState) => {
      const conflicts: SlotState[] = [];
      for (const other of slots.values()) {
        if (other === target || !other.loaded) continue;
        if (
          target.reservedVramMib > 0 &&
          other.reservedVramMib > 0 &&
          (target.registration.exclusive || other.registration.exclusive)
        ) {
          conflicts.push(other);
        }
      }
      return conflicts;
    };

    const waitForVram = (requiredMib: number, observed: GpuVramSnapshot | null) =>
      Effect.gen(function* () {
        // Each probe spawns nvidia-smi; back off instead of polling at a
        // fixed 100 ms for the whole handoff window.
        let delayMs = 100;
        while (true) {
          const vram = yield* readVram();
          if (vram) observed = vram;
          const free = vram?.freeMib ?? (!observed ? fallbackTotalVramMib - loadedVramMib() : 0);
          if (free >= requiredMib) return;
          yield* Effect.sleep(`${delayMs} millis`);
          delayMs = Math.min(500, delayMs * 2);
        }
      });

    type AcquireAction =
      | { readonly kind: "acquired" }
      | { readonly kind: "wait"; readonly wait: Effect.Effect<void, unknown> }
      | {
          readonly kind: "cpuLoad";
          readonly target: SlotState;
          readonly registration: GpuSlotRegistration;
          readonly inflight: Deferred.Deferred<void, unknown>;
          readonly generation: number;
        };

    const acquire = (
      id: GpuSlotId,
      beforeLoad?: BeforeGpuLoad,
    ): Effect.Effect<void, unknown, Scope.Scope> =>
      Effect.gen(function* () {
        while (true) {
          const action: AcquireAction = yield* exclusive(
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                if (closed) return yield* Effect.interrupt;
                const target = slots.get(id);
                if (!target) return { kind: "acquired" } as const;
                if (target.loading)
                  return { kind: "wait", wait: Deferred.await(target.loading) } as const;
                if (
                  target.loaded &&
                  target.activeLeases === 0 &&
                  target.registration.isResident?.() === false
                )
                  yield* unloadSlot(target);
                if (!target.loaded) {
                  target.reservedVramMib = yield* restore(
                    target.registration.resolveVramMib?.() ??
                      Effect.succeed(target.registration.vramMib),
                  );
                  const reservation = target.reservedVramMib;
                  if (reservation === 0) {
                    // CPU-only slots reserve no VRAM and cannot conflict with GPU
                    // allocations; run their single-flight load outside the global
                    // scheduler gate so cold starts (e.g. d1_2b) never stall
                    // unrelated slots such as ocr or openmed_pii.
                    const inflight = yield* Deferred.make<void, unknown>();
                    target.loading = inflight;
                    return {
                      kind: "cpuLoad",
                      target,
                      registration: target.registration,
                      inflight,
                      generation: target.generation,
                    } as const;
                  }
                  const conflicts = conflictingLoaded(target);
                  if (conflicts.some((slot) => slot.activeLeases > 0))
                    return { kind: "wait", wait: Deferred.await(released) } as const;
                  const toEvict = new Set(conflicts);
                  const vram = yield* restore(readVram());
                  let free = vram?.freeMib ?? Math.max(0, fallbackTotalVramMib - loadedVramMib());
                  for (const slot of conflicts) free += slot.reservedVramMib;
                  const needed = reservation + safetyMarginMib;
                  const candidates = [...slots.values()]
                    .filter(
                      (slot) =>
                        slot.loaded &&
                        slot.reservedVramMib > 0 &&
                        slot.activeLeases === 0 &&
                        !toEvict.has(slot),
                    )
                    .toSorted((a, b) => a.lastUsedAt - b.lastUsedAt);
                  for (const slot of candidates) {
                    if (free >= needed) break;
                    toEvict.add(slot);
                    free += slot.reservedVramMib;
                  }
                  if (
                    free < needed &&
                    [...slots.values()].some(
                      (slot) => slot.reservedVramMib > 0 && slot.activeLeases > 0,
                    )
                  )
                    return { kind: "wait", wait: Deferred.await(released) } as const;
                  if (toEvict.size) {
                    yield* Effect.forEach([...toEvict], unloadSlot, { concurrency: "unbounded" });
                  }
                  if (id === "nemotron" || beforeLoad || toEvict.size > 0) {
                    yield* restore(
                      Effect.suspend(() => beforeLoad?.(handoffTimeoutMs) ?? Effect.void).pipe(
                        Effect.andThen(waitForVram(reservation, vram)),
                        Effect.timeoutOrElse({
                          duration: handoffTimeoutMs,
                          orElse: () => Effect.fail(new GpuVramUnavailableError(reservation)),
                        }),
                      ),
                    );
                  }
                  yield* restore(Effect.suspend(target.registration.load)).pipe(
                    Effect.onError(() => target.registration.unload()),
                  );
                  target.loaded = true;
                  swaps++;
                }
                yield* cancelIdleTimer(target);
                target.activeLeases++;
                target.lastUsedAt = Date.now();
                yield* Effect.addFinalizer(() => release(id));
                return { kind: "acquired" } as const;
              }),
            ),
          );
          if (action.kind === "acquired") return;
          if (action.kind === "wait") {
            yield* action.wait;
            continue;
          }
          const acquired = yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const { target, registration, inflight, generation } = action;
              const loadExit = yield* Effect.exit(restore(Effect.suspend(registration.load)));
              if (Exit.isFailure(loadExit)) {
                yield* Effect.exit(registration.unload());
                yield* exclusive(
                  Effect.gen(function* () {
                    if (target.loading === inflight) target.loading = undefined;
                    if (Cause.hasInterruptsOnly(loadExit.cause)) {
                      yield* Deferred.succeed(inflight, undefined);
                    } else {
                      yield* Deferred.done(inflight, loadExit);
                    }
                    yield* signalReleased();
                  }),
                );
                return yield* Effect.failCause(loadExit.cause);
              }
              const committed = yield* exclusive(
                Effect.gen(function* () {
                  const current = slots.get(id);
                  if (
                    closed ||
                    current !== target ||
                    target.generation !== generation ||
                    target.registration !== registration
                  ) {
                    return false;
                  }
                  if (target.loading === inflight) target.loading = undefined;
                  target.loaded = true;
                  swaps++;
                  yield* cancelIdleTimer(target);
                  target.activeLeases++;
                  target.lastUsedAt = Date.now();
                  yield* Effect.addFinalizer(() => release(id));
                  yield* Deferred.succeed(inflight, undefined);
                  yield* signalReleased();
                  return true;
                }),
              );
              if (committed) return true;
              yield* Effect.exit(registration.unload());
              yield* exclusive(
                Effect.gen(function* () {
                  if (target.loading === inflight) target.loading = undefined;
                  yield* Deferred.succeed(inflight, undefined);
                  yield* signalReleased();
                }),
              );
              if (closed) return yield* Effect.interrupt;
              return false;
            }),
          );
          if (acquired) return;
        }
      });

    const release = (id: GpuSlotId) =>
      exclusive(
        Effect.gen(function* () {
          const state = slots.get(id);
          if (!state) return;
          state.activeLeases = Math.max(0, state.activeLeases - 1);
          state.lastUsedAt = Date.now();
          if (state.activeLeases === 0 && state.loaded) {
            yield* scheduleIdleUnload(state);
          }
          yield* signalReleased();
        }),
      );

    yield* Effect.addFinalizer((exit) =>
      Effect.gen(function* () {
        closed = true;
        yield* Deferred.succeed(released, undefined);
        yield* Scope.close(operations, exit);
        yield* exclusive(
          Effect.suspend(() =>
            Effect.forEach([...slots.values()], unloadSlot, {
              concurrency: "unbounded",
              discard: true,
            }),
          ),
        );
      }),
    );

    return {
      register: (registration: GpuSlotRegistration) =>
        Effect.sync(() => {
          const existing = slots.get(registration.id);
          if (existing) {
            existing.registration = registration;
            existing.generation += 1;
            if (!existing.loaded) existing.reservedVramMib = registration.vramMib;
          } else {
            slots.set(registration.id, {
              registration,
              reservedVramMib: registration.vramMib,
              loaded: false,
              activeLeases: 0,
              lastUsedAt: 0,
              idleFiber: undefined,
              loading: undefined,
              generation: 0,
            });
          }
        }),
      unregister: (id: GpuSlotId) =>
        Effect.gen(function* () {
          while (true) {
            const wait = yield* exclusive(
              Effect.gen(function* () {
                const existing = slots.get(id);
                if (!existing) return undefined;
                if (existing.activeLeases || existing.loading) return released;
                yield* unloadSlot(existing);
                slots.delete(id);
                return undefined;
              }),
            );
            if (!wait) return;
            yield* Deferred.await(wait);
          }
        }),
      acquire,
      withLease: <A, E, R>(
        id: GpuSlotId,
        work: Effect.Effect<A, E, R>,
        beforeLoad?: BeforeGpuLoad,
      ) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const fiber = yield* Effect.scoped(
              acquire(id, beforeLoad).pipe(Effect.andThen(work)),
            ).pipe(Effect.forkIn(operations));
            return yield* restore(Fiber.join(fiber)).pipe(
              Effect.onInterrupt(() => Fiber.interrupt(fiber)),
            );
          }),
        ),
      evictAllIdle: () =>
        exclusive(
          Effect.suspend(() =>
            Effect.forEach(
              [...slots.values()].filter(
                (slot) => slot.loaded && slot.activeLeases === 0 && !slot.loading,
              ),
              unloadSlot,
              { discard: true },
            ),
          ),
        ),
      evict: (id: GpuSlotId) =>
        exclusive(
          Effect.gen(function* () {
            const slot = slots.get(id);
            if (!slot) return true;
            if (slot.activeLeases || slot.loading) return false;
            yield* unloadSlot(slot);
            return true;
          }),
        ),
      status: () =>
        Effect.gen(function* () {
          const vram = yield* readVram();
          return {
            vram,
            swaps,
            evictions,
            slots: [...slots.values()].map((state) => ({
              id: state.registration.id,
              loaded: state.loaded,
              activeLeases: state.activeLeases,
              vramMib: state.reservedVramMib,
              exclusive: Boolean(state.registration.exclusive),
              lastUsedAt: state.lastUsedAt,
            })),
          } satisfies GpuSchedulerSnapshot;
        }),
    };
  });
}

export function makeGpuSchedulerLayer(options: GpuSchedulerOptions = {}) {
  return Layer.effect(GpuScheduler, makeGpuScheduler(options));
}
