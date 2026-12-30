import { countClinicalTemplateFields } from "@pluma/shared/rich-text";
import { clinicDate } from "@pluma/clinical-domain/clinic-calendar";
import { Schema } from "effect";
import {
  consultationAllowsAi,
  startConsultationInputSchema,
  updateConsultationInputSchema,
  completeConsultationInputSchema,
  reopenConsultationInputSchema,
  saveEncounterDraftInputSchema,
  saveClinicalFormDraftInputSchema,
} from "@pluma/contracts/consultation";
import type { ClinicalFormDraftType, Consultation } from "@pluma/contracts/consultation";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import { renderRichTextToHtml, withRenderedHtml } from "@pluma/clinical-domain/payload";
import { structureOnlyTemplate } from "./template-catalog";
import { NativeLibrary } from "./library";
import type { ClinicalContext } from "./context";
export function requireEncounterAi(encounter: Consultation, expectedChoiceAt?: string | null) {
  if (encounter.status !== "in_progress")
    throw new AppError("O atendimento já foi concluído.", 409);
  if (!consultationAllowsAi(encounter.aiPreference))
    throw new AppError("Este atendimento está no modo sem IA.", 409);
  const choiceAt = encounter.aiPreferenceRecordedAt ?? null;
  if (expectedChoiceAt !== undefined && choiceAt !== expectedChoiceAt)
    throw new AppError("A escolha de uso da IA mudou. Inicie uma nova operação.", 409);
  return choiceAt;
}
const newestEncounterFirst = (a: Consultation, b: Consultation) =>
  b.consultationDate.localeCompare(a.consultationDate) || b.updatedAt.localeCompare(a.updatedAt);

