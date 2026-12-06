import { countClinicalTemplateFields } from "@medsuite/shared/rich-text";
import { Schema } from "effect";
import {
  createEncounterDocumentInputSchema,
  createLetterheadInputSchema,
  updateEncounterDocumentInputSchema,
  updateLetterheadInputSchema,
  letterheadSchema,
  type GlobalEncounterListQuery,
  type Letterhead,
} from "@medsuite/contracts/clinical/encounter-documents";
import { renderRichTextToHtml, withRenderedHtml } from "@medsuite/clinical-domain/payload";
import { AppError } from "@medsuite/shared/errors";
import { newId } from "@medsuite/shared/ids";
import type { ClinicalContext } from "./context";
import type { NativeEncounters } from "./encounters";
import { NativeLibrary } from "./library";

function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR").trim();
}

export class NativeEncounterDocuments {
  constructor(
    private readonly context: ClinicalContext,
    private readonly encounters: NativeEncounters,
  ) {}

  listGlobalEncounters(query: GlobalEncounterListQuery, trashed = false) {
    const search = normalize(query.search ?? "");
    const patients = new Map<string, string>();
    const records = trashed
      ? this.context.listDeleted("consultation")
      : this.context.list("consultation", query.patientId);
    return records
      .map(({ entity }) => entity)
      .filter(
        (encounter) =>
          (!query.patientId || encounter.patientId === query.patientId) &&
          (!query.status || encounter.status === query.status) &&
          (!query.month || encounter.consultationDate.slice(0, 7) === query.month),
      )
      .flatMap((encounter) => {
        let patientName = patients.get(encounter.patientId);
        if (patientName === undefined) {
          try {
            patientName = this.context.patient(encounter.patientId).fullName;
          } catch (error) {
            if (!(error instanceof AppError) || error.status !== 404) throw error;
            patientName = "";
          }
          patients.set(encounter.patientId, patientName);
        }
        return patientName ? [{ ...withRenderedHtml(encounter), patientName }] : [];
      })
      .filter(({ patientName, title, reasonForEncounter }) =>
        [patientName, title, reasonForEncounter].some((value) => normalize(value).includes(search)),
      )
      .toSorted((a, b) => {
        const newest =
          b.consultationDate.localeCompare(a.consultationDate) ||
          b.startedAt.localeCompare(a.startedAt) ||
          a.id.localeCompare(b.id);
        if (query.sort === "oldest") return -newest;
        if (query.sort === "patient")
          return a.patientName.localeCompare(b.patientName, "pt-BR") || newest;
        return newest;
      });
  }

  trashEncounter(id: string, reason = "Atendimento enviado para a lixeira") {
    this.context.writePermission();
    const current = this.context.find("consultation", id);
    if (!current) throw new AppError("Atendimento não encontrado.", 404);
    if (current.deleted) return current.entity;
    if (current.entity.appointmentId && current.entity.status === "in_progress")
      throw new AppError(
        "Conclua o atendimento vinculado ao agendamento antes de enviá-lo à lixeira.",
        409,
      );
    return this.context.save(
      "consultation",
      id,
      {
        ...current.entity,
        updatedAt: this.context.now(current.entity.updatedAt),
      },
      { id, reason },
      { reason, type: "ConsultationTrashed.v1", tombstone: true },
    );
  }

  restoreEncounter(id: string) {
    this.context.writePermission();
    const current = this.context.find("consultation", id);
    if (!current) throw new AppError("Atendimento não encontrado.", 404);
    const encounter = current.entity;
    this.context.patient(encounter.patientId);
    if (!current.deleted) return encounter;
    if (encounter.appointmentId) {
      const appointment = this.context.require("appointment", encounter.appointmentId).entity;
      if (appointment.patientId !== encounter.patientId || appointment.status !== encounter.status)
        throw new AppError(
          "O agendamento vinculado mudou desde a exclusão deste atendimento.",
          409,
        );
    }
    const active = this.encounters.list(encounter.patientId, "in_progress");
    if (encounter.status === "in_progress" && active.length)
      throw new AppError("Conclua o atendimento ativo antes de restaurar este.", 409);
    if (
      encounter.appointmentId &&
      this.encounters
        .list(encounter.patientId)
        .some((item) => item.appointmentId === encounter.appointmentId)
    )
      throw new AppError("Já existe um atendimento para este agendamento.", 409);
    return this.context.save(
      "consultation",
      id,
      {
        ...encounter,
        updatedAt: this.context.now(encounter.updatedAt),
      },
      { id },
      { reason: "Atendimento restaurado", type: "ConsultationRestored.v1", tombstone: false },
    );
  }

