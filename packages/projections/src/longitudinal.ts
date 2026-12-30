import {
  LabValue,
  disputedLabAnalytes,
  normalizeLabAnalyte,
  normalizeLabUnit,
  numericLabValue,
} from "@pluma/contracts/clinical/lab-measurement";
import { clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";
import type {
  EncounterLabResult,
  VersionedEncounterLabResult,
} from "@pluma/contracts/realtime/encounter-api";
import type { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";
import { ClinicalFactError } from "@pluma/clinical-facts/patient";
import { UuidString } from "@pluma/contracts/schema";
import { Schema } from "effect";
import type { Vault } from "@pluma/vault-store";
import { listClinicalRecords, decodeClinicalRecord, nativeClinicalRecordReducer } from "./record";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";

const decodeUuid = Schema.decodeUnknownSync(UuidString);

export function versionedLabResult({ entity, revision }: ClinicalRecord<"labResult">) {
  return { ...entity, revision: revision.version, sourceHead: revision.head };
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

const sameLabValue = Schema.toEquivalence(LabValue);

// The latest candidate is not necessarily the last inserted fact. A whole-day
// collection can overlap a precise one. Only report a winner when every
// still-possible candidate states the same observation in equivalent units.
function unambiguousLatest<A extends Lab>(
  matching: readonly A[],
  latestCollection: (lab: A) => number,
) {
  let latest: A | undefined;
  let maxStart = -Infinity;
  let maxEnd = -Infinity;
  for (const lab of matching) {
    const end = latestCollection(lab);
    const start = earliestPossibleCollection(lab);
    if (!(end >= start)) continue;
    maxStart = Math.max(start, maxStart);
    if (end > maxEnd || (end === maxEnd && latest && lab.id > latest.id)) {
      latest = lab;
      maxEnd = end;
    }
  }
  if (!latest) return null;
  const winner = latest;
  return matching.some(
    (other) =>
      latestCollection(other) >= maxStart &&
      (!sameLabValue(other.value, winner.value) ||
        normalizeLabUnit(other.unit) !== normalizeLabUnit(winner.unit)),
  )
    ? null
    : winner;
}

export function latestLabsByAnalyte<A extends Lab>(
  labs: readonly A[],
  latestCollection: (lab: A) => number = latestPossibleCollection,
) {
  const groups = new Map<string, A[]>();
  for (const lab of labs) {
    const key = normalizeLabAnalyte(lab.analyte);
    const group = groups.get(key);
    if (group) group.push(lab);
    else groups.set(key, [lab]);
  }
  return new Map(
    [...groups].map(([key, group]) => [key, unambiguousLatest(group, latestCollection)]),
  );
}

export function mostRecentLab<A extends Lab>(
  labs: readonly A[],
  analyte: Lab["analyte"],
  latestCollection: (lab: A) => number = latestPossibleCollection,
) {
  const key = normalizeLabAnalyte(analyte);
  return unambiguousLatest(
    labs.filter((lab) => normalizeLabAnalyte(lab.analyte) === key),
    latestCollection,
  );
}

export const mostRecentCreatinine = <A extends Lab>(labs: readonly A[]) =>
  mostRecentLab(labs, "creatinine");

export function renalMeasurementDetails<A extends Lab>(
  labs: readonly A[],
  latestCollection: (lab: A) => number = latestPossibleCollection,
) {
  const creatinine = mostRecentLab(labs, "creatinine", latestCollection);
  const creatinineLabs = labs.filter((lab) => normalizeLabAnalyte(lab.analyte) === "creatinine");
  const serumCreatinineMgDl =
    creatinine &&
    normalizeLabUnit(creatinine.unit) === "mg/dL" &&
    typeof creatinine.value === "number" &&
    creatinine.value > 0
      ? creatinine.value
      : undefined;
  const current = (analyte: string, unit: string) => {
    const lab = mostRecentLab(labs, analyte, latestCollection);
    if (!lab)
      return labs.some((entry) => normalizeLabAnalyte(entry.analyte) === analyte)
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
    const value = numericLabValue(lab.value);
    return normalizeLabUnit(lab.unit) === unit && value !== undefined && value >= 0
      ? { value, lab, status: "documented" as const }
      : { value: null, lab, status: "inconclusive" as const };
  };
  return {
    serumCreatinineMgDl,
    egfr: current("egfr", "mL/min/1.73 m²"),
    creatinineClearance: current("creatinine_clearance", "mL/min"),
    absoluteGfr: current("absolute_gfr", "mL/min"),
  };
}

export function renalMeasurements<A extends Lab>(
  labs: readonly A[],
  latestCollection: (lab: A) => number = latestPossibleCollection,
) {
  const { serumCreatinineMgDl, egfr, creatinineClearance, absoluteGfr } = renalMeasurementDetails(
    labs,
    latestCollection,
  );
  return {
    serumCreatinineMgDl,
    egfrMlMin173m2: egfr.value,
    creatinineClearanceMlMin: creatinineClearance.value,
    absoluteGfrMlMin: absoluteGfr.value,
  };
}

export function timedLabRecord(record: ClinicalRecord<"labResult">) {
  const lab = versionedLabResult(record);
  const end = latestPossibleCollection(lab);
  const latest = lab.measuredAt.length === 10 ? Math.min(end, Date.parse(record.recordedAt)) : end;
  return { lab, latest };
}

export function labAvailableAt({ lab, latest }: { lab: Lab; latest: number }, cutoff: number) {
  return earliestPossibleCollection(lab) <= latest && latest <= cutoff;
}

export function listPatientLabTimeline(vault: Vault, patientId: string) {
  return listClinicalRecords(vault, "labResult", decodeUuid(patientId))
    .map((record): { lab: typeof VersionedEncounterLabResult.Type; latest: number } => {
      const timed = timedLabRecord(record);
      if (!vault.readStreamConflict(record.streamId)) return timed;
      const conflict = vault.readConflictProjections(record.streamId, nativeClinicalRecordReducer);
      if (!conflict) throw new ClinicalFactError("conflict");
      const affected = new Set([normalizeLabAnalyte(record.entity.analyte)]);
      for (const { projection } of conflict.alternatives) {
        const alternative = decodeClinicalRecord(projection.value);
        if (
          alternative.kind !== "labResult" ||
          !("analyte" in alternative.entity) ||
          alternative.entity.patientId !== patientId ||
          alternative.entityId !== record.entityId
        )
          throw new ClinicalFactError("invalid-fact");
        affected.add(normalizeLabAnalyte(alternative.entity.analyte));
      }
      return {
        latest: timed.latest,
        lab: {
          ...timed.lab,
          pendingConflict: {
            analytes: [...affected].toSorted(),
            alternativeHeads: conflict.alternatives.map((a) => a.fact.contentHash).toSorted(),
          },
        },
      };
    })
    .toSorted((a, b) => a.latest - b.latest || a.lab.id.localeCompare(b.lab.id));
}

export function listPatientLabs(vault: Vault, patientId: string) {
  return listPatientLabTimeline(vault, patientId).map(({ lab }) => lab);
}

export function listPatientCreatinine(vault: Vault, patientId: string) {
  return listPatientLabs(vault, patientId).filter(
    ({ analyte }) => normalizeLabAnalyte(analyte) === "creatinine",
  );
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
    const timeline = listPatientLabTimeline(vault, patientId);
    const now = Date.now();
    const current = timeline
      .filter(
        (entry) =>
          normalizeLabAnalyte(entry.lab.analyte) === "creatinine" && labAvailableAt(entry, now),
      )
      .map(({ lab, latest }) => ({ ...lab, latest }));
    const labs = timeline.map(({ lab }) => lab);
    const latestId = disputedLabAnalytes(labs).has("creatinine")
      ? undefined
      : mostRecentLab(current, "creatinine", (entry) => entry.latest)?.id;
    const safety = listActiveSafetyEntries(vault, patientId);
    return {
      labs,
      latestCreatinine:
        latestId === undefined ? null : (labs.find((lab) => lab.id === latestId) ?? null),
      vitals: listPatientVitals(vault, patientId),
      activeAllergies: safety.filter(({ category }) => category === "allergy"),
      activeMedications: safety.filter(({ category }) => category === "medication"),
      acceptedScores: listPatientAcceptedScores(vault, patientId),
    };
  });
}
