import { Schema } from "effect";

const endpoint = "wss://127.0.0.1:65156/signer/";
const responseSchema = Schema.Struct({
  requestId: Schema.Number,
  signature: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1400000))),
  actionCanceled: Schema.optionalKey(Schema.Boolean),
  error: Schema.optionalKey(Schema.Unknown),
});

/** Official local SERPRO protocol; never bypass the browser's TLS verification. */
export function signSerproHash(digest: string, algorithm: "sha256" | "sha512"): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    const requestId = Date.now();
    const timer = setTimeout(
      () => finish(new Error("Tempo de autorização do Assinador SERPRO esgotado.")),
      120000,
    );
    let settled = false;
    function finish(value: Error | string) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      if (value instanceof Error) reject(value);
      else resolve(value);
    }
    socket.addEventListener("open", () =>
      socket.send(
        JSON.stringify({
          requestId,
          command: "sign",
          type: "hash",
          inputData: digest,
          attached: false,
          outputDataType: "base64",
          signaturePolicy: "RB",
          algorithmOIDHash:
            algorithm === "sha256" ? "2.16.840.1.101.3.4.2.1" : "2.16.840.1.101.3.4.2.3",
        }),
      ),
    );
    socket.addEventListener("message", (event) => {
      try {
        if (typeof event.data !== "string" || event.data.length > 1500000)
          throw new Error("Invalid response");
        const data = Schema.decodeUnknownSync(responseSchema)(JSON.parse(event.data));
        if (
          data.requestId !== requestId ||
          data.error !== undefined ||
          data.actionCanceled ||
          !data.signature
        )
          throw new Error("Invalid response");
        finish(data.signature);
      } catch {
        finish(new Error("Assinatura SERPRO recusada ou cancelada."));
      }
    });
    socket.addEventListener("error", () =>
      finish(
        new Error(
          "Abra o Assinador SERPRO e autorize a conexão local conforme as instruções oficiais.",
        ),
      ),
    );
    socket.addEventListener("close", () =>
      finish(new Error("Conexão com o Assinador SERPRO encerrada.")),
    );
  });
}
