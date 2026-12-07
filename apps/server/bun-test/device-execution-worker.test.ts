import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceCapabilities, executeDeviceRequest } from "../src/device-execution-worker";

test("unconfigured device worker fails closed and rejects extra or unknown fields", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-bridge-contract-"));
  try {
    const options = { localAiDirectory: directory };
    const signal = new AbortController().signal;
    expect(deviceCapabilities(options)).toEqual({
      ocr: false,
      deidentification: false,
      transcription: false,
      decision: false,
      resources: false,
    });
    expect(await executeDeviceRequest({ kind: "capabilities" }, options, signal)).toEqual({
      ok: true,
      result: {
        kind: "capabilities",
        capabilities: {
          ocr: false,
          deidentification: false,
          transcription: false,
          decision: false,
          resources: false,
        },
      },
    });
    expect(
      await executeDeviceRequest(
        {
          kind: "ocr",
          input: { mediaType: "image/png", contentBase64: "AAAA", path: "/not-an-input" },
        },
        options,
        signal,
      ),
    ).toEqual({ ok: false, code: "invalid" });
    expect(
      await executeDeviceRequest(
        {
          kind: "deidentify",
          texts: ["Synthetic"],
          context: {},
          endpoint: "https://example.invalid",
        },
        options,
        signal,
      ),
    ).toEqual({ ok: false, code: "invalid" });
    expect(
      await executeDeviceRequest(
        { kind: "deidentify", texts: ["Synthetic"], context: {} },
        options,
        signal,
      ),
    ).toEqual({ ok: false, code: "unavailable" });
    expect(
      await executeDeviceRequest(
        { kind: "ocr", input: { mediaType: "image/png", contentBase64: "AAAA" } },
        options,
        AbortSignal.abort(),
      ),
    ).toEqual({ ok: false, code: "cancelled" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("an installed OCR path still rejects noncanonical base64 before running an engine", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-bridge-ocr-contract-"));
  try {
    const python = join(directory, "python"),
      sidecar = join(directory, "ocr.py"),
      model = join(directory, "model");
    mkdirSync(model);
    for (const path of [python, sidecar, join(model, "por.traineddata")])
      writeFileSync(path, "fixture");
    const options = {
      localAiDirectory: directory,
      resolveOcr: () => ({ python, sidecar, model, cwd: directory }),
    };
    expect(deviceCapabilities(options).ocr).toBe(true);
    expect(
      await executeDeviceRequest(
        { kind: "ocr", input: { mediaType: "image/png", contentBase64: "%%%" } },
        options,
        new AbortController().signal,
      ),
    ).toEqual({ ok: false, code: "invalid" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
