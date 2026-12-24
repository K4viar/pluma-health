import {
  attestSyntheticPatient,
  configureSyntheticProfessional,
  readActiveSyntheticEditorScope,
  syntheticExamRequestContent,
  prepareSyntheticDocument,
  requireReviewableDocument,
  confirmSyntheticDocument,
} from "../../../quality/fixtures/document-review";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WebSocket } from "ws";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { launch } from "./standalone-process";
import { issueWebSocketProtocol } from "./native-http-helpers";
const root = resolve(import.meta.dir, "../../..");
function buildStandalone(...args: string[]) {
  return Bun.spawn([process.execPath, join(root, "tooling/build-standalone.ts"), ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
}

async function removeStandaloneDirectory(directory: string, retries = 0): Promise<void> {
  try {
    rmSync(directory, { recursive: true, force: true });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EBUSY") || retries === 10) {
      throw error;
    }
    await Bun.sleep(100 * (retries + 1));
    await removeStandaloneDirectory(directory, retries + 1);
  }
}

test.if(process.platform === "win32")(
  "standalone cleanup waits for a busy directory to be released",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-standalone-busy-"));
    const holder = Bun.spawn(
      [process.execPath, "-e", 'process.stdout.write("R"); await Bun.stdin.text()'],
      {
        cwd: directory,
        stdin: "pipe",
        stdout: "pipe",
      },
    );
    const reader = holder.stdout.getReader();
    try {
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("R");
      expect(() => rmSync(directory, { recursive: true, force: true })).toThrow(
        expect.objectContaining({ code: "EBUSY" }),
      );
      const removal = removeStandaloneDirectory(directory);
      await Promise.all([removal, holder.stdin.end()]);
      expect(existsSync(directory)).toBe(false);
    } finally {
      reader.releaseLock();
      if (holder.exitCode === null) holder.kill();
      await holder.exited;
      await removeStandaloneDirectory(directory);
    }
  },
  15_000,
);

