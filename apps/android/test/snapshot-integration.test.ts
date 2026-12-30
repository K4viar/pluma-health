import { manualFollowup as scenario } from "../../../quality/seed/fixtures/manual-followup";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { Schema } from "effect";
import { NativeRestoreApplyInputSchema } from "@pluma/contracts/vault-jobs";
import { nativeSyntheticPassphrase } from "../../server/bun-test/native-http-helpers";
import { createAndroidFixture, eventually } from "./hub-fixture";
import { snapshotSelectors } from "./native-modules";

const sha256 = (bytes: ArrayBuffer) =>
  createHash("sha256").update(new Uint8Array(bytes)).digest("hex");

test("Android SAF receipts match the published snapshot, and restore requires RESTAURAR", async () => {
  const fixture = await createAndroidFixture();
  const { api, hub } = fixture;
  const waitForJob = async (jobId: string) => {
    let result: Awaited<ReturnType<typeof hub.backup.job>>["job"]["result"] | undefined;
    await eventually(async () => {
      const { job } = await hub.backup.job(jobId);
      expect(job.status, job.error ?? job.type).toBe("succeeded");
      result = job.result;
    }, 15_000);
    return result;
  };
  try {
    await fixture.login();
    const { patient } = await hub.patients.createPatient(scenario.patient);
    const { consultation } = await hub.consultations.startConsultation({
      patientId: patient.id,
      appointmentId: null,
    });
    await hub.consultations.updateConsultation(consultation.id, {
      ...scenario.consultation,
      expectedUpdatedAt: consultation.updatedAt,
    });
    const privatePayload = {
      requestId: hub.newRequestId(),
      form: { body: "PRIVATE_FIXTURE_SNAPSHOT" },
    };
    const draft = await hub.consultations.saveClinicalFormDraft(
      consultation.id,
      "medicalCertificate",
      { expectedRevision: null, payload: privatePayload },
    );
    const snapshot = await waitForJob((await hub.backup.create(hub.newRequestId())).jobId);
    if (snapshot?.type !== "snapshot") throw new Error("The synthetic backup did not exist");
    // Stand in for a user-selected SAF document, not the hub's live vault or restore upload.
    const selected = Bun.file(join(api.directory, "synthetic-saf-export.plumavault"));
    const deadline = Date.now() + 30_000;
    hub.setTransferDeadline(deadline);
    snapshotSelectors.set(hub.origin, async (artifactId, transferDeadline) => {
      expect(transferDeadline).toBe(deadline);
      const headers = new Headers({ Origin: api.origin, Cookie: fixture.cookie() });
      if (artifactId !== null) {
        expect(artifactId).toBe(snapshot.artifactId);
        const download = await fetch(api.origin + "/api/vault/snapshots/" + artifactId + "/file", {
          headers,
        });
        expect(download.ok).toBe(true);
        const bytes = await download.arrayBuffer();
        expect(bytes.byteLength).toBeGreaterThan(0);
        expect(download.headers.get("X-Content-SHA256")).toBe(sha256(bytes));
        expect(sha256(bytes)).toBe(snapshot.sha256);
        await Bun.write(selected, bytes);
        return null;
      }
      if (!(await selected.exists()))
        throw new Error("No snapshot selected in the mock SAF picker");
      headers.set("Content-Type", "application/octet-stream");
      const response = await fetch(api.origin + "/api/vault/restore/uploads", {
        method: "POST",
        headers,
        body: selected,
      });
      expect(response.status).toBe(201);
      return response.text();
    });
    await hub.snapshotFiles.save(snapshot.artifactId);
    const receipt = await hub.snapshotFiles.upload();
    expect(receipt.sha256).toBe(snapshot.sha256);
    expect(selected.size).toBe(receipt.sizeBytes);

    const secondPatient = await api.patient("52998224725");
    const { jobId: preflightJob } = await hub.backup.preflight({
      requestId: hub.newRequestId(),
      uploadId: receipt.uploadId,
      passphrase: nativeSyntheticPassphrase,
    });
    const preview = await waitForJob(preflightJob);
    if (preview?.type !== "preflight") throw new Error("No authenticated preflight");
    expect(preview.sourceSha256).toBe(receipt.sha256);
    expect(preview.olderSnapshot).toBe(true);

    const command = {
      requestId: hub.newRequestId(),
      preflightId: preview.preflightId,
      passphrase: nativeSyntheticPassphrase,
    };
    const invalid = { ...command, confirmation: "restaurar" };
    expect(Schema.is(NativeRestoreApplyInputSchema)(invalid)).toBe(false);
    await expect(Reflect.apply(hub.backup.apply, undefined, [invalid])).rejects.toMatchObject({
      status: 400,
    });
    await expect(hub.patients.getPatient(secondPatient.id)).resolves.toBeDefined();
    expect(sha256(await selected.arrayBuffer())).toBe(snapshot.sha256);

    await hub.backup.apply({ ...command, confirmation: "RESTAURAR" });
    await eventually(async () => {
      expect(await hub.vault.session()).toMatchObject({ authenticated: false });
    }, 15_000);
    await fixture.login();
    expect(
      await hub.consultations.getClinicalFormDraft(consultation.id, "medicalCertificate"),
    ).toEqual(draft);
    await expect(hub.patients.getPatient(secondPatient.id)).rejects.toMatchObject({ status: 404 });
    expect(sha256(await selected.arrayBuffer())).toBe(snapshot.sha256);
    expect((await hub.patients.getPatient(patient.id)).patient.fullName).toBe(
      scenario.patient.fullName,
    );
    expect((await hub.consultations.getConsultation(consultation.id)).consultation).toMatchObject({
      ...scenario.consultation,
      patientId: patient.id,
    });
  } finally {
    await fixture.close();
  }
}, 40_000);
