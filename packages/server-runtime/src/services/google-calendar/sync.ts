import { Context, Effect, Layer, Schedule } from "effect";
import type { GoogleCalendarSettings } from "@medsuite/contracts/clinical/workspace-ops";
import { AppError } from "@medsuite/shared/errors";
import { newId } from "@medsuite/shared/ids";
import type { Vault } from "@medsuite/vault-store";
import { listLocalUsers } from "../../auth/local-auth";
import { ClinicalContext } from "../../native-clinical/context";
import { NativeJobsService } from "../native-jobs";
import { VaultLifecycleService } from "../vault-lifecycle";
import { GoogleCalendarAuthService, calendarAsync } from "./auth";
import {
  applyImportedEvents,
  appointmentIntervals,
  eventPath,
  listCalendarEvents,
  syncMirrors,
} from "./events";
import {
  calendarResponseError,
  calendarsPageSchema,
  decodeResponse,
  GoogleCalendarError,
  validGoogleOptions,
  type GoogleCalendarOptions,
} from "./provider";
import {
  assertGrant,
  importedBlocks,
  readBinding,
  readGrant,
  removeImportedBlock,
  requireCalendarActor,
  requireLease,
  saveBinding,
  writeGrant,
  type GoogleCalendarGrant,
  type GoogleCalendarLease,
} from "./state";

type Calendar = NonNullable<typeof calendarsPageSchema.Type.items>[number];
const canRead = (entry: Calendar) =>
  !entry.deleted &&
  ["owner", "writer", "writerWithoutPrivateAccess", "reader"].includes(entry.accessRole);
const canWrite = (entry: Calendar) => ["owner", "writer"].includes(entry.accessRole);

