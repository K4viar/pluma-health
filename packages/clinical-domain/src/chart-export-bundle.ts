import type {
  ChartExport,
  ChartExportRecipient,
  ChartExportRedactionItem,
} from "@pluma/contracts/chart-export";
import {
  formatLabValue as formatStructuredLabValue,
  labAnalyteLabel,
} from "@pluma/contracts/clinical/lab-measurement";
import {
  formatScoreClinicalReviewSnapshot,
  formatScoreSelectorOrigin,
  formatScoreUnitLabel,
  resolveScoreTraceView,
} from "@pluma/contracts/medcalc/score-trace";
import { stripDiacritics } from "@pluma/shared/text";
import { renderRichTextToHtml } from "./payload";

const chartExportRecipientLabels: Record<ChartExportRecipient, string> = {
  patient: "Cópia para o paciente",
  referral: "Encaminhamento clínico",
  legal_archive: "Arquivo legal",
  internal_full: "Interno completo",
};

const chartExportMinimizationNotice =
  "Minimização aplicada conforme destinatário e finalidade: reduz dados administrativos, de terceiros ou gravações desnecessárias sem perder o conteúdo clínico autorizado. Este prontuário permanece identificado e NÃO é anonimizado.";

export function applyChartExportMinimization(
  raw: ChartExport,
  recipient: ChartExportRecipient,
): ChartExport {
  const redactionReport: ChartExportRedactionItem[] = [...(raw.redactionReport ?? [])];
  const pushRedaction = (section: string, reason: string) => {
    if (!redactionReport.some((item) => item.section === section)) {
      redactionReport.push({ section, reason });
    }
  };

  if (recipient === "patient" || recipient === "referral") {
    pushRedaction(
      "auditEvents",
      "Logs administrativos e cadeias internas de auditoria são omitidos nesta finalidade de exportação.",
    );

    let patient = raw.patient;
    let clinicalRevisions = raw.clinicalRevisions;
    if (recipient === "referral") {
      if (patient.notes.trim().length > 0) {
        patient = { ...patient, notes: "" };
        pushRedaction(
          "patient.notes",
          "Observações cadastrais/administrativas internas omitidas em encaminhamento clínico.",
        );
      }
      const scrubPatientSnapshot = (
        snapshot: (typeof raw.clinicalRevisions)[number]["previousSnapshot"],
      ) => {
        if (
          !snapshot ||
          typeof snapshot !== "object" ||
          Array.isArray(snapshot) ||
          !("notes" in snapshot)
        ) {
          return snapshot;
        }
        return { ...snapshot, notes: "" };
      };
      clinicalRevisions = raw.clinicalRevisions.map((revision) =>
        revision.entityType === "patient"
          ? {
              ...revision,
              previousSnapshot: scrubPatientSnapshot(revision.previousSnapshot),
              nextSnapshot: scrubPatientSnapshot(revision.nextSnapshot),
            }
          : revision,
      );
    }

    let extendedProfile = raw.extendedProfile;
    if (extendedProfile) {
      const hadAcquisition =
        extendedProfile.acquisitionChannel.trim().length > 0 ||
        extendedProfile.acquisitionDetails.trim().length > 0;
      const hadCompanions = extendedProfile.companions.length > 0;
      const hadCompanionPhone = extendedProfile.companions.some(
        (companion) => companion.phone.trim().length > 0,
      );

      extendedProfile = {
        ...extendedProfile,
        acquisitionChannel: "",
        acquisitionDetails: "",
        companions:
          recipient === "referral"
            ? []
            : extendedProfile.companions.map((companion) => ({
                ...companion,
                phone: "",
              })),
      };

      if (hadAcquisition) {
        pushRedaction(
          "extendedProfile.acquisition",
          "Campos administrativos/marketing (canal e detalhes de captação) omitidos.",
        );
      }
      if (recipient === "referral" && hadCompanions) {
        pushRedaction(
          "extendedProfile.companions",
          "Dados de terceiros/acompanhantes omitidos em encaminhamento clínico por minimização.",
        );
      } else if (hadCompanionPhone) {
        pushRedaction(
          "extendedProfile.companions.phone",
          "Telefones de terceiros/acompanhantes omitidos por minimização de dados.",
        );
      }
    }

    let recordedScribeUses = raw.recordedScribeUses;
    if (recordedScribeUses.length > 0) {
      recordedScribeUses = [];
      pushRedaction(
        "recordedScribeUses",
        "Metadados internos de revisão assistida por IA omitidos nesta finalidade de exportação.",
      );
    }

    let patientDocuments = raw.patientDocuments;
    let attachmentManifest = raw.attachmentManifest;
    if (recipient === "referral") {
      const omittedAudioIds = new Set<string>();
      patientDocuments = raw.patientDocuments.filter((doc) => {
        if (doc.documentType === "consultation_audio" || doc.documentType === "recording_consent") {
          omittedAudioIds.add(doc.id);
          pushRedaction(
            `patientDocuments.${doc.id}`,
            "Gravações de consulta e termos de gravação são omitidos em encaminhamento clínico.",
          );
          return false;
        }
        return true;
      });
      if (omittedAudioIds.size > 0) {
        attachmentManifest = raw.attachmentManifest.filter(
          (item) => !omittedAudioIds.has(item.documentId),
        );
      }
    }

    return {
      ...raw,
      schemaVersion: 2,
      recipient,
      minimizationNotice: chartExportMinimizationNotice,
      patient,
      clinicalRevisions,
      ...(extendedProfile !== undefined ? { extendedProfile } : {}),
      recordedScribeUses,
      patientDocuments,
      attachmentManifest,
      auditEvents: [],
      redactionReport,
    };
  }

  return {
    ...raw,
    schemaVersion: 2,
    recipient,
    redactionReport,
  };
}

