import { Schema } from "effect";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import type { RpcClientNode } from "../rpc/protocol";

export function createExportOperations(api: RpcClientNode) {
  async function exportPatientChart(patientId: string, purpose: string) {
    const response = await api.api.exports.patients[":id"].chart.$post({
      param: { id: patientId },
      json: { confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA", purpose },
      timeoutMs: 120000,
    });
    return Schema.decodeUnknownSync(chartExportSchema)(response);
  }

  return {
    exportPatientChart,
  };
}
