import { createHmac } from "node:crypto";
import { Effect } from "effect";
import { scheduleLocalDate } from "@pluma/clinical-domain/schedule-slots";
import type { Appointment } from "@pluma/contracts/appointment";
import type { ScheduleBlock } from "@pluma/contracts/clinical/schedule";
import { newId } from "@pluma/shared/ids";
import type { ClinicalContext } from "../../native-clinical/context";
import {
  calendarResponseError,
  decodeResponse,
  eventsPageSchema,
  GoogleCalendarError,
  providerEventSchema,
  type ProviderEvent,
} from "./provider";
import {
  importedBlockId,
  importedBlocks,
  managedEventKey,
  removeImportedBlock,
  type GoogleCalendarGrant,
} from "./state";

export type CalendarRequest = (path: string, init?: RequestInit) => Promise<Response>;
type Mirror = GoogleCalendarGrant["mirrors"][string];
const exportedAppointmentStatuses = new Set<Appointment["status"]>(["scheduled", "in_progress"]);
type Interval = Pick<NonNullable<ScheduleBlock["external"]>, "startsAt" | "endsAt">;
type MirrorIdentity = {
  create: (key: string) => string;
  verify: (key: string, id: string) => boolean;
};

export function eventPath(calendarId: string) {
  return "/calendars/" + encodeURIComponent(calendarId) + "/events";
}

const eventFields = "id,etag,status,transparency,start,end,extendedProperties/private";

interface EventChanges {
  changed: Map<string, ProviderEvent>;
  syncToken: string;
  full: boolean;
  timeZone: string | undefined;
}

export function listCalendarEvents(request: CalendarRequest, path: string, cursor: string | null) {
  const changed = new Map<string, ProviderEvent>();
  const pageTokens = new Set<string>();
  const fetchPage = async (pageToken?: string): Promise<EventChanges> => {
    const query = new URLSearchParams({
      singleEvents: "true",
      showDeleted: "true",
      maxResults: "2500",
      fields: `nextSyncToken,nextPageToken,timeZone,items(${eventFields})`,
    });
    if (cursor) query.set("syncToken", cursor);
    if (pageToken) query.set("pageToken", pageToken);
    const response = await request(path + "?" + query);
    if (response.status === 410 && cursor) return listCalendarEvents(request, path, null);
    if (!response.ok) throw calendarResponseError(response);
    const page = await decodeResponse(eventsPageSchema, response);
    for (const event of page.items ?? []) changed.set(event.id, event);
    const next = page.nextPageToken;
    if (!next && page.nextSyncToken)
      return { changed, syncToken: page.nextSyncToken, full: !cursor, timeZone: page.timeZone };
    if (!next || pageTokens.has(next)) throw new GoogleCalendarError(502);
    pageTokens.add(next);
    return fetchPage(next);
  };
  return fetchPage();
}

declare const Temporal: {
  ZonedDateTime: { from: (value: string) => { epochMilliseconds: number } };
};

