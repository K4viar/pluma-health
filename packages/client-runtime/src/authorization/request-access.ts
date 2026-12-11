import { TransportError } from "@pluma/contracts/errors";
import type { RpcBaseUrl } from "../rpc/protocol";

export type AccessEpoch = () => number | null;

export function captureOperationAccess(
  baseUrl: RpcBaseUrl,
  accessEpoch?: AccessEpoch,
  staleError: () => Error = () =>
    new TransportError({ status: 409, message: "O contexto de acesso mudou. Tente novamente." }),
  responseScope: "access" | "endpoint" = "access",
) {
  const base = resolveBaseUrl(baseUrl);
  const epoch = accessEpoch?.();
  const assertCurrent = (scope: typeof responseScope) => {
    const currentEpoch = accessEpoch?.();
    if (
      currentEpoch === null ||
      base !== resolveBaseUrl(baseUrl) ||
      (scope === "access" && epoch !== currentEpoch)
    )
      throw staleError();
  };
  return {
    base,
    async run<A>(request: () => Promise<A>): Promise<A> {
      assertCurrent("access");
      try {
        return await request();
      } finally {
        assertCurrent(responseScope);
      }
    },
  };
}

export function resolveBaseUrl(baseUrl: RpcBaseUrl): string {
  return typeof baseUrl === "function" ? baseUrl() : baseUrl;
}
