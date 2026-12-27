import {
  clinicalTemplateFields,
  countClinicalTemplateFields,
  protectClinicalTemplate,
} from "@pluma/shared/rich-text";
import { createHash } from "node:crypto";
import { Schema } from "effect";
import {
  clinicalLibraryReviewSchema,
  createAssistantMemoryInputSchema,
  createDocumentTemplateInputSchema,
  createKnowledgeDocumentInputSchema,
  createSavedPromptInputSchema,
  recordClinicalLibraryReviewInputSchema,
  updateAssistantMemoryInputSchema,
  updateDocumentTemplateInputSchema,
  updateSavedPromptInputSchema,
  type ClinicalLibraryItemKind,
  type ClinicalLibraryReview,
  type DocumentTemplate,
  type KnowledgeDocument,
  type KnowledgeSearchHit,
  type LibraryScope,
} from "@pluma/contracts/clinical/library";
import { getCalculator } from "@pluma/medcalc-core";
import { getProtocol } from "@pluma/rx-protocols";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import type { ClinicalContext } from "./context";
import { builtinDocumentTemplates } from "./template-catalog";

export function templateOverrideId(actorId: string, id: string): string {
  const hex = createHash("sha256")
    .update(JSON.stringify(["library-template", actorId, id]))
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

type TemplateFilters = {
  search?: string | undefined;
  category?: string | undefined;
  specialty?: string | undefined;
  favorites?: boolean;
  sort?: "recent" | "most-used" | undefined;
  trashed?: boolean;
};
type PromptFilters = Pick<TemplateFilters, "search" | "sort" | "trashed"> & {
  scope?: "all" | LibraryScope | undefined;
};
type Owned = { scope: LibraryScope; ownerUserId: string | null };

const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");

function ordered<T extends { updatedAt: string; usageCount: number; id: string }>(
  rows: T[],
  sort?: TemplateFilters["sort"],
): T[] {
  return rows.toSorted(
    (a, b) =>
      (sort === "most-used" ? b.usageCount - a.usageCount : 0) ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.id.localeCompare(b.id),
  );
}

function sharedCatalogEntry(item: DocumentTemplate): DocumentTemplate {
  return item.scope === "organization"
    ? { ...item, isDefault: false, isFavorite: false, usageCount: 0 }
    : item;
}

const builtinDate = "1970-01-01T00:00:00.000Z";
const builtins = builtinDocumentTemplates(builtinDate);

export class NativeLibrary {
  constructor(readonly context: ClinicalContext) {}

  private visible(item: Owned): boolean {
    return item.scope === "organization" || item.ownerUserId === this.context.actor.id;
  }

  private requireVisible<T extends Owned>(item: T | undefined): T {
    if (!item || !this.visible(item)) throw new AppError("Item da biblioteca não encontrado.", 404);
    return item;
  }

  private requireOwner(item: Owned) {
    if (
      item.ownerUserId !== this.context.actor.id &&
      !(item.scope === "organization" && this.context.actor.role === "admin")
    )
      throw new AppError("Permissão insuficiente.", 403);
  }

  private identity() {
    const now = this.context.now();
    return { id: newId(), ownerUserId: this.context.actor.id, createdAt: now, updatedAt: now };
  }

  private templateOverrideId(id: string): string {
    return templateOverrideId(this.context.actor.id, id);
  }

  private resolveTemplate(
    base: DocumentTemplate,
    deleted: boolean,
    overridesById?: ReadonlyMap<string, { entity: DocumentTemplate; deleted: boolean }>,
  ) {
    if (!base.isBuiltin && !this.visible(base)) return { item: base, deleted };
    if (base.scope === "personal") return { item: base, deleted };
    const overrideId = this.templateOverrideId(base.id);
    const override = overridesById
      ? overridesById.get(overrideId)
      : this.context.find("documentTemplate", overrideId);
    if (!override) return { item: base, deleted };
    const { isFavorite, isDefault, usageCount, updatedAt } = override.entity;
    const content = base.isBuiltin && !base.purposeTemplate ? override.entity : base;
    return {
      item: {
        ...content,
        id: base.id,
        ownerUserId: base.ownerUserId,
        scope: base.scope,
        isFavorite,
        isDefault: base.purposeTemplate ? false : isDefault,
        usageCount,
        updatedAt: updatedAt > base.updatedAt ? updatedAt : base.updatedAt,
      },
      deleted: deleted || (base.isBuiltin && override.deleted),
    };
  }

  private templateRows() {
    const stored = this.context.listIncludingDeleted("documentTemplate");
    const overridesById = new Map<string, { entity: DocumentTemplate; deleted: boolean }>();
    for (const record of stored) {
      if (record.entity.isBuiltin && record.entity.scope === "personal")
        overridesById.set(record.entityId, { entity: record.entity, deleted: record.deleted });
    }
    const conflicts = new Set(
      stored
        .filter(
          (r) =>
            (r.entity.scope === "organization" || r.entity.ownerUserId === this.context.actor.id) &&
            this.context.vault.readStreamConflict(r.streamId),
        )
        .map((r) => r.entityId),
    );
    return [
      ...builtins.map((item) => this.resolveTemplate(item, false, overridesById)),
      ...stored
        .filter(({ entity }) => !entity.isBuiltin && this.visible(entity))
        .map(({ entity, deleted }) => this.resolveTemplate(entity, deleted, overridesById)),
    ].map((row) => ({
      ...row,
      conflicted:
        conflicts.has(row.item.id) ||
        (row.item.scope === "organization" && conflicts.has(this.templateOverrideId(row.item.id))),
    }));
  }

  private template(id: string, deleted = false): DocumentTemplate {
    const builtin = builtins.find((item) => item.id === id);
    const record = builtin ? null : this.context.find("documentTemplate", id);
    const base = builtin ?? (record?.entity.isBuiltin === false ? record.entity : undefined);
    const row = this.resolveTemplate(this.requireVisible(base), record?.deleted ?? false);
    if (row.deleted !== deleted) throw new AppError("Modelo não encontrado.", 404);
    return row.item;
  }

  private assertTemplateResolved(item: DocumentTemplate) {
    const origins = [
      !item.isBuiltin && this.context.find("documentTemplate", item.id),
      item.scope === "organization" &&
        this.context.find("documentTemplate", this.templateOverrideId(item.id)),
    ];
    if (origins.some((r) => r && this.context.vault.readStreamConflict(r.streamId)))
      throw new AppError("Modelo em conflito. Revise as versões antes de aplicar.", 409);
  }

  private viewTemplate(item: DocumentTemplate, conflicted = false): DocumentTemplate {
    if (conflicted) {
      const { contentRevision: _, ...unreviewed } = item;
      return unreviewed;
    }
    const { id, title, specialty, category, contentJson, workflow, purposeTemplate, scope } = item;
    return {
      ...item,
      contentRevision: this.context.intent([
        id,
        title,
        specialty,
        category,
        contentJson,
        workflow ?? null,
        purposeTemplate ?? null,
        scope,
      ]),
    };
  }

  listTemplates(filters: TemplateFilters = {}): DocumentTemplate[] {
    const term = fold(filters.search?.trim() ?? "");
    return ordered(
      this.templateRows()
        .filter(
          ({ item, deleted }) =>
            deleted === Boolean(filters.trashed) &&
            (!filters.category || item.category === filters.category) &&
            (!filters.specialty || item.specialty === filters.specialty) &&
            (!filters.favorites || item.isFavorite) &&
            fold(`${item.title} ${item.description} ${item.specialty} ${item.category}`).includes(
              term,
            ),
        )
        .map(({ item, conflicted }) => this.viewTemplate(item, conflicted)),
      filters.sort,
    );
  }

  getTemplate(id: string): DocumentTemplate {
    const item = this.template(id);
    this.assertTemplateResolved(item);
    return this.viewTemplate(item);
  }

  private saveTemplateOverride(
    item: DocumentTemplate,
    options: {
      reason: string;
      type?: string;
      tombstone?: boolean;
    },
  ): void {
    const id = this.templateOverrideId(item.id);
    this.context.save(
      "documentTemplate",
      id,
      {
        ...item,
        id,
        isBuiltin: true,
        scope: "personal",
        ownerUserId: this.context.actor.id,
      },
      { templateId: item.id },
      options,
    );
  }

  private clearDefault(exceptId: string) {
    for (const { item, deleted } of this.templateRows()) {
      if (deleted || !item.isDefault || item.id === exceptId) continue;
      const next = { ...item, updatedAt: this.context.now(item.updatedAt), isDefault: false };
      const options = { reason: "Alteração do modelo padrão" };
      if (item.scope === "organization") this.saveTemplateOverride(next, options);
      else this.context.save("documentTemplate", item.id, next, { isDefault: false }, options);
    }
  }

  private assertShortcutAvailable(workflow: DocumentTemplate["workflow"], except?: string) {
    if (!workflow || !("shortcut" in workflow) || !workflow.shortcut) return;
    const shortcut = workflow.shortcut;
    if (
      [";id", ";motivo", ";ef", ";conduta"].includes(shortcut) ||
      this.templateRows().some(
        ({ item, deleted }) =>
          !deleted &&
          item.id !== except &&
          item.workflow &&
          "shortcut" in item.workflow &&
          item.workflow.shortcut === shortcut,
      )
    )
      throw new AppError("Este atalho já está em uso.", 409);
  }

  createTemplate(input: unknown): DocumentTemplate {
    const data = Schema.decodeUnknownSync(createDocumentTemplateInputSchema, {
      onExcessProperty: "error",
    })(input);
    const contentJson = this.normalizeTemplateContent(data.contentJson);
    if (data.isDefault && data.workflow && data.workflow.kind !== "evolution")
      throw new AppError("Somente modelos de evolução podem ser padrão.", 400);
    const item = { ...data, contentJson, ...this.identity(), isBuiltin: false, usageCount: 0 };
    return this.context.vault.transaction(() => {
      this.assertShortcutAvailable(item.workflow);
      if (item.isDefault) this.clearDefault(item.id);
      this.context.save(
        "documentTemplate",
        item.id,
        sharedCatalogEntry(item),
        { ...data, contentJson },
        {
          reason: "Modelo criado",
        },
      );
      if (item.scope === "organization" && (item.isDefault || item.isFavorite))
        this.saveTemplateOverride(item, { reason: "Preferências do modelo" });
      return this.viewTemplate(item);
    });
  }

  updateTemplate(id: string, input: unknown): DocumentTemplate {
    const { isDefault, isFavorite, usageCount, expectedContentRevision, ...content } =
      Schema.decodeUnknownSync(updateDocumentTemplateInputSchema, { onExcessProperty: "error" })(
        input,
      );
    const item = this.template(id);
    this.assertTemplateResolved(item);
    if (
      expectedContentRevision &&
      this.viewTemplate(item).contentRevision !== expectedContentRevision
    )
      throw new AppError("O modelo mudou. Confira antes de editar.", 409);
    const contentJson = content.contentJson
      ? this.normalizeTemplateContent(content.contentJson)
      : undefined;
    const editsContent = Object.values(content).some((value) => value !== undefined);
    if (item.purposeTemplate && (isDefault || editsContent))
      throw new AppError(
        "Modelo de finalidade estruturada é fixo e não pode ser usado como evolução padrão.",
        400,
      );
    if (item.isBuiltin && content.scope !== undefined && content.scope !== item.scope)
      throw new AppError("Crie um modelo personalizado para alterar o compartilhamento.", 400);
    if (!item.isBuiltin && editsContent) this.requireOwner(item);
    if (item.scope === "organization" && content.scope === "personal")
      throw new AppError("Modelos da clínica não podem voltar ao escopo pessoal.", 409);
    const next = {
      ...item,
      ...(content.workflow && { workflow: content.workflow }),
      title: content.title ?? item.title,
      category: content.category ?? item.category,
      specialty: content.specialty ?? item.specialty,
      description: content.description ?? item.description,
      scope: content.scope ?? item.scope,
      contentJson: contentJson ?? item.contentJson,
      isDefault: isDefault ?? item.isDefault,
      isFavorite: isFavorite ?? item.isFavorite,
      usageCount: usageCount ?? item.usageCount,
      updatedAt: this.context.now(item.updatedAt),
    };
    return this.context.vault.transaction(() => {
      if (content.workflow) this.assertShortcutAvailable(next.workflow, id);
      if (next.isDefault && next.workflow && next.workflow.kind !== "evolution")
        throw new AppError("Somente modelos de evolução podem ser padrão.", 400);
      if (isDefault) this.clearDefault(id);
      if (next.scope === "personal" || (!item.isBuiltin && editsContent))
        this.context.save("documentTemplate", id, sharedCatalogEntry(next), input, {
          reason: "Modelo atualizado",
        });
      if (
        next.scope === "organization" &&
        (item.isBuiltin ||
          item.scope === "personal" ||
          isDefault !== undefined ||
          isFavorite !== undefined ||
          usageCount !== undefined)
      )
        this.saveTemplateOverride(next, { reason: "Preferências do modelo" });
      return this.viewTemplate(next);
    });
  }

  recordTemplateUse(id: string): DocumentTemplate {
    return this.context.vault.transaction(() => {
      const template = this.template(id);
      return this.updateTemplate(id, { usageCount: template.usageCount + 1 });
    });
  }

  private normalizeTemplateContent(content: DocumentTemplate["contentJson"]) {
    if (content.type !== "doc" || !content.content?.length)
      throw new AppError("Informe o conteúdo do modelo.", 400);
    const fields = clinicalTemplateFields(content);
    if (
      fields.length !== countClinicalTemplateFields(content) ||
      new Set(fields.map(({ id }) => id)).size !== fields.length
    )
      throw new AppError(
        "Modelo contém campos IA inválidos ou duplicados. Remova e reinsira os campos duplicados.",
        400,
      );
    return fields.length > 0 ? protectClinicalTemplate(content) : content;
  }

  trashTemplate(id: string, reason = "Modelo enviado para a lixeira"): void {
    const item = this.template(id);
    if (!item.isBuiltin) this.requireOwner(item);
    const next = { ...item, isDefault: false, updatedAt: this.context.now(item.updatedAt) };
    const options = { reason, type: "DocumentTemplateTrashed.v1", tombstone: true };
    if (item.isBuiltin) {
      this.context.vault.transaction(() => {
        if (!this.context.find("documentTemplate", this.templateOverrideId(id)))
          this.saveTemplateOverride(item, { reason: "Preferências do modelo" });
        this.saveTemplateOverride(next, options);
      });
    } else this.context.save("documentTemplate", id, sharedCatalogEntry(next), { reason }, options);
  }

  restoreStoredTemplate(recordId: string) {
    const builtin = builtins.find(({ id }) => this.templateOverrideId(id) === recordId);
    return this.restoreTemplate(builtin?.id ?? recordId);
  }

  restoreTemplate(id: string): DocumentTemplate {
    const item = this.template(id, true);
    if (!item.isBuiltin) this.requireOwner(item);
    const next = { ...item, updatedAt: this.context.now(item.updatedAt) };
    const options = { reason: "Modelo restaurado", type: "DocumentTemplateRestored.v1" };
    if (item.isBuiltin) this.saveTemplateOverride(next, options);
    else this.context.save("documentTemplate", id, sharedCatalogEntry(next), null, options);
    return next;
  }

  listPrompts(filters: PromptFilters = {}) {
    const term = fold(filters.search?.trim() ?? "");
    return ordered(
      this.context
        .listIncludingDeleted("savedPrompt")
        .filter(
          ({ entity, deleted }) =>
            deleted === Boolean(filters.trashed) &&
            this.visible(entity) &&
            (!filters.scope || filters.scope === "all" || entity.scope === filters.scope) &&
            fold(`${entity.name} ${entity.description} ${entity.body}`).includes(term),
        )
        .map(({ entity }) => entity),
      filters.sort,
    );
  }

  getPrompt(id: string) {
    return this.requireVisible(this.context.require("savedPrompt", id).entity);
  }

  createPrompt(input: unknown) {
    const data = Schema.decodeUnknownSync(createSavedPromptInputSchema)(input);
    const item = { ...data, ...this.identity(), usageCount: 0 };
    return this.context.save("savedPrompt", item.id, item, data, { reason: "Prompt criado" });
  }

  updatePrompt(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateSavedPromptInputSchema)(input);
    const item = this.getPrompt(id);
    this.requireOwner(item);
    return this.context.save(
      "savedPrompt",
      id,
      {
        ...item,
        name: data.name ?? item.name,
        description: data.description ?? item.description,
        body: data.body ?? item.body,
        scope: data.scope ?? item.scope,
        updatedAt: this.context.now(item.updatedAt),
      },
      data,
      { reason: "Prompt atualizado" },
    );
  }

  promotePromptToOrg(id: string) {
    return this.updatePrompt(id, { scope: "organization" });
  }

  trashPrompt(id: string, reason = "Prompt enviado para a lixeira"): void {
    const item = this.getPrompt(id);
    this.requireOwner(item);
    this.context.save(
      "savedPrompt",
      id,
      {
        ...item,
        updatedAt: this.context.now(item.updatedAt),
      },
      { reason },
      { reason, type: "SavedPromptTrashed.v1", tombstone: true },
    );
  }

  restorePrompt(id: string) {
    const record = this.context.find("savedPrompt", id);
    const item = this.requireVisible(record?.deleted ? record.entity : undefined);
    this.requireOwner(item);
    return this.context.save(
      "savedPrompt",
      id,
      {
        ...item,
        updatedAt: this.context.now(item.updatedAt),
      },
      null,
      { reason: "Prompt restaurado", type: "SavedPromptRestored.v1" },
    );
  }

  listMemories() {
    return this.context
      .list("assistantMemory")
      .map(({ entity }) => entity)
      .filter((item) => this.visible(item))
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  createMemory(input: unknown) {
    const data = Schema.decodeUnknownSync(createAssistantMemoryInputSchema)(input);
    const item = { ...data, ...this.identity() };
    return this.context.save("assistantMemory", item.id, item, data, { reason: "Memória criada" });
  }

  updateMemory(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateAssistantMemoryInputSchema)(input);
    const item = this.requireVisible(this.context.require("assistantMemory", id).entity);
    this.requireOwner(item);
    return this.context.save(
      "assistantMemory",
      id,
      {
        ...item,
        title: data.title ?? item.title,
        instruction: data.instruction ?? item.instruction,
        scope: data.scope ?? item.scope,
        active: data.active ?? item.active,
        updatedAt: this.context.now(item.updatedAt),
      },
      data,
      { reason: "Memória atualizada" },
    );
  }

  deleteMemory(id: string): void {
    const item = this.requireVisible(this.context.require("assistantMemory", id).entity);
    this.requireOwner(item);
    this.context.save("assistantMemory", id, item, null, {
      reason: "Memória removida",
      type: "AssistantMemoryDeleted.v1",
      tombstone: true,
    });
  }

  activeInstructionsForActor(): string[] {
    return this.listMemories()
      .filter((item) => item.active)
      .map((item) => item.instruction);
  }

  listKnowledge() {
    return this.context
      .list("knowledgeDocument")
      .map(({ entity }) => entity)
      .filter((item) => this.visible(item))
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getKnowledge(id: string) {
    return this.requireVisible(this.context.require("knowledgeDocument", id).entity);
  }

  createKnowledge(input: unknown) {
    const data = Schema.decodeUnknownSync(createKnowledgeDocumentInputSchema)(input);
    if (!data.contentText.trim()) throw new AppError("Informe o texto da fonte.", 400);
    const item = {
      ...data,
      ...this.identity(),
      sizeBytes: new TextEncoder().encode(data.contentText).length,
    };
    return this.context.save("knowledgeDocument", item.id, item, data, {
      reason: "Fonte adicionada",
    });
  }

  deleteKnowledge(id: string): void {
    const item = this.getKnowledge(id);
    this.requireOwner(item);
    this.context.save("knowledgeDocument", id, item, null, {
      reason: "Fonte removida",
      type: "KnowledgeDocumentDeleted.v1",
      tombstone: true,
    });
  }

  searchKnowledge(query: string, limit = 5): KnowledgeSearchHit[] {
    return rankKnowledge(this.listKnowledge(), query, limit);
  }

  private clinicalReviewId(
    itemKind: ClinicalLibraryItemKind,
    itemId: string,
    itemVersion: string,
    variantId?: string,
  ): string {
    const hex = createHash("sha256")
      .update(
        JSON.stringify(["clinical-library-review", itemKind, itemId, itemVersion, variantId ?? ""]),
      )
      .digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  }

  listClinicalLibraryReviews(
    filters: {
      readonly itemKind?: ClinicalLibraryItemKind | undefined;
      readonly itemId?: string | undefined;
      readonly itemVersion?: string | undefined;
    } = {},
  ): ClinicalLibraryReview[] {
    return this.context
      .list("clinicalLibraryReview")
      .map(({ entity }) => entity)
      .filter(
        (item) =>
          (!filters.itemKind || item.itemKind === filters.itemKind) &&
          (!filters.itemId || item.itemId === filters.itemId) &&
          (!filters.itemVersion || item.itemVersion === filters.itemVersion),
      )
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }

  recordClinicalLibraryReview(input: unknown): ClinicalLibraryReview {
    this.context.writePermission();
    const data = Schema.decodeUnknownSync(recordClinicalLibraryReviewInputSchema)(input);
    const itemId = data.itemId.trim();
    const itemVersion = data.itemVersion.trim();
    const variantId = data.variantId?.trim() || undefined;
    if (data.itemKind === "medcalc") {
      if (!getCalculator(itemId)) {
        throw new AppError("Instrumento clínico não encontrado no catálogo MedCalc.", 404);
      }
    } else {
      const protocol = getProtocol(itemId);
      if (!protocol) {
        throw new AppError("Protocolo clínico não encontrado no catálogo Rx.", 404);
      }
    }
    if (data.associatedCalculation) {
      const associated = getCalculator(data.associatedCalculation.calculatorId);
      if (!associated) {
        throw new AppError("Calculadora associada não encontrada no catálogo MedCalc.", 400);
      }
      if (data.associatedCalculation.calculatorVersion !== associated.version) {
        throw new AppError(
          "A versão da calculadora associada não corresponde ao catálogo ativo.",
          400,
        );
      }
    }
    const id = this.clinicalReviewId(data.itemKind, itemId, itemVersion, variantId);
    const existing = this.context.find("clinicalLibraryReview", id)?.entity;
    const now = this.context.now(existing?.updatedAt);
    const divergenceReason = data.divergenceReason?.trim() || undefined;
    const notes = data.notes?.trim() || undefined;
    const sourceCheckedAt = data.sourceCheckedAt?.trim() || undefined;
    const sourceReference = data.sourceReference?.trim() || undefined;
    if (sourceCheckedAt && data.validUntil && data.validUntil < sourceCheckedAt) {
      throw new AppError(
        "A data de reavaliação deve ser igual ou posterior à conferência da fonte.",
        400,
      );
    }
    const review = Schema.decodeUnknownSync(clinicalLibraryReviewSchema)({
      id,
      itemKind: data.itemKind,
      itemId,
      itemVersion,
      ...(variantId !== undefined && { variantId }),
      status: data.status,
      humanReviewConfirmed: data.status === "pending" ? false : data.humanReviewConfirmed,
      ...(divergenceReason !== undefined && { divergenceReason }),
      ...(data.associatedCalculation !== undefined && {
        associatedCalculation: data.associatedCalculation,
      }),
      temporalProvenance: {
        reviewedAt: now,
        ...(sourceCheckedAt !== undefined && { sourceCheckedAt }),
        ...(sourceReference !== undefined && { sourceReference }),
        ...(data.validUntil !== undefined && { validUntil: data.validUntil }),
      },
      reviewedByUserId: this.context.actor.id,
      reviewedByName: this.context.actor.name,
      reviewedByRole: this.context.actor.role,
      ...(notes !== undefined && { notes }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    return this.context.save(
      "clinicalLibraryReview",
      id,
      review,
      {
        itemKind: review.itemKind,
        itemId: review.itemId,
        itemVersion: review.itemVersion,
        status: review.status,
        humanReviewConfirmed: review.humanReviewConfirmed,
      },
      {
        type: existing ? "ClinicalLibraryReviewUpdated.v1" : "ClinicalLibraryReviewRecorded.v1",
        reason: `Revisão clínica da biblioteca (${review.itemKind}:${review.itemId}@${review.itemVersion} → ${review.status})`,
      },
    );
  }
}

const stopWords = new Set(
  "ao aos as com como da das de do dos e em na nas no nos o os ou para pela pelo por que qual quais se um uma".split(
    " ",
  ),
);

function tokens(text: string) {
  const result = [];
  for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)) {
    const term = fold(match[0]);
    if (term.length >= 2 && !stopWords.has(term)) result.push({ term, start: match.index });
  }
  return result;
}

function rankKnowledge(documents: KnowledgeDocument[], query: string, limit: number) {
  const terms = new Set(tokens(query).map(({ term }) => term));
  if (!terms.size || limit <= 0) return [];
  const chunks = documents.flatMap((document) => {
    const words = tokens(document.contentText);
    const result = [];
    for (let offset = 0; offset < words.length; offset += 70) {
      const block = words.slice(offset, offset + 90);
      const counts = new Map<string, number>();
      let firstMatch: number | undefined;
      for (const { term, start } of block) {
        if (!terms.has(term)) continue;
        firstMatch ??= start;
        counts.set(term, (counts.get(term) ?? 0) + 1);
      }
      result.push({ document, length: block.length, counts, firstMatch });
      if (offset + 90 >= words.length) break;
    }
    return result;
  });
  if (!chunks.length) return [];
  const average = chunks.reduce((sum, { length }) => sum + length, 0) / chunks.length;
  const frequencies = new Map<string, number>();
  for (const { counts } of chunks)
    for (const term of counts.keys()) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  const best = new Map<string, KnowledgeSearchHit>();
  for (const { document, counts, length, firstMatch } of chunks) {
    if (firstMatch === undefined) continue;
    let score = 0;
    const normalization = 1.2 * (0.25 + (0.75 * length) / average);
    for (const [term, frequency] of counts) {
      const documentFrequency = frequencies.get(term) ?? 0;
      const idf = Math.log1p((chunks.length - documentFrequency + 0.5) / (documentFrequency + 0.5));
      score += (idf * frequency * 2.2) / (frequency + normalization);
    }
    if (score <= (best.get(document.id)?.score ?? 0)) continue;
    const text = document.contentText;
    const start = Math.max(0, firstMatch - 100);
    const end = Math.min(text.length, start + 420);
    const excerpt = `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
    best.set(document.id, {
      documentId: document.id,
      title: document.title,
      category: document.category,
      sourceReference: document.sourceReference || document.fileName,
      excerpt,
      score,
    });
  }
  return [...best.values()]
    .toSorted((a, b) => b.score - a.score || a.documentId.localeCompare(b.documentId))
    .slice(0, Math.min(limit, 20));
}
