import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { LabExtractionProposal, OcrExtractionResult } from "@pluma/contracts/ai/ocr";
import { GpuScheduler } from "@pluma/server-runtime/gpu-scheduler";
import { createNativeHttpFixture } from "./native-http-helpers";
import { createOcrSidecarFixture, ocrTestUpload } from "./fixtures/ocr";

test("OCR reaches its sidecar directly when the host configures an HTTP proxy", async () => {
  let requests = 0;
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      return new Response(null, { status: 503 });
    },
  });
  try {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "ocr.ts")], {
      env: {
        ...process.env,
        http_proxy: proxy.url.href,
        HTTP_PROXY: proxy.url.href,
        no_proxy: "",
        NO_PROXY: "",
      },
      stdout: "pipe",
      stderr: "inherit",
      timeout: 10_000,
    });
    const output = await new Response(child.stdout).text();
    expect(requests).toBe(0);
    expect(await child.exited).toBe(0);
    expect(output).toBe("SYNTHETIC_OCR_LOCAL");
  } finally {
    await proxy.stop(true);
  }
});

test("native OCR launches lazily, leases a CPU slot, and disposes its loopback child", async () => {
  const fixture = createOcrSidecarFixture();
  let gpuProbes = 0;
  const api = await createNativeHttpFixture({
    localAi: fixture.localAi,
    gpu: {
      readVram: () => {
        gpuProbes++;
        return Effect.succeed(null);
      },
    },
  });
  let closed = false;
  try {
    expect(existsSync(fixture.started)).toBe(false);
    const response = await api.send("/api/ocr/extract", "POST", ocrTestUpload());
    expect(response.status).toBe(200);
    const report = Schema.decodeUnknownSync(OcrExtractionResult)(await response.json());
    expect(report.pages[0].blocks[1]).toBe("Creatinina: 3,20 mg/dL");
    expect(gpuProbes).toBe(0);
    expect(existsSync(fixture.started)).toBe(true);
    const status = await api.runtime.runPromise(
      Effect.flatMap(GpuScheduler, (gpu) => gpu.status()),
    );
    expect(status.slots.find(({ id }) => id === "ocr")).toMatchObject({
      loaded: true,
      activeLeases: 0,
      vramMib: 0,
    });
    const pid = Number(readFileSync(fixture.started, "utf8"));
    await api.close();
    closed = true;
    expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    try {
      if (!closed) await api.close();
    } finally {
      fixture.close();
    }
  }
});

const readConsultation = async (response: Response) =>
  Schema.decodeUnknownSync(consultationOutputSchema)(await response.json()).consultation;

test("batch lab approval rejects mixed rows atomically and deduplicates concurrent retries", async () => {
  const fixture = createOcrSidecarFixture();
  const api = await createNativeHttpFixture({ localAi: fixture.localAi });
  try {
    const patient = await api.patient();
    const labs = `/api/patients/${patient.id}/labs`;
    const original = ocrTestUpload("Coleta: 15/02/2024\nCreatinina: 3,20 mg/dL\nPCR: Não reagente");
    const documents = "/api/patient-documents?patientId=" + patient.id;
    const refused = await api.send(labs + "/extract-from-file", "POST", {
      ...original,
      refineLabels: true,
    });
    expect(refused.status).toBe(400);
    expect(await (await api.send(labs)).json()).toEqual([]);
    const start = await readConsultation(
      await api.send("/api/consultations/start", "POST", {
        patientId: patient.id,
        aiPreference: "informed",
      }),
    );
    const scoped = Schema.decodeUnknownSync(LabExtractionProposal)(
      await (
        await api.send(labs + "/extract-from-file", "POST", {
          ...original,
          consultationId: start.id,
        })
      ).json(),
    );
    const encounterPath = "/api/consultations/" + start.id;
    const declined = await readConsultation(
      await api.send(encounterPath, "PATCH", {
        expectedUpdatedAt: start.updatedAt,
        aiPreference: "declined",
      }),
    );
    expect(
      (
        await api.send(encounterPath, "PATCH", {
          expectedUpdatedAt: declined.updatedAt,
          aiPreference: "informed",
        })
      ).ok,
    ).toBe(true);
    const deviceRequest = {
      mediaType: "image/png",
      contentBase64:
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/qV0AAAAASUVORK5CYII=",
      consultationId: start.id,
      deviceOcrReport: scoped.report,
    };
    for (const request of [
      deviceRequest,
      { ...deviceRequest, expectedAiChoiceAt: start.aiPreferenceRecordedAt },
    ])
      expect((await api.send(labs + "/extract-from-file", "POST", request)).status).toBe(409);
    const fresh = await readConsultation(await api.send(encounterPath));
    expect(
      (
        await api.send(labs + "/extract-from-file", "POST", {
          ...deviceRequest,
          expectedAiChoiceAt: fresh.aiPreferenceRecordedAt,
        })
      ).status,
    ).toBe(200);
    const stale = await api.send(labs + "/proposals/" + scoped.proposalId + "/approve", "POST", {
      approved: true,
      expectedRevision: scoped.revision,
      rows: scoped.rows.map(({ id, value, unit, collectionDate }) => ({
        id,
        value,
        unit,
        collectionDate,
      })),
    });
    expect(stale.status).toBe(409);
    expect(await (await api.send(labs)).json()).toEqual([]);
    expect((await (await api.send(documents)).json()).patientDocuments).toEqual([]);
    const summary = await api.send(labs + "/extract-from-file", "POST", original);
    expect(summary.status).toBe(200);
    expect((await (await api.send(documents)).json()).patientDocuments).toEqual([]);
    const proposal = Schema.decodeUnknownSync(LabExtractionProposal)(await summary.json());
    const approval = `${labs}/proposals/${proposal.proposalId}/approve`;
    const rows = proposal.rows.map(({ id, value, unit, collectionDate }) => ({
      id,
      value,
      unit,
      collectionDate,
    }));
    expect(rows).toHaveLength(2);
    const command = { approved: true, expectedRevision: proposal.revision, rows };
    const invalid = await api.send(approval, "POST", {
      ...command,
      rows: [rows[0], { ...rows[1], id: crypto.randomUUID() }],
    });
    expect(invalid.status).toBe(400);
    expect(await (await api.send(labs)).json()).toEqual([]);
    const [first, retry] = await Promise.all([
      api.send(approval, "POST", command),
      api.send(approval, "POST", command),
    ]);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    const saved = await first.json();
    expect(await retry.json()).toEqual(saved);
    const files = (await (await api.send(documents)).json()).patientDocuments;
    expect(files).toHaveLength(1);
    expect(saved[0].ocrSource.evidence.sourceId).toBe(files[0].id);
    const file = await api.send("/api/patient-documents/" + files[0].id + "/file");
    expect(Buffer.from(await file.arrayBuffer()).toString("base64")).toBe(original.contentBase64);
    expect(saved).toEqual([
      expect.objectContaining({ value: 3.2, unit: "mg/dL", revision: 1 }),
      expect.objectContaining({
        value: { kind: "qualitative", text: "Não reagente" },
        unit: null,
        revision: 1,
      }),
    ]);
    expect(await (await api.send(labs)).json()).toHaveLength(2);
  } finally {
    await api.close();
    fixture.close();
  }
});
