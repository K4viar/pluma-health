import { Schema } from "effect";
import {
  AcceptedEncounterScore as AcceptedScoreSchema,
  EncounterTranscript as TranscriptSchema,
} from "@pluma/contracts/realtime/encounter-api";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preparePatientRegistration } from "@pluma/clinical-facts/patient";
import {
  prepareAcceptedScoreFact,
  prepareClinicalRecord,
  prepareTranscriptFinal,
  prepareTranscriptReview,
} from "@pluma/clinical-facts/record";
import type { AcceptedScoreFact, TranscriptFinal } from "@pluma/clinical-facts/record";
import { createVault } from "@pluma/vault-store";
import { validateNativeGraph, validateNativeVaultOnOpen } from "../src/integrity";
import { getClinicalRecord } from "../src/record";
import {
  getEncounterTranscriptUncertainty,
  getPatientLongitudinalContext,
  listEncounterTranscriptTurns,
  listPatientAcceptedScores,
  listPatientCreatinine,
  listPatientLabTimeline,
  renalMeasurements,
  mostRecentLab,
  renalMeasurementDetails,
  latestLabsByAnalyte,
} from "../src/longitudinal";
import { nativeVaultReducer } from "../src/system-audit";

const id = () => crypto.randomUUID();
const actor = { id: "synthetic-clinician", role: "clinician", name: "Médica Sintética" } as const;
const recordedAt = "2026-05-02T12:00:00Z";

