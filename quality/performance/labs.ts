// Run with bun quality/performance/labs.ts. All facts and vaults here are synthetic.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createVault } from "../../packages/vault-store/src";
import { preparePatientRegistration } from "../../packages/clinical-facts/src/patient";
import { prepareClinicalRecord } from "../../packages/clinical-facts/src/record";
import { nativeVaultReducer } from "../../packages/projections/src/system-audit";
import { listPatientLabs } from "../../packages/projections/src/longitudinal";
import { latestMeasurements } from "../../apps/web/src/features/patient-detail/overview-data";

function sample(read: () => readonly unknown[]) {
  const count = read().length;
  const times = Array.from({ length: 20 }, () => {
    const start = performance.now();
    if (read().length !== count) throw new Error("Inconsistent synthetic result");
    return performance.now() - start;
  }).toSorted((a, b) => a - b);
  return { count, p50Ms: times[9], p95Ms: times[18] };
}

const dir = mkdtempSync(join(tmpdir(), "pluma-lab-profile-"));
try {
  const vault = await createVault(join(dir, "synthetic.plumavault"), crypto.randomUUID());
  try {
    const actor = { id: "synthetic-performance", role: "clinician", name: "Sintético" } as const;
    const patientId = vault.append(
      preparePatientRegistration(actor, {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente Sintético",
          documentId: "52998224725",
          dateOfBirth: "1980-01-01",
          sexGender: "male",
        },
      }),
      nativeVaultReducer,
    ).scopeId;
    vault.transaction(() => {
      for (let i = 0; i < 1000; i++) {
        const id = crypto.randomUUID();
        const instant = new Date(Date.UTC(2023, 0, 1 + ((i * 317) % 730), i % 24)).toISOString();
        const entity = {
          id,
          patientId,
          consultationId: null,
          analyte: "sintetico-" + (i % 20),
          unit: "mg/dL",
          value: 1 + (i % 17),
          measuredAt: i % 4 ? instant.slice(0, 10) : instant,
        };
        vault.append(
          prepareClinicalRecord(actor, {
            kind: "labResult",
            entityId: id,
            entity,
            previous: null,
            intent: null,
            requestId: crypto.randomUUID(),
            reason: "Medição sintética",
          }),
          nativeVaultReducer,
        );
      }
    });
    const read = () => listPatientLabs(vault, patientId);
    const rows = read();
    console.log(
      JSON.stringify({
        projection: sample(read),
        webPreview: sample(() => latestMeasurements(rows)),
      }),
    );
  } finally {
    vault.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
