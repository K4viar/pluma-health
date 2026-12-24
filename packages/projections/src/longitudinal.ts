import { clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";
import type { EncounterLabResult } from "@pluma/contracts/realtime/encounter-api";
import type { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";
import { ClinicalFactError } from "@pluma/clinical-facts/patient";
import { UuidString } from "@pluma/contracts/schema";
import { Schema } from "effect";
import type { Vault } from "@pluma/vault-store";
import { listClinicalRecords } from "./record";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";

const decodeUuid = Schema.decodeUnknownSync(UuidString);

export function versionedLabResult({ entity, revision }: ClinicalRecord<"labResult">) {
  return { ...entity, revision: revision.version };
}

type Lab = typeof EncounterLabResult.Type;

export function latestPossibleCollection(lab: Lab) {
  if (lab.measuredAt.length !== 10) return Date.parse(lab.measuredAt);
  const endOfDay = clinicDayBoundary(lab.measuredAt, "end");
  return lab.ocrSource ? Math.min(endOfDay, Date.parse(lab.ocrSource.reviewedAt)) : endOfDay;
}

export function earliestPossibleCollection(lab: Lab) {
  return lab.measuredAt.length === 10
    ? clinicDayBoundary(lab.measuredAt, "start")
    : Date.parse(lab.measuredAt);
}

export function mostRecentLab<A extends Lab>(
  labs: readonly A[],
  analyte: Lab["analyte"],
  latestCollection: (lab: A) => number = latestPossibleCollection,
) {
  const matching = labs.filter((lab) => lab.analyte === analyte);
  const last = matching.at(-1);
  if (!last) return null;
  const start = earliestPossibleCollection(last);
  if (
    matching.some(
      (other) =>
        other !== last &&
        latestCollection(other) >= start &&
        (other.value !== last.value || other.unit !== last.unit),
    )
  )
    return null;
  return last;
}

export const mostRecentCreatinine = <A extends Lab>(labs: readonly A[]) =>
  mostRecentLab(labs, "creatinine");

export function renalMeasurementDetails<A extends Lab>(
  labs: readonly A[],
  latestCollection: (lab: A) => number = latestPossibleCollection,
) {
  const creatinine = mostRecentLab(labs, "creatinine", latestCollection);
  const creatinineLabs = labs.filter((lab) => lab.analyte === "creatinine");
  const serumCreatinineMgDl =
    creatinine?.unit === "mg/dL" && typeof creatinine.value === "number" && creatinine.value > 0
      ? creatinine.value
      : undefined;
  const current = (analyte: string, units: RegExp) => {
    const lab = mostRecentLab(labs, analyte, latestCollection);
    if (!lab)
      return labs.some((entry) => entry.analyte === analyte)
        ? { value: null, lab: null, status: "inconclusive" as const }
        : { value: undefined, lab: null, status: "missing" as const };
    const start = earliestPossibleCollection(lab);
    const end = latestCollection(lab);
    if (creatinineLabs.some((entry) => earliestPossibleCollection(entry) > end))
      return { value: undefined, lab, status: "superseded" as const };
    if (
      creatinineLabs.some((entry) => {
        const latest = latestCollection(entry);
        if (latest < start) return false;
        const sameInstant =
          latest === start && earliestPossibleCollection(entry) === start && start === end;
        return !sameInstant || !creatinine;
      })
    )
      return { value: null, lab, status: "inconclusive" as const };
    const unit = lab.unit?.normalize("NFKC").replace(/\s/g, "") ?? "";
    return units.test(unit) &&
      typeof lab.value === "number" &&
      Number.isFinite(lab.value) &&
      lab.value >= 0
      ? { value: lab.value, lab, status: "documented" as const }
      : { value: null, lab, status: "inconclusive" as const };
  };
  return {
    serumCreatinineMgDl,
    egfr: current("egfr", /^ml\/min\/1[,.]73m\^?2$/iu),
    creatinineClearance: current("creatinine_clearance", /^ml\/min$/iu),
    absoluteGfr: current("absolute_gfr", /^ml\/min$/iu),
  };
}

export function renalMeasurements(labs: readonly Lab[]) {
  const { serumCreatinineMgDl, egfr, creatinineClearance, absoluteGfr } =
    renalMeasurementDetails(labs);
  return {
    serumCreatinineMgDl,
    egfrMlMin173m2: egfr.value,
    creatinineClearanceMlMin: creatinineClearance.value,
    absoluteGfrMlMin: absoluteGfr.value,
  };
}

export function listPatientLabTimeline(vault: Vault, patientId: string) {
  return listClinicalRecords(vault, "labResult", decodeUuid(patientId))
    .map((record) => {
      const lab = versionedLabResult(record);
      return { lab, latest: latestPossibleCollection(lab) };
    })
    .toSorted((a, b) => a.latest - b.latest || a.lab.id.localeCompare(b.lab.id));
}

export function listPatientLabs(vault: Vault, patientId: string) {
  return listPatientLabTimeline(vault, patientId).map(({ lab }) => lab);
}

export function listPatientCreatinine(vault: Vault, patientId: string) {
  return listPatientLabs(vault, patientId).filter(({ analyte }) => analyte === "creatinine");
}

export function versionedVitalSigns({ entity, revision }: ClinicalRecord<"vitalSigns">) {
  return { ...entity, revision: revision.version };
}

export function listPatientVitals(vault: Vault, patientId: string) {
  return listClinicalRecords(vault, "vitalSigns", decodeUuid(patientId))
    .map(versionedVitalSigns)
    .toSorted((a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt) || a.id.localeCompare(b.id));
}

export function listPatientAcceptedScores(vault: Vault, patientId: string, encounterId?: string) {
  if (encounterId !== undefined) decodeUuid(encounterId);
  return listClinicalRecords(vault, "acceptedScore", decodeUuid(patientId))
    .map(({ entity }) => entity)
    .filter((score) => encounterId === undefined || score.encounterId === encounterId)
    .toSorted(
      (a, b) =>
        Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt) || a.scoreId.localeCompare(b.scoreId),
    );
}

function encounterTranscriptRecords(vault: Vault, patientId: string, encounterId: string) {
  decodeUuid(encounterId);
  return listClinicalRecords(vault, "transcriptFinal", decodeUuid(patientId)).filter(
    ({ entity }) => entity.encounterId === encounterId,
  );
}

export function getEncounterTranscriptUncertainty(
  vault: Vault,
  patientId: string,
  encounterId: string,
  uncertaintyId: string,
) {
  let found: {
    record: ClinicalRecord<"transcriptFinal">;
    uncertainty: AcousticUncertainty;
  } | null = null;
  for (const record of encounterTranscriptRecords(vault, patientId, encounterId)) {
    for (const uncertainty of record.entity.uncertainties ?? []) {
      if (uncertainty.id !== uncertaintyId) continue;
      if (found) throw new ClinicalFactError("conflict");
      found = { record, uncertainty };
    }
  }
  return found;
}

export function listEncounterTranscriptTurns(vault: Vault, patientId: string, encounterId: string) {
  return encounterTranscriptRecords(vault, patientId, encounterId)
    .map(({ entity }) => entity)
    .toSorted(
      (a, b) =>
        Date.parse(a.recordedAt) - Date.parse(b.recordedAt) ||
        a.startedAtMs - b.startedAtMs ||
        a.sequence - b.sequence ||
        a.turnId.localeCompare(b.turnId),
    );
}

function listActiveSafetyEntries(vault: Vault, patientId: string) {
  return listClinicalRecords(vault, "patientSafety", decodeUuid(patientId))
    .map(({ entity }) => entity)
    .filter(({ status }) => status === "active");
}

export function listPatientActiveAllergies(vault: Vault, patientId: string) {
  return listActiveSafetyEntries(vault, patientId).filter(({ category }) => category === "allergy");
}

export function listPatientActiveMedications(vault: Vault, patientId: string) {
  return listActiveSafetyEntries(vault, patientId).filter(
    ({ category }) => category === "medication",
  );
}

export function getPatientLongitudinalContext(vault: Vault, patientId: string) {
  return vault.readConsistently(() => {
    const labs = listPatientLabs(vault, patientId);
    const safety = listActiveSafetyEntries(vault, patientId);
    return {
      labs,
      latestCreatinine: mostRecentCreatinine(labs),
      vitals: listPatientVitals(vault, patientId),
      activeAllergies: safety.filter(({ category }) => category === "allergy"),
      activeMedications: safety.filter(({ category }) => category === "medication"),
      acceptedScores: listPatientAcceptedScores(vault, patientId),
    };
  });
}
