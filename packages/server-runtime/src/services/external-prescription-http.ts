import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  ExternalPrescriptionDraftOutput,
  ExternalPrescriptionProviderPort,
  ExternalPrescriptionStatusOutput,
  PrescriptionProviderError,
} from "@pluma/contracts/rx/provider";
import { Context, Effect, Schema } from "effect";

const maxConfigBytes = 256 * 1024;
const maxArtifactBytes = 12 * 1024 * 1024;
const defaultTimeoutMs = 15_000;

const providerIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{1,63}$/u),
  Schema.makeFilter((value) => value !== "local-symbolic", {
    message: "Identificador reservado.",
  }),
);

const headerNameSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9-]{1,64}$/u),
  Schema.makeFilter(
    (value) =>
      !["host", "content-length", "content-type", "transfer-encoding"].includes(
        value.toLowerCase(),
      ),
  ),
);

const providerConfigSchema = Schema.Struct({
  providerId: providerIdSchema,
  displayName: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  baseUrl: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(512)),
  supportsDigitalSignature: Schema.optionalKey(Schema.Boolean),
  authHeader: Schema.optionalKey(headerNameSchema),
  authToken: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  ),
  timeoutMs: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1000), Schema.isLessThanOrEqualTo(60_000)),
  ),
});

const providersFileSchema = Schema.Struct({
  providers: Schema.Array(providerConfigSchema).check(Schema.isMaxLength(16)),
});

export type HttpExternalPrescriptionProviderConfig = typeof providerConfigSchema.Type;
type Provider = Context.Service.Shape<typeof ExternalPrescriptionProviderPort>;

function normalizeBaseUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname.includes("..")
  ) {
    throw new Error("A URL do provedor externo de receita deve usar HTTPS sem credenciais.");
  }
  const pathname = parsed.pathname.replace(/\/+$/u, "");
  return `${parsed.origin}${pathname}`;
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const headerLength = response.headers.get("content-length");
  if (headerLength && /^\d+$/u.test(headerLength) && Number(headerLength) > maxBytes) {
    await response.body?.cancel();
    throw new Error("Arquivo assinado excede o limite permitido.");
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes)
      throw new Error("Arquivo assinado excede o limite permitido.");
    return buffer;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- Stream response chunks sequentially to enforce the byte ceiling before buffering.
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) break;
      chunks.push(value);
    }
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("Arquivo assinado excede o limite permitido.");
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function providerFailure(message: string) {
  return new PrescriptionProviderError({ message });
}

export function makeHttpExternalPrescriptionProvider(
  rawConfig: HttpExternalPrescriptionProviderConfig,
  dependencies?: { readonly send?: typeof fetch },
): Provider {
  const config = Schema.decodeUnknownSync(providerConfigSchema, { onExcessProperty: "error" })(
    rawConfig,
  );
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const send = dependencies?.send ?? fetch;
  const timeoutMs = config.timeoutMs ?? defaultTimeoutMs;
  const authHeader = config.authHeader ?? "Authorization";

  const headersFor = (extra?: Record<string, string>) => {
    const headers = new Headers(extra);
    if (config.authToken) {
      headers.set(
        authHeader,
        authHeader.toLowerCase() === "authorization"
          ? `Bearer ${config.authToken}`
          : config.authToken,
      );
    }
    return headers;
  };

  return {
    providerId: config.providerId,
    displayName: config.displayName,
    requiresCloudTransmission: true,
    supportsDigitalSignature: config.supportsDigitalSignature ?? true,

    createDraft: (draft) =>
      Effect.tryPromise({
        try: async () => {
          if (!draft.sourceHead || !/^[A-Za-z0-9_-]{43}$/u.test(draft.sourceHead))
            throw new Error("Missing reviewed source head");
          const response = await send(`${baseUrl}/drafts`, {
            method: "POST",
            headers: headersFor({
              "Content-Type": "application/json",
              Accept: "application/json",
              "Idempotency-Key": `${draft.prescription.id}:${draft.sourceHead}`,
            }),
            body: JSON.stringify(draft),
            redirect: "error",
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!response.ok) {
            await response.body?.cancel();
            throw new Error(`HTTP ${response.status}`);
          }
          const raw = await readBoundedBytes(response, 64 * 1024);
          return Schema.decodeUnknownSync(ExternalPrescriptionDraftOutput)(
            JSON.parse(new TextDecoder().decode(raw)),
          );
        },
        catch: () =>
          providerFailure("Não foi possível enviar o rascunho ao provedor externo de receita."),
      }),

    getStatus: (target) =>
      Effect.tryPromise({
        try: async () => {
          const url = `${baseUrl}/drafts/${encodeURIComponent(target.prescriptionId)}/status?revision=${encodeURIComponent(target.revision)}&sourceHead=${encodeURIComponent(target.sourceHead)}`;
          const response = await send(url, {
            method: "GET",
            headers: headersFor({ Accept: "application/json" }),
            redirect: "error",
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!response.ok) {
            await response.body?.cancel();
            throw new Error(`HTTP ${response.status}`);
          }
          const raw = await readBoundedBytes(response, 16 * 1024);
          return Schema.decodeUnknownSync(ExternalPrescriptionStatusOutput)(
            JSON.parse(new TextDecoder().decode(raw)),
          ).status;
        },
        catch: () =>
          providerFailure("Não foi possível consultar o status no provedor externo de receita."),
      }),

    fetchSignedArtifact: (target) =>
      Effect.tryPromise({
        try: async () => {
          const url = `${baseUrl}/drafts/${encodeURIComponent(target.prescriptionId)}/signed-artifact?revision=${encodeURIComponent(target.revision)}&sourceHead=${encodeURIComponent(target.sourceHead)}`;
          const response = await send(url, {
            method: "GET",
            headers: headersFor({ Accept: "application/pdf" }),
            redirect: "error",
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (response.status === 204 || response.status === 404) {
            await response.body?.cancel();
            return null;
          }
          if (!response.ok) {
            await response.body?.cancel();
            throw new Error(`HTTP ${response.status}`);
          }
          const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
          if (!contentType.startsWith("application/pdf")) {
            await response.body?.cancel();
            throw new Error("Tipo de conteúdo inválido.");
          }
          const bytes = await readBoundedBytes(response, maxArtifactBytes);
          return bytes.byteLength > 0 ? bytes : null;
        },
        catch: () =>
          providerFailure("Não foi possível obter o PDF assinado do provedor externo de receita."),
      }),
  };
}

export function readExternalPrescriptionProvidersConfig(
  path = process.env.PLUMA_EXTERNAL_RX_PROVIDERS_CONFIG,
  dependencies?: { readonly send?: typeof fetch },
): readonly Provider[] {
  const trimmed = path?.trim();
  if (!trimmed) return [];
  if (!isAbsolute(trimmed)) {
    throw new Error("PLUMA_EXTERNAL_RX_PROVIDERS_CONFIG deve apontar para um caminho absoluto.");
  }
  const info = statSync(trimmed);
  if (!info.isFile() || info.size > maxConfigBytes) {
    throw new Error("Arquivo de provedores externos de receita inválido.");
  }
  const parsed: unknown = JSON.parse(readFileSync(trimmed, "utf8"));
  const decoded = Schema.decodeUnknownSync(providersFileSchema, { onExcessProperty: "error" })(
    parsed,
  );
  return decoded.providers.map((entry) =>
    makeHttpExternalPrescriptionProvider(entry, dependencies),
  );
}
