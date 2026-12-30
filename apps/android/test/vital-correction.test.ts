import { hasVitalRevision } from "@pluma/contracts/clinical-summary";
import { expect, test } from "bun:test";
import { createAndroidFixture } from "./hub-fixture";
import {
  startVitalCorrection,
  vitalCorrectionCommand,
} from "@pluma/client-runtime/vital-correction";
test("Android hub submits the same reviewed correction the mobile screen builds and reads its history", async () => {
  const fixture = await createAndroidFixture();
  try {
    await fixture.login();
    const patient = await fixture.api.patient(),
      records = fixture.hub.records;
    const { vitalSigns: original } = await records.createVitalSigns({
      patientId: patient.id,
      requestId: fixture.hub.newRequestId(),
      consultationId: null,
      bloodPressure: "",
      weightKg: 42,
      heightCm: 150,
      temperatureC: null,
      heartRateBpm: null,
      oxygenSaturationPercent: null,
      notes: "Sintético",
    });
    if (!hasVitalRevision(original)) throw new Error("O servidor de teste não retornou revisão.");
    const draft = {
      ...startVitalCorrection(original, fixture.hub.newRequestId()),
      text: "44,75",
      reason: "Conferido na balança sintética",
    };
    const command = vitalCorrectionCommand(draft);
    const corrected = await records.correctVitalSigns(patient.id, original.id, command);
    expect(corrected.vitalSigns).toMatchObject({ id: original.id, revision: 2, weightKg: 44.75 });
    expect(await records.correctVitalSigns(patient.id, original.id, command)).toEqual(corrected);
    expect((await records.listVitalSigns(patient.id)).vitalSigns).toEqual([corrected.vitalSigns]);
    expect(
      (await records.listClinicalRevisions("vitalSigns", original.id)).revisions.at(-1),
    ).toMatchObject({
      reason: draft.reason,
      previousSnapshot: { weightKg: 42 },
      nextSnapshot: { weightKg: 44.75 },
    });
  } finally {
    await fixture.close();
  }
});
