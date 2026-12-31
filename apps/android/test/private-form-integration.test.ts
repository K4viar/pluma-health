import { readClosedPrivateDrafts } from "@pluma/client-runtime/operations";
import { expect, test } from "bun:test";
import { Schema } from "effect";
import { withMedicationId } from "@pluma/client-runtime/rx-editor";
import { prescriptionDraftFields } from "../src/screens/patients/draft-fields";
import { privateFormStore, type FormPayload } from "../src/private-form-store";
import { createAndroidFixture } from "./hub-fixture";
import { watchWorkspaceAccess } from "../src/workspace-access";
import { manualFollowup as scenario } from "../../../quality/seed/fixtures/manual-followup";

test("Android form queue uses authenticated host, recovers all four form types, and never merges another writer over a pending edit", async () => {
  const fixture = await createAndroidFixture();
  const { hub } = fixture;
  try {
    await fixture.login();
    const { user } = await hub.vault.session();
    if (!user) throw new Error("Expected authenticated synthetic physician");
    const { patient } = await hub.patients.createPatient(scenario.patient);
    const { consultation } = await hub.consultations.startConsultation({
      patientId: patient.id,
      appointmentId: null,
    });
    const scope = {
      accessEpoch: hub.http.accessEpoch()!,
      patientId: patient.id,
      consultationId: consultation.id,
      authorUserId: user.id,
    };
    const prescription = {
      form: {
        requestId: hub.newRequestId(),
        patientId: patient.id,
        consultationId: consultation.id,
        outsideEncounterReason: null,
        notes: "Rascunho sintético",
        medications: [
          withMedicationId(scenario.medications[0], "row-a"),
          withMedicationId(
            {
              ...scenario.replacement,
              catalogSelection: {
                presentationId: "presentation-b",
                catalogVersion: "synthetic",
              },
            },
            "row-b",
          ),
        ],
      },
    };
    const types = ["vitals", "prescription", "medicalCertificate", "examRequest"] as const;
    await Promise.all(
      types.map(async (formType) => {
        const form = hub.formDrafts.form({ ...scope, formType });
        expect(form.snapshot().phase).toBe("loading");
        await form.synchronize();
        expect(form.snapshot().payload).toBeNull();
        const initial = { note: "PRIVATE_SYNTHETIC_" + formType };
        form.edit(initial);
        const revisited = hub.formDrafts.form({ ...scope, formType });
        expect(revisited.snapshot().payload).toEqual(initial);
        const revision = await revisited.flush();
        expect(revision).toBeString();
        expect(
          (await hub.consultations.getClinicalFormDraft(consultation.id, formType)).draft?.payload,
        ).toEqual(initial);
        const external =
          formType === "prescription" ? prescription : { note: "OTHER_SESSION_" + formType };
        await hub.consultations.saveClinicalFormDraft(consultation.id, formType, {
          expectedRevision: revision!,
          payload: external,
        });
        form.edit({ note: "UNSAVED_MOBILE_" + formType });
        await expect(form.flush()).rejects.toThrow();
        expect(form.snapshot().phase).toBe("error");
        await form.synchronize();
        expect(form.snapshot().phase).toBe("conflict");
        expect(form.snapshot().payload).toEqual({ note: "UNSAVED_MOBILE_" + formType });
        await expect(form.flush()).rejects.toThrow();
        await form.synchronize(true);
        expect(form.snapshot().payload).toEqual(external);
        expect(form.snapshot().phase).toBe("ready");
      }),
    );
    const outside = hub.formDrafts.form({
      ...scope,
      consultationId: null,
      formType: "examRequest",
    });
    outside.edit({ note: "TEMPORARY_ONLY" });
    expect(await outside.flush()).toBeUndefined();
    expect(hub.formDrafts.hasUnconfirmed()).toBe(true);
    expect(hub.formDrafts.hasUnconfirmedOutside(scope)).toBe(true);
    expect(hub.formDrafts.hasUnconfirmedOutside({ ...scope, consultationId: null })).toBe(false);
    expect(hub.formDrafts.hasUnconfirmedOutside({ ...scope, authorUserId: "other" })).toBe(false);
    expect(hub.formDrafts.hasUnconfirmedOutside({ ...scope, patientId: "other" })).toBe(false);
    let warned = false;
    const watch = watchWorkspaceAccess(hub, (reason, unconfirmed) => {
      warned = reason === "disconnected" && unconfirmed;
    });
    watch.connectionChanged("reconnecting");
    expect(warned).toBe(true);
    expect(outside.snapshot()).toMatchObject({ phase: "expired", payload: null });
    expect(hub.formDrafts.hasUnconfirmedOutside(scope)).toBe(false);
    expect(() => outside.edit({ note: "STALE" })).toThrow();
    watch.dispose();
    await fixture.login();
    const restored = hub.formDrafts.form({
      ...scope,
      accessEpoch: hub.http.accessEpoch()!,
      formType: "vitals",
    });
    await restored.synchronize();
    expect(restored.snapshot().payload).toEqual({ note: "OTHER_SESSION_vitals" });
    expect(
      hub.formDrafts
        .form({
          ...scope,
          accessEpoch: hub.http.accessEpoch()!,
          consultationId: null,
          formType: "examRequest",
        })
        .snapshot().payload,
    ).toBeNull();
    const restoredRx = hub.formDrafts.form({
      ...scope,
      accessEpoch: hub.http.accessEpoch()!,
      formType: "prescription",
    });
    await restoredRx.synchronize();
    expect(
      Schema.decodeUnknownSync(prescriptionDraftFields)(restoredRx.snapshot().payload),
    ).toEqual(prescription);
    expect((await hub.prescriptions.listPrescriptions(patient.id)).prescriptions).toEqual([]);
    const { consultation: reviewed } = await hub.consultations.updateConsultation(consultation.id, {
      ...scenario.consultation,
      expectedUpdatedAt: consultation.updatedAt,
    });
    const { consultation: closed } = await hub.consultations.completeConsultation(consultation.id, {
      expectedUpdatedAt: reviewed.updatedAt,
    });
    const privateRecovery = await readClosedPrivateDrafts(
      hub.consultations,
      closed,
      user.id,
      () => true,
    );
    expect(privateRecovery).toHaveLength(4);
    expect(privateRecovery.find((item) => item.title === "Sinais vitais")?.text).toContain(
      "OTHER_SESSION_vitals",
    );
    await expect(
      readClosedPrivateDrafts(hub.consultations, closed, "not-the-owner", () => true),
    ).rejects.toThrow("contexto");
    expect((await hub.consultations.getConsultation(closed.id)).consultation.status).toBe(
      "completed",
    );
  } finally {
    await fixture.close();
  }
}, 30_000);

