import { Schema } from "effect";
import {
  upsertClinicalSummaryInputSchema,
  createVitalSignsInputSchema,
} from "@pluma/contracts/clinical-summary";
import {
  createPatientSafetyEntryInputSchema,
  updatePatientSafetyEntryInputSchema,
} from "@pluma/contracts/patient-safety";
import {
  CorrectLabResultInput,
  CreateLabResultInput,
} from "@pluma/contracts/realtime/encounter-api";
import { listPatientLabTimeline, versionedLabResult } from "@pluma/projections/longitudinal";
import { newId } from "@pluma/shared/ids";
import { AppError } from "@pluma/shared/errors";
import { calculateBmi } from "@pluma/clinical-domain/payload";
import type { ClinicalContext } from "./context";
import type { NativeEncounters } from "./encounters";
export class NativeStructuredRecords {
  constructor(
    private readonly context: ClinicalContext,
    private readonly encounters: NativeEncounters,
  ) {}
  summary(patientId: string) {
    const patient = this.context.patient(patientId);
    return (
      this.context.find("clinicalSummary", patientId)?.entity ?? {
        patientId,
        activeProblems: "",
        allergies: "",
        currentMedications: "",
        relevantHistory: "",
        importantNotes: "",
        updatedAt: patient.updatedAt,
      }
    );
  }
  saveSummary(patientId: string, input: unknown) {
    const { expectedUpdatedAt, ...fields } = Schema.decodeUnknownSync(
      upsertClinicalSummaryInputSchema,
    )(input);
    const current = this.summary(patientId);
    this.context.expected(current.updatedAt, expectedUpdatedAt);
    return this.context.save(
      "clinicalSummary",
      patientId,
      { ...current, ...fields, updatedAt: this.context.now(current.updatedAt) },
      fields,
      { reason: "Atualização de resumo clínico" },
    );
  }
  vitals(patientId: string) {
    return this.context
      .list("vitalSigns", patientId)
      .map((record) => record.entity)
      .toSorted(
        (a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt) || a.id.localeCompare(b.id),
      );
  }
  createVitals(input: unknown) {
    const { expectedDraftRevision, ...data } = Schema.decodeUnknownSync(
      createVitalSignsInputSchema,
    )(input);
    const { respiratoryRateBpm, ...legacyIntent } = data;
    const intent = respiratoryRateBpm === null ? legacyIntent : data;
    const replay = this.context.replay("vitalSigns", data.requestId, intent);
    if (replay) return replay.entity;
    if (data.consultationId && expectedDraftRevision !== undefined)
      this.encounters.removeFormDraft(data.consultationId, "vitals", expectedDraftRevision);
    this.context.link(data.patientId, data.consultationId);
    const id = newId(),
      now = this.context.now();
    return this.context.save(
      "vitalSigns",
      id,
      {
        id,
        patientId: data.patientId,
        consultationId: data.consultationId,
        takenAt: data.takenAt ?? now,
        bloodPressure: data.bloodPressure,
        heartRateBpm: data.heartRateBpm,
        respiratoryRateBpm,
        weightKg: data.weightKg,
        heightCm: data.heightCm,
        bmi: calculateBmi(data.weightKg, data.heightCm),
        temperatureC: data.temperatureC,
        oxygenSaturationPercent: data.oxygenSaturationPercent,
        notes: data.notes,
        createdAt: now,
      },
      intent,
      {
        reason: "Sinais vitais registrados",
        ...(data.requestId ? { requestId: data.requestId } : {}),
      },
    );
  }
  labTimeline(patientId: string) {
    this.context.patient(patientId);
    return listPatientLabTimeline(this.context.vault, patientId);
  }
  labs(patientId: string) {
    return this.labTimeline(patientId).map(({ lab }) => lab);
  }
  createLab(patientId: string, input: unknown) {
    const {
      requestId,
      consultationId = null,
      analyte,
      value,
      unit,
      measuredAt,
    } = Schema.decodeUnknownSync(CreateLabResultInput, { onExcessProperty: "error" })(input);
    const intent = {
      patientId,
      consultationId,
      analyte,
      value,
      unit,
      ...(measuredAt && { measuredAt }),
    };
    const replay = this.context.replay("labResult", requestId, intent);
    if (replay) return { ...replay.entity, revision: replay.version };
    this.context.link(patientId, consultationId);
    const id = newId();
    this.context.save(
      "labResult",
      id,
      { ...intent, id, measuredAt: measuredAt ?? this.context.now() },
      intent,
      { reason: "Resultado laboratorial registrado", ...(requestId && { requestId }) },
    );
    return versionedLabResult(this.context.require("labResult", id));
  }
  correctLab(patientId: string, labId: string, input: unknown) {
    const { requestId, expectedRevision, analyte, value, unit, measuredAt, reason } =
      Schema.decodeUnknownSync(CorrectLabResultInput, { onExcessProperty: "error" })(input);
    const intent = {
      patientId,
      labId,
      expectedRevision,
      ...(analyte !== undefined && { analyte }),
      ...(value !== undefined && { value }),
      ...(unit !== undefined && { unit }),
      ...(measuredAt !== undefined && { measuredAt }),
      reason,
    };
    const replay = this.context.replay("labResult", requestId, intent);
    if (replay) return { ...replay.entity, revision: replay.version };
    this.context.patient(patientId);
    const { entity: current, revision } = this.context.require("labResult", labId);
    if (current.patientId !== patientId)
      throw new AppError("O exame laboratorial não pertence ao paciente informado.", 409);
    this.context.expected(revision.version, expectedRevision);
    const nextValue = value ?? current.value;
    const nextUnit = unit === undefined ? current.unit : unit;
    if (typeof nextValue === "number" && !nextUnit)
      throw new AppError("Informe a unidade do resultado numérico.");
    this.context.save(
      "labResult",
      labId,
      {
        ...current,
        analyte: analyte ?? current.analyte,
        value: nextValue,
        unit: nextUnit,
        measuredAt: measuredAt ?? current.measuredAt,
      },
      intent,
      { reason, ...(requestId && { requestId }) },
    );
    return versionedLabResult(this.context.require("labResult", labId));
  }
  safety(patientId: string) {
    return this.context
      .list("patientSafety", patientId)
      .map((record) => record.entity)
      .toSorted((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label));
  }
  createSafety(input: unknown) {
    const data = Schema.decodeUnknownSync(createPatientSafetyEntryInputSchema)(input);
    const replay = this.context.replay("patientSafety", data.requestId, data);
    if (replay) return replay.entity;
    this.context.patient(data.patientId);
    const id = newId(),
      now = this.context.now();
    return this.context.save(
      "patientSafety",
      id,
      {
        id,
        patientId: data.patientId,
        category: data.category,
        label: data.label,
        details: data.details,
        status: data.status,
        onsetDate: data.onsetDate ?? null,
        resolvedAt: data.status === "resolved" ? now : null,
        createdByUserId: this.context.actor.id,
        updatedByUserId: this.context.actor.id,
        createdAt: now,
        updatedAt: now,
      },
      data,
      {
        reason: "Item de segurança registrado",
        ...(data.requestId ? { requestId: data.requestId } : {}),
      },
    );
  }
  updateSafety(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updatePatientSafetyEntryInputSchema)(input);
    const current = this.context.require("patientSafety", id).entity;
    const changed = data.status !== undefined && data.status !== current.status;
    if (changed && (!data.statusChangeReason || data.statusChangeReason.trim().length < 5))
      throw new AppError("Informe o motivo para alterar o estado de segurança.", 400);
    const status = data.status ?? current.status,
      now = this.context.now(current.updatedAt);
    return this.context.save(
      "patientSafety",
      id,
      {
        ...current,
        category: data.category ?? current.category,
        label: data.label ?? current.label,
        details: data.details ?? current.details,
        status,
        onsetDate: data.onsetDate === undefined ? current.onsetDate : data.onsetDate,
        resolvedAt: status === "resolved" ? (current.resolvedAt ?? now) : null,
        updatedByUserId: this.context.actor.id,
        updatedAt: now,
      },
      data,
      {
        reason: changed
          ? data.statusChangeReason!
          : "Atualização de lista de segurança do paciente",
        type: "PatientSafetyEntryUpdated.v1",
      },
    );
  }
}
