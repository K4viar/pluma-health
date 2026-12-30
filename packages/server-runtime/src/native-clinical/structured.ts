import { confirmedCourse, requireUnconflicted } from "./care-plan";
import { Schema, Struct } from "effect";
import {
  upsertClinicalSummaryInputSchema,
  createVitalSignsInputSchema,
  correctVitalSignsInputSchema,
} from "@pluma/contracts/clinical-summary";
import {
  createPatientSafetyEntryInputSchema,
  updatePatientSafetyEntryInputSchema,
  reviewPatientSafetyInputSchema,
} from "@pluma/contracts/patient-safety";
import {
  CorrectLabResultInput,
  CreateLabResultInput,
} from "@pluma/contracts/realtime/encounter-api";
import { validateLabMeasurement } from "@pluma/clinical-domain/lab-measurement";
import { clinicDate } from "@pluma/clinical-domain/clinic-calendar";
import {
  versionedVitalSigns,
  listPatientLabTimeline,
  versionedLabResult,
} from "@pluma/projections/longitudinal";
import { newId } from "@pluma/shared/ids";
import { AppError } from "@pluma/shared/errors";
import { calculateBmi } from "@pluma/clinical-domain/payload";
import type { ClinicalContext } from "./context";
import type { NativeEncounters } from "./encounters";
import { safetyChart } from "./safety-chart";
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
    const updatedAt = this.context.now(current.updatedAt);
    const revisions = { ...current.safetyNarrativeRevisions };
    if (fields.allergies !== undefined && fields.allergies !== current.allergies)
      revisions.allergy = updatedAt;
    if (
      fields.currentMedications !== undefined &&
      fields.currentMedications !== current.currentMedications
    )
      revisions.medication = updatedAt;
    return this.context.save(
      "clinicalSummary",
      patientId,
      { ...current, ...fields, safetyNarrativeRevisions: revisions, updatedAt },
      fields,
      { reason: "Atualização de resumo clínico" },
    );
  }
  vitals(patientId: string) {
    return this.context
      .list("vitalSigns", patientId)
      .map(versionedVitalSigns)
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
    if (replay) return { ...replay.entity, revision: replay.version };
    this.encounters.linkFormSubmission(
      data.patientId,
      data.consultationId,
      "vitals",
      expectedDraftRevision,
    );
    const id = newId(),
      now = this.context.now();
    this.context.save(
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
    return versionedVitalSigns(this.context.require("vitalSigns", id));
  }
  correctVitals(patientId: string, id: string, input: unknown) {
    const { expectedRevision, requestId, reason, ...patch } = Schema.decodeUnknownSync(
      correctVitalSignsInputSchema,
      { onExcessProperty: "error" },
    )(input);
    const intent = { patientId, id, expectedRevision, reason, patch };
    const replay = this.context.replay("vitalSigns", requestId, intent);
    if (replay) return { ...replay.entity, revision: replay.version };
    const patient = this.context.patient(patientId);
    const { entity: current, revision } = this.context.require("vitalSigns", id);
    if (current.patientId !== patientId)
      throw new AppError("A aferição não pertence ao paciente informado.", 409);
    this.context.expected(revision.version, expectedRevision);
    if (
      patch.takenAt &&
      (Date.parse(patch.takenAt) > Date.now() || clinicDate(patch.takenAt) < patient.dateOfBirth)
    )
      throw new AppError("A data da aferição não pode ser futura nem anterior ao nascimento.");
    const changed = Struct.keys(patch).some((field) =>
      field === "takenAt"
        ? Date.parse(patch.takenAt!) !== Date.parse(current.takenAt)
        : patch[field] !== (current[field] ?? null),
    );
    if (!changed) throw new AppError("A aferição já contém os valores informados.");
    const next = { ...current, ...patch };
    if (
      !next.bloodPressure.trim() &&
      !next.notes.trim() &&
      [
        next.weightKg,
        next.heightCm,
        next.temperatureC,
        next.heartRateBpm,
        next.respiratoryRateBpm,
        next.oxygenSaturationPercent,
      ].every((v) => v == null)
    )
      throw new AppError("Uma aferição não pode ficar vazia.");
    this.context.save(
      "vitalSigns",
      id,
      {
        ...next,
        bmi:
          next.weightKg === current.weightKg && next.heightCm === current.heightCm
            ? current.bmi
            : calculateBmi(next.weightKg, next.heightCm),
      },
      intent,
      { reason, requestId, type: "VitalSignsCorrected.v1" },
    );
    return versionedVitalSigns(this.context.require("vitalSigns", id));
  }
  labTimeline(patientId: string) {
    this.context.patient(patientId);
    return listPatientLabTimeline(this.context.vault, patientId);
  }
  labs(patientId: string) {
    return this.labTimeline(patientId).map(({ lab }) => lab);
  }
  private checkLabStreams(patientId: string, consultationId: string | null, labStreamId?: string) {
    const streams = [patientId, ...(labStreamId ? [labStreamId] : [])];
    if (consultationId) {
      const visit = this.context.require("consultation", consultationId);
      if (visit.entity.patientId !== patientId)
        throw new AppError("O atendimento não pertence ao paciente informado.", 409);
      if (!labStreamId && visit.entity.status !== "in_progress")
        throw new AppError("Não é possível adicionar um exame a um atendimento concluído.", 409);
      streams.push(visit.streamId);
    }
    if (streams.some((id) => this.context.vault.readStreamConflict(id)))
      throw new AppError(
        "Há um conflito de versões. Revise o prontuário antes de registrar o exame.",
        409,
      );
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
    const replay = this.context.replayLab(requestId, intent);
    if (replay) return replay;
    const patient = this.context.patient(patientId);
    this.checkLabStreams(patientId, consultationId);
    const now = new Date(this.context.now());
    const measurement = validateLabMeasurement(
      { analyte, value, unit, measuredAt: measuredAt ?? now.toISOString() },
      { now, dateOfBirth: patient.dateOfBirth },
    );
    const id = newId();
    this.context.save("labResult", id, { patientId, consultationId, id, ...measurement }, intent, {
      reason: "Resultado laboratorial registrado",
      ...(requestId && { requestId }),
    });
    return versionedLabResult(this.context.require("labResult", id));
  }
  correctLab(patientId: string, labId: string, input: unknown) {
    const {
      requestId,
      expectedRevision,
      expectedSourceHead,
      analyte,
      value,
      unit,
      measuredAt,
      reason,
    } = Schema.decodeUnknownSync(CorrectLabResultInput, { onExcessProperty: "error" })(input);
    const intent = {
      patientId,
      labId,
      expectedRevision,
      ...(expectedSourceHead !== undefined && { expectedSourceHead }),
      ...(analyte !== undefined && { analyte }),
      ...(value !== undefined && { value }),
      ...(unit !== undefined && { unit }),
      ...(measuredAt !== undefined && { measuredAt }),
      reason,
    };
    const replay = this.context.replayLab(requestId, intent);
    if (replay) return replay;
    const patient = this.context.patient(patientId);
    const { entity: current, revision, streamId } = this.context.require("labResult", labId);
    if (current.patientId !== patientId)
      throw new AppError("O exame laboratorial não pertence ao paciente informado.", 409);
    this.context.expected(revision.version, expectedRevision);
    this.checkLabStreams(patientId, current.consultationId, streamId);
    if (!expectedSourceHead || expectedSourceHead !== revision.head)
      throw new AppError("A versão do exame mudou. Recarregue o histórico antes de corrigir.", 409);
    const measurement = validateLabMeasurement(
      {
        analyte: analyte ?? current.analyte,
        value: value ?? current.value,
        unit: unit === undefined ? current.unit : unit,
        measuredAt: measuredAt ?? current.measuredAt,
      },
      { now: new Date(this.context.now()), dateOfBirth: patient.dateOfBirth },
    );
    this.context.save(
      "labResult",
      labId,
      {
        ...current,
        ...(analyte !== undefined && { analyte: measurement.analyte }),
        ...(value !== undefined && { value: measurement.value }),
        ...(unit !== undefined && { unit: measurement.unit }),
        ...(measuredAt !== undefined && { measuredAt: measurement.measuredAt }),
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
  safetyChart(patientId: string) {
    return safetyChart(this.context, patientId);
  }
  reviewSafety(patientId: string, input: unknown) {
    const { requestId, ...data } = Schema.decodeUnknownSync(reviewPatientSafetyInputSchema, {
      onExcessProperty: "error",
    })(input);
    const intent = { patientId, operation: "reviewSafety", ...data };
    const replay = this.context.replay("clinicalSummary", requestId, intent);
    if (replay) return replay.entity;
    const review = this.safetyChart(patientId).reviews.find((r) => r.category === data.category);
    if (!review) throw new AppError("Categoria de conciliação desconhecida.");
    if (review.conflicted)
      throw new AppError("Resolva os conflitos de segurança antes de conciliar.", 409);
    this.context.expected(review.revision, data.expectedRevision);
    if ((data.disposition === "active_list") !== review.hasActive)
      throw new AppError("A confirmação não corresponde aos itens ativos desta categoria.", 409);
    const current = this.summary(patientId);
    const reviewedAt = this.context.now(current.updatedAt);
    const record = {
      revision: review.revision,
      disposition: data.disposition,
      reviewedAt,
      reviewedBy: this.context.actor.id,
    };
    const name = data.category === "allergy" ? "Alergias" : "Medicações";
    return this.context.save(
      "clinicalSummary",
      patientId,
      {
        ...current,
        updatedAt: reviewedAt,
        safetyReviews: { ...current.safetyReviews, [data.category]: record },
      },
      intent,
      {
        requestId,
        reason:
          name +
          (review.hasActive ? ": lista ativa conciliada" : ": ausência conhecida confirmada"),
      },
    );
  }
  createSafety(input: unknown) {
    const data = Schema.decodeUnknownSync(createPatientSafetyEntryInputSchema)(input);
    const replay = this.context.replay("patientSafety", data.requestId, data);
    if (replay) return replay.entity;
    this.context.patient(data.patientId);
    const id = newId(),
      now = this.context.now();
    if (data.course && data.category !== "problem" && data.category !== "medication")
      throw new AppError("Evolução estruturada só se aplica a problemas e medicamentos.");
    if (
      data.course &&
      data.onsetDate !== undefined &&
      data.onsetDate !== data.course.effectiveStartDate
    )
      throw new AppError("A data de início diverge da evolução revisada.");
    const course =
      data.course &&
      confirmedCourse(
        this.context,
        data.patientId,
        data.course,
        data.status,
        data.changeReason ?? "Registro inicial",
        now,
      );
    return this.context.save(
      "patientSafety",
      id,
      {
        id,
        patientId: data.patientId,
        ...(course && { course }),
        category: data.category,
        label: data.label,
        details: data.details,
        status: data.status,
        onsetDate: course?.effectiveStartDate ?? data.onsetDate ?? null,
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
    const { requestId, expectedUpdatedAt, ...data } = Schema.decodeUnknownSync(
      updatePatientSafetyEntryInputSchema,
      { onExcessProperty: "error" },
    )(input);
    const intent = { operation: "updateSafety", id, expectedUpdatedAt, ...data };
    const replay = this.context.replay("patientSafety", requestId, intent);
    if (replay) return replay.entity;
    const record = this.context.require("patientSafety", id),
      current = record.entity;
    requireUnconflicted(this.context, record.streamId);
    if (data.expectedSourceHead)
      this.context.expected(record.revision.head, data.expectedSourceHead);
    this.context.expected(current.updatedAt, expectedUpdatedAt);
    const changed = data.status !== undefined && data.status !== current.status;
    if (changed && (!data.statusChangeReason || data.statusChangeReason.trim().length < 5))
      throw new AppError("Informe o motivo para alterar o estado de segurança.", 400);
    const status = data.status ?? current.status,
      now = this.context.now(current.updatedAt);
    const category = data.category ?? current.category;
    if (current.category === "problem" && category !== "problem") {
      const profile = this.context.find("patientExtended", current.patientId);
      if (profile) {
        requireUnconflicted(this.context, profile.streamId);
        if (profile.entity.careInterventions?.some((item) => item.problemId === current.id))
          throw new AppError(
            "Desvincule as intervenções antes de reclassificar este problema.",
            409,
          );
      }
    }
    if (data.course && category !== "problem" && category !== "medication")
      throw new AppError("Evolução estruturada só se aplica a problemas e medicamentos.");
    if (
      data.course &&
      (!data.expectedSourceHead || !(data.changeReason || data.statusChangeReason))
    )
      throw new AppError("Confirme a versão e o motivo da revisão longitudinal.");
    if (
      data.course &&
      data.onsetDate !== undefined &&
      data.onsetDate !== data.course.effectiveStartDate
    )
      throw new AppError("A data de início diverge da evolução revisada.");
    if (
      current.course &&
      !data.course &&
      category === current.category &&
      ((status === "active" && current.course.effectiveEndDate) ||
        (data.onsetDate !== undefined && data.onsetDate !== current.onsetDate))
    )
      throw new AppError("Revise as datas efetivas da evolução antes de alterar o registro.");
    const { course: priorCourse, ...fields } = current;
    const course = data.course
      ? confirmedCourse(
          this.context,
          current.patientId,
          data.course,
          status,
          data.changeReason ?? data.statusChangeReason!,
          now,
        )
      : category === current.category
        ? priorCourse
        : undefined;
    return this.context.save(
      "patientSafety",
      id,
      {
        ...fields,
        ...(course && { course }),
        ...(data.category &&
          data.category !== current.category &&
          (current.category === "allergy" || current.category === "medication") && {
            exitedSafetyCategories: { ...current.exitedSafetyCategories, [current.category]: now },
          }),
        category: data.category ?? current.category,
        label: data.label ?? current.label,
        details: data.details ?? current.details,
        status,
        onsetDate: data.course
          ? data.course.effectiveStartDate
          : data.onsetDate === undefined
            ? current.onsetDate
            : data.onsetDate,
        resolvedAt: status === "resolved" ? (current.resolvedAt ?? now) : null,
        updatedByUserId: this.context.actor.id,
        updatedAt: now,
      },
      intent,
      {
        requestId,
        reason: changed
          ? data.statusChangeReason!
          : (data.changeReason ?? "Atualização de lista de segurança do paciente"),
        type: "PatientSafetyEntryUpdated.v1",
      },
    );
  }
}