test("ambiguous PATCH acknowledgment is reconciled without duplicate writes and an expired response cannot revive clinical text", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const scope = {
    patientId: "patient",
    consultationId: "visit",
    authorUserId: "author",
    accessEpoch: 1,
    formType: "vitals" as const,
  };
  let epoch = 1;
  let calls = 0;
  let record: { payload: FormPayload; revision: string } | null = null;
  let delayed = false;
  const output = () => ({
    draft: record ? { ...scope, ...record, updatedAt: "2026-01-01T00:00:00.000Z" } : null,
  });
  const store = privateFormStore(
    {
      async getClinicalFormDraft() {
        if (delayed) await promise;
        return output();
      },
      async saveClinicalFormDraft(_id, _type, input) {
        calls++;
        record = { payload: input.payload, revision: "synthetic-revision-" + calls };
        throw new Error("acknowledgment interrupted");
      },
      async deleteClinicalFormDraft() {
        record = null;
      },
    },
    () => epoch,
  );
  const form = store.form(scope);
  await form.synchronize();
  form.edit({ field: "SYNTHETIC_PARTIAL" });
  await expect(form.flush()).rejects.toThrow();
  await form.synchronize();
  expect(form.snapshot().phase).toBe("ready");
  expect(await form.flush()).toBe("synthetic-revision-1");
  expect(calls).toBe(1);
  delayed = true;
  const read = form.synchronize();
  await Promise.resolve();
  epoch++;
  store.clear();
  resolve();
  await expect(read).rejects.toThrow();
  expect(form.snapshot()).toMatchObject({ phase: "expired", payload: null });
});
