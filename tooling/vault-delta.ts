import { parseArgs } from "node:util";
import { resolve } from "node:path";
import {
  acquireVaultLease,
  applyDelta,
  exportDelta,
  inspectDelta,
  openVault,
} from "../packages/vault-store/src/index";
import { nativeVaultReducer } from "../packages/projections/src/system-audit";
import { OpenEncounterConflict, validateDeltaGraph } from "../packages/projections/src/integrity";
import { signInWithPasswordInputSchema } from "../packages/contracts/src/auth";
import { UuidString } from "../packages/contracts/src/schema";
import {
  DeltaConflictReviewSchema,
  DeltaResolveInputSchema,
  DeltaResolveResultSchema,
} from "../packages/contracts/src/vault-delta";
import { Schema } from "effect";
import { protectedVaultInput, recoveryInput } from "./vault-input";

async function main() {
  const { values, positionals, tokens } = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    allowPositionals: true,
    tokens: true,
    options: {
      vault: { type: "string" },
      server: { type: "string" },
      stream: { type: "string" },
      directory: { type: "string" },
      delta: { type: "string" },
      from: { type: "string" },
      through: { type: "string" },
      sha256: { type: "string" },
      "target-stamp": { type: "string" },
      confirmation: { type: "string" },
    },
  });
  const operation = positionals[0];
  if (positionals.length !== 1) throw new Error("input");
  const permitted =
    operation === "review" || operation === "resolve"
      ? ["server", "stream"]
      : operation === "export"
        ? ["vault", "directory", "from", "through"]
        : operation === "inspect"
          ? ["vault", "delta"]
          : ["vault", "delta", "sha256", "target-stamp", "confirmation", "directory"];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (!permitted.includes(token.name) || seen.has(token.name)) throw new Error("input");
    seen.add(token.name);
  }
  if (operation === "review" || operation === "resolve") {
    if (!values.server || !values.stream) throw new Error("input");
    return reviewOrResolve(operation, values.server, values.stream);
  }
  if (!values.vault) throw new Error("input");
  if (operation === "export") {
    const { directory, from, through } = values;
    if (
      !directory ||
      [from, through].some((value) => value !== undefined && !/^[1-9][0-9]*$/u.test(value))
    )
      throw new Error("input");
    return withVault(values.vault, true, (vault) =>
      exportDelta(vault, {
        directory: resolve(directory),
        ...(from === undefined ? {} : { fromDeviceSeq: Number(from) }),
        ...(through === undefined ? {} : { throughDeviceSeq: Number(through) }),
      }),
    );
  }
  if (!values.delta) throw new Error("input");
  const source = resolve(values.delta);
  if (operation === "inspect")
    return withVault(values.vault, true, (vault) =>
      inspectDelta(vault, source, {
        projection: nativeVaultReducer,
        validate: validateDeltaGraph,
      }),
    );
  const { directory, confirmation, sha256, "target-stamp": targetStamp } = values;
  if (
    operation !== "apply" ||
    !directory ||
    confirmation !== "APLICAR" ||
    !sha256 ||
    !targetStamp ||
    ![sha256, targetStamp].every((value) => /^[0-9a-f]{64}$/u.test(value))
  )
    throw new Error("input");
  return withVault(values.vault, false, (vault) =>
    applyDelta(
      vault,
      source,
      { projection: nativeVaultReducer, validate: validateDeltaGraph },
      {
        confirmation,
        sourceSha256: sha256,
        targetStamp,
        safetyDirectory: resolve(directory),
      },
    ),
  );
}

const ConflictCredentials = Schema.Struct({
  email: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(254)),
  password: signInWithPasswordInputSchema.fields.password,
  resolution: Schema.optionalKey(DeltaResolveInputSchema),
});

async function reviewOrResolve(operation: "review" | "resolve", server: string, stream: string) {
  const url = new URL(server);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.href !== url.origin + "/"
  )
    throw new Error("input");
  const streamId = Schema.decodeUnknownSync(UuidString)(stream);
  const { email, password, resolution } = await protectedVaultInput(ConflictCredentials);
  if ((operation === "resolve") !== (resolution !== undefined)) throw new Error("input");
  const headers = new Headers({ Origin: url.origin, "Content-Type": "application/json" });
  const send = (path: string, method: string, body?: unknown) =>
    fetch(new URL(path, url), {
      method,
      headers,
      proxy: false,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const login = await send("/api/auth/sign-in/password", "POST", { email, password });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  await login.body?.cancel();
  if (!login.ok || !cookie?.startsWith("pluma-health.session=")) throw new Error("authentication");
  headers.set("Cookie", cookie);
  try {
    const path = `/api/vault/deltas/conflicts/${streamId}`;
    const response = resolution
      ? await send(path + "/resolve", "POST", resolution)
      : await send(path, "GET");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body: unknown = await response.json();
    return resolution
      ? Schema.decodeUnknownSync(DeltaResolveResultSchema)(body)
      : Schema.decodeUnknownSync(DeltaConflictReviewSchema)(body);
  } finally {
    await send("/api/auth/sign-out", "POST")
      .then((response) => response.body?.cancel())
      .catch(() => undefined);
  }
}

async function withVault<T>(
  path: string,
  readonly: boolean,
  work: (vault: Awaited<ReturnType<typeof openVault>>) => T,
) {
  const passphrase = await recoveryInput();
  const lease = readonly ? undefined : acquireVaultLease(path);
  try {
    const vault = await openVault(path, passphrase, { readonly });
    try {
      return await work(vault);
    } finally {
      vault.close();
    }
  } finally {
    lease?.close();
  }
}

void main()
  .then((receipt) => process.stdout.write(JSON.stringify(receipt) + "\n"))
  .catch((error) => {
    const message =
      error instanceof OpenEncounterConflict
        ? error.message
        : "Operação de delta recusada. Confira o arquivo, a prévia e o cofre.";
    process.stderr.write(message + "\n");
    process.exitCode = 1;
  });
