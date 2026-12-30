import { trackExamIssue } from "./exam-order-tracking";
import {
  assertPatientRecord,
  assertUnconflictedStream,
  buildDocumentRenderModel,
  confirmReviewResponse,
  decorativeLetterhead,
  loadReviewedRecord,
  readApprovedDocument,
  readCurrentDocumentRevision,
  reviewedDocumentPresentation,
  type ReviewedRecord,
} from "./document-output";
import { Schema } from "effect";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import {
  prepareDocumentReviewSchema,
  confirmDocumentReviewSchema,
  documentIssueSnapshotSchema,
  type ConfirmDocumentReviewResult,
  type DocumentIdentityState,
  type DocumentIssue,
  type DocumentKind,
  type DocumentOutput,
  type DocumentOutputInput,
  type PreparedDocumentSnapshot,
  type PrepareDocumentReview,
  type DocumentReviewResult,
} from "@pluma/contracts/clinical/document-review";
import type { DocumentContent } from "@pluma/contracts/clinical/document-purpose";
import { isValidCpf, normalizeCpf } from "@pluma/contracts/patient";
import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { clinicDate } from "@pluma/clinical-domain/clinic-calendar";
import {
  normalizeDocumentPurpose,
  validateDocumentPurpose,
} from "@pluma/clinical-domain/document-purpose";
import {
  assessPrescriptionRegime,
  prescriptionDeliveryDecision,
} from "@pluma/clinical-domain/prescription-regime";
import { countClinicalTemplateFields } from "@pluma/shared/rich-text";
import { renderRichTextToHtml, expectEncounterContext } from "@pluma/clinical-domain/payload";
import { AppError } from "@pluma/shared/errors";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { requirePrescriptionDelivery } from "../services/prescription-delivery";
import { requirePrescriptionClinicalOutput } from "../services/prescription-output-safety";
import { newId } from "@pluma/shared/ids";
import type { Vault } from "@pluma/vault-store";
import { readLocalAuthStateReadonly, hasVaultSession } from "../auth/local-auth";
import { stableId } from "../services/encounter-identity";
import { requireWarningOverride } from "../services/prescription-review";
import type { ClinicalContext } from "./context";
import type { NativeEncounters } from "./encounters";
import type { NativeDocuments } from "./documents";
import { resolvePrescriptionSafety } from "./prescription-safety";
import { NativeLibrary } from "./library";
import type { RichDocumentPurpose } from "@pluma/contracts/clinical/document-purpose";
import type { EncounterDocumentKind } from "@pluma/contracts/clinical/encounter-documents";

export { readApprovedDocument, readCurrentDocumentRevision, reviewedDocumentPresentation };

type PreparedSource =
  | {
      protocol?: never;
      protocolContextRevision?: never;
      proposal?: never;
      verifyProtocolAmendment?: never;
    }
  | {
      protocol: PrescriptionProposal;
      protocolContextRevision: string;
      // Authenticated AI proposal evidence/grant verifier. Never accepts a caller-provided verifier.
      proposal: { id: string; documentId: string; verify: (context: ClinicalContext) => void };
      verifyProtocolAmendment?: never;
    }
  | {
      protocol: PrescriptionProposal;
      protocolContextRevision: string;
      proposal?: never;
      // A prior protocol evaluation depends on the as-of encounter context as well as fact heads.
      verifyProtocolAmendment: (context: ClinicalContext) => void;
    };
