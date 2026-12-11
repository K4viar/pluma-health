import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Context, Effect, Layer, Schema } from "effect";
import { newId } from "@pluma/shared/ids";

export class ServerEnvironmentIdentity extends Context.Service<
  ServerEnvironmentIdentity,
  { readonly environmentId: string }
>()("@pluma/server/ServerEnvironmentIdentity") {}

class ServerEnvironmentIdentityError extends Schema.TaggedError<ServerEnvironmentIdentityError>()(
  "ServerEnvironmentIdentityError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Não foi possível carregar ou inicializar a identidade da instalação (environment-id).";
  }
}

const uuidLength = 36;
const parseId = Schema.decodeUnknownSync(
  Schema.String.check(Schema.isUUID(4), Schema.isLowercased()),
);

function readId(path: string): string | undefined {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return undefined;
  if (!entry.isFile()) throw new Error("Arquivo de identidade inválido.");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.dev !== entry.dev || file.ino !== entry.ino)
      throw new Error("Arquivo de identidade alterado durante a abertura.");
    const bytes = Buffer.alloc(uuidLength + 2);
    const size = readSync(fd, bytes, 0, bytes.length, 0);
    if (size !== uuidLength + 1 || bytes[uuidLength] !== 10)
      throw new Error("Formato de identidade inválido.");
    return parseId(bytes.subarray(0, uuidLength).toString("utf8"));
  } finally {
    closeSync(fd);
  }
}

function publishId(path: string): void {
  const id = newId();
  const temporary = path + "." + id + ".tmp";
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, id + "\n", "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, path);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
  } finally {
    rmSync(temporary, { force: true });
  }
}

function loadId(vaultPath: string): string {
  const directory = dirname(resolve(vaultPath));
  const path = join(directory, "environment-id");
  let id = readId(path);
  if (id === undefined) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    publishId(path);
    id = readId(path);
    if (id === undefined) throw new Error("A identidade publicada está ausente.");
  }

  if (process.platform !== "win32") {
    const fd = openSync(directory, constants.O_RDONLY);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  return id;
}

export function makeServerEnvironmentIdentityLayer(vaultPath: string) {
  return Layer.effect(
    ServerEnvironmentIdentity,
    Effect.try({
      try: () => ({ environmentId: loadId(vaultPath) }),
      catch: (cause) => new ServerEnvironmentIdentityError({ cause }),
    }).pipe(Effect.withSpan("ServerEnvironmentIdentity.load")),
  );
}
