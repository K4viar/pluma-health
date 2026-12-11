import { canonicalBytes, signBytes, verifyBytes } from "@pluma/vault-crypto";
import { VaultError } from "./format";
import type { DeviceAuthorization } from "./format";

function authorizationBytes(
  vaultId: string,
  authorization: Omit<DeviceAuthorization, "signature">,
) {
  return canonicalBytes({
    purpose: "plumadelta-device-authorization/v2",
    vaultId,
    ...authorization,
  });
}

export function authorizeDevice(
  vaultId: string,
  issuerDeviceId: string,
  issuerPrivateKey: string,
  deviceId: string,
  publicKey: string,
): DeviceAuthorization {
  const body = { deviceId, publicKey, issuerDeviceId };
  return { ...body, signature: signBytes(issuerPrivateKey, authorizationBytes(vaultId, body)) };
}

export function verifyDeviceAuthorization(
  vaultId: string,
  certificates: ReadonlyMap<string, DeviceAuthorization>,
  anchors: ReadonlyMap<string, string>,
  deviceId: string,
): string {
  const chain: DeviceAuthorization[] = [];
  const visited = new Set<string>();
  let current = deviceId;
  while (!anchors.has(current)) {
    const certificate = certificates.get(current);
    if (!certificate || visited.has(current)) throw new VaultError("integrity");
    visited.add(current);
    chain.push(certificate);
    current = certificate.issuerDeviceId;
  }
  let issuerKey = anchors.get(current)!;
  for (const { signature, ...body } of chain.toReversed()) {
    if (!verifyBytes(issuerKey, authorizationBytes(vaultId, body), signature))
      throw new VaultError("integrity");
    issuerKey = body.publicKey;
  }
  return issuerKey;
}
