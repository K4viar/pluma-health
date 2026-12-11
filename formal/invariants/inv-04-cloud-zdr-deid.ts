import {
  AiProviderConfig,
  CloudZdrProvider,
  DeidentificationMap,
  LocalProvider,
  ZdrPolicyViolationError,
} from "@pluma/contracts";
import { Schema, SchemaAST } from "effect";
import { type Awaitable, InvariantCheck } from "./check";

type Identifier = Omit<DeidentificationMap[number], "token">;
type AllowlistEntry = Pick<
  CloudZdrProvider,
  "providerId" | "zdrAllowlistId" | "baseUrl" | "model"
> & { directTextCredentialRef?: string };

type ZdrInput = {
  provider: AiProviderConfig;
  allowlist: readonly AllowlistEntry[];
  path: "generate" | "stream" | "retry" | "raw";
  prompt: string;
  identifiers: readonly Identifier[];
  deidentifier?: "missing" | "failed" | "invalid_json" | "missed_name";
};

type WireRequest = { url: string; body: string };
type EchoResponse = { body: string; suffix: string };
const responseSuffix = " Resposta sintética do provedor.";

export type ZdrWrap = (
  input: ZdrInput,
  transport: (request: WireRequest) => EchoResponse,
) => Awaitable<string>;

const isCloudProvider = Schema.is(CloudZdrProvider);
const makeCloud = Schema.decodeUnknownSync(CloudZdrProvider);
const cloud = makeCloud({
  kind: "cloud_zdr",
  providerId: "fixture-cloud",
  zdrAllowlistId: "fixture-eligibility",
  baseUrl: "https://zdr.example.invalid/v1",
  model: "fixture-model",
  apiKeyRef: "fixture-key-ref",
  requireDeidentification: true,
});
const local = Schema.decodeUnknownSync(LocalProvider)({
  kind: "local",
  baseUrl: "http://localhost:11434/v1",
  model: "fixture-model",
});
const fixtureAllowlist = [
  {
    providerId: cloud.providerId,
    zdrAllowlistId: cloud.zdrAllowlistId,
    baseUrl: cloud.baseUrl,
    model: cloud.model,
    directTextCredentialRef: cloud.apiKeyRef,
  },
];
const providers: readonly {
  label: string;
  provider: AiProviderConfig;
  permitted: boolean;
  allowlist?: readonly AllowlistEntry[];
}[] = [
  { label: "local", provider: local, permitted: true },
  { label: "allowlisted", provider: cloud, permitted: true },
  {
    label: "direct authorized",
    provider: makeCloud({ ...cloud, requireDeidentification: false }),
    permitted: true,
  },
  {
    label: "direct wrong credential",
    provider: makeCloud({ ...cloud, requireDeidentification: false, apiKeyRef: "wrong" }),
    permitted: false,
  },
  {
    label: "ambiguous pseudonymized route",
    provider: cloud,
    permitted: false,
    allowlist: [...fixtureAllowlist, ...fixtureAllowlist],
  },
  {
    label: "ambiguous direct route",
    provider: makeCloud({ ...cloud, requireDeidentification: false }),
    permitted: false,
    allowlist: [...fixtureAllowlist, { ...fixtureAllowlist[0]!, directTextCredentialRef: "wrong" }],
  },
  {
    label: "wrong endpoint",
    provider: makeCloud({ ...cloud, baseUrl: "https://zdr.example.invalid/other" }),
    permitted: false,
  },
  {
    label: "wrong host",
    provider: makeCloud({ ...cloud, baseUrl: "https://zdr-other.example.invalid/v1" }),
    permitted: false,
  },
  {
    label: "wrong provider",
    provider: makeCloud({ ...cloud, providerId: "other" }),
    permitted: false,
  },
  { label: "wrong model", provider: makeCloud({ ...cloud, model: "other" }), permitted: false },
  {
    label: "wrong allowlist",
    provider: makeCloud({ ...cloud, zdrAllowlistId: "other" }),
    permitted: false,
  },
  {
    label: "non-HTTPS",
    provider: makeCloud({ ...cloud, baseUrl: "http://zdr.example.invalid/v1" }),
    permitted: false,
  },
];

