import type {
  CertificatePurpose,
  DiagnosisDisclosure,
  DocumentContent,
  RichDocumentPurpose,
} from "@pluma/contracts/clinical/document-purpose";
import type { DocumentIssue, DocumentMode } from "@pluma/contracts/clinical/document-issue";
import { richTextToPlainText } from "@pluma/shared/rich-text";

const cfm = "CFM Resolução 2.381/2024, arts. 2–6 (texto consolidado)";
const ethicalCode = "Código de Ética Médica, arts. 73–74";
export type PurposeValidationContext = {
  subjectKind: "patient" | "companion";
  requesterRole?: "patient" | "self" | "legal_representative" | "companion";
  documentDate?: string;
};
export type PurposeSection = { title: string; lines: string[] };

function unreachable(_value: never): never {
  throw new Error("Finalidade de documento desconhecida.");
}
function section(title: string, ...lines: string[]): PurposeSection {
  return { title, lines };
}

function trimNullable(value: string | null) {
  return value?.trim() || null;
}
function normalizedDisclosure(value: DiagnosisDisclosure): DiagnosisDisclosure {
  if (value.kind === "absent") return { kind: "absent" };
  const normalized = {
    ...value,
    diagnosisText: value.diagnosisText.trim(),
    code: trimNullable(value.code),
  };
  return normalized.kind === "requested"
    ? normalized
    : { ...normalized, basis: normalized.basis.trim() };
}
function normalizedCertificate(purpose: CertificatePurpose): CertificatePurpose {
  switch (purpose.kind) {
    case "medical_leave":
      return { ...purpose, diagnosisDisclosure: normalizedDisclosure(purpose.diagnosisDisclosure) };
    case "health_statement":
      return {
        ...purpose,
        finality: purpose.finality.trim(),
        assessment: purpose.assessment.trim(),
        diagnosisDisclosure: normalizedDisclosure(purpose.diagnosisDisclosure),
      };
    default:
      return purpose;
  }
}
function normalizedRich(purpose: RichDocumentPurpose): RichDocumentPurpose {
  switch (purpose.kind) {
    case "internal_record":
      return purpose;
    case "guidance":
      return {
        ...purpose,
        instructions: purpose.instructions.trim(),
        returnAdvice: purpose.returnAdvice.trim(),
      };
    case "referral":
      return {
        ...purpose,
        destination: purpose.destination.trim(),
        reason: purpose.reason.trim(),
        summary: purpose.summary.trim(),
        diagnosisDisclosure: normalizedDisclosure(purpose.diagnosisDisclosure),
      };
    case "circumstantial_report":
      return {
        ...purpose,
        addressee: purpose.addressee.trim(),
        finality: purpose.finality.trim(),
        course: purpose.course.trim(),
        therapy: purpose.therapy.trim(),
        prognosis: purpose.prognosis.trim(),
        diagnosisDisclosure: normalizedDisclosure(purpose.diagnosisDisclosure),
      };
    case "specialized_report":
      return {
        ...purpose,
        addressee: purpose.addressee.trim(),
        finality: purpose.finality.trim(),
        course: purpose.course.trim(),
        therapy: purpose.therapy.trim(),
        prognosis: purpose.prognosis.trim(),
        results: purpose.results.trim(),
        discussion: purpose.discussion.trim(),
        references: purpose.references.trim(),
        legalBasis: purpose.legalBasis.trim(),
        conclusion: purpose.conclusion.trim(),
        diagnosisDisclosure: normalizedDisclosure(purpose.diagnosisDisclosure),
      };
  }
  return unreachable(purpose);
}
function brDate(value: string | null) {
  return value === null
    ? ""
    : value.slice(8, 10) + "/" + value.slice(5, 7) + "/" + value.slice(0, 4);
}
function disclosureLines(disclosure: DiagnosisDisclosure): string[] {
  if (disclosure.kind === "absent") return [];
  const lines = [
    disclosure.diagnosisText && `Diagnóstico: ${disclosure.diagnosisText}`,
    disclosure.code && `Código informado pelo médico: ${disclosure.code}`,
  ].filter((line): line is string => !!line);
  if (disclosure.kind === "requested" && disclosure.writtenConsentRecorded) {
    lines.push(
      disclosure.requester === "patient"
        ? "Diagnóstico informado por solicitação expressa e concordância registrada do paciente."
        : "Diagnóstico informado por solicitação expressa e concordância registrada do representante legal.",
    );
  }
  return lines;
}
function certificateLines(
  purpose: Exclude<CertificatePurpose, { kind: "internal_legacy" }>,
): string[] {
  switch (purpose.kind) {
    case "attendance":
      return [
        `Declaro o comparecimento da pessoa identificada neste documento a atendimento médico em ${brDate(purpose.attendanceDate)}.`,
        ...(purpose.startTime && purpose.endTime
          ? [`Horário: ${purpose.startTime} às ${purpose.endTime}.`]
          : []),
        "Esta declaração registra comparecimento e não estabelece afastamento laboral.",
      ];
    case "medical_leave":
      return [
        `Atesto a necessidade de afastamento da pessoa identificada neste documento por ${purpose.durationDays ?? ""} dia(s), a partir de ${brDate(purpose.startDate)}.`,
        ...disclosureLines(purpose.diagnosisDisclosure),
      ];
    case "accompaniment":
      return [
        `Atesto que a pessoa identificada neste documento acompanhou atendimento médico em ${brDate(purpose.attendanceDate)} pelo período de ${purpose.durationDays ?? ""} dia(s).`,
      ];
    case "health_statement":
      return [
        `Avaliação médica em ${brDate(purpose.evaluationDate)}.`,
        `Finalidade: ${purpose.finality}`,
        `Condição de saúde avaliada: ${purpose.assessment}`,
        ...disclosureLines(purpose.diagnosisDisclosure),
      ];
  }
  return unreachable(purpose);
}
const richTitles = {
  referral: "Encaminhamento médico",
  circumstantial_report: "Relatório médico circunstanciado",
  specialized_report: "Relatório médico especializado",
  guidance: "Orientações ao paciente",
} as const;
function richSections(
  purpose: Exclude<RichDocumentPurpose, { kind: "internal_record" }>,
): PurposeSection[] {
  switch (purpose.kind) {
    case "referral":
      return [
        section("Destino", purpose.destination),
        section("Motivo e pergunta clínica", purpose.reason),
        section("Resumo clínico pertinente", purpose.summary),
        section(
          "Prioridade",
          purpose.priority === "urgent"
            ? "Urgente"
            : purpose.priority === "routine"
              ? "Rotina"
              : "Não especificada",
        ),
        ...(purpose.diagnosisDisclosure.kind === "absent"
          ? []
          : [section("Diagnóstico", ...disclosureLines(purpose.diagnosisDisclosure))]),
      ];
    case "circumstantial_report":
    case "specialized_report":
      return [
        section("Destinatário e finalidade", purpose.addressee, purpose.finality),
        section("Início do acompanhamento", brDate(purpose.followUpStart)),
        section("Evolução clínica", purpose.course),
        section("Terapêutica", purpose.therapy),
        section("Prognóstico", purpose.prognosis),
        ...(purpose.diagnosisDisclosure.kind === "absent"
          ? []
          : [section("Diagnóstico", ...disclosureLines(purpose.diagnosisDisclosure))]),
        ...(purpose.kind === "specialized_report"
          ? [
              section("Exames e resultados", purpose.results),
              section("Discussão técnica", purpose.discussion),
              section("Referências informadas pelo médico", purpose.references),
              section("Legislação aplicável", purpose.legalBasis),
              section("Conclusão", purpose.conclusion),
            ]
          : []),
      ];
    case "guidance":
      return [
        section("Orientações", purpose.instructions),
        section("Retorno e sinais de alerta", purpose.returnAdvice),
      ];
  }
  return unreachable(purpose);
}
export function documentPurposeSections(content: DocumentContent): PurposeSection[] {
  switch (content.kind) {
    case "prescription":
      return [
        ...content.medications.map((item, index) => ({
          title: `${index + 1}. ${item.medicationName}`,
          lines: [
            `Dose: ${item.dosage}`,
            `Via: ${item.route}`,
            `Frequência: ${item.frequency}`,
            `Duração: ${item.duration}`,
            `Quantidade: ${item.quantity}`,
            ...(item.instructions ? [`Instruções: ${item.instructions}`] : []),
          ],
        })),
        ...(content.notes ? [{ title: "Observações", lines: [content.notes] }] : []),
      ];
    case "examRequest":
      return [
        { title: "Exames solicitados", lines: content.requestedExams },
        { title: "Indicação clínica", lines: [content.clinicalIndication] },
        ...(content.notes ? [{ title: "Notas", lines: [content.notes] }] : []),
        ...(content.purpose.diagnosisDisclosure.kind !== "absent"
          ? [{ title: "Diagnóstico", lines: disclosureLines(content.purpose.diagnosisDisclosure) }]
          : []),
      ];
    case "medicalCertificate":
      return [
        {
          title: "Conteúdo",
          lines:
            content.purpose.kind === "internal_legacy"
              ? [content.body]
              : certificateLines(content.purpose),
        },
      ];
    case "encounterDocument":
      return content.purpose.kind === "internal_record"
        ? [{ title: "Registro interno", lines: [richTextToPlainText(content.contentJson)] }]
        : richSections(content.purpose);
  }
  return unreachable(content);
}
function sectionsContent(sections: PurposeSection[]) {
  return {
    type: "doc",
    content: sections.flatMap(({ title, lines }) => [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: title }] },
      ...lines
        .filter(Boolean)
        .map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
    ]),
  };
}
/** The reviewed representation is canonical. Placeholder/free-form legacy body never accompanies structured issuance. */
export function normalizeDocumentPurpose(content: DocumentContent): DocumentContent {
  switch (content.kind) {
    case "prescription":
      return {
        ...content,
        medications: content.medications.map((item) => ({
          ...item,
          medicationName: item.medicationName.trim(),
          dosage: item.dosage.trim(),
          route: item.route.trim(),
          frequency: item.frequency.trim(),
          duration: item.duration.trim(),
          quantity: item.quantity.trim(),
          instructions: item.instructions.trim(),
        })),
        notes: content.notes.trim(),
        outsideEncounterReason: trimNullable(content.outsideEncounterReason),
      };
    case "examRequest":
      return {
        ...content,
        purpose: {
          ...content.purpose,
          diagnosisDisclosure: normalizedDisclosure(content.purpose.diagnosisDisclosure),
        },
        requestedExams: content.requestedExams.map((item) => item.trim()),
        clinicalIndication: content.clinicalIndication.trim(),
        notes: content.notes.trim(),
        outsideEncounterReason: trimNullable(content.outsideEncounterReason),
      };
    case "medicalCertificate": {
      const purpose = normalizedCertificate(content.purpose);
      if (purpose.kind === "internal_legacy")
        return {
          ...content,
          body: content.body.trim(),
          outsideEncounterReason: trimNullable(content.outsideEncounterReason),
        };
      return {
        ...content,
        purpose,
        body: certificateLines(purpose).join("\n"),
        startDate: purpose.kind === "medical_leave" ? purpose.startDate : null,
        durationDays: purpose.kind === "medical_leave" ? purpose.durationDays : null,
        outsideEncounterReason: trimNullable(content.outsideEncounterReason),
      };
    }
    case "encounterDocument": {
      const purpose = normalizedRich(content.purpose);
      if (purpose.kind === "internal_record") return { ...content, title: content.title.trim() };
      return {
        ...content,
        purpose,
        title: richTitles[purpose.kind],
        contentJson: sectionsContent(richSections(purpose)),
      };
    }
  }
  return unreachable(content);
}