export class NativeEncounters {
  constructor(private readonly context: ClinicalContext) {}
  list(patientId: string, status?: string) {
    return this.context
      .list("consultation", patientId)
      .filter(({ entity }) => !status || entity.status === status)
      .map(({ entity, revision }) => ({ ...withRenderedHtml(entity), sourceHead: revision.head }))
      .toSorted(newestEncounterFirst);
  }
  get(id: string) {
    return withRenderedHtml(this.context.require("consultation", id).entity);
  }
  view(id: string) {
    const record = this.context.require("consultation", id);
    return { ...withRenderedHtml(record.entity), sourceHead: record.revision.head };
  }
  signingSnapshot(id: string) {
    const record = this.context.require("consultation", id);
    const encounter = record.entity;
    if (
      encounter.status !== "completed" ||
      !encounter.completedAt ||
      countClinicalTemplateFields(encounter.richTextContentJson)
    )
      throw new AppError("Conclua e revise o atendimento antes de assinar.", 409);
    if (record.actor.id !== this.context.actor.id)
      throw new AppError("O médico que concluiu esta versão deve assiná-la.", 403);
    const prior = this.context
      .list("patientDocument", encounter.patientId)
      .map(({ entity }) => entity.signedPdf)
      .filter((pdf) => pdf?.sourceKind === "consultation" && pdf.sourceId === id)
      .toSorted((a, b) => b!.verifiedAt.localeCompare(a!.verifiedAt))[0];
    return {
      encounter,
      head: record.revision.head,
      ...(prior
        ? { previousSignedPdfSha256: prior.sha256, previousSourceHead: prior.sourceHead }
        : {}),
    };
  }
  start(input: unknown): Consultation {
    this.context.writePermission();
    const data = Schema.decodeUnknownSync(startConsultationInputSchema)(input);
    const patient = this.context.patient(data.patientId);
    const appointment = data.appointmentId
      ? this.context.require("appointment", data.appointmentId).entity
      : null;
    if (
      appointment &&
      (!appointment.patientId ||
        appointment.patientId !== data.patientId ||
        ["completed", "cancelled", "no_show"].includes(appointment.status))
    )
      throw new AppError("Agendamento indisponível ou vinculado a outro paciente.", 409);
    // Preserve the same first match as the sorted public list, without
    // rendering a patient's entire note history to inspect status and linkage.
    let existing: Consultation | undefined;
    let hasActive = false;
    for (const { entity } of this.context.list("consultation", data.patientId)) {
      const active = entity.status === "in_progress";
      if (active) hasActive = true;
      const matches = data.appointmentId ? entity.appointmentId === data.appointmentId : active;
      if (matches && (!existing || newestEncounterFirst(entity, existing) < 0)) existing = entity;
    }
    if (existing) return withRenderedHtml(existing);
    if (hasActive) throw new AppError("Conclua o atendimento ativo antes de iniciar outro.", 409);
    const library = new NativeLibrary(this.context);
    const template =
      data.templateId === undefined
        ? library
            .listTemplates()
            .find(
              (item) =>
                item.isDefault &&
                !!item.contentRevision &&
                !item.purposeTemplate &&
                (!item.workflow || item.workflow.kind === "evolution") &&
                structureOnlyTemplate(item.contentJson) &&
                (!item.workflow ||
                  !item.workflow.visitTypes.length ||
                  (!!data.visitType && item.workflow.visitTypes.includes(data.visitType))),
            )
        : data.templateId
          ? library.getTemplate(data.templateId)
          : undefined;
    if (
      template?.purposeTemplate ||
      (template?.workflow &&
        (template.workflow.kind !== "evolution" ||
          (template.workflow.visitTypes.length > 0 &&
            (!data.visitType || !template.workflow.visitTypes.includes(data.visitType)))))
    )
      throw new AppError(
        "Use o formulário correspondente ao documento estruturado, não a evolução.",
        400,
      );
    if (
      data.expectedTemplateContentRevision &&
      (!data.templateId || data.expectedTemplateContentRevision !== template?.contentRevision)
    )
      throw new AppError("O modelo mudou. Confira o conteúdo novamente.", 409);
    if (
      data.templateId &&
      template &&
      !structureOnlyTemplate(template.contentJson) &&
      !data.expectedTemplateContentRevision
    )
      throw new AppError("Confira a revisão exata do modelo antes de aplicar texto clínico.", 409);
    const richTextContentJson = template?.contentJson ?? {
      type: "doc",
      content: [{ type: "paragraph" }],
    };
    const now = this.context.now();
    const consultationDate = clinicDate(now);
    this.checkBirthDate(consultationDate, patient.dateOfBirth);
    const id = newId();
    const result = this.context.save(
      "consultation",
      id,
      {
        id,
        patientId: data.patientId,
        appointmentId: data.appointmentId,
        status: "in_progress",
        ...(data.aiPreference !== undefined && {
          aiPreference: data.aiPreference,
          aiPreferenceRecordedAt: now,
          aiPreferenceRecordedByUserId: this.context.actor.id,
        }),
        title: data.title?.trim() || appointment?.reason.trim() || "Atendimento",
        consultationDate,
        reasonForEncounter: appointment?.reason.trim() || "",
        assessment: "",
        plan: "",
        richTextContentJson,
        renderedHtml: renderRichTextToHtml(richTextContentJson),
        modality: data.modality ?? appointment?.modality ?? "in_person",
        backgroundContext: data.backgroundContext ?? "",
        ...(data.visitType && { visitType: data.visitType }),
        templateId: template?.id ?? null,
        createdByUserId: this.context.actor.id,
        startedAt: now,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      },
      data,
      {
        reason:
          data.aiPreference === undefined
            ? "Atendimento iniciado"
            : "Atendimento iniciado com escolha sobre IA registrada",
      },
    );
    if (template) library.recordTemplateUse(template.id);
    if (appointment)
      this.context.save(
        "appointment",
        appointment.id,
        {
          ...appointment,
          status: "in_progress",
          updatedAt: this.context.now(appointment.updatedAt),
        },
        { consultationId: id },
        { reason: "Atendimento iniciado", type: "AppointmentStarted.v1" },
      );
    return result;
  }
  private checkBirthDate(consultationDate: string, dateOfBirth: string) {
    if (consultationDate < dateOfBirth)
      throw new AppError("A data do atendimento não pode anteceder o nascimento.", 400);
  }
  update(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateConsultationInputSchema)(input);
    const current = this.get(id);
    this.context.expected(current.updatedAt, data.expectedUpdatedAt);
    if (
      current.status === "completed" &&
      Object.keys(data).some((key) => key !== "title" && key !== "expectedUpdatedAt")
    )
      throw new AppError(
        "Reabra o atendimento com justificativa antes de alterar a evolução.",
        409,
      );
    const consultationDate = data.consultationDate ?? current.consultationDate;
    this.checkBirthDate(consultationDate, this.context.patient(current.patientId).dateOfBirth);
    const { yjsSnapshotBlobId, clinicalReview, ...fields } = current;
    const dateChanged = consultationDate !== current.consultationDate;
    const currentReview = dateChanged ? undefined : clinicalReview;
    if (
      (data.clinicalReviewDate !== undefined && data.clinicalReviewDate !== consultationDate) ||
      (dateChanged &&
        Object.values(data.clinicalReview ?? {}).some((value) => value !== "unknown") &&
        data.clinicalReviewDate !== consultationDate)
    ) {
      throw new AppError("Confirme a revisão clínica para a nova data do atendimento.", 409);
    }
    const richTextContentJson = data.richTextContentJson ?? current.richTextContentJson;
    const changedAiPreference =
      data.aiPreference !== undefined && data.aiPreference !== current.aiPreference;
    const updatedAt = this.context.now(current.updatedAt);
    const result = this.context.save(
      "consultation",
      id,
      {
        ...fields,
        ...(!data.richTextContentJson && yjsSnapshotBlobId && { yjsSnapshotBlobId }),
        title: data.title ?? current.title,
        consultationDate,
        ...((currentReview || data.clinicalReview) && {
          clinicalReview: { ...currentReview, ...data.clinicalReview },
        }),
        ...(changedAiPreference && {
          aiPreference: data.aiPreference,
          aiPreferenceRecordedAt: updatedAt,
          aiPreferenceRecordedByUserId: this.context.actor.id,
        }),
        ...(data.aiDecisionSupportNote !== undefined && {
          aiDecisionSupportNote: data.aiDecisionSupportNote.trim(),
        }),
        reasonForEncounter: data.reasonForEncounter ?? current.reasonForEncounter,
        assessment: data.assessment ?? current.assessment,
        plan: data.plan ?? current.plan,
        richTextContentJson,
        renderedHtml: renderRichTextToHtml(richTextContentJson),
        modality: data.modality ?? current.modality,
        backgroundContext: data.backgroundContext ?? current.backgroundContext,
        ...(data.visitType !== undefined && { visitType: data.visitType }),
        templateId: data.templateId === undefined ? current.templateId : data.templateId,
        updatedAt,
      },
      data,
      {
        reason: changedAiPreference
          ? "Escolha sobre IA registrada no atendimento"
          : data.aiDecisionSupportNote !== undefined
            ? "Apoio de IA à decisão registrado no atendimento"
            : "Atualização de atendimento",
        type: "ConsultationUpdated.v1",
      },
    );
    if (data.expectedDraftRevision !== undefined) this.removeDraft(id, data.expectedDraftRevision);
    return result;
  }
  complete(id: string, input: unknown) {
    const { expectedUpdatedAt } = Schema.decodeUnknownSync(completeConsultationInputSchema)(input);
    const current = this.get(id);
    this.context.writePermission();
    if (current.status === "completed") return current;
    this.context.expected(current.updatedAt, expectedUpdatedAt);
    if (countClinicalTemplateFields(current.richTextContentJson))
      throw new AppError(
        "Preencha ou remova os campos IA pendentes antes de concluir o atendimento.",
        400,
      );
    const missing = [
      [current.reasonForEncounter, "motivo"],
      [current.assessment, "avaliação"],
      [current.plan, "conduta"],
    ]
      .filter(([value]) => !value!.trim())
      .map(([, label]) => label);
    if (missing.length)
      throw new AppError("Preencha antes de concluir: " + missing.join(", "), 400);
    const now = this.context.now(current.updatedAt);
    const result = this.context.save(
      "consultation",
      id,
      { ...current, status: "completed", completedAt: now, updatedAt: now },
      { id },
      { reason: "Atendimento concluído", type: "ConsultationCompleted.v1" },
    );
    if (current.appointmentId) {
      const appointment = this.context.require("appointment", current.appointmentId).entity;
      this.context.save(
        "appointment",
        appointment.id,
        { ...appointment, status: "completed", updatedAt: this.context.now(appointment.updatedAt) },
        { consultationId: id },
        { reason: "Atendimento concluído", type: "AppointmentCompleted.v1" },
      );
    }
    return result;
  }
  reopen(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(reopenConsultationInputSchema)(input);
    const current = this.get(id);
    this.context.writePermission();
    // Check the submitted revision before accepting a repeated request. A
    // discarded response must not reopen a newer completed version.
    this.context.expected(current.updatedAt, data.expectedUpdatedAt);
    if (current.status === "in_progress") return current;
    if (
      this.context
        .list("consultation", current.patientId)
        .some(({ entity }) => entity.status === "in_progress" && entity.id !== id)
    )
      throw new AppError("Conclua o atendimento ativo antes de reabrir este.", 409);
    const { aiPreference, aiPreferenceRecordedAt, aiPreferenceRecordedByUserId, ...previous } =
      current;
    // Reopening never restores a grant that was valid before closure.
    // Preserve refusal/manual mode; a new explicit informed choice is required for AI.
    const result = this.context.save(
      "consultation",
      id,
      {
        ...previous,
        ...(aiPreference !== "informed" && {
          ...(aiPreference !== undefined && { aiPreference }),
          ...(aiPreferenceRecordedAt !== undefined && { aiPreferenceRecordedAt }),
          ...(aiPreferenceRecordedByUserId !== undefined && { aiPreferenceRecordedByUserId }),
        }),
        status: "in_progress",
        completedAt: null,
        updatedAt: this.context.now(current.updatedAt),
      },
      data,
      { reason: "Atendimento reaberto: " + data.reason, type: "ConsultationReopened.v1" },
    );
    if (current.appointmentId) {
      const appointment = this.context.require("appointment", current.appointmentId).entity;
      this.context.save(
        "appointment",
        appointment.id,
        {
          ...appointment,
          status: "in_progress",
          updatedAt: this.context.now(appointment.updatedAt),
        },
        { consultationId: id, ...data },
        { reason: data.reason, type: "AppointmentStarted.v1" },
      );
    }
    return result;
  }
  draftRecord(id: string) {
    const encounter = this.get(id);
    return (
      this.context
        .list("encounterDraft", encounter.patientId)
        .find(
          (record) =>
            record.entity.consultationId === id &&
            record.entity.authorUserId === this.context.actor.id,
        ) ?? null
    );
  }
  getDraft(id: string) {
    const record = this.draftRecord(id);
    return record ? { ...record.entity, revision: record.revision.factId } : null;
  }
  saveDraft(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(saveEncounterDraftInputSchema)(input);
    const encounter = this.get(id);
    if (encounter.status !== "in_progress")
      throw new AppError("Somente atendimentos em andamento aceitam rascunhos.", 409);
    const current = this.draftRecord(id);
    this.context.expected(current?.revision.factId ?? null, data.expectedRevision);
    const { expectedRevision: _, ...fields } = data;
    const draftId = current?.entityId ?? newId();
    const saved = this.context.save(
      "encounterDraft",
      draftId,
      {
        consultationId: id,
        patientId: encounter.patientId,
        authorUserId: this.context.actor.id,
        ...fields,
        revision: (current?.entity.revision ?? 0) + 1,
        updatedAt: this.context.now(current?.entity.updatedAt),
      },
      data,
      { reason: "Rascunho do atendimento salvo", type: "EncounterDraftSaved.v1" },
    );
    return { ...saved, revision: this.context.require("encounterDraft", draftId).revision.factId };
  }
  removeDraft(id: string, expectedRevision: string | null): void {
    this.context.writePermission();
    const current = this.draftRecord(id);
    if (!current) return;
    this.context.expected(current.revision.factId, expectedRevision);
    this.context.save(
      "encounterDraft",
      current.entityId,
      current.entity,
      { id },
      {
        reason: "Rascunho do atendimento descartado",
        type: "EncounterDraftDiscarded.v1",
        tombstone: true,
      },
    );
  }
  private formDraft(id: string, formType: ClinicalFormDraftType) {
    const encounter = this.get(id);
    return (
      this.context
        .list("clinicalFormDraft", encounter.patientId)
        .find(
          (record) =>
            record.entity.consultationId === id &&
            record.entity.authorUserId === this.context.actor.id &&
            record.entity.formType === formType,
        ) ?? null
    );
  }
  getFormDraft(id: string, formType: ClinicalFormDraftType) {
    const record = this.formDraft(id, formType);
    return record ? { ...record.entity, revision: record.revision.factId } : null;
  }
  saveFormDraft(id: string, formType: ClinicalFormDraftType, input: unknown) {
    const data = Schema.decodeUnknownSync(saveClinicalFormDraftInputSchema)(input);
    const encounter = this.get(id);
    if (encounter.status !== "in_progress")
      throw new AppError("Somente atendimentos em andamento aceitam rascunhos.", 409);
    const current = this.formDraft(id, formType);
    this.context.expected(current?.revision.factId ?? null, data.expectedRevision);
    const draftId = current?.entityId ?? newId();
    const saved = this.context.save(
      "clinicalFormDraft",
      draftId,
      {
        consultationId: id,
        patientId: encounter.patientId,
        authorUserId: this.context.actor.id,
        formType,
        payload: data.payload,
        revision: (current?.entity.revision ?? 0) + 1,
        updatedAt: this.context.now(current?.entity.updatedAt),
      },
      data,
      { reason: "Rascunho do formulário salvo", type: "ClinicalFormDraftSaved.v1" },
    );
    return {
      ...saved,
      revision: this.context.require("clinicalFormDraft", draftId).revision.factId,
    };
  }
  linkFormSubmission(
    patientId: string,
    consultationId: string | null | undefined,
    formType: ClinicalFormDraftType,
    expectedRevision: string | null | undefined,
  ): void {
    this.context.link(patientId, consultationId);
    if (!consultationId) return;
    if (this.get(consultationId).status !== "in_progress")
      throw new AppError(
        "Não é possível registrar um formulário em um atendimento concluído.",
        409,
      );
    if (expectedRevision === undefined) return;
    const current = this.formDraft(consultationId, formType);
    this.context.expected(current?.revision.factId ?? null, expectedRevision);
    if (current) this.removeFormDraft(consultationId, formType, expectedRevision);
  }
  removeFormDraft(
    id: string,
    formType: ClinicalFormDraftType,
    expectedRevision: string | null,
  ): void {
    this.context.writePermission();
    const current = this.formDraft(id, formType);
    if (!current) return;
    this.context.expected(current.revision.factId, expectedRevision);
    this.context.save(
      "clinicalFormDraft",
      current.entityId,
      current.entity,
      { id, formType },
      {
        reason: "Rascunho do formulário descartado",
        type: "ClinicalFormDraftDiscarded.v1",
        tombstone: true,
      },
    );
  }
}
