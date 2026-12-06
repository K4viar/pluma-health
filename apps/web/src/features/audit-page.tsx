import type { AuditEntityType, AuditEvent } from "@medsuite/contracts/audit";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { roleHasPermission } from "@medsuite/contracts/permissions";
import { useToast } from "@medsuite/ui";
import { FileClock } from "lucide-react";
import { useState } from "react";
import { getSession, listAuditEvents, queryKeys } from "../lib/api";
import { ListSkeleton } from "../components/page-skeleton";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
} from "../components/ui/primitives";

function isReadEvent(event: AuditEvent): boolean {
  return (
    event.type === "ClinicalDataAccessed.v1" ||
    event.type === "RecordAccessed.v1" ||
    event.type === "PatientSearchPerformed.v1"
  );
}

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function normalizeSearch(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

function matchesSearch(event: AuditEvent, search: string): boolean {
  return [
    auditTypeLabel(event.type),
    entityTypeLabels[event.entityType],
    event.entityId,
    event.actorUserId ?? "",
    ...Object.values(event.metadata).map((value) => JSON.stringify(value)),
  ].some((value) => normalizeSearch(value).includes(search));
}

function formatAuditDate(date: string): string {
  return new Date(date).toLocaleString("pt-BR");
}

function csvCell(value: string): string {
  const text = /^[\t\r\n]|^\s*[=+@-]/u.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

function downloadAuditCsv(events: readonly AuditEvent[]): void {
  const rows = events.map((event) =>
    [
      formatAuditDate(event.createdAt),
      auditTypeLabel(event.type),
      entityTypeLabels[event.entityType],
      event.entityId,
      event.actorUserId ?? "",
    ]
      .map(csvCell)
      .join(","),
  );
  const csv = ["Data/Hora,Ação,Tipo,Registro,Usuário", ...rows].join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "auditoria.csv";
  link.click();
  URL.revokeObjectURL(url);
}

export function AuditPage() {
  const { toast } = useToast();
  const sessionQuery = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canReadAudit = roleHasPermission(sessionQuery.data?.user?.role ?? "viewer", "audit:read");
  const auditQuery = useQuery({
    queryKey: queryKeys.auditEvents,
    queryFn: listAuditEvents,
    enabled: canReadAudit,
  });
  const [search, setSearch] = useState("");
  const [entityFilter, setEntityFilter] = useState("");
  const [period, setPeriod] = useState({ days: 0, start: 0 });
  const [hideReads, setHideReads] = useState(true);
  const events = auditQuery.data?.auditEvents ?? [];
  const entityTypes = [...new Set(events.map((event) => event.entityType))].toSorted(
    (first, second) => entityTypeLabels[first].localeCompare(entityTypeLabels[second], "pt-BR"),
  );
  const searchTerm = normalizeSearch(search.trim());
  const matchingEvents = events.filter(
    (event) =>
      (!entityFilter || event.entityType === entityFilter) &&
      (!period.days || Date.parse(event.createdAt) >= period.start) &&
      (!searchTerm || matchesSearch(event, searchTerm)),
  );
  const visibleEvents = hideReads
    ? matchingEvents.filter((event) => !isReadEvent(event))
    : matchingEvents;
  const hiddenReads = matchingEvents.length - visibleEvents.length;

  function changePeriod(days: number): void {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (days - 1));
    setPeriod({ days, start: days ? start.getTime() : 0 });
  }

  async function copyId(id: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(id);
      toast({ title: "ID copiado", tone: "success" });
    } catch {
      toast({ title: "Não foi possível copiar o ID", tone: "error" });
    }
  }

  if (!sessionQuery.isPending && !canReadAudit) {
    return (
      <Panel>
        <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text">
          Acesso restrito
        </h1>
        <p className="mt-2 text-sm text-clinical-muted">
          Seu perfil não possui permissão para consultar a auditoria. Solicite acesso a um
          administrador se isso fizer parte da sua função.
        </p>
        <Link
          className="mt-4 inline-flex min-h-11 items-center rounded-md border border-clinical-border-strong px-3 text-sm font-medium text-clinical-text"
          to="/"
        >
          Voltar ao painel
        </Link>
      </Panel>
    );
  }

  return (
    <div className="grid gap-5">
      <div>
        <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
          Auditoria
        </h1>
        <p className="mt-1 text-sm text-clinical-muted">
          Registro operacional das ações principais no prontuário local.
        </p>
      </div>

      <Panel>
        <SectionHeader
          title="Eventos recentes"
          action={<FileClock className="text-clinical-primary" size={20} />}
        />
        {events.length > 0 ? (
          <div className="mb-4 grid gap-3">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr]">
              <Field label="Buscar eventos">
                <Input
                  type="search"
                  placeholder="Buscar ação, registro ou ID..."
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </Field>
              <Field label="Tipo de registro">
                <Select
                  value={entityFilter}
                  onChange={(event) => setEntityFilter(event.target.value)}
                >
                  <option value="">Todos os tipos</option>
                  {entityTypes.map((type) => (
                    <option value={type} key={type}>
                      {entityTypeLabels[type]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Período">
                <Select
                  value={period.days}
                  onChange={(event) => changePeriod(Number(event.target.value))}
                >
                  <option value={0}>Todos os períodos</option>
                  <option value={1}>Hoje</option>
                  <option value={7}>Últimos 7 dias</option>
                  <option value={30}>Últimos 30 dias</option>
                </Select>
              </Field>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex min-h-9 flex-wrap items-center gap-x-2 text-sm text-clinical-text">
                <input
                  type="checkbox"
                  checked={hideReads}
                  onChange={(event) => setHideReads(event.target.checked)}
                  className="size-4 accent-clinical-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
                />
                Apenas alterações (ocultar leituras)
                {hiddenReads > 0 ? (
                  <span className="text-xs text-clinical-muted">
                    · {hiddenReads} {hiddenReads === 1 ? "oculta" : "ocultas"}
                  </span>
                ) : null}
              </label>
              <Button
                type="button"
                variant="secondary"
                disabled={!visibleEvents.length}
                onClick={() => {
                  downloadAuditCsv(visibleEvents);
                  toast({ title: "Auditoria exportada em CSV", tone: "success" });
                }}
              >
                Exportar CSV
              </Button>
            </div>
          </div>
        ) : null}
        {sessionQuery.isPending || auditQuery.isLoading ? (
          <ListSkeleton rows={5} />
        ) : visibleEvents.length > 0 ? (
          <div className="divide-y divide-clinical-border">
            {visibleEvents.map((event) => (
              <article key={event.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium text-clinical-text">
                      {auditTypeLabel(event.type)}
                    </span>
                    {isReadEvent(event) ? (
                      <Badge>Leitura</Badge>
                    ) : (
                      <Badge tone="blue">Alteração</Badge>
                    )}
                  </div>
                  <time
                    dateTime={event.createdAt}
                    className="text-xs text-clinical-muted tabular-nums"
                  >
                    {formatAuditDate(event.createdAt)}
                  </time>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-clinical-muted">
                  <span>
                    {entityTypeLabels[event.entityType]} ·{" "}
                    <span title={event.entityId} className="font-mono text-xs">
                      {shortId(event.entityId)}
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void copyId(event.entityId)}
                  >
                    Copiar ID
                  </Button>
                  {event.actorUserId ? (
                    <span>
                      Usuário{" "}
                      <span title={event.actorUserId} className="font-mono text-xs">
                        {shortId(event.actorUserId)}
                      </span>
                    </span>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        ) : hiddenReads > 0 ? (
          <EmptyState>
            <p>Os eventos encontrados são consultas de leitura.</p>
            <Button
              type="button"
              variant="secondary"
              className="mt-3"
              onClick={() => setHideReads(false)}
            >
              Mostrar leituras ({hiddenReads})
            </Button>
          </EmptyState>
        ) : events.length ? (
          <EmptyState>Nenhum evento corresponde aos filtros.</EmptyState>
        ) : auditQuery.isError ? (
          <div
            className="rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-4 text-sm text-clinical-text"
            role="alert"
          >
            <p>Não foi possível carregar a auditoria.</p>
            <Button className="mt-3" variant="secondary" onClick={() => void auditQuery.refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : (
          <EmptyState>Nenhum evento de auditoria disponível.</EmptyState>
        )}
      </Panel>
    </div>
  );
}

const auditTypeLabels: Readonly<Partial<Record<string, string>>> = {
  "setup.adminCreated": "Administrador inicial criado",
  "auth.login": "Entrada no sistema",
  "auth.logout": "Saída do sistema",
  "auth.passwordChanged": "Senha alterada",
  "user.created": "Usuário criado",
  "user.updated": "Usuário atualizado",
  "user.passwordReset": "Senha redefinida pelo administrador",
  "patient.created": "Paciente criado",
  "patient.updated": "Cadastro do paciente atualizado",
  "patient.exported": "Prontuário exportado",
  "consultation.created": "Atendimento criado",
  "consultation.started": "Atendimento iniciado",
  "consultation.updated": "Atendimento atualizado",
  "consultation.completed": "Atendimento concluído",
  "consultation.reopened": "Atendimento reaberto",
  "clinicalRevision.created": "Revisão clínica registrada",
  "appointment.created": "Horário agendado",
  "appointment.started": "Atendimento do agendamento iniciado",
  "appointment.updated": "Agendamento atualizado",
  "clinicalSummary.updated": "Resumo clínico atualizado",
  "vitalSigns.created": "Sinais vitais registrados",
  "prescription.created": "Receita emitida",
  "prescription.warningAcknowledged": "Alerta de receita confirmado",
  "prescription.updated": "Receita atualizada",
  "examRequest.created": "Solicitação de exame emitida",
  "examRequest.updated": "Solicitação de exame atualizada",
  "patientDocument.created": "Documento do paciente arquivado",
  "medicalCertificate.created": "Atestado emitido",
  "certificate.created": "Atestado emitido",
  "certificate.updated": "Atestado atualizado",
  "patientSafety.created": "Item de segurança clínica adicionado",
  "patientSafety.updated": "Item de segurança clínica atualizado",
  "settings.changed": "Configurações alteradas",
  "backup.exported": "Cópia de segurança exportada",
  "backup.encryptedExported": "Cópia criptografada exportada",
  "backup.restorePreflight": "Pré-verificação de restauração executada",
  "backup.restored": "Cópia de segurança restaurada",
  "restore.started": "Restauração iniciada",
  "restore.completed": "Restauração concluída",
  "restore.failed": "Falha na restauração",
  "pairingToken.created": "Token de pareamento criado",
  "pairingToken.consumed": "Token de pareamento utilizado",
  "pairingToken.revoked": "Token de pareamento revogado",
  "pairingToken.expired": "Token de pareamento expirado",
  "session.revoked": "Sessão revogada",
  "MaintenanceAdministratorRecovered.v1": "Conta administrativa recuperada",
  "PatientChartExported.v1": "Prontuário exportado",
  "SnapshotImportPrepared.v1": "Importação da cópia do cofre preparada",
  "ArchiveTimestampVerified.v1": "Carimbo de tempo verificado",
  "NativeArtifactPublished.v1": "Arquivo do cofre publicado",
  "NativeArtifactReplicationRequested.v1": "Replicação da cópia agendada",
  "NativeArtifactReplicated.v1": "Cópia do cofre replicada e verificada",
  "RestoreStarted.v1": "Restauração iniciada",
  "RestorePrepared.v1": "Restauração preparada",
  "RestoreCompleted.v1": "Restauração concluída",
  "RestoreRecovered.v1": "Restauração retomada após interrupção",
  "DeviceEnrolled.v1": "Dispositivo cadastrado",
  "AdministrativePasswordReset.v1": "Senha redefinida pelo administrador",
  "ClinicalDataAccessed.v1": "Dados clínicos consultados",
  "UserCreated.v1": "Usuário cadastrado",
  "UserRoleChanged.v1": "Permissões do usuário alteradas",
  "UserProfileChanged.v1": "Perfil do usuário alterado",
  "UserRemoved.v1": "Usuário removido",
  "CredentialCreated.v1": "Credencial criada",
  "CredentialChanged.v1": "Credencial alterada",
  "CredentialRemoved.v1": "Credencial removida",
  "PasswordCredentialChanged.v1": "Senha alterada",
  "SessionStarted.v1": "Sessão iniciada",
  "SessionRefreshed.v1": "Sessão renovada",
  "SessionRevoked.v1": "Sessão revogada",
  "VerificationIssued.v1": "Verificação emitida",
  "VerificationUpdated.v1": "Verificação atualizada",
  "VerificationRemoved.v1": "Verificação removida",
  "AuthenticationFailed.v1": "Falha de autenticação",
  "PatientSearchPerformed.v1": "Busca de pacientes realizada",
  "DeltaImported.v1": "Alterações de outro dispositivo importadas",
  "VaultInitialized.v1": "Cofre inicializado",
  "VaultUnlocked.v1": "Cofre desbloqueado",
  "VaultLocked.v1": "Cofre bloqueado",
  "VaultRecoveryChanged.v1": "Dados de recuperação do cofre alterados",
  "VaultOsUnlockChanged.v1": "Auto-desbloqueio pelo cofre do sistema alterado",
  "VaultRecoveryKeyRegenerated.v1": "Nova chave de recuperação do cofre gerada",
  "VaultRecoveredWithKey.v1": "Cofre recuperado com chave de recuperação",
  "VaultSecuritySettingsChanged.v1": "Configurações de segurança do cofre alteradas",
  "UserPinChanged.v1": "PIN rápido do perfil atualizado",
  "UserPinRemoved.v1": "PIN rápido do perfil removido",
  "UserPinLockedOut.v1": "PIN rápido do perfil bloqueado após 5 erros",
  "PairingTokenCreated.v1": "Token de pareamento criado",
  "PairingTokenConsumed.v1": "Token de pareamento utilizado",
  "PairingTokenRevoked.v1": "Token de pareamento revogado",
  "PairingTokenExpired.v1": "Token de pareamento expirado",
  "PairingTokenInvalidated.v1": "Token de pareamento invalidado",
  "JobQueued.v1": "Tarefa adicionada à fila",
  "JobStarted.v1": "Tarefa iniciada",
  "JobProgressed.v1": "Progresso da tarefa registrado",
  "JobSucceeded.v1": "Tarefa concluída",
  "JobFailed.v1": "Falha na tarefa",
  "JobCancelled.v1": "Tarefa cancelada",
  "JobRecoveredAfterRestore.v1": "Tarefa recuperada após restauração",
  "JobContinuedAfterRestore.v1": "Tarefa retomada após restauração",
  "AppointmentScheduled.v1": "Horário agendado",
  "AppointmentUpdated.v1": "Agendamento atualizado",
  "AppointmentStarted.v1": "Atendimento do agendamento iniciado",
  "AppointmentCompleted.v1": "Atendimento do agendamento concluído",
  "ConsultationStarted.v1": "Atendimento iniciado",
  "ConsultationUpdated.v1": "Atendimento atualizado",
  "ConsultationCompleted.v1": "Atendimento concluído",
  "ConsultationReopened.v1": "Atendimento reaberto",
  "EncounterDraftSaved.v1": "Rascunho do atendimento salvo",
  "EncounterDraftDiscarded.v1": "Rascunho do atendimento descartado",
  "ClinicalFormDraftSaved.v1": "Rascunho do formulário clínico salvo",
  "ClinicalFormDraftDiscarded.v1": "Rascunho do formulário clínico descartado",
  "ClinicalSummaryUpdated.v1": "Resumo clínico atualizado",
  "VitalSignsRecorded.v1": "Sinais vitais registrados",
  "LabResultRecorded.v1": "Resultado laboratorial registrado",
  "LabResultCorrected.v1": "Resultado laboratorial corrigido",
  "AcceptedScoreFact.v1": "Escore clínico aceito",
  "TranscriptFinal.v1": "Trecho final da transcrição salvo",
  "TranscriptDiarizationReconciled.v1": "Identificação de falantes da transcrição atualizada",
  "PatientSafetyEntryAdded.v1": "Item de segurança clínica adicionado",
  "PatientSafetyEntryUpdated.v1": "Item de segurança clínica atualizado",
  "PrescriptionCreated.v1": "Receita emitida",
  "PrescriptionUpdated.v1": "Receita atualizada",
  "PrescriptionReviewed.v1": "Receita revisada",
  "ExamRequestCreated.v1": "Solicitação de exame emitida",
  "ExamRequestUpdated.v1": "Solicitação de exame atualizada",
  "ExamRequestReviewed.v1": "Solicitação de exame revisada",
  "EncounterDocumentCertified.v1": "Documento aprovado pelo profissional",
  "EncounterDocumentAmended.v1": "Adendo aprovado pelo profissional",
  "PatientDocumentArchived.v1": "Documento do paciente arquivado",
  "PatientDocumentRetentionReviewed.v1": "Política de guarda do áudio revisada",
  "PatientDocumentLegalHoldPlaced.v1": "Preservação legal do áudio ativada",
  "PatientDocumentLegalHoldReleased.v1": "Preservação legal do áudio encerrada",
  "MedicalCertificateCreated.v1": "Atestado emitido",
  "MedicalCertificateUpdated.v1": "Atestado atualizado",
  "MedicalCertificateReviewed.v1": "Atestado revisado",
  "SettingsUpdated.v1": "Configurações atualizadas",
  "ClinicianAiSettingsUpdated.v1": "Configurações de IA atualizadas",
  "BackupPolicyChanged.v1": "Política de cópias de segurança alterada",
  "PatientRegistered.v1": "Paciente cadastrado",
  "PatientDemographicsCorrected.v1": "Dados cadastrais do paciente corrigidos",
  "RecordAccessed.v1": "Registro consultado",
};

function auditTypeLabel(value: string): string {
  return auditTypeLabels[value] ?? value;
}

const entityTypeLabels = {
  user: "usuário",
  patient: "paciente",
  consultation: "atendimento",
  encounterDocument: "documento do atendimento",
  letterhead: "papel timbrado",
  documentTemplate: "modelo de documento",
  savedPrompt: "prompt salvo",
  assistantMemory: "memória do assistente",
  knowledgeDocument: "base de conhecimento",
  assistantThread: "conversa do assistente",
  clinicService: "serviço da clínica",
  clinicLocation: "local de atendimento",
  scheduleAvailability: "disponibilidade da agenda",
  scheduleBlock: "bloqueio de agenda",
  holidayPreference: "feriados da agenda",
  waitlistEntry: "lista de espera",
  patientGroup: "grupo de pacientes",
  patientExtended: "cadastro estendido do paciente",
  pendingItem: "pendência",
  notificationAlert: "aviso",
  notificationPreferences: "preferências de notificação",
  apiKey: "chave de API",
  mcpServer: "servidor MCP",
  googleCalendarBinding: "vínculo Google Agenda",
  prescription: "receita",
  examRequest: "solicitação de exame",
  patientDocument: "documento do paciente",
  patientSafetyEntry: "item de segurança clínica",
  medicalCertificate: "atestado",
  clinicalRevision: "revisão clínica",
  pairingToken: "token de pareamento",
  appointment: "agendamento",
  clinicalSummary: "resumo clínico",
  vitalSigns: "sinais vitais",
  labResult: "resultado laboratorial",
  acceptedScore: "escore clínico aceito",
  transcriptFinal: "transcrição",
  settings: "configurações",
  session: "sessão",
  vault: "cofre",
  credential: "credencial",
  verification: "verificação",
  draft: "rascunho",
} satisfies Record<AuditEntityType, string>;
