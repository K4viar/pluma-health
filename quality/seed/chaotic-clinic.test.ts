import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { NativePatientSearchResultSchema } from "@pluma/contracts/native-patient";
import { patientDocumentListOutputSchema } from "@pluma/contracts/patient-document";
import { populateClinic } from "./populate";
import { sessionStatusSchema } from "@pluma/contracts/auth";
import { PatientLongitudinalContext } from "@pluma/contracts/realtime/encounter-api";
import { clinicalRevisionListOutputSchema } from "@pluma/contracts/revision";
import { appointmentListOutputSchema } from "@pluma/contracts/appointment";
import { createChaoticClinicVault, disposeClinicTemplates } from "./chaotic-clinic";
import { clinicRequest, startClinicServer } from "./server";

afterAll(disposeClinicTemplates);

test("a closed synthetic clinic clones independently, preserves seeded cases and opens with native authentication", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-chaotic-reopen-"));
  const independent = mkdtempSync(join(tmpdir(), "pluma-chaotic-regenerated-"));
  const first = await createChaoticClinicVault({ seed: 174 });
  try {
    const second = await createChaoticClinicVault({ seed: 174 });
    try {
      const rebuilt = await populateClinic(join(independent, "clinic.plumavault"), 174);
      const scenarios = (manifest: typeof rebuilt) =>
        manifest.patients.map(({ fullName, cpf, allergies, blockingRx, encounterIds }) => ({
          fullName,
          cpf,
          allergies,
          blockingRx,
          active: encounterIds.active.length,
          completed: encounterIds.completed.length,
        }));
      expect(scenarios(rebuilt)).toEqual(scenarios(first.manifest));
      expect(second.manifest).toEqual({ ...first.manifest, vaultPath: second.vaultPath });
      const bytes = readFileSync(first.vaultPath);
      expect(readFileSync(second.vaultPath).equals(bytes)).toBe(true);
      for (const sentinel of first.manifest.sentinels) {
        expect(bytes.includes(Buffer.from(sentinel))).toBe(false);
        expect(bytes.includes(Buffer.from(sentinel, "utf16le"))).toBe(false);
      }
      const server = await startClinicServer(first.cloneTo(directory), first.manifest);
      try {
        const send = clinicRequest(server.origin, server.cookie);
        const session = Schema.decodeUnknownSync(sessionStatusSchema)(
          await (await send("/api/session")).json(),
        );
        expect(session.user?.email).toBe(first.manifest.accounts.admin.email);
        const patients = Schema.decodeUnknownSync(NativePatientSearchResultSchema)(
          await (await send("/api/patients/search", "POST", { limit: 100 })).json(),
        );
        expect(patients.total).toBe(52);
        expect(new Set(patients.patients.map((patient) => patient.documentId)).size).toBe(52);
        const firstPatient = first.manifest.patients[0]!;
        expect(
          patients.patients.find((patient) => patient.id === firstPatient.id)?.notes,
        ).toContain(first.manifest.sentinels[0]);
        const { patientDocuments } = Schema.decodeUnknownSync(patientDocumentListOutputSchema)(
          await (await send("/api/patient-documents?patientId=" + firstPatient.id)).json(),
        );
        expect(
          await (await send("/api/patient-documents/" + patientDocuments[0]!.id + "/file")).text(),
        ).toBe(first.manifest.sentinels[2]!);
        const chart = Schema.decodeUnknownSync(PatientLongitudinalContext)(
          await (await send(`/api/patients/${firstPatient.id}/longitudinal`)).json(),
        );
        expect(chart.latestCreatinine).toMatchObject({ value: 2.1, revision: 2 });
        expect(chart.activeAllergies.map((item) => item.label).toSorted()).toEqual([
          "Amoxicilina",
          "Ibuprofeno",
        ]);
        const revisions = Schema.decodeUnknownSync(clinicalRevisionListOutputSchema)(
          await (
            await send(`/api/revisions?entityType=labResult&entityId=${chart.latestCreatinine!.id}`)
          ).json(),
        );
        expect(revisions.revisions).toHaveLength(2);
        const { appointments } = Schema.decodeUnknownSync(appointmentListOutputSchema)(
          await (await send("/api/appointments")).json(),
        );
        expect(new Set(appointments.map((a) => a.status))).toEqual(
          new Set(["scheduled", "cancelled", "no_show"]),
        );
      } finally {
        await server.close();
      }
      expect(readFileSync(first.vaultPath).equals(bytes)).toBe(true);
    } finally {
      second.dispose();
    }
  } finally {
    first.dispose();
    rmSync(independent, { recursive: true, force: true });
    rmSync(directory, { recursive: true, force: true });
  }
}, 90000);
