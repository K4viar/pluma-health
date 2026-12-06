import { Cause, Effect } from "effect";
import { TransportError } from "@medsuite/contracts/errors";
import type { RpcMethod, RpcRequestInput } from "./protocol";

type HttpErrorFactory = (status: number, body: unknown) => Error | undefined;

export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export const fetchPlatform: Fetch = (input, init) => globalThis.fetch(input, init);

export type RunHttpEffect = <A>(
  effect: Effect.Effect<A, unknown>,
  options?: { signal?: AbortSignal | undefined },
) => Promise<A>;

export function runHttpRequest<A>(
  request: (signal: AbortSignal) => Promise<A>,
  options: { signal?: AbortSignal | undefined; timeoutMs?: number } = {},
  run: RunHttpEffect = Effect.runPromise,
): Promise<A> {
  const effect = Effect.tryPromise({ try: request, catch: (error) => error });
  const timeoutMs = options.timeoutMs ?? (options.signal ? undefined : 15_000);
  const timed = timeoutMs === undefined ? effect : Effect.timeout(effect, timeoutMs);
  return run(timed, { signal: options.signal });
}

export async function requestJson(
  baseUrl: string,
  segments: readonly string[],
  method: RpcMethod,
  input: RpcRequestInput = {},
  fetchImpl: Fetch = fetchPlatform,
  httpError?: HttpErrorFactory,
  run?: RunHttpEffect,
): Promise<unknown> {
  try {
    return await runHttpRequest(
      async (signal) => {
        let response: Response;
        try {
          const url = new URL(buildPath(segments, input.param), baseUrl);
          for (const [key, value] of Object.entries(input.query ?? {})) {
            if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
          }
          response = await fetchImpl(url, {
            method: methodToHttp(method),
            credentials: input.credentials ?? "include",
            redirect: "error",
            cache: "no-store",
            signal,
            ...(input.timeoutMs !== undefined && { timeout: input.timeoutMs }),
            ...(input.json === undefined
              ? {}
              : {
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(input.json),
                }),
          });
        } catch (error) {
          throw normalizeTransportError(error);
        }
        return readJson(response, httpError);
      },
      input,
      run,
    );
  } catch (error) {
    if (input.signal?.aborted) throw new DOMException("Operação cancelada.", "AbortError");
    if (Cause.isTimeoutError(error)) throw normalizeTransportError(error);
    throw error;
  }
}

/** Parses an HTTP JSON response once and exposes only a safe client-facing error message. */
export async function readJson(response: unknown, httpError?: HttpErrorFactory): Promise<unknown> {
  if (!isResponse(response)) {
    return response;
  }

  let body: unknown = null;
  const text = await response.text().catch((error) => {
    throw normalizeTransportError(error);
  });
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      if (response.ok) {
        throw new TransportError({
          message: "Resposta inválida do servidor.",
          status: response.status,
        });
      }
    }
  }

  if (!response.ok) {
    const error = httpError?.(response.status, body);
    if (error) throw error;
    throw new TransportError({
      message: messageForHttpError(response.status, body),
      status: response.status,
    });
  }

  return body;
}

function normalizeTransportError(error: unknown, status?: number): TransportError {
  if (isTransportError(error)) {
    return error;
  }

  return new TransportError({
    message: "Não foi possível comunicar com o servidor.",
    status: status ?? 0,
  });
}

function isResponse(value: unknown): value is Response {
  return typeof Response !== "undefined" && value instanceof Response;
}

function isTransportError(value: unknown): value is TransportError {
  return (
    value instanceof TransportError ||
    (typeof value === "object" &&
      value !== null &&
      "_tag" in value &&
      Reflect.get(value, "_tag") === "TransportError")
  );
}

function messageForHttpError(status: number, body: unknown): string {
  if (isErrorResponse(body)) {
    return body.error;
  }

  if (status === 401) {
    return "Sua sessão expirou. Faça login novamente.";
  }
  if (status === 403) {
    return "Você não tem permissão para esta ação.";
  }
  if (status >= 500) {
    return "O servidor não conseguiu concluir a operação.";
  }
  return `Solicitação não concluída (${status}).`;
}

function isErrorResponse(value: unknown): value is { error: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "string" &&
    value.error.length > 0
  );
}

function buildPath(segments: readonly string[], params: RpcRequestInput["param"]): string {
  const path = segments
    .map((segment) => {
      if (!segment.startsWith(":")) {
        return segment;
      }
      const key = segment.slice(1);
      const value = params?.[key];
      if (!value) {
        throw new Error(`Missing route param '${key}'.`);
      }
      return encodeURIComponent(value);
    })
    .join("/");
  return `/${path}`;
}

function methodToHttp(method: RpcMethod): string {
  if (method === "$get") {
    return "GET";
  }
  if (method === "$post") {
    return "POST";
  }
  if (method === "$put") return "PUT";
  if (method === "$patch") {
    return "PATCH";
  }
  return "DELETE";
}
