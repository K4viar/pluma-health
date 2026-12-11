import { Schema } from "effect";
import { preparedDocumentationMapSchema } from "@pluma/medcalc-core/registry/documentationTypes";
import type { DocumentationWorkerReply } from "./documentationTransport";

function reply(message: DocumentationWorkerReply) {
  globalThis.postMessage(message, { transfer: [] });
}

globalThis.addEventListener(
  "message",
  (event: MessageEvent<string>) => {
    void fetch(event.data)
      .then(async (response) => {
        if (!response.ok)
          throw new Error(`Falha ao carregar a documentação (HTTP ${response.status}).`);
        return Schema.decodeUnknownSync(preparedDocumentationMapSchema)(await response.json());
      })
      .then((entries) => reply({ status: "ready", entries }))
      .catch((error: unknown) => {
        reply({
          status: "failed",
          message:
            error instanceof Error ? error.message : "A documentação não pôde ser carregada.",
        });
      });
  },
  { once: true },
);
