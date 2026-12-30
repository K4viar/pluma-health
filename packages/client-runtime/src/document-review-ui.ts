import {
  absentDiagnosisDisclosure,
  renewDiagnosisDisclosure,
  type CertificatePurpose,
  type DiagnosisDisclosure,
  type TypedRichDocumentPurpose,
} from "@pluma/contracts/clinical/document-purpose-fields";
import type { DocumentContent } from "@pluma/contracts/clinical/document-purpose";
import type {
  DocumentReuseSource,
  DocumentMode,
  DocumentLayoutSnapshot,
  ConfirmDocumentReview,
  ConfirmDocumentReviewResult,
  DocumentTarget,
  EditorScope,
  DocumentReviewResult,
  IdentityCheckInput,
  PrepareDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import { stableJsonStringify } from "@pluma/shared/json";
import { formatCpf, formatDate } from "@pluma/shared/patient-display";
import { isValidCpf } from "@pluma/contracts/patient";

export function assertReviewedReuse(
  actual: DocumentReuseSource | undefined,
  expected: DocumentReuseSource | null | undefined,
) {
  if (stableJsonStringify(actual ?? null) !== stableJsonStringify(expected ?? null))
    throw new Error("A origem revisada não corresponde ao documento solicitado.");
}
export type DocumentReviewSubject = { name: string; cpf: string | null; sourceHead: string | null };

export type ReviewOptions = {
  mode: DocumentMode;
  layout: DocumentLayoutSnapshot | null;
  checkedDemographicsHead: string | null;
  requesterKind: "self" | "legal_representative";
  requesterName: string;
  requesterCpf: string;
  requesterChecked: boolean;
  companionName: string;
  companionCpf: string;
  companionChecked: boolean;
  amendmentReason: string;
};

export function initialReviewOptions(): ReviewOptions {
  return {
    mode: "clinical_record",
    layout: null,
    checkedDemographicsHead: null,
    requesterKind: "self",
    requesterName: "",
    requesterCpf: "",
    requesterChecked: false,
    companionName: "",
    companionCpf: "",
    companionChecked: false,
    amendmentReason: "",
  };
}

export const documentModeLabels: Readonly<Record<DocumentMode, string>> = {
  clinical_record: "Registro clínico interno",
  paper: "Documento em papel",
  electronic_candidate: "Documento eletrônico",
};

/** Consequence of each destination, shown under the (short) select label. */
export const documentModeDescriptions: Readonly<Record<DocumentMode, string>> = {
  clinical_record: "Fica só no prontuário; não é entregue como documento médico.",
  paper: "Para imprimir e assinar à mão.",
  electronic_candidate: "Eletrônico, ainda sem assinatura qualificada.",
};

const digits = (value: string | null) => (value ?? "").replace(/\D/gu, "");

export function reviewIdentityCheck(
  options: ReviewOptions,
  subject: DocumentReviewSubject,
  needsCompanion = false,
): IdentityCheckInput | undefined {
  if (options.mode === "clinical_record") return undefined;
  const head = subject.sourceHead;
  if (
    !head ||
    !/^[A-Za-z0-9_-]{43}$/u.test(head) ||
    options.checkedDemographicsHead !== head ||
    !isValidCpf(digits(subject.cpf))
  ) {
    throw new Error(
      "Confira o documento com foto e o CPF do paciente na versão atual do cadastro.",
    );
  }
  const person = (name: string, cpf: string, checked: boolean) => {
    if (
      !checked ||
      name.trim().length < 2 ||
      !isValidCpf(digits(cpf)) ||
      digits(cpf) === digits(subject.cpf)
    ) {
      throw new Error(
        "Confira nome, documento com foto e CPF da outra pessoa, distintos do paciente.",
      );
    }
    return {
      person: { name: name.trim(), cpf: digits(cpf) },
      photoIdentityChecked: true as const,
      cpfChecked: true as const,
    };
  };
  return {
    patient: { expectedDemographicsHead: head, photoIdentityChecked: true, cpfChecked: true },
    requester:
      options.requesterKind === "self"
        ? { kind: "self" }
        : {
            kind: "legal_representative",
            ...person(options.requesterName, options.requesterCpf, options.requesterChecked),
          },
    ...(needsCompanion && {
      subjectCompanion: person(
        options.companionName,
        options.companionCpf,
        options.companionChecked,
      ),
    }),
  };
}

export function reviewLayoutRequest(options: ReviewOptions) {
  if (!options.layout) return {};
  if (options.mode === "clinical_record")
    throw new Error("Selecione timbrado somente para uma modalidade formal.");
  return {
    letterheadId: options.layout.letterheadId,
    expectedLetterheadSourceHead: options.layout.sourceHead,
  };
}
export function assertPreparedLayout(
  result: DocumentReviewResult,
  layout: DocumentLayoutSnapshot | null,
) {
  if (stableJsonStringify(result.snapshot.layout ?? null) !== stableJsonStringify(layout))
    throw new Error("O timbrado selecionado mudou. Confira e revise novamente.");
}
export function reviewOptionsError(
  options: ReviewOptions,
  subject: DocumentReviewSubject,
  needsCompanion = false,
): string | null {
  try {
    reviewIdentityCheck(options, subject, needsCompanion);
    reviewLayoutRequest(options);
    return null;
  } catch (cause) {
    return cause instanceof Error ? cause.message : "Confira a identidade.";
  }
}

export function canonicalReviewSections(result: DocumentReviewResult) {
  const { snapshot } = result;
  const identity = snapshot.identity;
  const profile = identity.issuer.professionalProfile;
  const lines = [
    `Nome: ${identity.subject.person.name}`,
    `CPF: ${identity.subject.person.cpf ? formatCpf(identity.subject.person.cpf) : "Não informado"}`,
    ...(identity.subject.kind === "patient" && identity.subject.residentialAddress
      ? [`Endereço: ${identity.subject.residentialAddress}`]
      : []),
    `Emitente: ${identity.issuer.name}`,
    ...(profile
      ? [
          `CRM-${profile.crmUf}: ${profile.crmNumber}`,
          `RQE: ${profile.rqe.kind === "number" ? profile.rqe.number : "Nenhum declarado"}`,
          `Endereço profissional: ${profile.address}`,
          ...(profile.phone ? [`Telefone: ${profile.phone}`] : []),
          ...(profile.email ? [`E-mail: ${profile.email}`] : []),
          "Registro profissional autodeclarado; não verificado em conselho.",
        ]
      : ["Perfil profissional incompleto."]),
    ...(identity.kind === "complete" && identity.requester.kind === "legal_representative"
      ? [
          `Representante legal: ${identity.requester.person.name} · CPF ${formatCpf(identity.requester.person.cpf)}`,
        ]
      : []),
    ...(identity.kind === "internal_only"
      ? identity.missing.map((reason) => `Pendente: ${reason}`)
      : []),
    `Data: ${formatDate(snapshot.documentDate)}`,
    `${documentModeLabels[snapshot.mode]} — ${documentModeDescriptions[snapshot.mode]}`,
    ...(snapshot.layout
      ? [
          "Timbrado decorativo: " + snapshot.layout.name,
          "Clínica: " + snapshot.layout.clinicName,
          snapshot.layout.hasLogo ? "Logomarca incluída" : "Sem logomarca",
          "Margem: " + snapshot.layout.marginMm + " mm",
          "Revisão do timbrado: " + snapshot.layout.sourceHead,
        ]
      : snapshot.mode !== "clinical_record"
        ? ["Sem timbrado adicional"]
        : []),
    ...(snapshot.provenance.kind === "manual"
      ? ["Origem: edição clínica manual"]
      : snapshot.provenance.kind === "ai_proposal"
        ? [`Origem: proposta de IA revisada · protocolo ${snapshot.provenance.protocolId}`]
        : [`Origem: revisão de prescrição de protocolo ${snapshot.provenance.protocolId}`]),

    ...(snapshot.reuseSource
      ? [
          `Novo documento a partir de ${snapshot.reuseSource.kind === "prescription" ? "receita" : "solicitação"} anterior: ${snapshot.reuseSource.sourceId} · versão ${snapshot.reuseSource.sourceHead}. A confirmação não altera a origem.`,
        ]
      : []),
    `Vínculo do editor: ${snapshot.editorScope.kind === "active" ? "atendimento atual" : "fora de atendimento"}`,
    ...(snapshot.target.operation === "create"
      ? []
      : [
          `Documento em revisão: ${snapshot.target.id} · versão ${snapshot.target.expectedUpdatedAt}`,
        ]),
    ...("outsideEncounterReason" in snapshot.content && snapshot.content.outsideEncounterReason
      ? [`Motivo fora de atendimento: ${snapshot.content.outsideEncounterReason}`]
      : []),
  ];
  return [{ title: "Identificação e modalidade conferidas", lines }, ...snapshot.model.sections];
}

const identityMismatch = () =>
  new Error("A identidade da revisão retornada mudou. Recarregue o cadastro e revise novamente.");
/** Do not display a response for another patient or a different identity attestation. */
export function assertPreparedIdentity(
  result: DocumentReviewResult,
  subject: DocumentReviewSubject,
  identityCheck: IdentityCheckInput | undefined,
  expectedPatientId: string,
  expectedLayout: DocumentLayoutSnapshot | null = null,
) {
  assertPreparedLayout(result, expectedLayout);
  const snapshot = result.snapshot;
  const identity = snapshot.identity;
  if (
    snapshot.editorScope.patientId !== expectedPatientId ||
    !subject.sourceHead ||
    snapshot.model.mode !== snapshot.mode ||
    snapshot.model.documentDate !== snapshot.documentDate ||
    stableJsonStringify(snapshot.model.identity) !== stableJsonStringify(identity)
  )
    throw identityMismatch();
  if (identity.subject.kind === "patient") {
    if (
      identity.subject.patientId !== expectedPatientId ||
      identity.subject.patientDemographicsHead !== subject.sourceHead ||
      identity.subject.person.name !== subject.name.trim() ||
      digits(identity.subject.person.cpf) !== digits(subject.cpf)
    )
      throw identityMismatch();
    if (identity.kind === "complete" && identityCheck?.subjectCompanion) throw identityMismatch();
  } else {
    if (
      identity.kind !== "complete" ||
      !identityCheck?.subjectCompanion ||
      stableJsonStringify(identity.subject.person) !==
        stableJsonStringify(identityCheck.subjectCompanion.person)
    )
      throw identityMismatch();
  }
  if (identity.kind === "complete") {
    if (
      !identityCheck ||
      identityCheck.patient.expectedDemographicsHead !== subject.sourceHead ||
      identity.attestation.patientDemographicsHead !== subject.sourceHead ||
      identity.requester.kind !== identityCheck.requester.kind ||
      (identity.requester.kind === "legal_representative" &&
        (identityCheck.requester.kind !== "legal_representative" ||
          stableJsonStringify(identity.requester.person) !==
            stableJsonStringify(identityCheck.requester.person)))
    )
      throw identityMismatch();
  } else if (snapshot.mode !== "clinical_record" && result.status === "reviewable")
    throw identityMismatch();
}

export function assertPreparedRxReview(
  result: DocumentReviewResult,
  expected: {
    subject: DocumentReviewSubject;
    identityCheck: IdentityCheckInput | undefined;
    editorScope: EditorScope;
    target: DocumentTarget;
    mode: DocumentMode;
    layout?: DocumentLayoutSnapshot | null;
    proposal?: {
      proposalId: string;
      protocolId: string;
      medications: readonly { medicationName: string; quantity: string }[];
    };
  },
) {
  assertPreparedIdentity(
    result,
    expected.subject,
    expected.identityCheck,
    expected.editorScope.patientId,
    expected.layout ?? null,
  );
  const snapshot = result.snapshot;
  if (
    snapshot.kind !== "prescription" ||
    snapshot.content.kind !== "prescription" ||
    snapshot.identity.subject.kind !== "patient" ||
    snapshot.operation !== expected.target.operation ||
    snapshot.mode !== expected.mode ||
    stableJsonStringify(snapshot.editorScope) !== stableJsonStringify(expected.editorScope) ||
    stableJsonStringify(snapshot.target) !== stableJsonStringify(expected.target) ||
    (expected.proposal
      ? snapshot.provenance.kind !== "ai_proposal" ||
        snapshot.provenance.proposalId !== expected.proposal.proposalId ||
        snapshot.provenance.protocolId !== expected.proposal.protocolId ||
        stableJsonStringify(
          snapshot.content.medications.map(({ medicationName, quantity }) => ({
            medicationName,
            quantity,
          })),
        ) !==
          stableJsonStringify(
            expected.proposal.medications.map(({ medicationName, quantity }) => ({
              medicationName: medicationName.trim(),
              quantity: quantity.trim(),
            })),
          )
      : snapshot.provenance.kind === "ai_proposal") ||
    (result.status === "reviewable" &&
      (!snapshot.prescriptionSafety ||
        !snapshot.regimeAssessment ||
        result.issues.some((item) => item.severity === "blocking")))
  )
    throw new Error("A revisão retornada não corresponde à receita solicitada. Revise novamente.");
}

export function freezeDocumentConfirmCommand(
  previous: ConfirmDocumentReview | null,
  command: ConfirmDocumentReview,
): ConfirmDocumentReview {
  if (previous?.requestId !== command.requestId) return command;
  if (stableJsonStringify(previous) !== stableJsonStringify(command))
    throw new Error(
      "A decisão desta confirmação já foi enviada. Repita a mesma confirmação ou confira o registro antes de preparar outra revisão.",
    );
  return previous;
}

/** The warning set comes only from the server review, not client-generated summaries. */
export function exactRxConfirmCommand(
  previous: ConfirmDocumentReview | null,
  result: DocumentReviewResult,
  requestId: string,
  acknowledged: boolean,
  reason: string,
  amendmentReason = "",
): ConfirmDocumentReview {
  if (
    result.status !== "reviewable" ||
    result.snapshot.kind !== "prescription" ||
    result.issues.some((item) => item.severity === "blocking")
  )
    throw new Error("Emissão bloqueada.");
  const warnings = [
    ...new Set(
      result.issues.filter((item) => item.severity === "warning").map((item) => item.message),
    ),
  ];
  const justification = reason.trim();
  const amendment = amendmentReason.trim();
  if (warnings.length && (!acknowledged || justification.length < 5 || justification.length > 1000))
    throw new Error("Confirme os alertas e a justificativa clínica.");
  if (result.snapshot.operation === "amend" && (amendment.length < 5 || amendment.length > 1000))
    throw new Error("Informe o motivo da alteração.");
  return freezeDocumentConfirmCommand(previous, {
    kind: "prescription",
    reviewId: result.reviewId,
    requestId,
    approved: true,
    warningOverride: warnings.length
      ? { acknowledged: true, reviewedWarnings: warnings, reason: justification }
      : null,
    ...(result.snapshot.operation === "amend" && { amendmentReason: amendment }),
  });
}

export function assertConfirmedRxReview(
  value: ConfirmDocumentReviewResult,
  reviewed: DocumentReviewResult,
): asserts value is Extract<ConfirmDocumentReviewResult, { kind: "prescription" }> {
  const snapshot = reviewed.snapshot;
  if (
    reviewed.status !== "reviewable" ||
    snapshot.content.kind !== "prescription" ||
    value.kind !== "prescription" ||
    value.entity.patientId !== snapshot.editorScope.patientId ||
    value.entity.issue?.reviewId !== reviewed.reviewId ||
    stableJsonStringify(value.entity.issue?.reuseSource ?? null) !==
      stableJsonStringify(snapshot.reuseSource ?? null) ||
    value.entity.sourceHead !== value.sourceHead ||
    (snapshot.target.operation === "amend" && value.entity.id !== snapshot.target.id) ||
    stableJsonStringify(value.entity.medications) !==
      stableJsonStringify(snapshot.content.medications) ||
    value.entity.notes !== snapshot.content.notes ||
    value.entity.outsideEncounterReason !== snapshot.content.outsideEncounterReason
  )
    throw new Error(
      "O registro retornado diverge da receita conferida. Preserve a edição e confira o prontuário.",
    );
}

export function selectDiagnosisDisclosureKind(
  kind: DiagnosisDisclosure["kind"],
  requestOnly = false,
): DiagnosisDisclosure {
  if (kind === "requested")
    return {
      kind,
      requester: "patient",
      writtenConsentRecorded: false,
      diagnosisText: "",
      code: null,
    };
  if (!requestOnly && (kind === "legal_duty" || kind === "just_cause"))
    return { kind, basis: "", diagnosisText: "", code: null };
  return absentDiagnosisDisclosure;
}

export function updateCertificatePurposeField(
  purpose: CertificatePurpose,
  patch:
    | { kind: "attendanceDate"; value: string | null }
    | { kind: "startTime"; value: string | null }
    | { kind: "endTime"; value: string | null }
    | { kind: "startDate"; value: string | null }
    | { kind: "durationDays"; value: number | null }
    | { kind: "evaluationDate"; value: string | null }
    | { kind: "finality"; value: string }
    | { kind: "assessment"; value: string }
    | { kind: "ordinaryHealthStatementConfirmed"; value: boolean }
    | { kind: "diagnosisDisclosure"; value: DiagnosisDisclosure }
    | { kind: "minimumNecessaryConfirmed"; value: boolean },
): CertificatePurpose {
  switch (purpose.kind) {
    case "attendance":
      if (patch.kind === "attendanceDate") return { ...purpose, attendanceDate: patch.value };
      if (patch.kind === "startTime") return { ...purpose, startTime: patch.value };
      if (patch.kind === "endTime") return { ...purpose, endTime: patch.value };
      return purpose;
    case "medical_leave":
      if (patch.kind === "startDate")
        return {
          ...purpose,
          startDate: patch.value,
          diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
        };
      if (patch.kind === "durationDays")
        return {
          ...purpose,
          durationDays: patch.value,
          diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
        };
      if (patch.kind === "diagnosisDisclosure")
        return { ...purpose, diagnosisDisclosure: patch.value };
      return purpose;
    case "accompaniment":
      if (patch.kind === "attendanceDate") return { ...purpose, attendanceDate: patch.value };
      if (patch.kind === "durationDays") return { ...purpose, durationDays: patch.value };
      return purpose;
    case "health_statement":
      if (patch.kind === "evaluationDate") return { ...purpose, evaluationDate: patch.value };
      if (patch.kind === "finality")
        return {
          ...purpose,
          finality: patch.value,
          diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
          minimumNecessaryConfirmed: false,
          ordinaryHealthStatementConfirmed: false,
        };
      if (patch.kind === "assessment")
        return {
          ...purpose,
          assessment: patch.value,
          minimumNecessaryConfirmed: false,
          ordinaryHealthStatementConfirmed: false,
        };
      if (patch.kind === "ordinaryHealthStatementConfirmed")
        return { ...purpose, ordinaryHealthStatementConfirmed: patch.value };
      if (patch.kind === "diagnosisDisclosure")
        return {
          ...purpose,
          diagnosisDisclosure: patch.value,
          minimumNecessaryConfirmed: false,
        };
      if (patch.kind === "minimumNecessaryConfirmed")
        return { ...purpose, minimumNecessaryConfirmed: patch.value };
      return purpose;
    case "internal_legacy":
      return purpose;
    default:
      return purpose;
  }
}

export function updateRichPurposeField(
  purpose: TypedRichDocumentPurpose,
  patch:
    | { kind: "destination"; value: string }
    | { kind: "reason"; value: string }
    | { kind: "summary"; value: string }
    | { kind: "priority"; value: "not_specified" | "routine" | "urgent" }
    | { kind: "addressee"; value: string }
    | { kind: "finality"; value: string }
    | { kind: "followUpStart"; value: string | null }
    | {
        kind: "reportText";
        field:
          | "course"
          | "therapy"
          | "prognosis"
          | "results"
          | "discussion"
          | "references"
          | "legalBasis"
          | "conclusion";
        value: string;
      }
    | { kind: "notExpertAssessmentConfirmed"; value: boolean }
    | { kind: "instructions"; value: string }
    | { kind: "returnAdvice"; value: string }
    | { kind: "diagnosisDisclosure"; value: DiagnosisDisclosure }
    | { kind: "minimumNecessaryConfirmed"; value: boolean },
): TypedRichDocumentPurpose {
  if (patch.kind === "minimumNecessaryConfirmed")
    return { ...purpose, minimumNecessaryConfirmed: patch.value };
  switch (purpose.kind) {
    case "referral":
      if (patch.kind === "destination")
        return {
          ...purpose,
          destination: patch.value,
          minimumNecessaryConfirmed: false,
          diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
        };
      if (patch.kind === "reason")
        return { ...purpose, reason: patch.value, minimumNecessaryConfirmed: false };
      if (patch.kind === "summary")
        return { ...purpose, summary: patch.value, minimumNecessaryConfirmed: false };
      if (patch.kind === "priority") return { ...purpose, priority: patch.value };
      if (patch.kind === "diagnosisDisclosure")
        return { ...purpose, diagnosisDisclosure: patch.value, minimumNecessaryConfirmed: false };
      return purpose;
    case "circumstantial_report":
    case "specialized_report":
      if (patch.kind === "addressee")
        return {
          ...purpose,
          addressee: patch.value,
          minimumNecessaryConfirmed: false,
          diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
        };
      if (patch.kind === "finality")
        return {
          ...purpose,
          finality: patch.value,
          notExpertAssessmentConfirmed: false,
          minimumNecessaryConfirmed: false,
          diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
        };
      if (patch.kind === "followUpStart") return { ...purpose, followUpStart: patch.value };
      if (patch.kind === "notExpertAssessmentConfirmed")
        return { ...purpose, notExpertAssessmentConfirmed: patch.value };
      if (patch.kind === "diagnosisDisclosure")
        return { ...purpose, diagnosisDisclosure: patch.value, minimumNecessaryConfirmed: false };
      if (patch.kind === "reportText") {
        if (
          purpose.kind === "circumstantial_report" &&
          patch.field !== "course" &&
          patch.field !== "therapy" &&
          patch.field !== "prognosis"
        )
          return purpose;
        return { ...purpose, [patch.field]: patch.value, minimumNecessaryConfirmed: false };
      }
      return purpose;
    case "guidance":
      if (patch.kind === "instructions")
        return { ...purpose, instructions: patch.value, minimumNecessaryConfirmed: false };
      if (patch.kind === "returnAdvice")
        return { ...purpose, returnAdvice: patch.value, minimumNecessaryConfirmed: false };
      return purpose;
    default:
      return purpose;
  }
}

export function collectReviewWarnings(review: DocumentReviewResult | undefined): string[] {
  return [
    ...new Set(
      review?.issues.filter((item) => item.severity === "warning").map((item) => item.message) ??
        [],
    ),
  ];
}

export async function preparePurposeReview(input: {
  target: DocumentTarget | null;
  reuseSource?: DocumentReuseSource | undefined;
  content: DocumentContent;
  options: ReviewOptions;
  subject: DocumentReviewSubject;
  patientId: string;
  needsCompanion: boolean;
  verify: () => void;
  scopeForReview: () => Promise<EditorScope>;
  assertPreparedReview: (scope: EditorScope) => void;
  prepare: (request: PrepareDocumentReview) => Promise<DocumentReviewResult>;
  missingTargetMessage?: string;
}): Promise<DocumentReviewResult> {
  input.verify();
  if (!input.target)
    throw new Error(
      input.missingTargetMessage ?? "Reabra o documento para confirmar sua revisão de origem.",
    );
  if (input.target.operation !== "create" && input.options.amendmentReason.trim().length < 5)
    throw new Error("Informe o motivo da alteração.");
  const identityCheck = reviewIdentityCheck(input.options, input.subject, input.needsCompanion);
  const editorScope = await input.scopeForReview();
  input.verify();
  input.assertPreparedReview(editorScope);
  const review = await input.prepare({
    target: input.target,
    ...(input.reuseSource && { reuseSource: input.reuseSource }),
    editorScope,
    mode: input.options.mode,
    content: input.content,
    ...(identityCheck && { identityCheck }),
    ...reviewLayoutRequest(input.options),
  });
  input.verify();
  input.assertPreparedReview(editorScope);
  assertReviewedReuse(review.snapshot.reuseSource, input.reuseSource);
  if (
    review.snapshot.kind !== input.content.kind ||
    review.snapshot.mode !== input.options.mode ||
    stableJsonStringify(review.snapshot.target) !== stableJsonStringify(input.target) ||
    stableJsonStringify(review.snapshot.editorScope) !== stableJsonStringify(editorScope)
  )
    throw new Error("A revisão retornada não corresponde ao documento solicitado.");
  assertPreparedIdentity(
    review,
    input.subject,
    identityCheck,
    input.patientId,
    input.options.layout,
  );
  return review;
}

export async function confirmPurposeReview(input: {
  review: DocumentReviewResult;
  requestId: string;
  target: DocumentTarget | null;
  warnings: readonly string[];
  warningAck: boolean;
  warningReason: string;
  amendmentReason: string;
  frozenCommand: ConfirmDocumentReview | null;
  freezeCommand: (command: ConfirmDocumentReview) => void;
  verify: () => void;
  assertPreparedReview: (scope: EditorScope) => void;
  confirm: (command: ConfirmDocumentReview) => Promise<ConfirmDocumentReviewResult>;
}): Promise<ConfirmDocumentReviewResult> {
  input.verify();
  const { review } = input;
  if (review.status !== "reviewable")
    throw new Error("A revisão não permite confirmar este documento.");
  input.assertPreparedReview(review.snapshot.editorScope);
  let command = input.frozenCommand;
  if (!command) {
    if (input.warnings.length && (!input.warningAck || input.warningReason.trim().length < 5))
      throw new Error("Confirme os alertas e a decisão clínica.");
    command = {
      kind: review.snapshot.kind,
      reviewId: review.reviewId,
      requestId: input.requestId,
      approved: true,
      ...(input.warnings.length && {
        warningOverride: {
          acknowledged: true,
          reviewedWarnings: [...input.warnings],
          reason: input.warningReason.trim(),
        },
      }),
      ...(input.target?.operation !== "create" && {
        amendmentReason: input.amendmentReason.trim(),
      }),
    };
    input.freezeCommand(command);
  }
  if (command.requestId !== input.requestId || command.reviewId !== review.reviewId)
    throw new Error("Prepare uma nova revisão do documento.");
  const result = await input.confirm(command);
  if (result.kind !== review.snapshot.kind)
    throw new Error("Resposta da revisão não corresponde ao documento.");
  return result;
}