function dateInstant(date: NonNullable<ProviderEvent["start"]>, calendarZone: string) {
  const value = date.dateTime ?? (date.date && date.date + "T00:00:00");
  if (!value) throw new GoogleCalendarError(502);
  if (/(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) return new Date(value).toISOString();
  try {
    const zone = new Intl.DateTimeFormat("en", {
      timeZone: date.timeZone ?? calendarZone,
    }).resolvedOptions().timeZone;
    const instant = Temporal.ZonedDateTime.from(value + "[" + zone + "]");
    return new Date(instant.epochMilliseconds).toISOString();
  } catch {
    throw new GoogleCalendarError(502);
  }
}

function busyInterval(event: ProviderEvent, timeZone: string): Interval | null {
  if (event.status === "cancelled" || event.transparency === "transparent") return null;
  if (!event.start || !event.end) throw new GoogleCalendarError(502);
  const startsAt = dateInstant(event.start, timeZone);
  const endsAt = dateInstant(event.end, timeZone);
  if (startsAt >= endsAt) throw new GoogleCalendarError(502);
  return { startsAt, endsAt };
}

export function appointmentIntervals(context: ClinicalContext, calendarId: string) {
  const desired = new Map<string, Interval>();
  const known = new Set<string>();
  for (const { entity, deleted } of context.listIncludingDeleted("appointment")) {
    if (entity.clinicianUserId !== context.actor.id) continue;
    const key = managedEventKey(context.vault, context.actor.id, calendarId, entity.id);
    known.add(key);
    if (deleted || !exportedAppointmentStatuses.has(entity.status)) continue;
    desired.set(key, {
      startsAt: new Date(entity.startsAt).toISOString(),
      endsAt: new Date(Date.parse(entity.startsAt) + entity.durationMinutes * 60_000).toISOString(),
    });
  }
  const signingKey = context.vault.googleCalendarIdentifier(
    JSON.stringify(["mirror-id", context.actor.id, calendarId]),
  );
  const mirrorId = (key: string, nonce: string) =>
    "m" +
    nonce +
    createHmac("sha256", signingKey)
      .update(key + nonce)
      .digest("hex");
  const identity: MirrorIdentity = {
    create: (key) => mirrorId(key, newId().replaceAll("-", "")),
    verify: (key, id) => id === mirrorId(key, id.slice(1, 33)),
  };
  return { desired, known, identity };
}

function ownedKey(event: ProviderEvent, keys: ReadonlySet<string>, identity: MirrorIdentity) {
  const key = event.extendedProperties?.private?.plumaAppointmentId;
  return key && keys.has(key) && identity.verify(key, event.id) ? key : undefined;
}

export function applyImportedEvents(
  context: ClinicalContext,
  calendarId: string,
  timeZone: string,
  changes: Awaited<ReturnType<typeof listCalendarEvents>>,
  managed: ReadonlySet<string>,
  identity: MirrorIdentity,
) {
  const existing = new Map(importedBlocks(context).map((block) => [block.id, block]));
  for (const event of changes.changed.values()) {
    const id = importedBlockId(context.vault, context.actor.id, calendarId, event.id);
    const current = existing.get(id);
    existing.delete(id);
    const interval = ownedKey(event, managed, identity) ? null : busyInterval(event, timeZone);
    if (!interval) {
      if (current) removeImportedBlock(context, current);
      continue;
    }
    if (
      current?.external?.startsAt === interval.startsAt &&
      current.external.endsAt === interval.endsAt
    )
      continue;
    const now = context.now(current?.updatedAt);
    context.save(
      "scheduleBlock",
      id,
      {
        id,
        clinicianUserId: context.actor.id,
        locationId: null,
        kind: "full_period",
        external: { source: "google_calendar", ...interval },
        startDate: scheduleLocalDate(Date.parse(interval.startsAt)),
        endDate: scheduleLocalDate(Date.parse(interval.endsAt) - 1),
        startTime: null,
        endTime: null,
        weekdays: [],
        reason: "Ocupado · Google Agenda",
        showReasonToPatient: false,
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
      },
      {},
      { reason: "Bloqueio do Google Agenda sincronizado" },
    );
  }
  if (changes.full) for (const block of existing.values()) removeImportedBlock(context, block);
}

function mirrorBody(key: string, time: Interval) {
  return {
    summary: "Ocupado · Pluma Health",
    visibility: "private",
    extendedProperties: { private: { plumaAppointmentId: key } },
    start: { dateTime: time.startsAt },
    end: { dateTime: time.endsAt },
  };
}

async function getMirror(request: CalendarRequest, path: string, id: string) {
  const response = await request(
    path +
      "/" +
      encodeURIComponent(id) +
      "?" +
      new URLSearchParams({
        fields: eventFields,
      }),
  );
  if (response.status === 404 || response.status === 410) return null;
  if (!response.ok) throw calendarResponseError(response);
  const event = await decodeResponse(providerEventSchema, response);
  if (event.id !== id) throw new GoogleCalendarError(502);
  return event;
}

export async function syncMirrors(
  request: CalendarRequest,
  path: string,
  desired: ReadonlyMap<string, Interval>,
  known: ReadonlySet<string>,
  identity: MirrorIdentity,
  saved: GoogleCalendarGrant["mirrors"],
  changes: Awaited<ReturnType<typeof listCalendarEvents>>,
  persist: (key: string, mirror: Mirror | null) => Promise<void>,
) {
  const knownRemote = new Map<string, ProviderEvent>();
  for (const change of changes.changed.values()) {
    const key = ownedKey(change, known, identity);
    if (key && change.status !== "cancelled") knownRemote.set(key, change);
  }
  const syncMirror = async (key: string) => {
    const interval = desired.get(key);
    let mirror: Mirror | undefined = saved[key];
    const remote = knownRemote.get(key);
    if (!mirror && remote) mirror = { id: remote.id, startsAt: null, endsAt: null };
    if (
      mirror &&
      interval &&
      mirror.startsAt === interval.startsAt &&
      mirror.endsAt === interval.endsAt &&
      !changes.full &&
      !changes.changed.has(mirror.id)
    )
      return;
    let event = mirror ? await getMirror(request, path, mirror.id) : null;
    const owned = event && ownedKey(event, known, identity) === key;
    if (event && event.status !== "cancelled" && (!owned || !event.etag)) {
      if (interval) throw new GoogleCalendarError(409);
      await persist(key, null);
      return;
    }
    if (!interval) {
      if (event && owned && event.status !== "cancelled") {
        const response = await request(path + "/" + encodeURIComponent(event.id), {
          method: "DELETE",
          headers: { "If-Match": event.etag ?? "" },
        });
        if (!response.ok && response.status !== 404 && response.status !== 410)
          throw calendarResponseError(response);
      }
      await persist(key, null);
      return;
    }
    const body = mirrorBody(key, interval);
    if (!event || event.status === "cancelled") {
      const id = mirror && mirror.startsAt === null && !event ? mirror.id : identity.create(key);
      await persist(key, { id, startsAt: null, endsAt: null });
      const response = await request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...body }),
      });
      if (response.status === 409) {
        event = await getMirror(request, path, id);
        if (!event || event.status === "cancelled" || ownedKey(event, known, identity) !== key)
          throw calendarResponseError(response);
      } else {
        if (!response.ok) throw calendarResponseError(response);
        const created = await decodeResponse(providerEventSchema, response);
        if (created.id !== id || ownedKey(created, known, identity) !== key)
          throw new GoogleCalendarError(502);
        await persist(key, { id, ...interval });
        return;
      }
    }
    if (!event.etag) throw new GoogleCalendarError(502);
    const remoteTime = busyInterval(event, "UTC");
    if (remoteTime?.startsAt !== interval.startsAt || remoteTime.endsAt !== interval.endsAt) {
      const response = await request(path + "/" + encodeURIComponent(event.id), {
        method: "PUT",
        headers: { "Content-Type": "application/json", "If-Match": event.etag },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw calendarResponseError(response);
    }
    await persist(key, { id: event.id, ...interval });
  };
  const keys = new Set([...desired.keys(), ...Object.keys(saved), ...knownRemote.keys()]);
  await Effect.runPromise(
    Effect.forEach(keys, (key) => Effect.promise(() => syncMirror(key)), {
      discard: true,
    }),
  );
}
