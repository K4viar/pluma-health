import { Schema } from "effect";
import type {
  ConsumePairingTokenInput,
  CreatePairingTokenInput,
} from "@pluma/contracts/pairing-token";
import {
  consumePairingTokenOutputSchema,
  createPairingTokenOutputSchema,
  pairingTokenListOutputSchema,
} from "@pluma/contracts/pairing-token";
import { NativeOkSchema } from "@pluma/contracts/native-auth";
import type { RpcClientNode } from "../rpc/protocol";

export function createPairingOperations(api: RpcClientNode) {
  async function listPairingTokens() {
    const response = await api.api["pairing-tokens"].$get();
    return Schema.decodeUnknownSync(pairingTokenListOutputSchema)(response);
  }

  async function createPairingToken(input: CreatePairingTokenInput) {
    const response = await api.api["pairing-tokens"].$post({ json: input });
    return Schema.decodeUnknownSync(createPairingTokenOutputSchema)(response);
  }

  async function revokePairingToken(id: string) {
    const response = await api.api["pairing-tokens"][":id"].$delete({ param: { id } });
    return Schema.decodeUnknownSync(NativeOkSchema)(response);
  }

  async function consumePairingToken(input: ConsumePairingTokenInput) {
    const response = await api.api["pairing-tokens"].consume.$post({ json: input });
    return Schema.decodeUnknownSync(consumePairingTokenOutputSchema)(response);
  }

  return {
    listPairingTokens,
    createPairingToken,
    revokePairingToken,
    consumePairingToken,
  };
}
