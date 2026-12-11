import { Schema } from "effect";
import { calendarDateSchema, isoDateTimeSchema } from "@pluma/contracts/shared";
import { googleCalendarSettingsSchema } from "@pluma/contracts/clinical/workspace-ops";
import { AppError } from "@pluma/shared/errors";

export const googleCalendarCallbackPath = "/api/integrations/google-calendar/callback";
export const googleConsentEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const googleOAuthOrigin = "https://oauth2.googleapis.com";
const calendarOrigin = "https://www.googleapis.com";
export const googleCalendarScopes = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];

export interface GoogleCalendarOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly transport?: (url: URL, init: RequestInit) => Promise<Response>;
  readonly syncIntervalMs?: number;
}

export function validGoogleOptions(options: GoogleCalendarOptions | undefined) {
  if (!options?.clientId.trim() || !options.clientSecret.trim()) return undefined;
  try {
    const url = new URL(options.redirectUri);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol === "https:" || (url.protocol === "http:" && loopback)) &&
      url.pathname === googleCalendarCallbackPath &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.href === options.redirectUri
    )
      return options;
  } catch {
    return undefined;
  }
  return undefined;
}

export class GoogleCalendarError extends AppError {
  readonly expired: boolean;
  constructor(
    readonly upstream: number,
    readonly retryAfter: number = 0,
    expired = false,
  ) {
    super(
      expired
        ? "A autorização do Google Agenda expirou. Conecte novamente."
        : upstream === 429
          ? "O Google Agenda limitou as solicitações. Tente mais tarde."
          : upstream === 403
            ? "O Google Agenda recusou o acesso ao calendário."
            : "Não foi possível concluir a comunicação com o Google Agenda.",
      upstream === 429 ? 429 : expired ? 409 : 502,
    );
    this.expired = expired;
  }
}

function retryAt(header: string | null) {
  if (!header) return 0;
  return /^\d+$/u.test(header)
    ? Math.min(Date.now() + Number(header) * 1000, 8_640_000_000_000_000)
    : Date.parse(header) || 0;
}

export function makeGoogleProvider(options: GoogleCalendarOptions) {
  const transport = options.transport ?? ((url, init) => fetch(url, init));
  const request = async (url: URL, init: RequestInit, signal: AbortSignal) => {
    signal.throwIfAborted();
    try {
      const response = await transport(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
      signal.throwIfAborted();
      return response;
    } catch {
      signal.throwIfAborted();
      throw new GoogleCalendarError(503);
    }
  };
  const oauth = (path: "/token" | "/revoke", body: Record<string, string>, signal: AbortSignal) =>
    request(
      new URL(path, googleOAuthOrigin),
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body),
      },
      signal,
    );
  return {
    async token(grant: Record<string, string>, signal: AbortSignal) {
      const response = await oauth(
        "/token",
        {
          client_id: options.clientId,
          client_secret: options.clientSecret,
          ...grant,
        },
        signal,
      );
      if (!response.ok) {
        const error = await oauthError(response);
        throw new GoogleCalendarError(
          response.status,
          retryAt(response.headers.get("Retry-After")),
          error === "invalid_grant",
        );
      }
      return decodeResponse(tokenSchema, response);
    },
    async revoke(token: string, signal: AbortSignal) {
      const response = await oauth("/revoke", { token }, signal);
      if (!response.ok) {
        const error = await oauthError(response);
        if (response.status === 400 && error === "invalid_token") return;
        throw new GoogleCalendarError(response.status);
      }
    },
    calendar(path: string, token: string, signal: AbortSignal, init?: RequestInit) {
      const headers = new Headers(init?.headers);
      headers.set("Authorization", "Bearer " + token);
      return request(new URL("/calendar/v3" + path, calendarOrigin), { ...init, headers }, signal);
    },
  };
}

export function calendarResponseError(response: Response) {
  return new GoogleCalendarError(
    response.status,
    retryAt(response.headers.get("Retry-After")),
    response.status === 401,
  );
}

const oauthErrorSchema = Schema.Struct({ error: Schema.String });
async function oauthError(response: Response) {
  try {
    return Schema.decodeUnknownSync(oauthErrorSchema)(await response.json()).error;
  } catch {
    return null;
  }
}

export async function decodeResponse<A>(schema: Schema.Decoder<A>, response: Response): Promise<A> {
  try {
    return Schema.decodeUnknownSync(schema)(await response.json());
  } catch {
    throw new GoogleCalendarError(502);
  }
}

const opaque = Schema.NonEmptyString.check(Schema.isMaxLength(8192));
const tokenSchema = Schema.Struct({
  access_token: opaque,
  refresh_token: Schema.optionalKey(opaque),
  expires_in: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(86_400)),
  scope: Schema.optionalKey(Schema.String),
});
export const calendarsPageSchema = Schema.Struct({
  items: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: googleCalendarSettingsSchema.fields.calendarId,
        summary: Schema.optionalKey(Schema.String),
        summaryOverride: Schema.optionalKey(Schema.String),
        timeZone: Schema.optionalKey(Schema.String),
        accessRole: Schema.String,
        primary: Schema.optionalKey(Schema.Boolean),
        deleted: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
  nextPageToken: Schema.optionalKey(opaque),
});
const eventDate = Schema.Struct({
  date: Schema.optionalKey(calendarDateSchema),
  dateTime: Schema.optionalKey(
    Schema.Union([
      isoDateTimeSchema,
      Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/u)),
    ]),
  ),
  timeZone: Schema.optionalKey(Schema.String),
});
export const providerEventSchema = Schema.Struct({
  id: opaque,
  etag: Schema.optionalKey(opaque),
  status: Schema.optionalKey(Schema.String),
  transparency: Schema.optionalKey(Schema.String),
  start: Schema.optionalKey(eventDate),
  end: Schema.optionalKey(eventDate),
  extendedProperties: Schema.optionalKey(
    Schema.Struct({
      private: Schema.optionalKey(
        Schema.Struct({ plumaAppointmentId: Schema.optionalKey(opaque) }),
      ),
    }),
  ),
});
export const eventsPageSchema = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(providerEventSchema)),
  nextPageToken: Schema.optionalKey(opaque),
  nextSyncToken: Schema.optionalKey(opaque),
  timeZone: Schema.optionalKey(Schema.String),
});
export type ProviderEvent = typeof providerEventSchema.Type;