  listDocuments(consultationId: string, trashed = false) {
    const { patientId } = this.encounters.get(consultationId);
    const records = trashed
      ? this.context
          .listIncludingDeleted("encounterDocument", patientId)
          .filter((record) => record.deleted)
      : this.context.list("encounterDocument", patientId);
    return records
      .filter(({ entity }) => entity.consultationId === consultationId)
      .map(({ entity }) => withRenderedHtml(entity))
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  private documentRecord(id: string, consultationId?: string) {
    const record = this.context.find("encounterDocument", id);
    if (!record || (consultationId && record.entity.consultationId !== consultationId))
      throw new AppError("Documento não encontrado neste atendimento.", 404);
    this.context.link(record.entity.patientId, record.entity.consultationId);
    return record;
  }

  getDocument(id: string, consultationId?: string) {
    const record = this.documentRecord(id, consultationId);
    if (record.deleted) throw new AppError("Documento não encontrado neste atendimento.", 404);
    return withRenderedHtml(record.entity);
  }

  createDocument(consultationId: string, input: unknown) {
    const { patientId } = this.encounters.get(consultationId);
    this.context.patient(patientId);
    const { requestId, ...data } = Schema.decodeUnknownSync(createEncounterDocumentInputSchema)(
      input,
    );
    const intent = { consultationId, ...data };
    const replay = this.context.replay("encounterDocument", requestId, intent);
    if (replay) return replay.entity;
    const id = newId();
    const now = this.context.now();
    const contentJson = data.contentJson ?? { type: "doc", content: [{ type: "paragraph" }] };
    const saved = this.context.save(
      "encounterDocument",
      id,
      {
        ...data,
        id,
        patientId,
        consultationId,
        contentJson,
        renderedHtml: renderRichTextToHtml(contentJson),
        createdByUserId: this.context.actor.id,
        createdAt: now,
        updatedAt: now,
      },
      intent,
      {
        reason: "Documento do atendimento criado",
        type: "EncounterDocumentCreated.v1",
        ...(requestId && { requestId }),
      },
    );
    if (data.templateId) new NativeLibrary(this.context).recordTemplateUse(data.templateId);
    return saved;
  }

  updateDocument(id: string, input: unknown, consultationId?: string) {
    const current = this.getDocument(id, consultationId);
    const { expectedUpdatedAt, approval, ...data } = Schema.decodeUnknownSync(
      updateEncounterDocumentInputSchema,
    )(input);
    this.context.expected(current.updatedAt, expectedUpdatedAt);
    if (current.certification ? approval?.action !== "amend" : approval?.action === "amend")
      throw new AppError(
        "Documento aprovado exige adendo justificado; rascunho exige aprovação inicial.",
        409,
      );
    const now = this.context.now(current.updatedAt);
    const contentJson = data.contentJson ?? current.contentJson;
    if (approval && countClinicalTemplateFields(contentJson))
      throw new AppError(
        "Preencha ou remova os campos IA pendentes antes de aprovar o documento.",
        400,
      );
    return this.context.save(
      "encounterDocument",
      id,
      {
        ...current,
        title: data.title ?? current.title,
        kind: data.kind ?? current.kind,
        contentJson,
        renderedHtml: renderRichTextToHtml(contentJson),
        updatedAt: now,
        ...(approval && {
          certification: {
            kind: "clinician_approved" as const,
            version: (current.certification?.version ?? 0) + 1,
            approvedAt: now,
            approvedByUserId: this.context.actor.id,
            reason: approval.reason,
          },
        }),
      },
      { ...data, ...(approval && { approval }) },
      {
        reason: approval?.reason ?? "Documento do atendimento atualizado",
        type:
          approval?.action === "certify"
            ? "EncounterDocumentCertified.v1"
            : approval?.action === "amend"
              ? "EncounterDocumentAmended.v1"
              : "EncounterDocumentUpdated.v1",
      },
    );
  }

  trashDocument(id: string, reason = "Documento enviado para a lixeira", consultationId?: string) {
    return this.setDocumentDeleted(id, true, reason, consultationId);
  }

  restoreDocument(id: string, consultationId?: string) {
    return this.setDocumentDeleted(id, false, "Documento restaurado", consultationId);
  }

  private setDocumentDeleted(
    id: string,
    deleted: boolean,
    reason: string,
    consultationId?: string,
  ) {
    this.context.writePermission("encounterDocument");
    const record = this.documentRecord(id, consultationId);
    const current = record.entity;
    if (record.deleted === deleted) return current;
    if (current.certification)
      throw new AppError("Documento aprovado não pode ser descartado. Registre um adendo.", 409);
    return this.context.save(
      "encounterDocument",
      id,
      {
        ...current,
        updatedAt: this.context.now(current.updatedAt),
      },
      { id, reason },
      {
        reason,
        tombstone: deleted,
        type: deleted ? "EncounterDocumentTrashed.v1" : "EncounterDocumentRestored.v1",
      },
    );
  }
}

export class NativeLetterheads {
  constructor(private readonly context: ClinicalContext) {}