export function sanitizeBundleFileName(value: string): string {
  const cleaned = stripDiacritics(value)
    .replace(/[/\\:*?"<>|\p{Cc}]+/gu, "-")
    .replace(/\.\.+/gu, ".")
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[.-]+|[.-]+$/gu, "")
    .slice(0, 96);
  return cleaned || "arquivo";
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const sexLabels: Record<string, string> = {
  female: "Feminino",
  male: "Masculino",
  intersex: "Intersexo",
  other: "Outro",
  unknown: "Desconhecido",
  not_disclosed: "Não informado",
};

const safetyCategoryLabels: Record<string, string> = {
  allergy: "Alergia",
  problem: "Problema",
  medication: "Medicamento",
  alert: "Alerta",
};

const safetyStatusLabels: Record<string, string> = {
  active: "Ativo",
  resolved: "Resolvido",
  refuted: "Refutado",
  inactive: "Inativo",
};

const carePlanStatusLabels: Record<string, string> = {
  active: "Ativa",
  in_progress: "Em andamento",
  achieved: "Alcançada",
  completed: "Concluída",
  done: "Concluída",
  paused: "Pausada",
  cancelled: "Cancelada",
};

const encounterStatusLabels: Record<string, string> = {
  in_progress: "Em andamento",
  completed: "Concluído",
};

const encounterModalityLabels: Record<string, string> = {
  in_person: "Presencial",
  telemedicine: "Telemedicina",
};

const encounterDocumentKindLabels: Record<string, string> = {
  report: "Relatório",
  referral: "Encaminhamento",
  declaration: "Declaração",
  summary: "Resumo",
  other: "Outro",
};

const phoneKindLabels: Record<string, string> = {
  mobile: "Celular",
  home: "Residencial",
  work: "Comercial",
  other: "Outro",
};

const scoreSeverityLabels: Record<string, string> = {
  low: "Baixo",
  moderate: "Moderado",
  high: "Alto",
  critical: "Crítico",
  info: "Informativo",
};

const certificateTypeLabels: Record<string, string> = {
  attendance: "Comparecimento",
  medical_leave: "Afastamento",
  accompaniment: "Acompanhamento",
  health_statement: "Atestado de saúde",
  fitness: "Aptidão",
  other: "Outro",
};

const examOrderStatusLabels: Record<string, string> = {
  awaiting_result: "Aguardando resultado",
  partial_result: "Resultado parcial",
  awaiting_review: "Aguardando revisão",
  reviewed: "Revisto",
  needs_review: "Resultado alterado ou conflito: rever",
  cancelled: "Cancelado",
  superseded: "Substituído",
};

function formatDatePt(value: string | null | undefined): string {
  if (!value) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    const [y, m, d] = value.split("-");
    return `${d}/${m}/${y}`;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString("pt-BR");
}

function formatCpfDisplay(value: string): string {
  const digits = value.replace(/\D/gu, "");
  if (digits.length !== 11) return value || "—";
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

function formatBytes(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fieldRow(label: string, value: string | null | undefined): string {
  return `<div class="kv"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value?.trim() || "—")}</dd></div>`;
}

function safeRichHtml(content: Parameters<typeof renderRichTextToHtml>[0] | null | undefined) {
  if (!content) return "";
  try {
    return renderRichTextToHtml(content);
  } catch {
    return "";
  }
}

function formatLabValue(value: ChartExport["labResults"][number]["value"]): string {
  return formatStructuredLabValue(value, (number) =>
    number.toLocaleString("pt-BR", { maximumSignificantDigits: 21 }),
  );
}

export function renderReadableChartHtml(chart: ChartExport): string {
  const recipient = chart.recipient ?? "internal_full";
  const recipientLabel = chartExportRecipientLabels[recipient];
  const ext = chart.extendedProfile;
  const summary = chart.clinicalSummary;
  const redactions = chart.redactionReport ?? [];
  const attachments = chart.attachmentManifest ?? [];

  const vaccinesSection =
    ext && ext.vaccines.length > 0
      ? `<h3>Vacinas</h3><table><thead><tr><th>Vacina</th><th>Dose</th><th>Data</th><th>Observações</th></tr></thead><tbody>${ext.vaccines
          .map(
            (vaccine) =>
              `<tr><td>${escapeHtml(vaccine.name)}</td><td>${escapeHtml(vaccine.dose || "—")}</td><td>${escapeHtml(formatDatePt(vaccine.administeredOn))}</td><td>${escapeHtml(vaccine.notes || "—")}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : '<p class="empty">Nenhuma vacina registrada.</p>';

  const companionsSection =
    ext && ext.companions.length > 0
      ? `<h3>Acompanhantes</h3><table><thead><tr><th>Nome</th><th>Vínculo</th><th>Telefone</th></tr></thead><tbody>${ext.companions
          .map(
            (companion) =>
              `<tr><td>${escapeHtml(companion.name)}</td><td>${escapeHtml(companion.relationship || "—")}</td><td>${escapeHtml(companion.phone || "Omitido")}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : "";

  const extendedSection = ext
    ? `<section><h2>Perfil ampliado</h2><dl class="grid">${[
        fieldRow("CNS", ext.cns),
        fieldRow("Estado civil", ext.maritalStatus),
        fieldRow("CEP", ext.cep),
        ...(ext.acquisitionChannel ? [fieldRow("Canal de captação", ext.acquisitionChannel)] : []),
        ...(ext.acquisitionDetails
          ? [fieldRow("Detalhes de captação", ext.acquisitionDetails)]
          : []),
        fieldRow(
          "Telefones adicionais",
          ext.additionalPhones
            .map(
              (p) =>
                `${p.countryCode ? `${p.countryCode} ` : ""}${p.number} (${phoneKindLabels[p.kind] ?? p.kind})`,
            )
            .join("; "),
        ),
        fieldRow("História familiar", ext.familyHistory),
        fieldRow("Consentimentos", ext.consentNotes),
      ].join("")}</dl>${companionsSection}${vaccinesSection}</section>`
    : "";

  const summarySection = summary
    ? `<section><h2>Resumo clínico</h2><dl class="grid">${[
        fieldRow("Problemas ativos", summary.activeProblems),
        fieldRow("Alergias (narrativa)", summary.allergies),
        fieldRow("Medicamentos em uso (narrativa)", summary.currentMedications),
        fieldRow("História relevante", summary.relevantHistory),
        fieldRow("Observações importantes", summary.importantNotes),
      ].join("")}</dl></section>`
    : "";

  const safetySection = `<section><h2>Alergias e segurança clínica (${chart.patientSafetyEntries.length})</h2>${
    chart.patientSafetyEntries.length > 0
      ? `<table><thead><tr><th>Categoria</th><th>Item</th><th>Status</th><th>Início</th><th>Detalhes</th></tr></thead><tbody>${chart.patientSafetyEntries
          .map(
            (entry) =>
              `<tr><td>${escapeHtml(safetyCategoryLabels[entry.category] ?? entry.category)}</td><td>${escapeHtml(entry.label)}</td><td>${escapeHtml(safetyStatusLabels[entry.status] ?? entry.status)}</td><td>${escapeHtml(formatDatePt(entry.onsetDate))}</td><td>${escapeHtml(entry.details || "—")}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : '<p class="empty">Nenhum registro de segurança clínica.</p>'
  }</section>`;

  const vitalsSection = `<section><h2>Sinais vitais (${chart.vitalSigns.length})</h2>${
    chart.vitalSigns.length > 0
      ? `<table><thead><tr><th>Data</th><th>PA</th><th>FC</th><th>FR</th><th>Peso</th><th>Altura</th><th>IMC</th><th>Temp.</th><th>SpO₂</th><th>Observações</th></tr></thead><tbody>${chart.vitalSigns
          .map(
            (vital) =>
              `<tr><td>${escapeHtml(formatDatePt(vital.takenAt))}</td><td>${escapeHtml(vital.bloodPressure || "—")}</td><td>${escapeHtml(vital.heartRateBpm !== null ? `${vital.heartRateBpm} bpm` : "—")}</td><td>${escapeHtml(vital.respiratoryRateBpm !== null && vital.respiratoryRateBpm !== undefined ? `${vital.respiratoryRateBpm} irpm` : "—")}</td><td>${escapeHtml(vital.weightKg !== null ? `${vital.weightKg} kg` : "—")}</td><td>${escapeHtml(vital.heightCm !== null ? `${vital.heightCm} cm` : "—")}</td><td>${escapeHtml(vital.bmi !== null ? String(vital.bmi) : "—")}</td><td>${escapeHtml(vital.temperatureC !== null ? `${vital.temperatureC} °C` : "—")}</td><td>${escapeHtml(vital.oxygenSaturationPercent !== null ? `${vital.oxygenSaturationPercent}%` : "—")}</td><td>${escapeHtml(vital.notes || "—")}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : '<p class="empty">Nenhuma aferição registrada.</p>'
  }</section>`;

  const labsSection = `<section><h2>Exames laboratoriais (${chart.labResults.length})</h2>${
    chart.labResults.length > 0
      ? `<table><thead><tr><th>Analito</th><th>Valor</th><th>Unidade</th><th>Coleta</th><th>Revisão</th></tr></thead><tbody>${chart.labResults
          .map(
            (lab) =>
              `<tr><td>${escapeHtml(labAnalyteLabel(lab.analyte))}</td><td>${escapeHtml(formatLabValue(lab.value))}</td><td>${escapeHtml(lab.unit || "—")}</td><td>${escapeHtml(formatDatePt(lab.measuredAt))}</td><td>${escapeHtml(String(lab.revision))}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : '<p class="empty">Nenhum resultado laboratorial estruturado.</p>'
  }</section>`;

  const scoresSection = `<section><h2>Escores clínicos aceitos (${chart.acceptedScores.length})</h2>${
    chart.acceptedScores.length > 0
      ? chart.acceptedScores
          .map((score) => {
            const view = resolveScoreTraceView(score);
            const traceHtml =
              view.kind === "recorded"
                ? `<dl class="grid">${[
                    fieldRow(
                      "Variante / instrumento",
                      `${view.trace.variantLabel} (${view.trace.variantId}) · ${view.trace.calculatorName}`,
                    ),
                    fieldRow(
                      "Motor e versões",
                      `${score.engineStamp.engine} v${view.trace.engineVersion} · instrumento v${view.trace.clinicalVersion}`,
                    ),
                    fieldRow("Unidade do resultado", formatScoreUnitLabel(view.trace.result.unit)),
                    fieldRow("Método", view.trace.method),
                    fieldRow("População", view.trace.population),
                    fieldRow("Variante / escopo", view.trace.variantDescription),
                    ...(view.trace.selectors.length > 0
                      ? [
                          fieldRow(
                            "Seletores",
                            view.trace.selectors
                              .map(
                                (selector) =>
                                  `${selector.key}=${selector.value} (${formatScoreSelectorOrigin(selector.origin)})`,
                              )
                              .join("; "),
                          ),
                        ]
                      : []),
                    fieldRow(
                      "Entradas efetivamente utilizadas",
                      view.trace.effectiveInputs
                        .map(
                          (entry) =>
                            `${entry.field}=${JSON.stringify(entry.value)} [${entry.origin === "default" ? "padrão" : "explícito"}; ${formatScoreUnitLabel(entry.unit)}${entry.source ? `; fonte: ${entry.source.sourceKind}${entry.source.sourceId ? `:${entry.source.sourceId}` : ""}` : ""}]`,
                        )
                        .join("; "),
                    ),
                    fieldRow(
                      "Revisão clínica à época",
                      formatScoreClinicalReviewSnapshot(view.trace.clinicalReview),
                    ),
                  ].join("")}</dl>`
                : `<p class="meta">Registro histórico sem traço estruturado de rastreabilidade (variante, método, população, unidades e aprovação clínica à época não registrados).</p>`;
            return `<article class="card"><h3>${escapeHtml(score.calculatorName)} <span class="muted">v${escapeHtml(score.calculatorVersion)}</span></h3><p><strong>${escapeHtml(score.scoreDisplay)}</strong> — ${escapeHtml(score.category)} (${escapeHtml(scoreSeverityLabels[score.severity] ?? score.severity)})</p><p>${escapeHtml(score.interpretation)}</p>${traceHtml}<p class="meta">Aceito em ${escapeHtml(formatDatePt(score.acceptedAt))}</p></article>`;
          })
          .join("")
      : '<p class="empty">Nenhum escore clínico aceito.</p>'
  }</section>`;

  const carePlanGoals = chart.carePlan?.goals ?? ext?.careGoals ?? [];
  const carePlanInterventions = chart.carePlan?.interventions ?? ext?.careInterventions ?? [];
  const carePlanSection = `<section><h2>Plano de cuidado</h2><h3>Metas (${carePlanGoals.length})</h3>${
    carePlanGoals.length > 0
      ? `<table><thead><tr><th>Meta</th><th>Status</th><th>Prazo</th><th>Observações</th></tr></thead><tbody>${carePlanGoals
          .map(
            (goal) =>
              `<tr><td>${escapeHtml(goal.title)}</td><td>${escapeHtml(carePlanStatusLabels[goal.status] ?? goal.status)}</td><td>${escapeHtml(formatDatePt(goal.targetDate))}</td><td>${escapeHtml(goal.notes || "—")}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : '<p class="empty">Nenhuma meta registrada.</p>'
  }<h3>Intervenções (${carePlanInterventions.length})</h3>${
    carePlanInterventions.length > 0
      ? `<table><thead><tr><th>Intervenção</th><th>Status</th><th>Prazo</th><th>Observações</th></tr></thead><tbody>${carePlanInterventions
          .map(
            (item) =>
              `<tr><td>${escapeHtml(item.title)}</td><td>${escapeHtml(carePlanStatusLabels[item.status] ?? item.status)}</td><td>${escapeHtml(formatDatePt(item.targetDate))}</td><td>${escapeHtml(item.notes || "—")}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : '<p class="empty">Nenhuma intervenção registrada.</p>'
  }</section>`;

  const consultationsSection = `<section><h2>Atendimentos (${chart.consultations.length})</h2>${
    chart.consultations.length > 0
      ? chart.consultations
          .map((encounter) => {
            const noteHtml = safeRichHtml(encounter.richTextContentJson);
            return `<article class="card"><h3>${escapeHtml(encounter.title || "Atendimento")} <span class="muted">${escapeHtml(formatDatePt(encounter.consultationDate))}</span></h3><p class="meta">Status: ${escapeHtml(encounterStatusLabels[encounter.status] ?? encounter.status)} · Modalidade: ${escapeHtml(encounterModalityLabels[encounter.modality ?? "in_person"] ?? encounter.modality ?? "Presencial")}</p>${encounter.reasonForEncounter ? `<p><strong>Motivo:</strong> ${escapeHtml(encounter.reasonForEncounter)}</p>` : ""}${noteHtml ? `<div class="richtext">${noteHtml}</div>` : ""}${encounter.assessment ? `<p><strong>Avaliação:</strong> ${escapeHtml(encounter.assessment)}</p>` : ""}${encounter.plan ? `<p><strong>Plano:</strong> ${escapeHtml(encounter.plan)}</p>` : ""}</article>`;
          })
          .join("")
      : '<p class="empty">Nenhum atendimento registrado.</p>'
  }</section>`;

  const encounterDocsSection =
    chart.encounterDocuments.length > 0
      ? `<section><h2>Documentos de atendimento (${chart.encounterDocuments.length})</h2>${chart.encounterDocuments
          .map(
            (doc) =>
              `<article class="card"><h3>${escapeHtml(doc.title)} <span class="muted">${escapeHtml(encounterDocumentKindLabels[doc.kind] ?? doc.kind)}</span></h3><p class="meta">Criado em ${escapeHtml(formatDatePt(doc.createdAt))}</p><div class="richtext">${safeRichHtml(doc.contentJson)}</div></article>`,
          )
          .join("")}</section>`
      : "";

  const prescriptionsSection = `<section><h2>Receitas (${chart.prescriptions.length})</h2>${
    chart.prescriptions.length > 0
      ? chart.prescriptions
          .map(
            (rx) =>
              `<article class="card"><p class="meta">Emitida em ${escapeHtml(formatDatePt(rx.createdAt))}${rx.outsideEncounterReason ? ` · Fora de atendimento: ${escapeHtml(rx.outsideEncounterReason)}` : ""}</p><ul>${rx.medications
                .map(
                  (med) =>
                    `<li><strong>${escapeHtml(med.medicationName)}</strong> — ${escapeHtml(med.dosage)}, ${escapeHtml(med.route)}, ${escapeHtml(med.frequency)}, ${escapeHtml(med.duration)} (${escapeHtml(med.quantity)})${med.instructions ? ` — ${escapeHtml(med.instructions)}` : ""}</li>`,
                )
                .join(
                  "",
                )}</ul>${rx.notes ? `<p><strong>Observações:</strong> ${escapeHtml(rx.notes)}</p>` : ""}${rx.interactionWarnings.length > 0 ? `<p class="warn"><strong>Alertas revisados:</strong> ${escapeHtml(rx.interactionWarnings.join("; "))}</p>` : ""}<p class="meta">${escapeHtml(rx.signatureDigital)}</p></article>`,
          )
          .join("")
      : '<p class="empty">Nenhuma receita registrada.</p>'
  }</section>`;

  const examsSection = `<section><h2>Solicitações de exames (${chart.examRequests.length})</h2>${
    chart.examRequests.length > 0
      ? chart.examRequests
          .map(
            (exam) =>
              `<article class="card"><p class="meta">Criada em ${escapeHtml(formatDatePt(exam.createdAt))}</p><p><strong>Exames:</strong> ${escapeHtml(exam.requestedExams.join(", "))}</p><p><strong>Indicação clínica:</strong> ${escapeHtml(exam.clinicalIndication)}</p>${exam.notes ? `<p><strong>Observações:</strong> ${escapeHtml(exam.notes)}</p>` : ""}</article>`,
          )
          .join("")
      : '<p class="empty">Nenhuma solicitação de exames.</p>'
  }${
    chart.examOrderItems.length > 0
      ? `<h3>Acompanhamento de exames (${chart.examOrderItems.length})</h3><table><thead><tr><th>Exame</th><th>Status</th><th>Atualizado em</th></tr></thead><tbody>${chart.examOrderItems
          .map(
            (item) =>
              `<tr><td>${escapeHtml(item.label)}</td><td>${escapeHtml(examOrderStatusLabels[item.trackingStatus] ?? item.trackingStatus)}</td><td>${escapeHtml(formatDatePt(item.updatedAt))}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : ""
  }</section>`;

  const certificatesSection = `<section><h2>Atestados (${chart.medicalCertificates.length})</h2>${
    chart.medicalCertificates.length > 0
      ? chart.medicalCertificates
          .map(
            (cert) =>
              `<article class="card"><h3>${escapeHtml(certificateTypeLabels[cert.certificateType] ?? cert.certificateType)}</h3><p class="meta">Emitido em ${escapeHtml(formatDatePt(cert.createdAt))}${cert.startDate ? ` · Início: ${escapeHtml(formatDatePt(cert.startDate))}` : ""}${cert.durationDays ? ` · Duração: ${escapeHtml(String(cert.durationDays))} dia(s)` : ""}</p><p>${escapeHtml(cert.body)}</p></article>`,
          )
          .join("")
      : '<p class="empty">Nenhum atestado emitido.</p>'
  }</section>`;

  const revisionsSection = `<section><h2>Revisões clínicas (${chart.clinicalRevisions.length})</h2>${
    chart.clinicalRevisions.length > 0
      ? `<table><thead><tr><th>Data</th><th>Entidade</th><th>Motivo</th><th>Estado</th></tr></thead><tbody>${chart.clinicalRevisions
          .map(
            (rev) =>
              `<tr><td>${escapeHtml(formatDatePt(rev.createdAt))}</td><td>${escapeHtml(rev.entityType)}</td><td>${escapeHtml(rev.reason)}</td><td>${escapeHtml(rev.conflictStatus ?? "confirmado")}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : '<p class="empty">Nenhuma revisão registrada.</p>'
  }</section>`;

  const historicalExternalDocs = chart.patientDocuments.filter((doc) =>
    Boolean(doc.historicalExternalPdf),
  );
  const historicalDocsHtml =
    historicalExternalDocs.length > 0
      ? `<h3>PDFs históricos externos preservados (${historicalExternalDocs.length})</h3><table><thead><tr><th>Título</th><th>Origem informada</th><th>SHA-256</th><th>Estado de verificação</th></tr></thead><tbody>${historicalExternalDocs
          .map(
            (doc) =>
              `<tr><td>${escapeHtml(doc.title)} (${escapeHtml(doc.fileName)})</td><td>${escapeHtml(doc.historicalExternalPdf!.originLabel)}${doc.historicalExternalPdf!.externalReference ? ` · Ref.: ${escapeHtml(doc.historicalExternalPdf!.externalReference)}` : ""}</td><td class="mono">${escapeHtml(doc.historicalExternalPdf!.sha256)}</td><td>Verificação externa pendente — original preservado byte a byte; não validado como assinatura digital ou ato clínico.</td></tr>`,
          )
          .join("")}</tbody></table>`
      : "";

  const attachmentsSection = `<section><h2>Manifesto de anexos (${attachments.length})</h2>${
    attachments.length > 0
      ? `<table><thead><tr><th>Arquivo</th><th>Caminho no pacote</th><th>Tipo</th><th>Tamanho</th><th>SHA-256</th><th>Assinatura / Procedência</th></tr></thead><tbody>${attachments
          .map((att) => {
            const matchedDoc = chart.patientDocuments.find((doc) => doc.id === att.documentId);
            const provenance = att.signedPdf
              ? att.detachedSignatureBundlePath
                ? `PDF + P7S (${att.detachedSignatureBundlePath})`
                : "PDF assinado ICP-Brasil"
              : matchedDoc?.historicalExternalPdf
                ? `PDF histórico externo · verificação pendente (${matchedDoc.historicalExternalPdf.originLabel})`
                : "—";
            return `<tr><td>${escapeHtml(att.fileName)}</td><td><code>${escapeHtml(att.bundlePath)}</code></td><td>${escapeHtml(att.mimeType)}</td><td>${escapeHtml(formatBytes(att.sizeBytes))}</td><td class="mono">${escapeHtml(att.sha256)}</td><td>${escapeHtml(provenance)}</td></tr>`;
          })
          .join("")}</tbody></table>`
      : '<p class="empty">Nenhum anexo listado no manifesto.</p>'
  }${historicalDocsHtml}</section>`;

  const auditSection =
    chart.auditEvents.length > 0
      ? `<section><h2>Auditoria (${chart.auditEvents.length})</h2><table><thead><tr><th>Data</th><th>Tipo</th><th>Entidade</th><th>Hash</th></tr></thead><tbody>${chart.auditEvents
          .map(
            (event) =>
              `<tr><td>${escapeHtml(formatDatePt(event.createdAt))}</td><td>${escapeHtml(event.type)}</td><td>${escapeHtml(event.entityType)}</td><td class="mono">${escapeHtml(event.hash.slice(0, 16))}…</td></tr>`,
          )
          .join("")}</tbody></table></section>`
      : "";

  const redactionsSection = `<section><h2>Resumo de minimização e omissões (${redactions.length})</h2>${
    redactions.length > 0
      ? `<table><thead><tr><th>Seção</th><th>Motivo</th></tr></thead><tbody>${redactions
          .map(
            (item) =>
              `<tr><td><code>${escapeHtml(item.section)}</code></td><td>${escapeHtml(item.reason)}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : '<p class="empty">Nenhuma omissão aplicada.</p>'
  }</section>`;

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Prontuário — ${escapeHtml(chart.patient.fullName)}</title>
<style>
  :root { color-scheme: light; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #16201f; background: #ffffff; line-height: 1.45; max-width: 960px; margin: 0 auto; padding: 28px 20px; }
  header { border-bottom: 2px solid #0f4c45; padding-bottom: 14px; margin-bottom: 20px; }
  h1 { margin: 0 0 6px; font-size: 24px; color: #0f4c45; }
  h2 { margin: 26px 0 10px; font-size: 16px; border-bottom: 1px solid #d5dddb; padding-bottom: 4px; color: #0f4c45; }
  h3 { margin: 12px 0 6px; font-size: 14px; }
  .meta, .muted { color: #526160; font-size: 12px; }
  .notice { background: #fdf3f2; border: 1px solid #e4b4b0; color: #6e1f1b; border-radius: 6px; padding: 10px 12px; font-size: 12px; margin-top: 10px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px 16px; margin: 0; }
  .kv { border-bottom: 1px dashed #e3e8e7; padding-bottom: 4px; }
  dt { font-size: 11px; color: #526160; text-transform: uppercase; letter-spacing: 0.03em; }
  dd { margin: 2px 0 0; font-size: 13px; overflow-wrap: anywhere; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 12px; }
  th, td { border: 1px solid #d5dddb; padding: 6px 8px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
  th { background: #f2f5f4; font-weight: 600; }
  .card { border: 1px solid #d5dddb; border-radius: 6px; padding: 10px 12px; margin: 8px 0; break-inside: avoid; }
  .mono, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
  .warn { color: #7a4b00; }
  .empty { color: #526160; font-size: 12px; font-style: italic; }
  .richtext { margin: 6px 0; font-size: 13px; }
  @media print { body { padding: 0; max-width: none; } section { break-inside: auto; } tr, .card { break-inside: avoid; } }
</style>
</head>
<body>
<header>
  <h1>Prontuário clínico — ${escapeHtml(chart.patient.fullName)}</h1>
  <p class="meta">Exportado em ${escapeHtml(formatDatePt(chart.exportedAt))} · Esquema v${escapeHtml(String(chart.schemaVersion))} · Destinatário: ${escapeHtml(recipientLabel)}${chart.purpose ? ` · Finalidade: ${escapeHtml(chart.purpose)}` : ""}</p>
  <p class="notice"><strong>Documento sem criptografia.</strong> Armazene e compartilhe apenas em destino autorizado. Cópias exportadas não substituem assinaturas digitais originais ICP-Brasil.${chart.minimizationNotice ? ` ${escapeHtml(chart.minimizationNotice)}` : ""}</p>
</header>
<section>
  <h2>Identificação do paciente</h2>
  <dl class="grid">${[
    fieldRow("Nome completo", chart.patient.fullName),
    fieldRow("CPF", formatCpfDisplay(chart.patient.documentId)),
    fieldRow("Nascimento", formatDatePt(chart.patient.dateOfBirth)),
    fieldRow("Sexo cadastrado", sexLabels[chart.patient.sexGender] ?? chart.patient.sexGender),
    fieldRow("Telefone", chart.patient.phone),
    fieldRow("E-mail", chart.patient.email),
    fieldRow("Endereço", chart.patient.address),
    fieldRow("Observações cadastrais", chart.patient.notes),
  ].join("")}</dl>
</section>
${extendedSection}
${summarySection}
${safetySection}
${vitalsSection}
${labsSection}
${scoresSection}
${carePlanSection}
${consultationsSection}
${encounterDocsSection}
${prescriptionsSection}
${examsSection}
${certificatesSection}
${revisionsSection}
${attachmentsSection}
${auditSection}
${redactionsSection}
</body>
</html>`;
}

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validateZipEntryName(name: string): string {
  if (!name || name.startsWith("/") || name.includes("\\") || name.includes("\0")) {
    throw new Error(`Nome inválido para arquivo ZIP: ${name}`);
  }
  const parts = name.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(`Caminho relativo inválido para arquivo ZIP: ${name}`);
  }
  return name;
}

/**
 * Zero-dependency PKZIP writer using STORE (method 0) and standard IEEE CRC-32.
 * Preserves binary attachments (signed PDFs, detached .p7s) bit-for-bit across
 * Bun, Node, browsers, and React Native without extra packages.
 */
export function buildStoreZip(
  entries: readonly { readonly name: string; readonly data: Uint8Array }[],
): Uint8Array {
  if (entries.length > 0xffff) {
    throw new Error("Quantidade de arquivos excede o limite do formato ZIP padrão.");
  }
  const encoder = new TextEncoder();
  const seen = new Set<string>();
  const prepared: {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    offset: number;
  }[] = [];

  let localTotal = 0;
  let centralTotal = 0;

  for (const entry of entries) {
    const safeName = validateZipEntryName(entry.name);
    if (seen.has(safeName)) {
      throw new Error(`Entrada duplicada no arquivo ZIP: ${safeName}`);
    }
    seen.add(safeName);
    const nameBytes = encoder.encode(safeName);
    if (entry.data.byteLength > 0xffffffff || localTotal > 0xffffffff) {
      throw new Error("Tamanho excede o limite do formato ZIP padrão.");
    }
    prepared.push({
      nameBytes,
      data: entry.data,
      crc: crc32(entry.data),
      offset: localTotal,
    });
    localTotal += 30 + nameBytes.byteLength + entry.data.byteLength;
    centralTotal += 46 + nameBytes.byteLength;
  }

  const totalSize = localTotal + centralTotal + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  // Deterministic DOS timestamp: 1980-01-01 00:00:00
  const dosTime = 0x0000;
  const dosDate = 0x0021;
  // UTF-8 filename flag (bit 11)
  const flags = 0x0800;

  let cursor = 0;
  for (const item of prepared) {
    view.setUint32(cursor, 0x04034b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, flags, true);
    view.setUint16(cursor + 8, 0, true); // STORE
    view.setUint16(cursor + 10, dosTime, true);
    view.setUint16(cursor + 12, dosDate, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.data.byteLength, true);
    view.setUint32(cursor + 22, item.data.byteLength, true);
    view.setUint16(cursor + 26, item.nameBytes.byteLength, true);
    view.setUint16(cursor + 28, 0, true);
    cursor += 30;
    output.set(item.nameBytes, cursor);
    cursor += item.nameBytes.byteLength;
    output.set(item.data, cursor);
    cursor += item.data.byteLength;
  }

  const centralOffset = cursor;
  for (const item of prepared) {
    view.setUint32(cursor, 0x02014b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 20, true);
    view.setUint16(cursor + 8, flags, true);
    view.setUint16(cursor + 10, 0, true); // STORE
    view.setUint16(cursor + 12, dosTime, true);
    view.setUint16(cursor + 14, dosDate, true);
    view.setUint32(cursor + 16, item.crc, true);
    view.setUint32(cursor + 20, item.data.byteLength, true);
    view.setUint32(cursor + 24, item.data.byteLength, true);
    view.setUint16(cursor + 28, item.nameBytes.byteLength, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, item.offset, true);
    cursor += 46;
    output.set(item.nameBytes, cursor);
    cursor += item.nameBytes.byteLength;
  }

  view.setUint32(cursor, 0x06054b50, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralTotal, true);
  view.setUint32(cursor + 16, centralOffset, true);
  view.setUint16(cursor + 20, 0, true);

  return output;
}
