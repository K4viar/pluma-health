import { createPairingOperations } from "@pluma/client-runtime/operations";
import { api } from "./client";

export const { listPairingTokens, createPairingToken, revokePairingToken, consumePairingToken } =
  createPairingOperations(api);
