import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { makeNativeRuntime } from "@pluma/server-runtime/native-runtime";
import { NativeOcr } from "@pluma/server-runtime/ocr";

const sidecar = `
import json, os, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

token = os.environ.pop("PLUMA_LOCAL_AI_TOKEN")

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/v1/ocr" or self.headers.get("Authorization") != "Bearer " + token:
            self.send_error(401)
            return
        text = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()
        if self.headers.get("Content-Type") not in ("image/png", "application/pdf"):
            self.send_error(415)
            return
        body = json.dumps({"pages": [{"page": 1, "text": text, "blocks": text.splitlines()}]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

with HTTPServer(("127.0.0.1", 0), Handler) as server:
    with open("started", "w") as marker:
        marker.write(str(os.getpid()))
    Thread(target=server.serve_forever, daemon=True).start()
    print(json.dumps({"type": "ocr.ready", "port": server.server_port}), flush=True)
    sys.stdin.buffer.read(1)
    server.shutdown()
`;

export function createOcrSidecarFixture() {
  const python = Bun.which(process.platform === "win32" ? "python" : "python3");
  if (!python) throw new Error("Python 3 is required for the local OCR HTTP fixture");
  const directory = mkdtempSync(join(tmpdir(), "pluma-ocr-fixture-"));
  const model = join(directory, "models", "ocr-por");
  mkdirSync(model, { recursive: true });
  writeFileSync(join(model, "por.traineddata"), "synthetic");
  writeFileSync(join(directory, "ocr_sidecar.py"), sidecar);
  return {
    localAi: { localAiDirectory: directory, ocrPython: python },
    started: join(directory, "started"),
    close: () => rmSync(directory, { recursive: true, force: true }),
  };
}

export function ocrTestUpload(text = "Data da coleta: 15/02/2024\nCreatinina: 3,20 mg/dL") {
  return { mediaType: "image/png" as const, contentBase64: Buffer.from(text).toString("base64") };
}

if (import.meta.main) {
  const fixture = createOcrSidecarFixture();
  const runtime = makeNativeRuntime(join(fixture.localAi.localAiDirectory, "clinic.plumavault"), {
    localAi: fixture.localAi,
  });
  try {
    const report = await runtime.runPromise(
      Effect.flatMap(NativeOcr, (ocr) =>
        ocr.extract(new TextEncoder().encode("SYNTHETIC_OCR_LOCAL"), "image/png"),
      ),
    );
    process.stdout.write(report.pages[0].text);
  } finally {
    await runtime.dispose();
    fixture.close();
  }
}
