import { createServer } from "node:http";
import { once } from "node:events";
import { Schema } from "effect";

export const transcript = "Paciente relata dispneia em repouso. Paciente refere tosse seca.";
export const manualReason =
  "Pneumonia. CURB-65. Nega confusão. FR 22; PAS 120; PAD 70; idade 70; ureia 5 mmol/L.";

const chatRequest = Schema.decodeUnknownSync(
  Schema.Struct({
    model: Schema.Literals(["scribe", "score", "rx"]),
    messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.String })),
  }),
);

const confirmed = (field: string, value: string | number | object, excerpt: string) => ({
  field,
  value,
  excerpt,
  state: "Confirmed",
  sourceIndex: 0,
});

function completeChat(body: unknown, acoustic: boolean) {
  const { model, messages } = chatRequest(body);
  switch (model) {
    case "scribe":
      if (
        messages.some(
          (m) =>
            m.role === "system" &&
            m.content.startsWith("Selecione fontes para uma síntese longitudinal breve"),
        )
      )
        return { items: [{ sourceNumbers: [1] }] };
      if (acoustic) {
        const quote = messages.some(({ content }) =>
          content.includes("Fico insegura para sair sozinha."),
        )
          ? "Fico insegura para sair sozinha."
          : "Fico em segura para sair sozinha.";
        return {
          sections: [
            { section: "História", content: quote, citations: [{ turnIndex: 0, excerpt: quote }] },
          ],
        };
      }
      return {
        sections: [
          {
            section: "avaliação",
            content: "Paciente relata dispneia em repouso.",
            citations: [{ turnIndex: 0, excerpt: "Paciente relata dispneia em repouso." }],
          },
          {
            section: "exame",
            content: "Apresenta tosse seca relatada durante a consulta.",
            citations: [{ turnIndex: 0, excerpt: "Paciente refere tosse seca." }],
          },
          {
            section: "exame",
            content: "Paciente refere tosse seca.",
            citations: [{ turnIndex: 0, excerpt: "Paciente refere tosse seca." }],
          },
        ],
      };
    case "rx":
      return {
        ids: [
          messages.some(
            ({ role, content }) =>
              role === "user" && content.includes("Tarefa: Selecione IDs de grupos"),
          )
            ? "outpatient:pneumologia"
            : "pneumonia-comunitaria",
        ],
      };
    case "score":
      if (!messages.some(({ role, content }) => role === "system" && content.startsWith("Extraia")))
        return { ids: ["curb-65"] };
      return {
        fields: [
          confirmed("mode", "curb-65", "CURB-65"),
          {
            field: "confusion",
            state: "ExplicitlyDenied",
            sourceIndex: 0,
            excerpt: "Nega confusão",
          },
          acoustic
            ? {
                ...confirmed("respiratoryRate", 32, "FR 32"),
                sourceIndex: Number(
                  /Fonte (\d+) \(audio_transcript(?:, [^)]*)?\): FR /u.exec(
                    messages.map(({ content }) => content).join("\n"),
                  )?.[1] ?? -1,
                ),
              }
            : confirmed("respiratoryRate", 22, "FR 22"),
          confirmed("systolicBloodPressure", 120, "PAS 120"),
          confirmed("diastolicBloodPressure", 70, "PAD 70"),
          confirmed("ageYears", 70, "idade 70"),
          confirmed("urea", { value: 5, unit: "mmol-l" }, "ureia 5 mmol/L"),
        ],
      };
  }
  throw new Error("Unknown clinical fixture model");
}

export async function startClinicalAiFixture(acoustic = false) {
  let nextScore:
    { started: PromiseWithResolvers<void>; stopped: PromiseWithResolvers<void> } | undefined;
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      if (request.method === "POST" && request.url === "/v1/inference") {
        const form = await new Response(new Uint8Array(body), {
          headers: { "Content-Type": request.headers["content-type"] ?? "" },
        }).formData();
        const file = form.get("file");
        if (!(file instanceof Blob)) throw new Error("Expected a WAV file");
        const wave = Buffer.from(await file.arrayBuffer());
        if (
          wave.length < 44 + 2 * 16_000 * 2 ||
          wave.toString("ascii", 0, 4) !== "RIFF" ||
          wave.toString("ascii", 8, 12) !== "WAVE" ||
          wave.readUInt16LE(22) !== 1 ||
          wave.readUInt32LE(24) !== 16_000 ||
          wave.readUInt16LE(34) !== 16 ||
          wave.readUInt32LE(40) !== wave.length - 44 ||
          !wave.subarray(44).some((byte) => byte !== 0)
        )
          throw new Error("Expected at least two seconds of non-silent 16 kHz mono PCM");
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ text: transcript }));
      } else if (request.method === "POST" && request.url === "/v1/chat/completions") {
        const parsed: unknown = JSON.parse(body.toString("utf8"));
        if (nextScore && chatRequest(parsed).model === "score") {
          const held = nextScore;
          nextScore = undefined;
          response.once("close", () => held.stopped.resolve());
          held.started.resolve();
          return;
        }
        const output = completeChat(parsed, acoustic);
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            id: "clinical-e2e",
            object: "chat.completion",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: JSON.stringify(output) },
                finish_reason: "stop",
              },
            ],
          }),
        );
      } else {
        response.writeHead(404).end();
      }
    } catch (error) {
      response.writeHead(400).end(String(error));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Unable to start local clinical AI fixture");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    holdNextScore() {
      const started = Promise.withResolvers<void>();
      const stopped = Promise.withResolvers<void>();
      nextScore = { started, stopped };
      return { started: started.promise, stopped: stopped.promise };
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