/** Pure purpose policy. Identity/role/source revision and regime/signing eligibility remain distinct server gates. */
export function validateDocumentPurpose(
  content: DocumentContent,
  mode: DocumentMode,
  context: PurposeValidationContext,
): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  const external = mode !== "clinical_record";
  const block = (
    code: string,
    path: readonly (string | number)[],
    message: string,
    reference = cfm,
  ) => issues.push({ code, severity: "blocking", path, message, reference });
  const required = (path: readonly (string | number)[], value: string | null, label: string) => {
    if (!value?.trim()) block("purpose.required", path, `Informe ${label}.`);
  };
  const date = (
    path: readonly (string | number)[],
    value: string | null,
    label: string,
    factual = true,
  ) => {
    required(path, value, label);
    if (value && factual && context.documentDate && value > context.documentDate)
      block("purpose.future_fact_date", path, `${label} não pode estar no futuro.`);
  };
  const disclose = (disclosure: DiagnosisDisclosure, strictRequest = false) => {
    if (disclosure.kind === "absent") return;
    if (!disclosure.diagnosisText.trim() && !disclosure.code?.trim())
      block(
        "disclosure.missing_diagnosis",
        ["purpose", "diagnosisDisclosure"],
        "Informe o diagnóstico que será divulgado.",
        ethicalCode,
      );
    if (disclosure.kind === "requested") {
      if (!disclosure.writtenConsentRecorded)
        block(
          "disclosure.consent_not_recorded",
          ["purpose", "diagnosisDisclosure", "writtenConsentRecorded"],
          "Registre a autorização expressa e escrita antes de divulgar o diagnóstico.",
          ethicalCode,
        );
      const requester = context.requesterRole === "self" ? "patient" : context.requesterRole;
      if (external && requester !== disclosure.requester)
        block(
          "disclosure.requester_mismatch",
          ["purpose", "diagnosisDisclosure", "requester"],
          "A autorização precisa corresponder à pessoa conferida para esta solicitação.",
          ethicalCode,
        );
    } else {
      if (strictRequest)
        block(
          "disclosure.report_requires_request",
          ["purpose", "diagnosisDisclosure"],
          "Neste relatório, a divulgação diagnóstica exige autorização expressa registrada do paciente ou representante legal.",
          ethicalCode,
        );
      required(
        ["purpose", "diagnosisDisclosure", "basis"],
        disclosure.basis,
        "a justificativa concreta da divulgação",
      );
    }
  };
  const minimize = (value: boolean) => {
    if (external && !value)
      block(
        "disclosure.minimize_required",
        ["purpose", "minimumNecessaryConfirmed"],
        "Confirme que o texto inclui apenas o conteúdo necessário para esta finalidade.",
        ethicalCode,
      );
  };
  if (content.kind !== "medicalCertificate" || content.purpose.kind !== "accompaniment") {
    if (context.subjectKind !== "patient")
      block(
        "purpose.subject_mismatch",
        ["identity", "subject"],
        "Este documento se refere ao paciente atendido.",
      );
  } else if (external && context.subjectKind !== "companion")
    block(
      "purpose.companion_identity_required",
      ["identity", "subject"],
      "Identifique e confira a pessoa acompanhante, sem usar o CPF do paciente.",
    );
  switch (content.kind) {
    case "prescription":
      break;
    case "examRequest":
      if (!content.requestedExams.length)
        block(
          "purpose.exams_required",
          ["requestedExams"],
          "Informe ao menos um exame solicitado.",
        );
      content.requestedExams.forEach((item, index) =>
        required(["requestedExams", index], item, "o exame solicitado"),
      );
      required(["clinicalIndication"], content.clinicalIndication, "a indicação clínica");
      disclose(content.purpose.diagnosisDisclosure);
      minimize(content.purpose.minimumNecessaryConfirmed);
      break;
    case "medicalCertificate": {
      const purpose = content.purpose;
      if (purpose.kind === "internal_legacy") {
        if (external)
          block(
            "purpose.legacy_internal_only",
            ["purpose"],
            "Atestado sem finalidade estruturada permanece registro interno; prepare novo documento adequado.",
          );
        required(["body"], content.body, "o conteúdo do registro interno");
        break;
      }
      if (content.certificateType !== purpose.kind)
        block(
          "purpose.certificate_type_mismatch",
          ["certificateType"],
          "O tipo de atestado não corresponde à finalidade.",
        );
      switch (purpose.kind) {
        case "attendance":
          date(["purpose", "attendanceDate"], purpose.attendanceDate, "a data de comparecimento");
          if (
            Boolean(purpose.startTime) !== Boolean(purpose.endTime) ||
            (purpose.startTime && purpose.endTime && purpose.startTime > purpose.endTime)
          )
            block(
              "purpose.invalid_attendance_time",
              ["purpose", "endTime"],
              "Informe entrada e saída coerentes, ou deixe ambos os horários em branco.",
            );
          break;
        case "medical_leave":
          date(["purpose", "startDate"], purpose.startDate, "a data inicial do afastamento", false);
          if (!purpose.durationDays)
            block(
              "purpose.duration_required",
              ["purpose", "durationDays"],
              "Informe o período de afastamento em dias.",
            );
          disclose(purpose.diagnosisDisclosure);
          break;
        case "accompaniment":
          date(["purpose", "attendanceDate"], purpose.attendanceDate, "a data do acompanhamento");
          if (!purpose.durationDays)
            block(
              "purpose.duration_required",
              ["purpose", "durationDays"],
              "Informe o período de acompanhamento em dias.",
            );
          break;
        case "health_statement":
          date(["purpose", "evaluationDate"], purpose.evaluationDate, "a data de avaliação");
          required(["purpose", "finality"], purpose.finality, "a finalidade específica");
          required(
            ["purpose", "assessment"],
            purpose.assessment,
            "a condição de saúde avaliada pelo médico",
          );
          if (!purpose.ordinaryHealthStatementConfirmed)
            block(
              "purpose.ordinary_health_only",
              ["purpose", "ordinaryHealthStatementConfirmed"],
              "Confirme atestado de saúde não ocupacional. ASO exige fluxo próprio.",
            );
          disclose(purpose.diagnosisDisclosure);
          minimize(purpose.minimumNecessaryConfirmed);
          break;
      }
      if (content.body.length > 4000)
        block(
          "purpose.certificate_too_long",
          ["body"],
          "Reduza o conteúdo do atestado aos dados necessários.",
        );
      break;
    }
    case "encounterDocument": {
      const purpose = content.purpose;
      if (purpose.kind === "internal_record") {
        if (external)
          block(
            "purpose.generic_internal_only",
            ["purpose"],
            "Modelo livre ou registro de evolução não é candidato a emissão de documento médico externo.",
          );
        required(["title"], content.title, "o título");
        required(
          ["contentJson"],
          richTextToPlainText(content.contentJson),
          "o conteúdo do registro interno",
        );
        break;
      }
      const expectedKind =
        purpose.kind === "referral"
          ? "referral"
          : purpose.kind === "guidance"
            ? "guidance"
            : "report";
      if (content.documentKind !== expectedKind)
        block(
          "purpose.rich_kind_mismatch",
          ["documentKind"],
          "A categoria do documento não corresponde ao modelo escolhido.",
        );
      switch (purpose.kind) {
        case "referral":
          required(["purpose", "destination"], purpose.destination, "o serviço de destino");
          required(["purpose", "reason"], purpose.reason, "o motivo e a pergunta clínica");
          required(["purpose", "summary"], purpose.summary, "o resumo clínico pertinente");
          disclose(purpose.diagnosisDisclosure);
          break;
        case "circumstantial_report":
        case "specialized_report":
          required(["purpose", "addressee"], purpose.addressee, "o destinatário");
          required(["purpose", "finality"], purpose.finality, "a finalidade");
          date(["purpose", "followUpStart"], purpose.followUpStart, "o início do acompanhamento");
          required(["purpose", "course"], purpose.course, "a evolução clínica");
          required(["purpose", "therapy"], purpose.therapy, "a terapêutica");
          required(["purpose", "prognosis"], purpose.prognosis, "o prognóstico avaliado");
          if (!purpose.notExpertAssessmentConfirmed)
            block(
              "purpose.report_not_expert_assessment",
              ["purpose", "notExpertAssessmentConfirmed"],
              "Confirme que é relatório assistencial, não laudo de perícia ou benefício fiscal oficial.",
            );
          disclose(purpose.diagnosisDisclosure, true);
          if (purpose.kind === "specialized_report") {
            if (purpose.diagnosisDisclosure.kind === "absent")
              block(
                "disclosure.specialized_report_diagnosis_required",
                ["purpose", "diagnosisDisclosure"],
                "O relatório especializado exige diagnóstico e autorização expressa registrada. Sem autorização, use outro documento adequado.",
                ethicalCode,
              );
            for (const [field, label] of [
              ["results", "os exames e resultados"],
              ["discussion", "a discussão técnica"],
              ["references", "as referências efetivamente verificadas"],
              ["legalBasis", "a legislação aplicável ou justificativa de inaplicabilidade"],
              ["conclusion", "a conclusão"],
            ] as const)
              required(["purpose", field], purpose[field], label);
          }
          break;
        case "guidance":
          required(["purpose", "instructions"], purpose.instructions, "as orientações ao paciente");
          break;
      }
      minimize(purpose.minimumNecessaryConfirmed);
      break;
    }
  }
  return issues;
}
