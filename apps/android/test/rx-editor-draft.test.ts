import { expect, test } from "bun:test";
import { Schema } from "effect";
import {
  applyMedicationReference,
  editMedicationRows,
  emptyMedication,
  referenceTicket,
  restoreMedicationRows,
  selectMedication,
  withMedicationId,
} from "@pluma/client-runtime/rx-editor";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { prescriptionDraftFields } from "../src/screens/patients/draft-fields";
import { createAndroidFixture } from "./hub-fixture";
import { manualFollowup as scenario } from "../../../quality/seed/fixtures/manual-followup";
const payloadSchema = Schema.Record(Schema.String, jsonValueSchema);

test("Android Rx controller persists only selected row changes through authenticated private draft queue", async () => {
  const fixture = await createAndroidFixture();
  const { hub } = fixture;
  try {
    await fixture.login();
    const { user } = await hub.vault.session();
    if (!user) throw new Error("Synthetic authenticated clinician missing.");
    const { patient } = await hub.patients.createPatient(scenario.patient);
    const { consultation } = await hub.consultations.startConsultation({
      patientId: patient.id,
      appointmentId: null,
    });
    const scope = {
      patientId: patient.id,
      consultationId: consultation.id,
      authorUserId: user.id,
      accessEpoch: hub.http.accessEpoch()!,
      formType: "prescription" as const,
    };
    const entry = hub.formDrafts.form(scope);
    await entry.synchronize();
    const requestId = hub.newRequestId();
    const original = [
      withMedicationId(
        {
          ...emptyMedication,
          medicationName: "Alpha",
          dosage: "Dose A",
          instructions: "Linha A\nDois",
        },
        "A",
      ),
      withMedicationId({ ...emptyMedication, medicationName: "Beta", dosage: "Dose B" }, "B"),
      withMedicationId({ ...emptyMedication, medicationName: "Gamma", dosage: "Dose C" }, "C"),
    ];
    entry.edit(
      Schema.decodeUnknownSync(payloadSchema)({
        editingId: null,
        editingUpdatedAt: null,
        form: {
          requestId,
          patientId: patient.id,
          consultationId: consultation.id,
          outsideEncounterReason: null,
          notes: "Nota",
          medications: original,
        },
      }),
    );
    const current = () =>
      Schema.decodeUnknownSync(prescriptionDraftFields)(entry.snapshot().payload);
    const change = (
      transform: (
        rows: NonNullable<ReturnType<typeof restoreMedicationRows>>,
      ) => NonNullable<ReturnType<typeof restoreMedicationRows>>,
    ) => {
      const draft = current();
      const rows = restoreMedicationRows(draft.form.medications, requestId)!;
      entry.edit(
        Schema.decodeUnknownSync(payloadSchema)({
          ...draft,
          form: { ...draft.form, medications: transform(rows) },
        }),
      );
    };
    const key = "synthetic-scope";
    const a = selectMedication({ rowId: null, generation: 0 }, "A");
    const old = referenceTicket(key, a, original)!;
    const c = selectMedication(a, "C");
    const later = referenceTicket(key, c, original)!;
    change((rows) =>
      applyMedicationReference(rows, key, c, old, {
        name: "Stale",
        presentationId: "stale",
        catalogVersion: "synthetic",
      }),
    );
    expect(current().form.medications).toEqual(original);
    change((rows) => editMedicationRows(rows, { kind: "remove", id: "B" }));
    change((rows) =>
      applyMedicationReference(rows, key, c, later, {
        name: "Gamma selecionada",
        presentationId: "gamma",
        catalogVersion: "synthetic",
      }),
    );
    change((rows) =>
      editMedicationRows(rows, { kind: "patch", id: "A", patch: { frequency: "Frequência A" } }),
    );
    const revision = await entry.flush();
    expect(revision).toBeString();
    if (typeof revision !== "string") throw new Error("Expected persisted draft revision.");
    expect(entry.confirmedRevision()).toBe(revision);
    const saved = (await hub.consultations.getClinicalFormDraft(consultation.id, "prescription"))
      .draft;
    const payload = entry.snapshot().payload;
    if (!saved || !payload) throw new Error("Expected exact persisted draft payload.");
    expect(saved.revision).toBe(revision);
    expect(saved.payload).toEqual(payload);
    const final = current().form.medications;
    expect(final).toMatchObject([
      { ...original[0], frequency: "Frequência A" },
      {
        ...original[2],
        medicationName: "Gamma selecionada",
        catalogSelection: { presentationId: "gamma", catalogVersion: "synthetic" },
      },
    ]);
    expect((await hub.prescriptions.listPrescriptions(patient.id)).prescriptions).toEqual([]);
    hub.formDrafts.clear();
    await fixture.login();
    const recovered = hub.formDrafts.form({ ...scope, accessEpoch: hub.http.accessEpoch()! });
    await recovered.synchronize();
    expect(
      Schema.decodeUnknownSync(prescriptionDraftFields)(recovered.snapshot().payload).form
        .medications,
    ).toEqual(final);
    expect(() => entry.edit({ late: "expired" })).toThrow();
  } finally {
    await fixture.close();
  }
}, 30_000);
