import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { VaultLifecycleService } from "@medsuite/server-runtime/vault";
import { validateNativeGraph } from "@medsuite/projections/integrity";
import { NativeClinicalService } from "@medsuite/server-runtime/native-clinical";
import { NativeActorSchema } from "@medsuite/contracts/native-patient";
import { maxPatientDocumentBytes } from "@medsuite/contracts/patient-document";
import { archiveSigningEvidence } from "../src/native-signing-evidence";
import { createNativeHttpFixture } from "./native-http-helpers";

test("oversized signature evidence is archived losslessly in bounded clinical attachments", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    const session = await (await api.send("/api/session")).json();
    const metadata = { version: 1, crm: "CRM-SP synthetic", label: "Evidência sintética" };
    const evidence = {
      chain: ["Y2VydA=="],
      crls: [Buffer.alloc(8 * 1024 * 1024, 123).toString("base64")],
    };
    const archived = await api.runtime.runPromise(
      Effect.flatMap(NativeClinicalService, (service) =>
        service.perform(Schema.decodeUnknownSync(NativeActorSchema)(session.user), (r) =>
          archiveSigningEvidence(metadata, evidence, (fileName, title, bytes) => {
            expect(bytes.length).toBeLessThanOrEqual(maxPatientDocumentBytes);
            return r.documents.createArchive({
              patientId: patient.id,
              documentType: "other",
              fileName,
              title,
              mimeType: "text/plain",
              sizeBytes: bytes.length,
              contentBase64: bytes.toString("base64"),
            }).id;
          }),
        ),
      ),
    );
    expect(archived.partIds).toHaveLength(2);
    const manifestResponse = await api.send(
      "/api/patient-documents/" + archived.documentId + "/file",
    );
    expect(manifestResponse.status).toBe(200);
    expect(await manifestResponse.json()).toEqual({
      version: 2,
      format: "utf8-json-parts",
      parts: archived.partIds,
    });
    const parts = await Promise.all(
      archived.partIds.map(async (id) => {
        const response = await api.send("/api/patient-documents/" + id + "/file");
        expect(response.status).toBe(200);
        return Buffer.from(await response.arrayBuffer());
      }),
    );
    expect(JSON.parse(Buffer.concat(parts).toString("utf8"))).toEqual({ ...metadata, ...evidence });
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (service) =>
        service.withVault((vault) => Effect.sync(() => validateNativeGraph(vault))),
      ),
    );
  } finally {
    await api.close();
  }
}, 30000);