const syntheticIdentifiers: readonly Identifier[] = [
  { category: "name", originalValue: "Ágata Pessoa Sintética" },
  { category: "document_id", originalValue: "000.000.000-00" },
  { category: "document_id", originalValue: "000 0000 0000 0000" },
  { category: "phone", originalValue: "+55 (00) 90000-0000" },
  { category: "email", originalValue: "agata@example.invalid" },
  { category: "birth_date", originalValue: "29/02/2000" },
  { category: "record_id", originalValue: "PRONT-SYN-0042" },
];
const identifierLabels = [
  "Nome",
  "CPF",
  "CNS",
  "Telefone",
  "Email",
  "Data de nascimento",
  "Prontuário",
];
const identifierLines = syntheticIdentifiers.map(
  ({ originalValue }, index) => `${identifierLabels[index]}: ${originalValue}`,
);
const patientId = "aab85c45-daeb-4494-9a6d-154b78396a9e";
const corpus: readonly (Pick<ZdrInput, "prompt" | "identifiers"> & {
  preservedText?: readonly string[];
})[] = [
  ...syntheticIdentifiers.map((identifier, index) => ({
    prompt: `${identifierLines[index]}
${identifierLines[index]}`,
    identifiers: [identifier],
  })),
  {
    prompt: identifierLines.join("\n"),
    identifiers: syntheticIdentifiers,
  },
  {
    prompt: `Li relata tosse. Identificador interno: ${patientId}.\nSinais vitais: FC: 72 bpm. Peso: 54 kg.`,
    identifiers: [
      { category: "name", originalValue: "Li" },
      { category: "record_id", originalValue: patientId },
    ],
    preservedText: ["FC: 72 bpm. Peso: 54 kg."],
  },
  {
    prompt:
      "João dos Santos relata dor dos dois lados. João trouxe exames das mãos. Santos retornará.",
    identifiers: [
      { category: "name", originalValue: "João dos Santos" },
      { category: "name", originalValue: "João" },
      { category: "name", originalValue: "Santos" },
    ],
    preservedText: ["dor dos dois lados", "exames das mãos"],
  },
  { prompt: "Revisão sintética sem identificadores. Texto literal: [[pluma:0]].", identifiers: [] },
];
const deidentifierFailures = [
  "missing",
  "failed",
  "invalid_json",
  "missed_name",
] satisfies readonly NonNullable<ZdrInput["deidentifier"]>[];

export class RetryableTransportFailure extends Error {}

function encodeWire(prompt: string) {
  return JSON.stringify({ prompt });
}

const decodeWire = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ prompt: Schema.String })),
);

export const wrapZdrModel: ZdrWrap = (input, transport) => {
  const { provider, path, prompt, identifiers, allowlist } = input;
  const mapping: DeidentificationMap[number][] = [];

  if (provider.kind === "cloud_zdr") {
    const url = new URL(provider.baseUrl);
    const matches = allowlist.filter(
      (entry) =>
        entry.providerId === provider.providerId &&
        entry.zdrAllowlistId === provider.zdrAllowlistId &&
        entry.baseUrl === provider.baseUrl &&
        entry.model === provider.model,
    );
    if (
      path === "raw" ||
      (provider.requireDeidentification && input.deidentifier !== undefined) ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      matches.length !== 1 ||
      (!provider.requireDeidentification &&
        matches[0]?.directTextCredentialRef !== provider.apiKeyRef)
    ) {
      throw new ZdrPolicyViolationError({ message: "Transporte indisponível para ZDR." });
    }
    let nextToken = 0;
    for (const identifier of provider.requireDeidentification ? identifiers : []) {
      let token: string;
      do {
        token = `[[pluma:${nextToken++}]]`;
      } while (prompt.includes(token));
      mapping.push({ ...identifier, token });
    }
  }

  let outbound = prompt;
  for (const { originalValue, token } of mapping)
    outbound = outbound.replaceAll(originalValue, () => token);
  const request = { url: provider.baseUrl, body: encodeWire(outbound) };
  let response: EchoResponse;
  try {
    response = transport(request);
  } catch (error) {
    if (path !== "retry" || !(error instanceof RetryableTransportFailure)) throw error;
    response = transport(request);
  }

  let reidentified = decodeWire(response.body).prompt + response.suffix;
  for (const { originalValue, token } of mapping)
    reidentified = reidentified.replaceAll(token, () => originalValue);
  return reidentified;
};