test("release build rejects an absent or foreign native engine before emitting an executable", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-standalone-invalid-engine-"));
  try {
    const outfile = join(directory, "server.exe");
    const foreignEngine = join(directory, "foreign-engine");
    // A valid 64-bit ELF header cannot be the Windows engine, even on a shared CI host.
    const elf = Buffer.alloc(64);
    elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
    elf.writeUInt16LE(2, 16);
    elf.writeUInt16LE(62, 18);
    writeFileSync(foreignEngine, elf);
    const cases = [
      {
        args: ["--lean-bin", join(directory, "missing-engine")],
        message: "Native Lean engine missing",
      },
      {
        args: ["--target", "bun-windows-x64", "--lean-bin", foreignEngine],
        message: "does not match bun-windows-x64",
      },
      {
        args: ["--target", "bun-linux-x64"],
        message: "Unsupported release target",
      },
    ];
    const results = await Promise.all(
      cases.map(async ({ args, message }) => {
        const build = buildStandalone("--skip-web", "--outfile", outfile, ...args);
        const [code, stderr] = await Promise.all([build.exited, new Response(build.stderr).text()]);
        return { code, stderr, message };
      }),
    );
    for (const { code, stderr, message } of results) {
      expect(code).toBe(1);
      expect(stderr).toContain(message);
    }
    expect(existsSync(outfile)).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("compiled clinical application runs with embedded web assets, no runtime PATH, packages or plaintext environment secrets", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-standalone-clinical-")),
    clean = join(directory, "clean");
  mkdirSync(clean);
  const prebuilt = process.env.PLUMA_TEST_STANDALONE_BIN?.trim();
  const executable = prebuilt
    ? resolve(prebuilt)
    : join(directory, process.platform === "win32" ? "pluma-health.exe" : "pluma-health");
  let running: Awaited<ReturnType<typeof launch>> | undefined, socket: WebSocket | undefined;
  const recovery = "SYNTHETIC_STANDALONE_RECOVERY_3dd8",
    patientName = "SYNTHETIC_STANDALONE_PATIENT_çã";
  const vault = join(directory, "clinic.plumavault");
  try {
    if (prebuilt) {
      expect(existsSync(executable), `Prebuilt standalone binary missing at ${executable}`).toBe(
        true,
      );
      expect(
        existsSync(join(root, "apps/web/dist/index.html")),
        "Built web assets missing at apps/web/dist/index.html",
      ).toBe(true);
    } else {
      const build = buildStandalone("--outfile", executable);
      const [code, buildOutput, buildError] = await Promise.all([
        build.exited,
        new Response(build.stdout).text(),
        new Response(build.stderr).text(),
      ]);
      expect(code, buildOutput + buildError).toBe(0);
    }
    writeFileSync(
      join(clean, ".env"),
      "PLUMA_HOST=0.0.0.0\nPLUMA_WEB_ORIGIN=https://hostile.invalid\nPLUMA_HOSTILE_SECRET=hostile-environment-secret\n",
    );
    writeFileSync(join(clean, "bunfig.toml"), 'preload = ["./missing-runtime-module.js"]\n');
    running = await launch(executable, clean, vault);
    const origin = running.origin;
    const request = (path: string, method = "GET", body?: unknown, cookie = "") =>
      fetch(origin + path, {
        method,
        headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    expect((await request("/healthz")).status).toBe(200);
    const staticAssets = [
      ["pdfjs/pdf.worker.min.mjs", "text/javascript"],
      ["pdfjs/cmaps/78-EUC-H.bcmap", "application/octet-stream"],
      ["pdfjs/standard_fonts/FoxitDingbats.pfb", "application/octet-stream"],
      ["pdfjs/standard_fonts/LiberationSans-Regular.ttf", "font/ttf"],
      ["pdfjs/standard_fonts/LICENSE_FOXIT", "text/plain"],
      ["pdfjs/standard_fonts/LICENSE_LIBERATION", "text/plain"],
      ["ocr/tesseract-core-lstm.wasm", "application/wasm"],
      ["ocr/tesseract-core-simd-lstm.wasm", "application/wasm"],
      ["ocr/tesseract-core-relaxedsimd-lstm.wasm", "application/wasm"],
    ] as const;
    await Promise.all(
      staticAssets.map(async ([path, contentType]) => {
        const response = await request("/" + path);
        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toStartWith(contentType);
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        const actual = createHash("sha256")
          .update(new Uint8Array(await response.arrayBuffer()))
          .digest("hex");
        const expected = createHash("sha256")
          .update(readFileSync(join(root, "apps/web/dist", path)))
          .digest("hex");
        expect(actual).toBe(expected);
      }),
    );
    const discovery = await request("/api/medcalc/calculators");
    expect(discovery.status).toBe(200);
    expect(discovery.headers.get("cache-control")).toBe("public, max-age=300");
    const etag = discovery.headers.get("etag");
    if (!etag) throw new Error("Missing catalog ETag");
    await discovery.body?.cancel();
    const revalidated = await fetch(origin + "/api/medcalc/calculators", {
      headers: { Origin: origin, "If-None-Match": etag },
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("cache-control")).toBe("public, max-age=300");
    expect(revalidated.headers.get("etag")).toBe(etag);
    const medcalc = await request("/api/medcalc/health");
    expect(medcalc.status).toBe(200);
    expect(await medcalc.json()).toMatchObject({ status: "ok", engineRuntime: "lean-native" });
    const calculatorId = "pressao-arterial-media-pam";
    const input = { systolicBpMmHg: 120, diastolicBpMmHg: 60 };
    const calculated = {
      ok: true,
      calculatorId,
      engineRuntime: "lean-native",
      value: { mapMmHg: 80 },
    };
    const evaluation = await request(
      `/api/medcalc/calculators/${calculatorId}/evaluate`,
      "POST",
      input,
    );
    expect(evaluation.status).toBe(200);
    expect(await evaluation.json()).toMatchObject(calculated);
    const toolCall = await fetch(origin + "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "pressao_arterial_media_pam", arguments: input },
      }),
    });
    expect(toolCall.status).toBe(200);
    expect(await toolCall.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { isError: false, structuredContent: calculated },
    });
    const preflight = await fetch(origin + "/mcp", {
      method: "OPTIONS",
      headers: { Origin: origin, "Access-Control-Request-Headers": "mcp-protocol-version" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    expect(preflight.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain(
      "mcp-protocol-version",
    );
    await Promise.all(
      ["/api/medcalc/evaluate/batch", "/mcp"].map(async (path) => {
        const oversize = await request(path, "POST", { value: "a".repeat(64 * 1024) });
        expect(oversize.status).toBe(413);
        expect(oversize.headers.get("Access-Control-Allow-Origin")).toBe(origin);
        if (path.startsWith("/api/medcalc/")) {
          expect(oversize.headers.get("Access-Control-Allow-Credentials")).toBe("true");
        }
        expect(await oversize.json()).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
      }),
    );
    expect((await fetch(origin + "/api/vault/create", { method: "POST" })).status).toBe(403);
    const web = await request("/");
    expect(web.status).toBe(200);
    expect(web.headers.get("Cache-Control")).toBe("no-store");
    expect(web.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const html = await web.text(),
      asset = html.match(/src="([^"]+\.js)"/u)?.[1];
    expect(asset).toBeTruthy();
    if (!asset) throw new Error("Embedded application module missing");
    expect(asset).toMatch(/^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.js$/u);
    const original = readFileSync(join(root, "apps/web/dist", asset));
    const encoded = (accept: string) =>
      fetch(origin + asset, {
        headers: { "Accept-Encoding": accept },
        decompress: false,
      });
    await Promise.all(
      (
        [
          ["gzip, br", "br", brotliDecompressSync],
          ["br;q=0.3, gzip", "gzip", gunzipSync],
          ["gzip;q=0, br;q=0", null, (bytes: Buffer) => bytes],
        ] as const
      ).map(async ([accept, encoding, decode]) => {
        const response = await encoded(accept);
        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Encoding")).toBe(encoding);
        expect(response.headers.get("Vary")).toContain("Accept-Encoding");
        expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
        const wire = Buffer.from(await response.arrayBuffer());
        if (encoding) expect(wire.byteLength).toBeLessThan(original.byteLength);
        expect(decode(wire).equals(original)).toBe(true);
      }),
    );
    expect((await encoded("*;q=0")).status).toBe(406);
    expect((await request("/.env")).status).toBe(404);
    expect((await request("/api/vault/create", "POST", { passphrase: recovery })).status).toBe(201);
    const administrator = {
      name: "Administradora sintética",
      crm: "CRM-SP 12345",
      email: "standalone@example.invalid",
      password: "SYNTHETIC_STANDALONE_PASSWORD_4bd8",
    };
    expect((await request("/api/setup/admin", "POST", administrator)).status).toBe(201);
    const login = await request("/api/auth/sign-in/password", "POST", {
      email: administrator.email,
      password: administrator.password,
    });
    expect(login.status).toBe(200);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const created = await request(
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: patientName,
          documentId: "93541134780",
          dateOfBirth: "1990-01-01",
          sexGender: "not_disclosed",
        },
      },
      cookie,
    );
    expect(created.status).toBe(201);
    const patient = (await created.json()).patient;
    const started = await request(
      "/api/consultations/start",
      "POST",
      { patientId: patient.id },
      cookie,
    );
    expect(started.status).toBe(201);
    const consultation = (await started.json()).consultation;
    expect(
      (
        await request(
          "/api/consultations/" + consultation.id,
          "PATCH",
          {
            expectedUpdatedAt: consultation.updatedAt,
            reasonForEncounter: "SYNTHETIC_ARTIFACT_REASON",
            assessment: "SYNTHETIC_ARTIFACT_ASSESSMENT",
            plan: "SYNTHETIC_ARTIFACT_PLAN",
          },
          cookie,
        )
      ).status,
    ).toBe(200);
    // The signing renderer and its fonts must load on first use with no packages on disk.
    const actorRequest = (path: string, method = "GET", body?: unknown) =>
      request(path, method, body, cookie);
    await configureSyntheticProfessional(actorRequest);
    const review = requireReviewableDocument(
      await prepareSyntheticDocument(actorRequest, {
        target: { operation: "create" },
        editorScope: await readActiveSyntheticEditorScope(
          actorRequest,
          patient.id,
          consultation.id,
          "examRequest",
        ),
        mode: "electronic_candidate",
        identityCheck: await attestSyntheticPatient(actorRequest, patient.id),
        content: syntheticExamRequestContent({
          requestedExams: ["Exame sintético"],
          clinicalIndication: "Indicação sintética",
          minimumNecessaryConfirmed: true,
        }),
      }),
    );
    const issued = await confirmSyntheticDocument(actorRequest, review, {
      requestId: crypto.randomUUID(),
    });
    if (issued.kind !== "examRequest") throw new Error("Expected synthetic exam.");
    const examRequest = { ...issued.entity, sourceHead: issued.sourceHead };
    const prepared = await request(
      "/api/vidaas/prepare",
      "POST",
      {
        kind: "examRequest",
        provider: "serpro",
        cpf: "12345678909",
        sourceId: examRequest.id,
        expectedUpdatedAt: examRequest.updatedAt,
        expectedSourceHead: examRequest.sourceHead,
        patientId: patient.id,
        confirmIdentityBinding: true,
      },
      cookie,
    );
    expect(prepared.status).toBe(201);
    const attempt = "/api/vidaas/attempts/" + (await prepared.json()).attemptId;
    const preview = await request(attempt + "/preview", "GET", undefined, cookie);
    expect(preview.status).toBe(200);
    expect(Buffer.from(await preview.arrayBuffer()).toString("ascii", 0, 5)).toBe("%PDF-");
    expect((await request(attempt, "DELETE", undefined, cookie)).status).toBe(200);
    const id = crypto.randomUUID(),
      completion = Promise.withResolvers<unknown>();
    socket = new WebSocket(
      origin.replace("http:", "ws:") + "/ws",
      [await issueWebSocketProtocol(origin, cookie)],
      {
        headers: { Origin: origin, Cookie: cookie },
      },
    );
    const connected = Promise.withResolvers<void>();
    socket.on("open", () =>
      socket!.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 })),
    );
    socket.on("message", (data) => {
      if (!Buffer.isBuffer(data)) throw new Error("Expected a WebSocket buffer");
      const message = JSON.parse(data.toString());
      if (message.type === "connection.ready") connected.resolve();
      if (
        message.type === "server.event" &&
        message.event.type === "job.completed" &&
        message.event.jobId === id
      )
        completion.resolve(message.event.result);
    });
    socket.once("error", connected.reject);
    await deadline(connected.promise, 10000);
    expect((await request("/api/vault/snapshots", "POST", { requestId: id }, cookie)).status).toBe(
      202,
    );
    await deadline(completion.promise, 15000);
    const snapshot = await request(
      "/api/vault/snapshots/" + id + "/file",
      "GET",
      undefined,
      cookie,
    );
    expect(snapshot.status).toBe(200);
    const bytes = Buffer.from(await snapshot.arrayBuffer());
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      snapshot.headers.get("x-content-sha256") ?? "missing-sha256",
    );
    expect(bytes.includes(Buffer.from(patientName))).toBe(false);
    socket.close();
    socket = undefined;
    const logs = await running.stop();
    running = undefined;
    expect(logs.output + logs.error).not.toContain(patientName);
    expect(logs.output + logs.error).not.toContain(recovery);
    for (const entry of readdirSync(directory, { withFileTypes: true }))
      if (entry.isFile() && entry.name.startsWith("clinic.plumavault")) {
        const persisted = readFileSync(join(directory, entry.name));
        for (const sentinel of [patientName, recovery, "SYNTHETIC_ARTIFACT_ASSESSMENT"]) {
          expect(persisted.includes(Buffer.from(sentinel))).toBe(false);
          expect(persisted.includes(Buffer.from(sentinel, "utf16le"))).toBe(false);
        }
      }
    running = await launch(executable, clean, vault);
    const reopened = running.origin;
    const unlocked = await fetch(reopened + "/api/vault/unlock", {
      method: "POST",
      headers: { Origin: reopened, "Content-Type": "application/json" },
      body: JSON.stringify({ passphrase: recovery }),
    });
    expect(unlocked.status).toBe(200);
    expect(
      (await fetch(reopened + "/api/patients/" + patient.id, { headers: { Cookie: cookie } }))
        .status,
    ).toBe(200);
  } finally {
    socket?.terminate();
    if (running) await running.stop();
    await removeStandaloneDirectory(directory);
  }
}, 60000);
async function deadline<A>(work: Promise<A>, milliseconds: number): Promise<A> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Synthetic artifact deadline exceeded")),
          milliseconds,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