  list() {
    return this.context
      .list("letterhead")
      .map(({ entity }) => entity)
      .filter((item) => item.sharedWithClinic || item.ownerUserId === this.context.actor.id)
      .toSorted((a, b) => a.name.localeCompare(b.name, "pt-BR") || a.id.localeCompare(b.id));
  }

  get(id: string) {
    const item = this.context.require("letterhead", id).entity;
    if (!item.sharedWithClinic && item.ownerUserId !== this.context.actor.id)
      throw new AppError("Timbrado não encontrado.", 404);
    return item;
  }

  create(input: unknown) {
    this.context.writePermission("letterhead");
    const data = Schema.decodeUnknownSync(createLetterheadInputSchema)(input);
    const now = this.context.now();
    return this.save(
      {
        ...data,
        id: newId(),
        ownerUserId: this.context.actor.id,
        createdAt: now,
        updatedAt: now,
      },
      "LetterheadCreated.v1",
    );
  }

  update(id: string, input: unknown) {
    const item = this.owned(id);
    const data = Schema.decodeUnknownSync(updateLetterheadInputSchema)(input);
    const fields = Object.fromEntries(
      Object.entries(data).filter(([, value]) => value !== undefined),
    );
    const updated = Schema.decodeUnknownSync(letterheadSchema)({
      ...item,
      ...fields,
      updatedAt: this.context.now(item.updatedAt),
    });
    return this.save(updated, "LetterheadUpdated.v1");
  }

  remove(id: string) {
    const item = this.owned(id);
    return this.context.save(
      "letterhead",
      id,
      {
        ...item,
        updatedAt: this.context.now(item.updatedAt),
      },
      { id },
      { reason: "Timbrado removido", type: "LetterheadDeleted.v1", tombstone: true },
    );
  }

  private owned(id: string) {
    this.context.writePermission("letterhead");
    const item = this.get(id);
    if (item.ownerUserId !== this.context.actor.id && this.context.actor.role !== "admin")
      throw new AppError(
        "Somente o proprietário ou a administração pode alterar este timbrado.",
        403,
      );
    return item;
  }

  private save(item: Letterhead, type: "LetterheadCreated.v1" | "LetterheadUpdated.v1") {
    if (
      item.logoDataUrl &&
      !/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/u.test(item.logoDataUrl)
    )
      throw new AppError("Use uma imagem PNG, JPEG, WebP ou GIF para a logomarca.", 400);
    if (!/^#[\da-f]{6}$/iu.test(item.accentColor))
      throw new AppError("A cor do timbrado deve estar no formato hexadecimal.", 400);
    return this.context.vault.transaction(() => {
      if (item.isDefault) {
        for (const { entity: other } of this.context.list("letterhead")) {
          const sameOwner = item.ownerUserId === other.ownerUserId;
          const bothShared = item.sharedWithClinic && other.sharedWithClinic;
          if (other.id === item.id || !other.isDefault || (!sameOwner && !bothShared)) continue;
          this.context.save(
            "letterhead",
            other.id,
            {
              ...other,
              isDefault: false,
              updatedAt: this.context.now(other.updatedAt),
            },
            { defaultId: item.id },
            { reason: "Timbrado padrão substituído", type: "LetterheadUpdated.v1" },
          );
        }
      }
      return this.context.save("letterhead", item.id, item, item, {
        reason: "Timbrado salvo",
        type,
      });
    });
  }
}