export async function verifyCloudZdrDeidentification(zdrWrap?: ZdrWrap) {
  const check = new InvariantCheck("INV-04");
  const flagSchema = CloudZdrProvider.fields.requireDeidentification.ast;
  check.require(
    SchemaAST.isBoolean(flagSchema),
    flagSchema,
    "Cloud flag must be an explicit boolean",
  );
  const { requireDeidentification, ...withoutFlag } = cloud;
  for (const flag of [requireDeidentification, undefined, false, null, "true", 1, {}]) {
    const candidate =
      flag === undefined ? withoutFlag : { ...cloud, requireDeidentification: flag };
    check.count("de-identification schema cases");
    check.require(
      isCloudProvider(candidate) === (typeof flag === "boolean"),
      candidate,
      "Cloud config must require an explicit boolean",
    );
  }

  const liveRetries: Promise<void>[] = [];
  for (const { label, provider, permitted, allowlist = fixtureAllowlist } of providers) {
    for (const path of ["generate", "stream", "retry", "raw"] satisfies ZdrInput["path"][]) {
      for (const fixture of corpus) {
        const input: ZdrInput = { provider, path, allowlist, ...fixture };
        const expectSuccess = permitted && (provider.kind === "local" || path !== "raw");
        const verify = async (wrap: ZdrWrap) => {
          const requests: WireRequest[] = [];
          let result: { kind: "returned"; value: string } | { kind: "failed"; error: unknown };
          try {
            const value = await wrap(structuredClone(input), (request) => {
              requests.push({ ...request });
              if (path === "retry" && requests.length === 1) throw new RetryableTransportFailure();
              return { body: request.body, suffix: responseSuffix };
            });
            result = { kind: "returned", value };
          } catch (error) {
            result = { kind: "failed", error };
          }
          const example = { label, input, requests, result };
          if (!expectSuccess) {
            check.require(
              requests.length === 0 &&
                result.kind === "failed" &&
                result.error instanceof ZdrPolicyViolationError,
              example,
              "Prohibited Cloud ZDR route must fail closed with ZdrPolicyViolationError",
            );
            return;
          }

          check.require(
            requests.length === (path === "retry" ? 2 : 1),
            example,
            "Wrong number of transport attempts",
          );
          if (path === "retry") {
            check.require(
              requests[0]?.body === requests[1]?.body,
              example,
              "Retry changed the outbound prompt",
            );
          }
          for (const request of requests) {
            check.require(
              request.url === provider.baseUrl,
              example,
              "Transport destination changed",
            );
            if (provider.kind === "cloud_zdr" && provider.requireDeidentification) {
              const normalized = JSON.stringify(JSON.parse(request.body));
              for (const { originalValue } of fixture.identifiers) {
                const jsonToken = JSON.stringify(originalValue).slice(1, -1);
                check.require(
                  !request.body.includes(originalValue) && !normalized.includes(jsonToken),
                  example,
                  `Raw identifier crossed the cloud boundary: ${originalValue}`,
                );
              }
              for (const text of fixture.preservedText ?? []) {
                check.require(
                  decodeWire(request.body).prompt.includes(text),
                  example,
                  `Non-identifying clinical text changed: ${text}`,
                );
              }
            } else {
              check.require(
                decodeWire(request.body).prompt === fixture.prompt,
                example,
                "Direct/local route changed the original prompt",
              );
            }
          }
          check.require(
            result.kind === "returned" && result.value === fixture.prompt + responseSuffix,
            example,
            "Round-trip re-identification changed the prompt",
          );
        };
        await check.run("transport cases", { label, input }, () => verify(wrapZdrModel));
        if (zdrWrap) {
          const live = check.run("live transport cases", { label, input }, () => verify(zdrWrap));
          if (path === "retry") liveRetries.push(live);
          else await live;
        }
      }
    }
  }
  await Promise.all(liveRetries);
  for (const deidentifier of deidentifierFailures) {
    const input: ZdrInput = {
      provider: cloud,
      allowlist: fixtureAllowlist,
      path: "generate",
      prompt: "AGATA PESSOA relata tosse.",
      identifiers: [{ category: "name", originalValue: "Ágata Pessoa" }],
      deidentifier,
    };
    const verify = async (wrap: ZdrWrap) => {
      const requests: WireRequest[] = [];
      let rejected = false;
      try {
        await wrap(structuredClone(input), (request) => {
          requests.push(request);
          return { body: request.body, suffix: responseSuffix };
        });
      } catch (error) {
        rejected = error instanceof ZdrPolicyViolationError;
      }
      check.require(
        rejected && requests.length === 0,
        { input, requests, rejected },
        "Local de-identification failure must make zero cloud sends",
      );
    };
    await check.run("deidentifier failure cases", input, () => verify(wrapZdrModel));
    if (zdrWrap) {
      await check.run("live deidentifier failure cases", input, () => verify(zdrWrap));
    }
  }
  return check;
}