type Lease = {
  actorId: string;
  sessionId: string;
  input: PrepareDocumentReview;
  snapshot: PreparedDocumentSnapshot;
  issues: readonly DocumentIssue[];
  digest: string;
  scopeDigest: string;
  expiresAt: number;
  bytes: number;
  expiryTimer: ReturnType<typeof setTimeout>;
  source: PreparedSource;
};
const ttlMs = 10 * 60_000;
const leases = new WeakMap<Vault, Map<string, Lease>>();
function dropLease(map: Map<string, Lease>, id: string): void {
  const lease = map.get(id);
  if (lease) clearTimeout(lease.expiryTimer);
  map.delete(id);
}
export function clearDocumentReviews(vault: Vault): void {
  const map = leases.get(vault);
  if (map) for (const id of map.keys()) dropLease(map, id);
  leases.delete(vault);
}
function reviewMap(vault: Vault) {
  let map = leases.get(vault);
  if (!map) {
    map = new Map();
    leases.set(vault, map);
  }
  const now = Date.now();
  const activeSessions = new Set(
    readLocalAuthStateReadonly(vault)
      .state.sessions.filter((s) => Date.parse(s.expiresAt) > now)
      .map((s) => s.id),
  );
  for (const [key, lease] of map) {
    if (lease.expiresAt <= now || !activeSessions.has(lease.sessionId)) dropLease(map, key);
  }
  return map;
}
export function readDocumentOutput(
  context: ClinicalContext,
  input: DocumentOutputInput,
): DocumentOutput {
  const scope = {
    kind: input.kind,
    sourceId: input.sourceId,
    patientId: input.patientId,
    sourceHead: input.expectedSourceHead,
  };
  const blocked = (reason: string): DocumentOutput => ({ ...scope, status: "blocked", reason });
  try {
    const approved = readCurrentDocumentRevision(context, input);
    const { issue } = approved;
    if (issue.mode === "clinical_record")
      return blocked("Registro clínico interno, sem autorização para entrega ou dispensação.");
    const identity = issue.identity;
    if (identity.kind !== "complete")
      return blocked("Identificação documental incompleta. Revise a emissão.");
    if (
      identity.attestation.patientDemographicsHead !==
      context.patient(input.patientId).revision.head
    )
      return blocked("O cadastro conferido do paciente mudou. Revise novamente a emissão.");
    if (input.kind === "prescription") {
      const prescription = context.require("prescription", input.sourceId).entity;
      requirePrescriptionDelivery(
        prescription,
        issue.mode === "paper" ? "paper" : "electronic",
        new Date().toISOString(),
      );
      requirePrescriptionClinicalOutput(context, prescription);
    }
    // Paper is a reprint of the reviewed issuer, not an attestation by the logged-in reader.
    const { title, lines, logoDataUrl, marginMm } = reviewedDocumentPresentation(context, approved);
    const user =
      issue.mode === "electronic_candidate" &&
      roleHasPermission(context.actor.role, "clinical:write") &&
      context.actor.id === identity.issuer.userId
        ? readLocalAuthStateReadonly(context.vault).state.users.find(
            (item) => item.id === context.actor.id,
          )
        : undefined;
    const signingEligible =
      !!user &&
      user.name === identity.issuer.name &&
      (user.documentProfileRevision ?? user.updatedAt) === identity.issuer.profileRevision &&
      (user.signingIdentity ? context.intent(user.signingIdentity) : null) ===
        identity.issuer.signingIdentityDigest &&
      context.intent(user.professionalDocumentProfile ?? null) ===
        context.intent(identity.issuer.professionalProfile);
    return {
      ...scope,
      status: issue.mode,
      sourceUpdatedAt: approved.sourceUpdatedAt,
      issueReviewDigest: issue.reviewDigest,
      signingEligible,
      title,
      text: lines.join("\n"),
      ...(logoDataUrl ? { logoDataUrl } : {}),
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  } catch (error) {
    if (error instanceof AppError && error.status === 409) return blocked(error.message);
    throw error;
  }
}
export function documentView<K extends DocumentKind>(record: ClinicalRecord<K>) {
  return { ...record.entity, sourceHead: record.revision.head };
}

function resolveIdentity(
  context: ClinicalContext,
  patientId: string,
  input: PrepareDocumentReview,
  preparedAt: string,
): DocumentIdentityState {
  const patient = context.patient(patientId);
  const user = readLocalAuthStateReadonly(context.vault).state.users.find(
    (u) => u.id === context.actor.id,
  );
  if (!user) throw new AppError("Autenticação necessária.", 401);
  const profile = user.professionalDocumentProfile ?? null;
  const issuer = {
    userId: user.id,
    name: user.name,
    profileRevision: user.documentProfileRevision ?? user.updatedAt,
    registrationVerification: "self_declared" as const,
    signingIdentityDigest: user.signingIdentity ? context.intent(user.signingIdentity) : null,
    professionalProfile: profile,
  };
  const cpf = isValidCpf(patient.documentId) ? normalizeCpf(patient.documentId) : null;
  const address = input.content.kind === "prescription" ? patient.address.trim() : "";
  const subject = {
    kind: "patient" as const,
    patientId,
    patientDemographicsHead: patient.revision.head,
    person: { name: patient.fullName, cpf },
    ...(address && { residentialAddress: address }),
  };
  const check = input.identityCheck;
  const companionRequired = input.content.purpose.kind === "accompaniment";
  const missing: string[] = [];
  if (!profile)
    missing.push("Perfil profissional (CRM/UF, RQE quando aplicável, contato e endereço).");
  if (!cpf) missing.push("CPF do paciente.");
  if (!check) missing.push("Conferência de identificação oficial com foto e CPF.");
  if (check && check.patient.expectedDemographicsHead !== patient.revision.head)
    throw new AppError("O cadastro do paciente mudou. Confira a identificação novamente.", 409);
  if (input.content.kind === "prescription" && !address)
    missing.push("Endereço residencial do paciente.");
  if (companionRequired && !check?.subjectCompanion) missing.push("Identificação do acompanhante.");
  if (!companionRequired && check?.subjectCompanion)
    throw new AppError("O acompanhante não é o destinatário deste documento.", 400);
  if (check?.subjectCompanion && check.subjectCompanion.person.cpf === cpf)
    throw new AppError("Identifique o acompanhante separadamente do paciente.", 400);
  if (check?.requester.kind === "legal_representative" && check.requester.person.cpf === cpf)
    throw new AppError("Identifique o representante separadamente do paciente.", 400);
  if (missing.length || !cpf || !profile || !check) {
    return {
      kind: "internal_only",
      issuer,
      subject,
      missing: missing.length ? missing : ["Identificação incompleta."],
    };
  }
  return {
    kind: "complete",
    issuer: { ...issuer, professionalProfile: profile },
    subject:
      companionRequired && check.subjectCompanion
        ? { kind: "companion", person: check.subjectCompanion.person }
        : { ...subject, person: { ...subject.person, cpf } },
    requester:
      check.requester.kind === "self"
        ? { kind: "self" }
        : { kind: "legal_representative", person: check.requester.person },
    attestation: {
      reviewedByUserId: user.id,
      reviewedAt: preparedAt,
      patientChecked: true,
      patientDemographicsHead: patient.revision.head,
      ...(check.requester.kind === "legal_representative" && { requesterCheck: true as const }),
      ...(companionRequired && { companionCheck: true as const }),
    },
  };
}

export function assertRichDocumentPurpose(
  context: ClinicalContext,
  templateId: string | null,
  purpose: RichDocumentPurpose | undefined,
  documentKind: EncounterDocumentKind,
) {
  const selected = purpose?.kind ?? "internal_record";
  const expected =
    selected === "referral"
      ? "referral"
      : selected === "guidance"
        ? "guidance"
        : selected === "circumstantial_report" || selected === "specialized_report"
          ? "report"
          : null;
  if (expected && expected !== documentKind)
    throw new AppError("A finalidade não corresponde ao tipo do documento.", 400);
  if (templateId) {
    const template = new NativeLibrary(context).getTemplate(templateId);
    if ((template.purposeTemplate?.kind ?? "internal_record") !== selected)
      throw new AppError("A finalidade não corresponde ao modelo selecionado.", 400);
  }
}
export class NativeDocumentReviews {
  constructor(
    private readonly context: ClinicalContext,
    private readonly encounters: NativeEncounters,
    private readonly documents: NativeDocuments,
    private readonly sessionId: string | undefined,
  ) {}
  private requireSession() {
    if (
      !this.sessionId ||
      !hasVaultSession(this.context.vault, this.sessionId, this.context.actor.id)
    )
      throw new AppError("Autenticação necessária para revisar o documento.", 401);
    return this.sessionId;
  }

  private scope(input: PrepareDocumentReview, content: DocumentContent) {
    const context = this.context;
    context.writePermission(content.kind);
    const editor = input.editorScope;
    const patient = context.patient(editor.patientId);
    assertUnconflictedStream(context, editor.patientId);
    const all = context.listIncludingDeleted("consultation", editor.patientId);
    for (const record of all) assertUnconflictedStream(context, record.streamId);
    const active = all.filter((r) => !r.deleted && r.entity.status === "in_progress");
    let consultationId: string | null = null;
    let encounterHead: string | null = null;
    let draftRevision: string | null = null;
    let draftEpoch: readonly string[] = [];
    if (editor.kind === "active") {
      const encounter = context.require("consultation", editor.consultationId);
      assertUnconflictedStream(context, encounter.streamId);
      if (
        encounter.entity.patientId !== editor.patientId ||
        encounter.entity.status !== "in_progress" ||
        active.length !== 1 ||
        active[0]?.entityId !== editor.consultationId
      )
        throw new AppError("O atendimento ativo mudou. Reabra o formulário.", 409);
      context.expected(encounter.entity.updatedAt, editor.expectedEncounterUpdatedAt);
      consultationId = editor.consultationId;
      encounterHead = encounter.revision.head;
      if (content.kind !== "encounterDocument") {
        const allDrafts = context
          .listIncludingDeleted("clinicalFormDraft", editor.patientId)
          .filter(
            (r) =>
              r.entity.authorUserId === context.actor.id &&
              r.entity.consultationId === consultationId &&
              r.entity.formType === content.kind,
          );
        for (const entry of allDrafts) assertUnconflictedStream(context, entry.streamId);
        draftEpoch = allDrafts.map((r) => r.revision.head).toSorted();
        const drafts = allDrafts.filter((r) => !r.deleted);
        if (drafts.length > 1)
          throw new AppError("Rascunhos em conflito. Revise antes de continuar.", 409);
        const draft = drafts[0];
        draftRevision = draft?.revision.factId ?? null;
        context.expected(draftRevision, editor.expectedDraftRevision);
      } else if (editor.expectedDraftRevision !== null) {
        throw new AppError("Rascunho clínico não corresponde a este tipo de documento.", 409);
      }
    } else if (active.length) {
      throw new AppError("Existe um atendimento ativo. Confira o contexto do documento.", 409);
    }
    if (input.reuseSource) {
      const origin = loadReviewedRecord(
        context,
        input.reuseSource.kind,
        input.reuseSource.sourceId,
      );
      assertPatientRecord(context, origin, editor.patientId);
      context.expected(origin.revision.head, input.reuseSource.sourceHead);
    }
    let target: ReviewedRecord | null = null;
    if (input.target.operation !== "create") {
      target = loadReviewedRecord(context, content.kind, input.target.id);
      assertPatientRecord(context, target, editor.patientId);
      context.expected(target.revision.head, input.target.expectedSourceHead);
      context.expected(target.entity.updatedAt, input.target.expectedUpdatedAt);
      consultationId = target.entity.consultationId;
      context.link(editor.patientId, consultationId);
      if (content.kind === "encounterDocument") {
        if (input.target.operation === "certify")
          assertRichDocumentPurpose(
            context,
            content.templateId,
            content.purpose,
            content.documentKind,
          );
        if (
          target.kind !== "encounterDocument" ||
          (input.target.operation === "certify"
            ? !!target.entity.certification
            : !target.entity.certification)
        )
          throw new AppError("O estado de aprovação do documento mudou.", 409);
        if (
          target.entity.templateId !== content.templateId ||
          (target.entity.purpose?.kind ?? "internal_record") !== content.purpose.kind ||
          target.entity.kind !== content.documentKind
        )
          throw new AppError(
            "A revisão não pode mudar a finalidade ou modelo original do documento.",
            409,
          );
        if (
          input.target.operation === "certify" &&
          (editor.kind !== "active" ||
            editor.consultationId !== consultationId ||
            target.entity.createdByUserId !== context.actor.id)
        )
          throw new AppError("Certifique o rascunho no atendimento ativo correspondente.", 409);
      } else {
        if (
          "outsideEncounterReason" in target.entity &&
          content.outsideEncounterReason !== target.entity.outsideEncounterReason
        )
          throw new AppError("Preserve o contexto original do documento.", 409);
      }
    }
    const targetEncounter = consultationId ? context.require("consultation", consultationId) : null;
    if (targetEncounter) assertUnconflictedStream(context, targetEncounter.streamId);
    if (content.kind !== "encounterDocument")
      expectEncounterContext(consultationId, content.outsideEncounterReason);
    const layout = input.letterheadId ? context.require("letterhead", input.letterheadId) : null;
    if (layout) {
      if (!layout.entity.sharedWithClinic && layout.entity.ownerUserId !== context.actor.id)
        throw new AppError("Timbrado indisponível.", 404);
      assertUnconflictedStream(context, layout.streamId);
      context.expected(layout.revision.head, input.expectedLetterheadSourceHead ?? null);
    }
    return {
      patientId: patient.id,
      consultationId,
      target,
      layout: layout ? decorativeLetterhead(layout) : undefined,
      scopeDigest: context.intent({
        patient: patient.revision.head,
        encounterHead,
        draftRevision,
        draftEpoch,
        outsideEpoch: editor.kind === "outside" ? all.map((r) => r.revision.head).toSorted() : null,
        target: target?.revision.head ?? null,
        targetEncounter: targetEncounter?.revision.head ?? null,
        layout: layout?.revision.head ?? null,
      }),
    };
  }

  private build(input: PrepareDocumentReview, source: PreparedSource, preparedAt: string) {
    const content = normalizeDocumentPurpose(input.content);
    const scope = this.scope(input, content);
    if (input.reuseSource && (source.protocol || source.proposal))
      throw new AppError("Reutilização exige nova revisão manual.", 409);
    const verifiedIdentity = resolveIdentity(this.context, scope.patientId, input, preparedAt);
    const documentDate = clinicDate(preparedAt);
    const requesterRole =
      verifiedIdentity.kind === "complete"
        ? verifiedIdentity.requester.kind
        : input.identityCheck?.requester.kind;
    const issues: DocumentIssue[] = [
      ...validateDocumentPurpose(content, input.mode, {
        subjectKind: verifiedIdentity.subject.kind,
        ...(requesterRole && { requesterRole }),
        documentDate,
      }),
    ];
    if (verifiedIdentity.kind === "internal_only" && input.mode !== "clinical_record")
      issues.push(
        ...verifiedIdentity.missing.map((message) => ({
          code: "identity.incomplete",
          severity: "blocking" as const,
          message,
        })),
      );
    if (content.kind === "encounterDocument" && countClinicalTemplateFields(content.contentJson))
      issues.push({
        code: "document.pending_field",
        severity: "blocking",
        message: "Preencha ou remova os campos IA pendentes.",
      });
    const assessment =
      content.kind === "prescription"
        ? resolvePrescriptionSafety(
            this.context,
            scope.patientId,
            content.medications,
            scope.consultationId,
            source.protocol?.alerts.some((a) => a.code === "renal_estimate") ?? false,
          )
        : undefined;
    const regimeAssessment = assessment
      ? assessPrescriptionRegime(assessment.resolvedLines)
      : undefined;
    if (assessment && regimeAssessment) {
      const alerts = [...(source.protocol?.alerts ?? []), ...assessment.alerts];
      for (const alert of alerts) {
        issues.push({
          code: alert.code,
          severity: alert.severity,
          message: alert.message,
          ...(alert.reference && { reference: alert.reference }),
        });
      }
      const op =
        input.mode === "clinical_record"
          ? "internal_record"
          : input.mode === "paper"
            ? "paper"
            : "electronic";
      const decision = prescriptionDeliveryDecision(regimeAssessment, op, preparedAt);
      if (decision.status === "blocked")
        issues.push({ code: decision.code, severity: "blocking", message: decision.guidance });
    }
    const renderModel = buildDocumentRenderModel(
      content,
      verifiedIdentity,
      input.mode,
      documentDate,
    );
    if (
      input.mode !== "clinical_record" &&
      [renderModel.title, ...renderModel.sections.flatMap((s) => [s.title, ...s.lines])].some(
        (line) => /\{\{[^{}]+\}\}/u.test(line),
      )
    )
      issues.push({
        code: "document.unresolved_variable",
        severity: "blocking",
        message: "Confirme ou remova as variáveis de modelo não preenchidas antes de emitir.",
      });
    const snapshot: PreparedDocumentSnapshot = {
      schemaVersion: 1,
      kind: content.kind,
      operation: input.target.operation,
      editorScope: input.editorScope,
      target: input.target,
      mode: input.mode,
      identity: verifiedIdentity,
      content,
      ...(input.reuseSource && { reuseSource: input.reuseSource }),
      preparedAt,
      documentDate,
      purpose: content.purpose,
      provenance:
        source.proposal && source.protocol
          ? {
              kind: "ai_proposal",
              proposalId: source.proposal.id,
              protocolId: source.protocol.protocolId,
            }
          : source.protocol
            ? { kind: "protocol_amendment", protocolId: source.protocol.protocolId }
            : { kind: "manual" },
      ...(source.protocol && { protocolContextRevision: source.protocolContextRevision }),
      ...(scope.layout && { layout: scope.layout }),
      ...(assessment && { prescriptionSafety: assessment }),
      ...(regimeAssessment && { regimeAssessment }),
      model: renderModel,
    };
    const unique = [
      ...new Map(issues.map((issue) => [this.context.intent(issue), issue])).values(),
    ];
    const digest = this.context.intent({
      snapshot,
      issues: unique,
      scope: scope.scopeDigest,
      protocol: source.protocol?.protocolId ?? null,
      proposalId: source.proposal?.id ?? null,
    });
    return { snapshot, issues: unique, digest, scope };
  }

  prepare(raw: unknown, source: PreparedSource = {}): DocumentReviewResult {
    const sessionId = this.requireSession();
    const input = Schema.decodeUnknownSync(prepareDocumentReviewSchema, {
      onExcessProperty: "error",
    })(raw);
    const preparedAt = this.context.now();
    const { snapshot, issues, digest, scope } = this.build(input, source, preparedAt);
    if (issues.some((i) => i.severity === "blocking"))
      return { status: "blocked", reviewId: null, expiresAt: null, snapshot, issues };
    if (source.proposal && this.context.find("prescription", source.proposal.documentId))
      throw new AppError("Esta proposta já foi registrada.", 409);
    const map = reviewMap(this.context.vault);
    const own = [...map].filter(([, l]) => l.sessionId === sessionId);
    if (own.length >= 8) dropLease(map, own[0]![0]);
    if (map.size >= 32) dropLease(map, map.keys().next().value!);
    const bytes =
      Buffer.byteLength(JSON.stringify(snapshot)) +
      Buffer.byteLength(JSON.stringify(input)) +
      Buffer.byteLength(JSON.stringify(source.protocol ?? null));
    if (bytes > 2_000_000)
      throw new AppError("Documento muito extenso. Reduza o conteúdo e revise novamente.", 400);
    let retained = [...map.values()].reduce((sum, entry) => sum + entry.bytes, 0);
    while (retained + bytes > 8_000_000 && map.size) {
      const oldest = map.keys().next().value!;
      retained -= map.get(oldest)!.bytes;
      dropLease(map, oldest);
    }
    const reviewId = newId(),
      expiresAt = Date.now() + ttlMs;
    const expiryTimer = setTimeout(() => map.delete(reviewId), ttlMs).unref();
    map.set(reviewId, {
      actorId: this.context.actor.id,
      sessionId,
      input,
      snapshot,
      issues,
      digest,
      scopeDigest: scope.scopeDigest,
      expiresAt,
      bytes,
      expiryTimer,
      source,
    });
    return {
      status: "reviewable",
      reviewId,
      expiresAt: new Date(expiresAt).toISOString(),
      snapshot,
      issues,
    };
  }

  confirm(raw: unknown): ConfirmDocumentReviewResult {
    const sessionId = this.requireSession();
    const command = Schema.decodeUnknownSync(confirmDocumentReviewSchema, {
      onExcessProperty: "error",
    })(raw);
    const context = this.context;
    // The immutable request ledger is authoritative even after reply loss, process restart
    // or lease expiry. Validate actor, complete intent and original fact, not the current head.
    const replay = context.replay(command.kind, command.requestId, command);
    if (replay) {
      const saved = context.vault.readRequest(command.requestId)!;
      return confirmReviewResponse(command.kind, replay.entity, saved.fact.contentHash);
    }
    const map = reviewMap(context.vault),
      lease = map.get(command.reviewId);
    if (
      !lease ||
      lease.actorId !== context.actor.id ||
      lease.sessionId !== sessionId ||
      lease.snapshot.kind !== command.kind ||
      clinicDate(context.now()) !== lease.snapshot.documentDate
    )
      throw new AppError("Revisão expirada ou indisponível. Revise novamente.", 409);
    lease.source.proposal?.verify(context);
    lease.source.verifyProtocolAmendment?.(context);
    const rebuilt = this.build(lease.input, lease.source, lease.snapshot.preparedAt);
    if (
      rebuilt.digest !== lease.digest ||
      rebuilt.scope.scopeDigest !== lease.scopeDigest ||
      rebuilt.issues.some((i) => i.severity === "blocking")
    )
      throw new AppError("O conteúdo ou as fontes clínicas mudaram. Revise novamente.", 409);
    const warnings = [
      ...new Set(lease.issues.filter((i) => i.severity === "warning").map((i) => i.message)),
    ];
    const override = requireWarningOverride(warnings, command.warningOverride);
    if (lease.snapshot.operation !== "create" && !command.amendmentReason)
      throw new AppError("Informe o motivo da revisão documental.", 400);
    if (lease.snapshot.operation === "create" && command.amendmentReason)
      throw new AppError("Motivo de alteração não se aplica à emissão inicial.", 400);
    const previousDate = rebuilt.scope.target?.entity.updatedAt;
    if (previousDate && Date.parse(previousDate) > Date.parse(context.now()))
      throw new AppError(
        "A data da revisão anterior está no futuro. Confira o relógio antes de continuar.",
        409,
      );
    const now = context.now(previousDate);
    const { snapshot } = lease;
    if (clinicDate(now) !== snapshot.documentDate)
      throw new AppError("A data da emissão mudou. Revise novamente.", 409);
    const issue = Schema.decodeUnknownSync(documentIssueSnapshotSchema)({
      schemaVersion: 1,
      kind: snapshot.kind,
      operation: snapshot.operation,
      mode: snapshot.mode,
      identity: snapshot.identity,
      purpose: snapshot.purpose,
      provenance: snapshot.provenance,
      ...(snapshot.reuseSource && { reuseSource: snapshot.reuseSource }),
      ...(snapshot.protocolContextRevision && {
        protocolContextRevision: snapshot.protocolContextRevision,
      }),
      ...(snapshot.regimeAssessment && { regimeAssessment: snapshot.regimeAssessment }),
      ...(snapshot.prescriptionSafety && { prescriptionSafety: snapshot.prescriptionSafety }),
      preparedAt: snapshot.preparedAt,
      documentDate: snapshot.documentDate,
      issuedAt: now,
      reviewId: command.reviewId,
      reviewDigest: lease.digest,
      contentDigest: context.intent(snapshot.content),
      reviewedByUserId: context.actor.id,
      ...(rebuilt.scope.target && { previousSourceHead: rebuilt.scope.target.revision.head }),
      ...(command.amendmentReason && { amendmentReason: command.amendmentReason }),
      ...(snapshot.layout && { layout: snapshot.layout }),
      issues: lease.issues,
      renderModelVersion: 1,
    });
    const id =
      rebuilt.scope.target?.entityId ??
      lease.source.proposal?.documentId ??
      stableId("document-review", command.reviewId);
    if (!rebuilt.scope.target && context.find(command.kind, id))
      throw new AppError("Esta revisão já foi registrada.", 409);
    // The enclosing NativeClinicalService.perform transaction covers all appends.
    // Preserve prior creator and exact patient/encounter association; record new approving actor.
    const target = rebuilt.scope.target,
      content = snapshot.content;
    const common = {
      id,
      patientId: rebuilt.scope.patientId,
      consultationId: rebuilt.scope.consultationId,
      createdByUserId: target?.entity.createdByUserId ?? context.actor.id,
      createdAt: target?.entity.createdAt ?? now,
      updatedAt: now,
      issue,
    };
    const reason =
      command.amendmentReason ?? override?.reason ?? "Documento registrado após revisão clínica";
    const opts = { requestId: command.requestId, reason };
    const signature = "Revisão clínica registrada; não é assinatura digital ICP-Brasil.";
    switch (content.kind) {
      case "prescription":
        context.save(
          content.kind,
          id,
          this.documents.reviewedPrescription({
            ...common,
            medications: content.medications,
            notes: content.notes,
            outsideEncounterReason: content.outsideEncounterReason,
            protocolId: lease.source.protocol?.protocolId ?? null,
            interactionWarnings: warnings,
            warningAcknowledgementReason: override?.reason ?? null,
            warningAcknowledgedAt: override ? now : null,
          }),
          command,
          opts,
        );
        break;
      case "examRequest":
        context.save(
          content.kind,
          id,
          {
            ...common,
            purpose: content.purpose,
            requestedExams: content.requestedExams,
            clinicalIndication: content.clinicalIndication,
            notes: content.notes,
            outsideEncounterReason: content.outsideEncounterReason,
            signatureDigital: signature,
          },
          command,
          opts,
        );
        trackExamIssue(context, context.require("examRequest", id));
        break;
      case "medicalCertificate":
        context.save(
          content.kind,
          id,
          {
            ...common,
            purpose: content.purpose,
            certificateType: content.certificateType,
            body: content.body,
            startDate: content.startDate,
            durationDays: content.durationDays,
            outsideEncounterReason: content.outsideEncounterReason,
            signatureDigital: signature,
          },
          command,
          opts,
        );
        break;
      case "encounterDocument":
        {
          if (!target || target.kind !== "encounterDocument" || !common.consultationId)
            throw new AppError("Documento de atendimento indisponível.", 409);
          context.save(
            content.kind,
            id,
            {
              ...common,
              consultationId: common.consultationId,
              title: content.title,
              kind: content.documentKind,
              templateId: content.templateId,
              purpose: content.purpose,
              contentJson: content.contentJson,
              renderedHtml: renderRichTextToHtml(content.contentJson),
              certification: {
                kind: "clinician_approved",
                version: (target.entity.certification?.version ?? 0) + 1,
                approvedAt: now,
                approvedByUserId: context.actor.id,
                reason,
              },
            },
            command,
            {
              ...opts,
              type:
                snapshot.operation === "certify"
                  ? "EncounterDocumentCertified.v1"
                  : "EncounterDocumentAmended.v1",
            },
          );
        }
        break;
    }
    const editor = snapshot.editorScope;
    if (editor.kind === "active" && content.kind !== "encounterDocument" && !lease.source.proposal)
      this.encounters.linkFormSubmission(
        editor.patientId,
        editor.consultationId,
        content.kind,
        editor.expectedDraftRevision,
      );
    // Avoid consuming the in-memory lease before SQLite commits. The ledger and
    // stable review ID protect retries even if the HTTP response/transport fails.
    // A second requestId for a committed lease is rejected by the immutable issue
    // (below, source head changes for amendments, and create's ID is deterministic).
    const saved = loadReviewedRecord(context, content.kind, id);
    return confirmReviewResponse(saved.kind, saved.entity, saved.revision.head);
  }
}