test("longitudinal queries isolate patients and rebuild from scores, observations and immutable turns", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-longitudinal-"));
  try {
    const vault = await createVault(
      join(directory, "clinic.plumavault"),
      "synthetic-longitudinal-password",
    );
    try {
      const register = (name: string, documentId: string) =>
        vault.append(
          preparePatientRegistration(actor, {
            requestId: id(),
            demographics: {
              fullName: name,
              dateOfBirth: "1980-01-01",
              documentId,
              sexGender: "male",
            },
          }),
          nativeVaultReducer,
        ).scopeId;
      const patientId = register("Paciente Sintético Um", "93541134780");
      const otherPatient = register("Paciente Sintético Dois", "52998224725");
      const encounterId = id(),
        otherEncounter = id();
      const save = <K extends Parameters<typeof prepareClinicalRecord>[1]["kind"]>(
        kind: K,
        entityId: string,
        entity: Parameters<typeof prepareClinicalRecord<K>>[1]["entity"],
      ) =>
        vault.append(
          prepareClinicalRecord(actor, {
            kind,
            entityId,
            entity,
            requestId: id(),
            previous: null,
            reason: "Registro sintético",
            intent: null,
          }),
          nativeVaultReducer,
        );
      const appointmentId = id();
      save("appointment", appointmentId, {
        id: appointmentId,
        patientId,
        patientName: "Paciente Sintético Um",
        startsAt: recordedAt,
        durationMinutes: 30,
        reason: "",
        status: "scheduled",
        statusReason: "",
        notes: "",
        createdAt: recordedAt,
        updatedAt: recordedAt,
      });
      for (const [idLocal, owner] of [
        [encounterId, patientId],
        [otherEncounter, otherPatient],
      ] as const) {
        save("consultation", idLocal, {
          id: idLocal,
          patientId: owner,
          appointmentId: idLocal === encounterId ? appointmentId : null,
          status: "in_progress",
          title: "Consulta sintética",
          consultationDate: "2026-05-02",
          reasonForEncounter: "",
          assessment: "",
          plan: "",
          richTextContentJson: { type: "doc" },
          renderedHtml: "",
          createdByUserId: actor.id,
          startedAt: recordedAt,
          completedAt: null,
          createdAt: recordedAt,
          updatedAt: recordedAt,
        });
      }
      const lab = (owner: string, measuredAt: string, value: number) => {
        const labId = id();
        save("labResult", labId, {
          id: labId,
          patientId: owner,
          consultationId: null,
          analyte: "creatinine",
          value,
          unit: "mg/dL",
          measuredAt,
        });
      };
      lab(patientId, recordedAt, 1.4);
      lab(patientId, "2026-05-02T13:00:00+02:00", 1.1);
      lab(otherPatient, "2026-06-01T00:00:00Z", 9);
      // São Paulo switched to summer time that day: 23:59:59.999 is 01:59:59.999Z,
      // not the winter boundary. OCR review caps an unknown collection time earlier.
      const manual = {
        patientId: otherPatient,
        consultationId: null,
        analyte: "glucose",
        value: 90,
        unit: "mg/dL",
      };
      const reviewId = id(),
        tieId = id(),
        endId = id(),
        afterId = id();
      const reviewedAt = "2018-11-04T12:00:00Z";
      save("labResult", endId, { ...manual, id: endId, measuredAt: "2018-11-04" });
      save("labResult", afterId, { ...manual, id: afterId, measuredAt: "2018-11-05T02:00:00Z" });
      save("labResult", tieId, { ...manual, id: tieId, measuredAt: "2018-11-04T10:00:00-02:00" });
      save("labResult", reviewId, {
        ...manual,
        id: reviewId,
        measuredAt: "2018-11-04",
        ocrSource: {
          extracted: { value: 90, unit: "mg/dL", collectionDate: "2018-11-04" },
          proposalId: id(),
          rawLabel: "Glicemia",
          collectionEvidence: null,
          evidence: {
            sourceKind: "lab_result",
            sourceId: id(),
            page: 1,
            excerpt: "Glicemia sintética 90",
          },
          referenceRange: null,
          reviewedRevision: "1",
          reviewedAt,
        },
      });
      const timeline = listPatientLabTimeline(vault, otherPatient);
      expect(timeline.slice(0, 4).map((entry) => [entry.lab.id, entry.latest])).toEqual([
        ...[reviewId, tieId]
          .toSorted((a, b) => a.localeCompare(b))
          .map((labId) => [labId, Date.parse(reviewedAt)]),
        [endId, Date.parse("2018-11-05T01:59:59.999Z")],
        [afterId, Date.parse("2018-11-05T02:00:00.000Z")],
      ]);
      expect(getPatientLongitudinalContext(vault, otherPatient).labs).toEqual(
        timeline.map((entry) => entry.lab),
      );
      const vitalId = id();
      save("vitalSigns", vitalId, {
        id: vitalId,
        patientId,
        consultationId: null,
        takenAt: recordedAt,
        createdAt: recordedAt,
        bloodPressure: "110/70",
        heartRateBpm: 65,
        respiratoryRateBpm: 15,
        oxygenSaturationPercent: 98,
        weightKg: 70,
        heightCm: 175,
        bmi: 22.86,
        temperatureC: 36.5,
        notes: "",
      });
      for (const [category, status, label] of [
        ["allergy", "active", "Alergia ativa"],
        ["allergy", "resolved", "Alergia resolvida"],
        ["medication", "active", "Medicamento ativo"],
        ["medication", "inactive", "Medicamento inativo"],
      ] as const) {
        const entryId = id();
        save("patientSafety", entryId, {
          id: entryId,
          patientId,
          category,
          status,
          label,
          details: "",
          onsetDate: null,
          resolvedAt: null,
          createdByUserId: actor.id,
          updatedByUserId: null,
          createdAt: recordedAt,
          updatedAt: recordedAt,
        });
      }
      const evidence = { sourceKind: "structured_chart", sourceId: "reviewed-vitals" } as const;
      const score: AcceptedScoreFact = {
        factType: "accepted_score",
        scoreId: id(),
        patientId,
        encounterId,
        calculatorId: "synthetic",
        calculatorName: "Escore sintético",
        calculatorVersion: "1",
        inputs: {
          presence: { state: "Confirmed", value: true, evidence },
          absence: { state: "ExplicitlyDenied", evidence },
          missing: {
            state: "Missing",
            evidence: { ...evidence, sourceId: null, checkedSources: ["reviewed-vitals"] },
          },
        },
        scoreDisplay: "0",
        numericScore: 0,
        category: "base",
        severity: "low",
        interpretation: "Resultado sintético",
        engineStamp: { engine: "medcalc-lean", engineVersion: "1", computedAt: recordedAt },
        references: [],
        acceptedByClinicianId: actor.id,
        acceptedAt: recordedAt,
      };
      expect(() => prepareAcceptedScoreFact({ ...actor, role: "viewer" }, score, id())).toThrow();
      vault.append(prepareAcceptedScoreFact(actor, score, id()), nativeVaultReducer);
      vault.append(
        prepareAcceptedScoreFact(
          actor,
          {
            ...score,
            scoreId: id(),
            patientId: otherPatient,
            encounterId: otherEncounter,
          },
          id(),
        ),
        nativeVaultReducer,
      );
      const segment = { id: "primeiro-trecho", speakerId: "1", revision: 2 };
      const turn = {
        factType: "transcript_final",
        turnId: id(),
        streamId: id(),
        encounterId,
        patientId,
        sequence: 1,
        text: "Transcrição sintética",
        speaker: "unknown",
        segment,
        startedAtMs: 0,
        endedAtMs: 1000,
        diarizationReconciled: false,
        recordedAt,
      } satisfies TranscriptFinal;
      const later = {
        ...turn,
        turnId: id(),
        segment: { id: "segundo-trecho", speakerId: "2", revision: 1 },
        sequence: 2,
        startedAtMs: 500,
        endedAtMs: 2000,
      };
      const { segment: _, ...unsegmentedTurn } = turn;
      const nextRecording = {
        ...unsegmentedTurn,
        turnId: id(),
        streamId: id(),
        recordedAt: "2026-05-02T12:02:00Z",
      };
      vault.append(prepareTranscriptFinal(actor, nextRecording, id()), nativeVaultReducer);
      vault.append(prepareTranscriptFinal(actor, later, id()), nativeVaultReducer);
      expect(() => prepareTranscriptFinal(actor, { ...turn, speaker: "patient" }, id())).toThrow();
      const span = {
        id: "u_trecho_0",
        kind: "substitution",
        surfaceText: "sintética",
        alternatives: [{ text: "hipotética", supportCount: 1, beamSize: 4, deltaScore: 0.02 }],
        wordConfidence: 0.8,
        triggerReasons: ["tight_beam_tie"],
        startChar: 12,
        endChar: 21,
        startMs: 400,
        endMs: 900,
      } as const;
      const consolidated = { ...turn, uncertainties: [span] };
      const firstCommand = prepareTranscriptFinal(actor, consolidated, id());
      const original = vault.append(firstCommand, nativeVaultReducer);
      expect(vault.append(firstCommand, nativeVaultReducer)).toEqual(original);
      expect(() =>
        vault.append(prepareTranscriptFinal(actor, turn, id()), nativeVaultReducer),
      ).toThrow();
      const previous = getClinicalRecord(vault, "transcriptFinal", turn.turnId);
      if (previous === null) throw new Error("missing original transcript");
      const revised = {
        ...consolidated,
        speaker: "patient",
        diarizationReconciled: true,
      } satisfies TranscriptFinal;
      expect(() =>
        prepareTranscriptFinal(actor, { ...revised, text: "alterado" }, id(), previous),
      ).toThrow();
      expect(() =>
        prepareTranscriptFinal(
          actor,
          { ...revised, segment: { ...segment, speakerId: "2" } },
          id(),
          previous,
        ),
      ).toThrow();
      vault.append(prepareTranscriptFinal(actor, revised, id(), previous), nativeVaultReducer);
      expect(
        getEncounterTranscriptUncertainty(vault, otherPatient, encounterId, span.id),
      ).toBeNull();
      expect(
        getEncounterTranscriptUncertainty(vault, patientId, otherEncounter, span.id),
      ).toBeNull();
      const found = getEncounterTranscriptUncertainty(vault, patientId, encounterId, span.id)!;
      expect(found.record.entity.segment).toEqual(segment);
      expect(found.uncertainty).toEqual(span);
      const promoted = prepareTranscriptReview(
        actor,
        found.record,
        [{ id: span.id, promoted: true }],
        id(),
      );
      vault.append(promoted, nativeVaultReducer);
      const pending = getEncounterTranscriptUncertainty(vault, patientId, encounterId, span.id)!;
      expect(pending.uncertainty.promoted).toBe(true);
      const choice = {
        id: span.id,
        status: "replaced_with_alternative",
        chosenText: "hipotética",
        resolvedAt: "2026-05-02T12:03:00Z",
        reviewTimeMs: 1500,
      } as const;
      expect(() =>
        prepareTranscriptReview({ ...actor, role: "viewer" }, pending.record, [choice], id()),
      ).toThrow();
      expect(() =>
        prepareTranscriptReview(actor, pending.record, [{ ...choice, chosenText: "alheia" }], id()),
      ).toThrow();
      const resolved = { ...revised, uncertainties: [{ ...span, promoted: true, ...choice }] };
      for (const edit of [
        { encounterId: otherEncounter },
        { text: "Transcrição sintética revisada" },
        { segment: { ...segment, revision: segment.revision + 1 } },
        { uncertainties: [{ ...resolved.uncertainties[0]!, endMs: 950 }] },
        { uncertainties: [{ ...resolved.uncertainties[0]!, wordConfidence: 0.99 }] },
      ]) {
        expect(() =>
          prepareClinicalRecord(actor, {
            kind: "transcriptFinal",
            entityId: turn.turnId,
            entity: Schema.decodeUnknownSync(TranscriptSchema)({ ...resolved, ...edit }),
            previous: pending.record,
            type: "TranscriptReviewed.v1",
            requestId: id(),
            reason: "Revisão do áudio",
            intent: null,
          }),
        ).toThrow();
      }
      const reviewed = prepareTranscriptReview(actor, pending.record, [choice], id());
      const saved = vault.append(reviewed, nativeVaultReducer);
      expect(vault.append(reviewed, nativeVaultReducer)).toEqual(saved);
      expect(
        getEncounterTranscriptUncertainty(vault, patientId, encounterId, span.id)?.uncertainty,
      ).toEqual(resolved.uncertainties[0]);
      expect(() =>
        vault.append(
          prepareTranscriptReview(actor, pending.record, [choice], id()),
          nativeVaultReducer,
        ),
      ).toThrow();

      // Preserve old numeric facts and a new day-only bounded observation without coercion.
      const bounded = {
        ...manual,
        id: id(),
        patientId: otherPatient,
        analyte: "egfr",
        value: { kind: "censored", operator: ">", threshold: 90 } as const,
        unit: "mL/min/1.73 m²",
        measuredAt: "2026-05-02",
      };
      save("labResult", bounded.id, bounded);
      // An archived future fact is visible as history, not marked as today's latest result.
      const futureId = id();
      save("labResult", futureId, {
        ...manual,
        id: futureId,
        analyte: "creatinine",
        measuredAt: "2199-01-01T00:00:00Z",
      });
      const beforeReplay = getPatientLongitudinalContext(vault, otherPatient);
      expect(beforeReplay.labs.some((entry) => entry.id === futureId)).toBe(true);
      expect(beforeReplay.latestCreatinine?.id).not.toBe(futureId);
      expect(beforeReplay.labs.find(({ id: labId }) => labId === bounded.id)).toMatchObject(
        bounded,
      );
      expect(renalMeasurements(beforeReplay.labs).egfrMlMin173m2).not.toBe(90);
      const context = getPatientLongitudinalContext(vault, patientId);
      expect(context.labs.map(({ value }) => value)).toEqual([1.1, 1.4]);
      expect(listPatientCreatinine(vault, patientId)).toEqual(context.labs);
      expect(context.latestCreatinine?.value).toBe(1.4);
      expect(context.vitals).toMatchObject([{ respiratoryRateBpm: 15, bloodPressure: "110/70" }]);
      expect(context.activeAllergies.map(({ label }) => label)).toEqual(["Alergia ativa"]);
      expect(context.activeMedications.map(({ label }) => label)).toEqual(["Medicamento ativo"]);
      expect(context.acceptedScores).toEqual([
        Schema.decodeUnknownSync(AcceptedScoreSchema)(score),
      ]);
      expect(listPatientAcceptedScores(vault, patientId, otherEncounter)).toEqual([]);
      expect(listPatientAcceptedScores(vault, otherPatient, encounterId)).toEqual([]);
      expect(listEncounterTranscriptTurns(vault, otherPatient, encounterId)).toEqual([]);
      expect(() => getPatientLongitudinalContext(vault, "")).toThrow();
      const expectedTurns = [resolved, later, nextRecording].map((turnLocal) =>
        Schema.decodeUnknownSync(TranscriptSchema)(turnLocal),
      );
      expect(listEncounterTranscriptTurns(vault, patientId, encounterId)).toEqual(expectedTurns);
      const history = vault.readStream(original.streamId);
      expect(history.map(({ content }) => content.type)).toEqual([
        "TranscriptFinal.v1",
        "TranscriptDiarizationReconciled.v1",
        "TranscriptReviewed.v1",
        "TranscriptReviewed.v1",
      ]);
      expect(history[0]?.content.payload).toMatchObject({ entity: consolidated });
      vault.rebuildProjections(nativeVaultReducer);
      expect(getPatientLongitudinalContext(vault, patientId)).toEqual(context);
      expect(getPatientLongitudinalContext(vault, otherPatient)).toEqual(beforeReplay);
      expect(listEncounterTranscriptTurns(vault, patientId, encounterId)).toEqual(expectedTurns);
      expect(vault.readStream(original.streamId)).toEqual(history);
      validateNativeVaultOnOpen(vault);
      const reassignAppointment = (owner: string) => {
        const appointment = getClinicalRecord(vault, "appointment", appointmentId)!;
        vault.append(
          prepareClinicalRecord(actor, {
            kind: "appointment",
            entityId: appointmentId,
            entity: { ...appointment.entity, patientId: owner },
            requestId: id(),
            previous: appointment,
            reason: "Reatribuição sintética",
            intent: null,
          }),
          nativeVaultReducer,
        );
      };
      reassignAppointment(otherPatient);
      expect(() => validateNativeVaultOnOpen(vault)).toThrow("Agendamento inválido no arquivo.");
      reassignAppointment(patientId);
      validateNativeVaultOnOpen(vault);
      expect(() =>
        vault.transaction(() => {
          vault.append(
            prepareAcceptedScoreFact(
              actor,
              { ...score, scoreId: id(), patientId: otherPatient },
              id(),
            ),
            nativeVaultReducer,
          );
          validateNativeGraph(vault);
        }),
      ).toThrow("Vínculo clínico inválido no arquivo.");
    } finally {
      vault.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 15000);

test("renal measurements respect units, precise collection instants and overlapping date-only collections", () => {
  const patientId = id();
  const lab = (analyte: string, value: number, unit: string, measuredAt: string) => ({
    id: id(),
    patientId,
    consultationId: null,
    analyte,
    value,
    unit,
    measuredAt,
  });
  const scr = lab("creatinine", 3.03, "mg/dL", "2026-03-01T09:00:00-03:00");
  const indexed = lab("egfr", 90, "mL/min/1,73 m²", "2024-05-01");
  expect(renalMeasurements([indexed, scr])).toMatchObject({
    serumCreatinineMgDl: 3.03,
    egfrMlMin173m2: undefined,
  });
  expect(
    renalMeasurements([scr, { ...indexed, measuredAt: "2026-03-01T12:00:00Z" }]).egfrMlMin173m2,
  ).toBe(90);
  expect(
    renalMeasurements([
      scr,
      { ...scr, id: id(), value: 1.2 },
      { ...indexed, measuredAt: scr.measuredAt },
    ]).egfrMlMin173m2,
  ).toBeNull();
  expect(
    renalMeasurements([scr, { ...indexed, measuredAt: "2026-03-01" }]).egfrMlMin173m2,
  ).toBeNull();
  expect(
    renalMeasurements([scr, { ...indexed, measuredAt: "2026-03-02", unit: "mL/min" }])
      .egfrMlMin173m2,
  ).toBeNull();
  expect(
    renalMeasurements([
      scr,
      { ...indexed, analyte: "creatinine_clearance", measuredAt: "2026-03-02" },
    ]).creatinineClearanceMlMin,
  ).toBeNull();
  expect(
    renalMeasurements([
      scr,
      { ...indexed, measuredAt: "2026-03-02", analyte: "absolute_gfr", unit: "mL/min" },
    ]).absoluteGfrMlMin,
  ).toBe(90);
});

test("recent interval evidence is independent of insertion order, aliases and object identity", () => {
  const exact = {
    id: "first",
    patientId: id(),
    consultationId: null,
    analyte: "egfr",
    value: 70,
    unit: "mL/min/1.73 m²",
    measuredAt: "2026-11-30",
  };
  const bound = {
    ...exact,
    id: "second",
    analyte: "TFGe",
    value: { kind: "censored", operator: "<", threshold: 5 } as const,
    measuredAt: "2026-12-01",
  };
  const duplicate = { ...bound, id: "third", value: { ...bound.value }, unit: "ml/min/1,73 m2" };
  for (const ordered of [
    [exact, bound, duplicate],
    [bound, duplicate, exact],
    [duplicate, exact, bound],
  ]) {
    const reader = renalMeasurementDetails(ordered);
    expect(reader.egfr).toMatchObject({ status: "inconclusive", value: null });
    expect(mostRecentLab(ordered, "egfr")?.value).toEqual(bound.value);
    expect(latestLabsByAnalyte(ordered).get("egfr")?.id).toBe(duplicate.id);
    expect(latestLabsByAnalyte(ordered).size).toBe(1);
  }
  const conflict = { ...bound, id: "fourth", value: 5, measuredAt: "2026-12-02T01:00:00Z" };
  expect(mostRecentLab([bound, conflict], "TFGe")).toBeNull();
  expect(renalMeasurementDetails([exact, bound, conflict]).egfr.value).toBeNull();
  expect(renalMeasurementDetails([exact, { ...bound, value: 0 }]).egfr.value).toBe(0);
  expect(
    renalMeasurementDetails([exact, { ...bound, value: 5, unit: "ML/min/1.73 m²" }]).egfr.value,
  ).toBeNull();
  const qualitative = { ...bound, value: { kind: "qualitative" as const, text: "Inconclusivo" } };
  expect(
    mostRecentLab(
      [qualitative, { ...qualitative, id: "other", value: { ...qualitative.value } }],
      "egfr",
    )?.value,
  ).toEqual(qualitative.value);
});