function makeSyncLayer(input: GoogleCalendarOptions | undefined) {
  return Effect.gen(function* () {
    const lifecycle = yield* VaultLifecycleService;
    const auth = yield* GoogleCalendarAuthService;
    const jobs = yield* NativeJobsService;
    const options = validGoogleOptions(input);
    const interval = options?.syncIntervalMs ?? 5 * 60_000;
    const active = new WeakMap<Vault, Map<string, { jobId: string; bindingId: string }>>();
    const snapshot = (vault: Vault, owner: string) => {
      const grant = readGrant(vault, owner);
      const binding = readBinding(vault, owner);
      if (!grant || !binding || !options)
        throw new AppError("Conecte o Google Agenda para continuar.", 409);
      if (binding.status === "token_expired") throw new GoogleCalendarError(401, 0, true);
      return { grant, binding };
    };
    const linked = (headers: Headers) =>
      auth.access((vault) => {
        const lease = auth.sessionLease(vault, headers);
        return { lease, ...snapshot(vault, lease.actor.id) };
      });
    const isSyncing = (vault: Vault, owner: string) => {
      const task = active.get(vault)?.get(owner);
      return !!task && task.bindingId === readGrant(vault, owner)?.id;
    };

    const complete = (
      lease: GoogleCalendarLease,
      grantId: string,
      work: (context: ClinicalContext, grant: GoogleCalendarGrant) => void,
    ) =>
      Effect.gen(function* () {
        const context = yield* auth.access((vault) => {
          const actor = requireLease(vault, lease);
          const grant = assertGrant(readGrant(vault, actor.id), grantId);
          const clinical = new ClinicalContext(vault, actor);
          vault.transaction(() => work(clinical, grant));
          return clinical;
        });
        yield* auth.publish(context);
      });

    const recordError = (
      lease: GoogleCalendarLease,
      grantId: string,
      error: unknown,
      sync: boolean,
    ) =>
      complete(lease, grantId, (context, grant) => {
        const expired = error instanceof GoogleCalendarError && error.expired;
        if (!sync && !expired) return;
        const sanitized =
          error instanceof GoogleCalendarError
            ? error.message
            : "Não foi possível sincronizar o Google Agenda.";
        const attempts = Math.min(grant.attempts + 1, 12);
        const transient =
          error instanceof GoogleCalendarError && (error.upstream === 429 || error.upstream >= 500);
        const retryAt = transient
          ? Math.max(Date.now() + Math.min(60 * 60_000, 1000 * 2 ** attempts), error.retryAfter)
          : 0;
        writeGrant(context.vault, context.actor.id, {
          ...grant,
          attempts,
          retryAt,
          nextSyncAt: retryAt || Date.now() + interval,
        });
        saveBinding(
          context,
          { status: expired ? "token_expired" : "error", lastError: sanitized },
          "Falha na sincronização do Google Agenda",
        );
      }).pipe(Effect.ignore);

    const listCalendars = async (
      lease: GoogleCalendarLease,
      grantId: string,
      signal: AbortSignal,
    ) => {
      const calendars: Calendar[] = [];
      const pages = new Set<string>();
      const fetchPage = async (page?: string): Promise<void> => {
        const query = new URLSearchParams({
          fields:
            "nextPageToken,items(id,summary,summaryOverride,timeZone,accessRole,primary,deleted)",
        });
        if (page) query.set("pageToken", page);
        const response = await auth.calendar(
          lease,
          grantId,
          signal,
          "/users/me/calendarList?" + query,
        );
        if (!response.ok) throw calendarResponseError(response);
        const result = await decodeResponse(calendarsPageSchema, response);
        calendars.push(...(result.items ?? []).filter(canRead));
        const next = result.nextPageToken;
        if (!next) return;
        if (pages.has(next)) throw new GoogleCalendarError(502);
        pages.add(next);
        await fetchPage(next);
      };
      await fetchPage();
      return calendars;
    };
    const calendars = (headers: Headers) =>
      Effect.gen(function* () {
        const { lease, grant } = yield* linked(headers);
        return yield* calendarAsync(async (signal) =>
          (await listCalendars(lease, grant.id, signal)).map((item) => ({
            id: item.id,
            label: (item.summaryOverride || item.summary || "Google Agenda").slice(0, 200),
            primary: item.primary === true,
            writable: canWrite(item),
          })),
        ).pipe(Effect.tapError((error) => recordError(lease, grant.id, error, false)));
      });

    const configure = (headers: Headers, settings: GoogleCalendarSettings) =>
      Effect.gen(function* () {
        const { lease, grant } = yield* linked(headers);
        const available = yield* calendarAsync((signal) =>
          listCalendars(lease, grant.id, signal),
        ).pipe(Effect.tapError((error) => recordError(lease, grant.id, error, false)));
        const target = available.find(({ id }) => id === settings.calendarId);
        if (!target || (settings.direction !== "pull_busy_blocks" && !canWrite(target)))
          return yield* Effect.fail(
            new AppError("Selecione um calendário com acesso para esta direção.", 400),
          );
        return yield* complete(lease, grant.id, (context, current) => {
          const previous = readBinding(context.vault, context.actor.id);
          const sameCalendar = settings.calendarId === previous?.calendarId;
          if (sameCalendar && settings.direction === previous?.direction) return;
          if (!sameCalendar || settings.direction === "push_busy_blocks")
            for (const block of importedBlocks(context)) removeImportedBlock(context, block);
          writeGrant(context.vault, context.actor.id, {
            ...current,
            id: newId(),
            calendarTimeZone: target.timeZone ?? null,
            mirrors: sameCalendar ? current.mirrors : {},
            syncToken: null,
            nextSyncAt: Date.now() + interval,
            attempts: 0,
            retryAt: 0,
          });
          auth.cancelConnection(lease);
          saveBinding(
            context,
            {
              ...settings,
              status: "connected",
              lastError: null,
              lastSyncedAt: null,
            },
            "Preferências do Google Agenda atualizadas",
          );
        });
      });

    const sync = (lease: GoogleCalendarLease, grantId: string) =>
      Effect.gen(function* () {
        yield* calendarAsync(async (signal) => {
          const { binding, grant, local, calendarId } = await auth.guarded(
            lease,
            signal,
            (vault, actor) => {
              const current = snapshot(vault, actor.id);
              assertGrant(current.grant, grantId);
              const selected = current.binding.calendarId;
              if (!selected) throw new AppError("Selecione um calendário para sincronizar.", 409);
              return {
                ...current,
                calendarId: selected,
                local: appointmentIntervals(new ClinicalContext(vault, actor), selected),
              };
            },
          );
          const path = eventPath(calendarId);
          const request = (suffix: string, init?: RequestInit) =>
            auth.calendar(lease, grantId, signal, suffix, init);
          const changes = await listCalendarEvents(request, path, grant.syncToken);
          const known = new Set([...local.known, ...Object.keys(grant.mirrors)]);
          if (binding.direction !== "pull_busy_blocks") {
            await syncMirrors(
              request,
              path,
              local.desired,
              known,
              local.identity,
              grant.mirrors,
              changes,
              (key, mirror) =>
                auth.guarded(lease, signal, (vault, actor) => {
                  const latest = assertGrant(readGrant(vault, actor.id), grantId);
                  const mirrors = { ...latest.mirrors };
                  if (mirror) mirrors[key] = mirror;
                  else delete mirrors[key];
                  writeGrant(vault, actor.id, { ...latest, mirrors });
                }),
            );
          }
          await Effect.runPromise(
            complete(lease, grantId, (context, latest) => {
              const timeZone = changes.timeZone ?? latest.calendarTimeZone;
              if (binding.direction !== "push_busy_blocks")
                applyImportedEvents(
                  context,
                  calendarId,
                  timeZone ?? "UTC",
                  changes,
                  known,
                  local.identity,
                );
              writeGrant(context.vault, context.actor.id, {
                ...latest,
                calendarTimeZone: timeZone,
                syncToken: changes.syncToken,
                attempts: 0,
                retryAt: 0,
                nextSyncAt: Date.now() + interval,
              });
              saveBinding(
                context,
                { status: "connected", lastError: null, lastSyncedAt: context.now() },
                "Google Agenda sincronizado",
              );
            }),
            { signal },
          );
        }).pipe(Effect.tapError((error) => recordError(lease, grantId, error, true)));
        return { type: "google_calendar" as const };
      });

    const enqueue = (lease: GoogleCalendarLease, requestId: string) =>
      Effect.gen(function* () {
        const owner = lease.actor.id;
        const reservation = yield* auth.access((vault) => {
          const actor = requireLease(vault, lease);
          const { grant, binding } = snapshot(vault, owner);
          if (!binding.calendarId)
            throw new AppError("Selecione um calendário para sincronizar.", 409);
          let tasks = active.get(vault);
          if (!tasks) {
            tasks = new Map();
            active.set(vault, tasks);
          }
          const running = tasks.get(owner);
          if (running?.bindingId === grant.id) return { running, actor, tasks, existing: true };
          if (grant.retryAt > Date.now())
            throw new AppError(
              "Aguarde antes de tentar sincronizar o Google Agenda novamente.",
              429,
            );
          const task = { jobId: requestId, bindingId: grant.id };
          tasks.set(owner, task);
          return { running: task, actor, tasks, existing: false };
        });
        const { running, actor, tasks, existing } = reservation;
        if (existing) return { jobId: running.jobId };
        const release = Effect.sync(() => {
          if (tasks.get(owner) === running) tasks.delete(owner);
        });
        const job = yield* jobs
          .enqueue(actor, "calendar.google.sync", requestId, {}, () =>
            sync(lease, running.bindingId).pipe(Effect.ensuring(release)),
          )
          .pipe(Effect.tapError(() => release));
        if (job.status !== "queued" && job.status !== "running") yield* release;
        return { jobId: job.id };
      }).pipe(Effect.uninterruptible);

    const scheduled = Effect.gen(function* () {
      if (!options) return;
      const due = yield* auth.access((vault) =>
        listLocalUsers(vault).flatMap((user) => {
          if (user.role === "viewer") return [];
          const binding = readBinding(vault, user.id);
          const grant = readGrant(vault, user.id);
          if (
            !binding?.calendarId ||
            binding.status === "token_expired" ||
            !grant ||
            grant.nextSyncAt > Date.now() ||
            isSyncing(vault, user.id)
          )
            return [];
          return [
            {
              vault,
              actor: requireCalendarActor(vault, user.id),
              signal: lifecycle.generationSignal(vault),
            },
          ];
        }),
      );
      yield* Effect.forEach(due, (lease) => enqueue(lease, newId()).pipe(Effect.ignore), {
        discard: true,
      });
    });
    if (options)
      yield* Effect.forkScoped(
        scheduled.pipe(Effect.ignore, Effect.repeat(Schedule.spaced(Math.min(interval, 60_000)))),
      );
    return {
      status: (headers: Headers) => auth.status(headers, isSyncing),
      configure,
      calendars,
      manual: (headers: Headers, requestId: string) =>
        auth
          .access((vault) => auth.sessionLease(vault, headers))
          .pipe(Effect.flatMap((lease) => enqueue(lease, requestId))),
    };
  });
}

export class GoogleCalendarSyncService extends Context.Service<
  GoogleCalendarSyncService,
  Effect.Success<ReturnType<typeof makeSyncLayer>>
>()("@pluma/GoogleCalendarSyncService") {}

export function makeGoogleCalendarSyncLayer(options: GoogleCalendarOptions | undefined) {
  return Layer.effect(GoogleCalendarSyncService, makeSyncLayer(options));
}
