import type { AppointmentConflictReview } from "@pluma/contracts/appointment";
import { ScheduleReviewField, useScheduleReview } from "../agenda/schedule-review";
import { clinicTimeZone } from "@pluma/shared/agenda-calendar";
import {
  Dialog,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSubmenu,
  useToast,
} from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalculatorDateTimeInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateTimeInput.tsx";
import {
  chartExportRecipientSchema,
  type ChartExportRecipient,
} from "@pluma/contracts/chart-export";
import { roleHasPermission } from "@pluma/contracts/permissions";
import {
  chartExportRecipientLabels,
  chartExportRecipientSummaries,
} from "@pluma/client-runtime/operations/exports";
import { patientSafetyEntrySchema, type PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import { Schema } from "effect";
import { useId, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarPlus,
  ClipboardList,
  Command,
  Download,
  MoreHorizontal,
  Printer,
} from "lucide-react";
import {
  ActivityIcon,
  Button,
  Field,
  Input,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { useConfirmDialog } from "../../components/confirm-dialog";
import { useDialogFocus } from "../../components/use-dialog-focus";
import { createAppointment, createPatientSafetyEntry, getSession, queryKeys } from "../../lib/api";
import {
  downloadBinaryFile,
  exportPatientBundle,
  exportPatientChart,
} from "../../lib/api/portability";
import { workspaceApi } from "../../lib/api/workspace-ops";
import { localDateTimeInput, parseAppointmentStart } from "../agenda/appointment-editor";
import { downloadJson, formatAge, formatCpf, formatDate, nextReturnStartAt } from "./helpers";
import { safetyChipAppearance } from "./safety-chip";
import type { Patient } from "./types";

export function PatientHeader({
  canWrite,
  canExport,
  patient,
  safetyEntries,
  compactSafety = false,
  safetyState,
  onAttend,
  attendPending,
  encounterContextReady,
  hasActiveEncounter,
  attending,
  canScheduleFirstConsultation,
  onSafetySaved,
  onOpenOmni,
  onPreloadOmni,
}: {
  canWrite: boolean;
  canExport: boolean;
  patient: Patient;
  safetyEntries: PatientSafetyEntry[];
  compactSafety?: boolean;
  safetyState: "loading" | "error" | "ready";
  onAttend: () => void;
  attendPending: boolean;
  encounterContextReady: boolean;
  hasActiveEncounter: boolean;
  attending: boolean;
  canScheduleFirstConsultation: boolean;
  onSafetySaved: () => Promise<void>;
  onOpenOmni: () => void;
  onPreloadOmni?: () => void;
}) {
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [appointmentMessage, setAppointmentMessage] = useState("");
  const [scheduledReturnDate, setScheduledReturnDate] = useState<string | null>(null);
  const [appointmentRequestId, setAppointmentRequestId] = useState(() => crypto.randomUUID());
  const [returnDialogOpen, setReturnDialogOpen] = useState(false);
  const [returnStartsAt, setReturnStartsAt] = useState(() =>
    localDateTimeInput(nextReturnStartAt()),
  );
  const [returnDuration, setReturnDuration] = useState(30);
  const sessionQuery = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canAuditRead = roleHasPermission(sessionQuery.data?.user?.role ?? "viewer", "audit:read");
  const [safetyAddOpen, setSafetyAddOpen] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportRecipient, setExportRecipient] = useState<ChartExportRecipient>("patient");
  const [exportFormat, setExportFormat] = useState<"bundle" | "json">("bundle");
  const [exportPurpose, setExportPurpose] = useState("");
  const [exportConfirmation, setExportConfirmation] = useState("");
  const [exportAcknowledged, setExportAcknowledged] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const exportCaseMutation = useMutation({
    mutationFn: () => workspaceApi.exportCase(patient.id),
    onSuccess: (data) => {
      downloadJson("resumo-do-caso.json", data);
      toast({ title: "Resumo do caso exportado", tone: "success" });
    },
  });
  const exportMutation = useMutation({
    mutationFn: async () => {
      const trimmedPurpose = exportPurpose.trim();
      const recipient: ChartExportRecipient =
        exportRecipient === "internal_full" && !canAuditRead ? "patient" : exportRecipient;
      if (exportFormat === "bundle") {
        const bundle = await exportPatientBundle(patient.id, {
          purpose: trimmedPurpose,
          recipient,
        });
        return { kind: "bundle" as const, bundle };
      }
      const data = await exportPatientChart(patient.id, trimmedPurpose, recipient);
      return { kind: "json" as const, data, recipient };
    },
    onSuccess: (result) => {
      if (result.kind === "bundle") {
        downloadBinaryFile(result.bundle.fileName, result.bundle.bytes, "application/zip");
        toast({ title: "Pacote completo exportado (ZIP).", tone: "success" });
      } else {
        downloadJson(`prontuario-${patient.fullName}-${result.recipient}.json`, result.data);
        toast({ title: "Prontuário exportado (JSON v2).", tone: "success" });
      }
      setExportDialogOpen(false);
      setExportPurpose("");
      setExportConfirmation("");
      setExportAcknowledged(false);
    },
  });
  const appointmentMutation = useMutation({
    mutationFn: ({
      startsAt,
      conflictReview,
    }: {
      startsAt: Date;
      conflictReview?: AppointmentConflictReview;
    }) =>
      createAppointment({
        requestId: appointmentRequestId,
        ...(conflictReview && { conflictReview }),
        patientId: patient.id,
        patientName: patient.fullName,
        startsAt: startsAt.toISOString(),
        durationMinutes: returnDuration,
        reason: "Retorno",
        notes: "Criado a partir do prontuário.",
      }),
    onSuccess: async (_, { startsAt }) => {
      setAppointmentRequestId(crypto.randomUUID());
      setScheduledReturnDate(localDateTimeInput(startsAt).slice(0, 10));
      setAppointmentMessage(
        `Retorno agendado para ${startsAt.toLocaleString("pt-BR", { timeZone: clinicTimeZone })}.`,
      );
      setReturnDialogOpen(false);
      toast({ title: "Retorno confirmado na agenda.", tone: "success" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
        queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]);
    },
  });
  const activeAllergies = safetyEntries.filter(
    (entry) => entry.category === "allergy" && entry.status === "active",
  );
  const activeAlerts = safetyEntries.filter(
    (entry) => entry.category === "alert" && entry.status === "active",
  );
  const activeProblems = safetyEntries.filter(
    (entry) => entry.category === "problem" && entry.status === "active",
  );
  const activeMedications = safetyEntries.filter(
    (entry) => entry.category === "medication" && entry.status === "active",
  );
  return (
    <>
      <div className="-mx-3 -mb-2 flex min-w-0 flex-wrap items-center gap-2 bg-clinical-surface px-3 py-2 md:-mx-4 md:px-4 lg:sticky lg:top-11 lg:z-10 lg:border-b lg:border-clinical-border lg:shadow-[0_6px_12px_-8px_rgb(0_0_0/0.25)]">
        <Link
          to="/"
          title="Voltar ao painel e agenda"
          className="btn-tactile -ml-1 inline-flex size-9 shrink-0 items-center justify-center rounded-md text-clinical-muted hover:bg-clinical-surface-subtle hover:text-clinical-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
        >
          <ArrowLeft size={18} aria-hidden="true" />
          <span className="sr-only">Voltar ao painel e agenda</span>
        </Link>
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 break-words font-serif text-xl leading-tight font-medium tracking-[-0.02em] text-clinical-text [overflow-wrap:anywhere] md:text-[22px]">
              {patient.fullName}
            </h1>
            {safetyState === "ready" && activeAllergies.length > 0 ? (
              <span className="inline-flex text-[11px]">
                <SafetyChip category="allergy" label="Alergias" entries={activeAllergies} />
              </span>
            ) : null}
            {safetyState === "ready" && activeAlerts.length > 0 ? (
              <span className="inline-flex text-[11px]">
                <SafetyChip category="alert" label="Alertas" entries={activeAlerts} />
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 flex flex-wrap gap-x-1.5 font-mono text-[11.5px] tabular-nums text-clinical-muted">
            <span className="whitespace-nowrap">{formatAge(patient.dateOfBirth)} anos</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">{formatDate(patient.dateOfBirth)}</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">{formatCpf(patient.documentId)}</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">{patient.phone || "sem telefone"}</span>
          </p>
        </div>
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
          {canWrite ? (
            <>
              {!attending && (
                <Button
                  size="sm"
                  className="shrink-0 whitespace-nowrap"
                  disabled={attendPending || !encounterContextReady}
                  onClick={onAttend}
                >
                  {attendPending ? (
                    <ActivityIcon kind="load" size={14} />
                  ) : (
                    <ClipboardList size={14} />
                  )}
                  {attendPending
                    ? "Abrindo..."
                    : hasActiveEncounter
                      ? "Retomar consulta"
                      : "Iniciar consulta"}
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                className="shrink-0 whitespace-nowrap"
                aria-keyshortcuts="Control+k Meta+k"
                disabled={!encounterContextReady || safetyState !== "ready"}
                onClick={onOpenOmni}
                onMouseEnter={onPreloadOmni}
                onFocus={onPreloadOmni}
              >
                <Command size={14} aria-hidden="true" />
                Comando rápido
                <kbd
                  aria-hidden="true"
                  className="hidden text-[10px] text-clinical-muted lg:inline"
                >
                  Ctrl+K
                </kbd>
              </Button>
              {safetyState === "ready" && (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="Adicionar alergia/alerta"
                  aria-haspopup="dialog"
                  onClick={() => setSafetyAddOpen(true)}
                >
                  <AlertTriangle size={14} />
                  Adicionar alergia/alerta
                </Button>
              )}
            </>
          ) : null}
          <DropdownMenu
            align="end"
            label="Mais ações"
            triggerClassName="btn-tactile btn-surface-press inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-clinical-border-strong bg-clinical-surface px-2.5 text-xs font-medium text-clinical-text hover:bg-clinical-surface-subtle md:min-h-7"
            trigger={
              <>
                <MoreHorizontal size={14} aria-hidden="true" />
                <span className="sr-only">Mais ações</span>
              </>
            }
          >
            {canWrite ? (
              <>
                {canScheduleFirstConsultation ? (
                  <DropdownMenuItem
                    onClick={() =>
                      void navigate({
                        to: "/agenda",
                        search: { new: 1, patientId: patient.id },
                      })
                    }
                  >
                    <CalendarPlus size={14} aria-hidden="true" />
                    Agendar consulta
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  disabled={appointmentMutation.isPending}
                  onClick={() => {
                    setReturnStartsAt(localDateTimeInput(nextReturnStartAt()));
                    setReturnDialogOpen(true);
                  }}
                >
                  <CalendarPlus size={14} aria-hidden="true" />
                  Agendar retorno
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuSubmenu
              side="left"
              label={
                <>
                  <Download size={14} aria-hidden="true" /> Exportar e imprimir
                </>
              }
            >
              {canExport ? (
                <DropdownMenuItem onClick={() => setExportDialogOpen(true)}>
                  <Download size={14} aria-hidden="true" />
                  Exportar prontuário
                </DropdownMenuItem>
              ) : null}
              {canWrite ? (
                <DropdownMenuItem
                  disabled={exportCaseMutation.isPending}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: "Exportar resumo sem criptografia?",
                        description:
                          "O texto livre pode identificar o paciente. Revise o arquivo antes de compartilhá-lo.",
                        confirmLabel: "Exportar mesmo assim",
                        tone: "danger",
                      })
                    )
                      exportCaseMutation.mutate();
                  }}
                >
                  <Download size={14} aria-hidden="true" />
                  Exportar resumo do caso
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onClick={() => window.open(`/print/patients/${patient.id}/summary`, "_blank")}
              >
                <Printer size={14} aria-hidden="true" />
                Imprimir/PDF
              </DropdownMenuItem>
            </DropdownMenuSubmenu>
          </DropdownMenu>
        </div>
      </div>
      <div className="-mx-3 min-w-0 border-b border-clinical-border bg-clinical-surface px-3 pb-2 md:-mx-4 md:px-4">
        {appointmentMessage ? (
          <output className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-clinical-success-ink">
            <span>
              {appointmentMessage}{" "}
              <Link to="/agenda" search={scheduledReturnDate ? { date: scheduledReturnDate } : {}}>
                Ver agenda.
              </Link>
            </span>
            <button
              type="button"
              className="font-medium text-clinical-muted underline-offset-2 hover:underline"
              onClick={() => setAppointmentMessage("")}
            >
              Dispensar
            </button>
          </output>
        ) : null}
        {appointmentMutation.error ? (
          <p className="mt-2 text-sm text-clinical-danger-ink" role="alert">
            Não foi possível agendar o retorno. Revise os dados e tente novamente.
          </p>
        ) : null}
        {exportMutation.error || exportCaseMutation.error ? (
          <p className="mt-2 text-sm text-clinical-danger-ink" role="alert">
            Não foi possível exportar. Nenhum arquivo foi baixado.
          </p>
        ) : null}
        {confirmDialog}
        {patient.notes ? (
          <p className="mt-2 text-sm text-clinical-warning-ink">{patient.notes}</p>
        ) : null}
        <div className="grid min-h-8 content-center gap-1.5">
          {safetyState === "ready" ? (
            <>
              <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
                {activeAllergies.length === 0 ? (
                  <SafetyChip category="allergy" label="Alergias" entries={activeAllergies} />
                ) : null}
                {activeAlerts.length === 0 ? (
                  <SafetyChip category="alert" label="Alertas" entries={activeAlerts} />
                ) : null}
                <SafetyChip
                  category="problem"
                  label="Problemas"
                  entries={activeProblems}
                  compact
                  overviewLink={compactSafety}
                />
                <SafetyChip
                  category="medication"
                  label="Medicamentos"
                  entries={activeMedications}
                  compact
                  overviewLink={compactSafety}
                />
              </div>
              {canWrite && safetyAddOpen ? (
                <SafetyQuickAdd
                  key={patient.id}
                  patient={patient}
                  onClose={() => setSafetyAddOpen(false)}
                  onSaved={onSafetySaved}
                />
              ) : null}
            </>
          ) : safetyState === "error" ? (
            <div
              className="rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-2 text-sm font-medium text-clinical-danger-ink"
              role="alert"
            >
              Segurança clínica indisponível. Não prescreva até recarregar os alertas.
            </div>
          ) : (
            <output className="inline-flex items-center gap-2 rounded-md border border-clinical-border bg-clinical-surface p-2 text-sm font-medium text-clinical-text">
              <ActivityIcon kind="load" size={16} />
              <span>Carregando alergias e alertas de segurança...</span>
            </output>
          )}
        </div>
      </div>
      {canWrite && returnDialogOpen ? (
        <ReturnAppointmentDialog
          patient={patient}
          startsAt={returnStartsAt}
          duration={returnDuration}
          pending={appointmentMutation.isPending}
          error={appointmentMutation.error}
          onStartsAt={setReturnStartsAt}
          onDuration={setReturnDuration}
          onCancel={() => setReturnDialogOpen(false)}
          onConfirm={appointmentMutation.mutate}
        />
      ) : null}
      {canExport && exportDialogOpen ? (
        <ExportPatientDialog
          patient={patient}
          canAuditRead={canAuditRead}
          recipient={
            exportRecipient === "internal_full" && !canAuditRead ? "patient" : exportRecipient
          }
          format={exportFormat}
          purpose={exportPurpose}
          confirmation={exportConfirmation}
          acknowledged={exportAcknowledged}
          pending={exportMutation.isPending}
          error={exportMutation.error}
          onRecipient={setExportRecipient}
          onFormat={setExportFormat}
          onPurpose={setExportPurpose}
          onConfirmation={setExportConfirmation}
          onAcknowledged={setExportAcknowledged}
          onCancel={() => setExportDialogOpen(false)}
          onConfirm={() => exportMutation.mutate()}
        />
      ) : null}
    </>
  );
}

function ReturnAppointmentDialog({
  patient,
  startsAt,
  duration,
  pending,
  error,
  onStartsAt,
  onDuration,
  onCancel,
  onConfirm,
}: {
  patient: Patient;
  startsAt: string;
  duration: number;
  pending: boolean;
  error: Error | null;
  onStartsAt: (value: string) => void;
  onDuration: (value: number) => void;
  onCancel: () => void;
  onConfirm: (input: { startsAt: Date; conflictReview?: AppointmentConflictReview }) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useDialogFocus(dialogRef, onCancel, !pending);
  const parsedStart = parseAppointmentStart(startsAt);
  const review = useScheduleReview(
    {
      startsAt: parsedStart?.toISOString() ?? "",
      durationMinutes: duration,
    },
    Boolean(parsedStart && duration >= 10 && duration <= 240),
  );
  return (
    <dialog
      ref={dialogRef}
      className="m-auto w-[calc(100%-2rem)] border border-clinical-border text-clinical-text backdrop:bg-clinical-bg/75 max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto overscroll-contain rounded-lg bg-clinical-surface p-5 shadow-xl"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <h2
        id={titleId}
        className="text-lg font-semibold text-clinical-text"
        tabIndex={-1}
        data-dialog-initial-focus
      >
        Confirmar retorno
      </h2>
      <div className="mt-3 rounded-md border border-clinical-info/35 bg-clinical-info-surface p-3 text-sm text-clinical-info-ink">
        <strong>Paciente: {patient.fullName}</strong>
        <p>
          Nascimento {formatDate(patient.dateOfBirth)} · CPF {formatCpf(patient.documentId)}
        </p>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <CalculatorDateTimeInput label="Data e hora" value={startsAt} onChange={onStartsAt} />
        <Field label="Duração em minutos">
          <Input
            type="number"
            min={10}
            max={240}
            step={5}
            value={duration}
            required
            onChange={(event) => onDuration(Number(event.target.value))}
          />
        </Field>
      </div>
      <p className="mt-2 text-xs text-clinical-muted">Horário da clínica: {clinicTimeZone}.</p>
      {!parsedStart && (
        <p className="mt-2 text-sm text-clinical-danger-ink">Informe a data e a hora completas.</p>
      )}
      <ScheduleReviewField review={review} />
      {error ? (
        <div className="mt-3 text-sm text-clinical-danger-ink" role="alert">
          <p>{error.message} Os campos foram mantidos.</p>
          <Button type="button" variant="secondary" onClick={() => void review.refresh()}>
            Verificar conflitos novamente
          </Button>
        </div>
      ) : null}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>
          Cancelar
        </Button>
        <Button
          type="button"
          disabled={!parsedStart || duration < 10 || duration > 240 || !review.ready || pending}
          onClick={() => {
            if (parsedStart)
              onConfirm({
                startsAt: parsedStart,
                ...(review.conflictReview && { conflictReview: review.conflictReview }),
              });
          }}
        >
          {pending ? "Agendando..." : "Confirmar retorno"}
        </Button>
      </div>
    </dialog>
  );
}

function ExportPatientDialog({
  patient,
  canAuditRead,
  recipient,
  format,
  purpose,
  confirmation,
  acknowledged,
  pending,
  error,
  onRecipient,
  onFormat,
  onPurpose,
  onConfirmation,
  onAcknowledged,
  onCancel,
  onConfirm,
}: {
  patient: Patient;
  canAuditRead: boolean;
  recipient: ChartExportRecipient;
  format: "bundle" | "json";
  purpose: string;
  confirmation: string;
  acknowledged: boolean;
  pending: boolean;
  error: Error | null;
  onRecipient: (value: ChartExportRecipient) => void;
  onFormat: (value: "bundle" | "json") => void;
  onPurpose: (value: string) => void;
  onConfirmation: (value: string) => void;
  onAcknowledged: (value: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useDialogFocus(dialogRef, onCancel, !pending);
  const recipientOptions: readonly ChartExportRecipient[] = canAuditRead
    ? ["patient", "referral", "legal_archive", "internal_full"]
    : ["patient", "referral", "legal_archive"];
  const summary = chartExportRecipientSummaries[recipient];
  const valid =
    purpose.trim().length >= 5 &&
    confirmation === "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA" &&
    acknowledged;
  return (
    <dialog
      ref={dialogRef}
      className="m-auto w-[calc(100%-2rem)] border border-clinical-border text-clinical-text backdrop:bg-clinical-bg/75 max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto overscroll-contain rounded-lg bg-clinical-surface p-5 shadow-xl"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <h2
        id={titleId}
        className="text-lg font-semibold text-clinical-danger-ink"
        tabIndex={-1}
        data-dialog-initial-focus
      >
        Exportar prontuário em texto legível
      </h2>
      <div className="mt-3 rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink">
        <strong>Paciente: {patient.fullName}</strong>
        <p>
          Nascimento {formatDate(patient.dateOfBirth)} · CPF {formatCpf(patient.documentId)}
        </p>
        <p className="mt-2">
          {format === "bundle"
            ? "O pacote ZIP conterá JSON v2, HTML legível, manifesto SHA-256 e anexos originais assinados sem criptografia."
            : "O arquivo JSON v2 conterá dados clínicos sem criptografia e será baixado neste dispositivo."}{" "}
          A minimização por destinatário não anonimiza o prontuário; o arquivo permanece
          identificado. Guarde-o somente em destino controlado.
        </p>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Destinatário da exportação">
          <Select
            value={recipient}
            disabled={pending}
            onChange={(event) => {
              onRecipient(Schema.decodeUnknownSync(chartExportRecipientSchema)(event.target.value));
            }}
          >
            {recipientOptions.map((option) => (
              <option key={option} value={option}>
                {chartExportRecipientLabels[option]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Formato do arquivo">
          <Select
            value={format}
            disabled={pending}
            onChange={(event) => onFormat(event.target.value === "json" ? "json" : "bundle")}
          >
            <option value="bundle">Pacote completo ZIP (JSON v2 + HTML + anexos)</option>
            <option value="json">Apenas JSON v2</option>
          </Select>
        </Field>
      </div>
      <div className="mt-3 grid gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3 text-xs text-clinical-text">
        <div>
          <strong className="text-clinical-success-ink">Incluído:</strong>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-clinical-muted">
            {summary.includes.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        <div>
          <strong className="text-clinical-warning-ink">Omitido nesta finalidade:</strong>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-clinical-muted">
            {summary.excludes.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
      <div className="mt-4 grid gap-3">
        <Field label="Finalidade auditável da exportação">
          <Textarea
            value={purpose}
            minLength={5}
            required
            placeholder="Ex.: entregar cópia solicitada pelo paciente"
            onChange={(event) => onPurpose(event.target.value)}
          />
        </Field>
        <label className="flex items-start gap-2 text-sm font-medium text-clinical-text">
          <input
            type="checkbox"
            className="mt-1 size-4"
            checked={acknowledged}
            onChange={(event) => onAcknowledged(event.target.checked)}
          />
          Conferi a identidade, o destinatário, a finalidade e o destino do arquivo sem
          criptografia.
        </label>
        <Field label="Digite EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA">
          <Input
            value={confirmation}
            autoComplete="off"
            onChange={(event) => onConfirmation(event.target.value)}
          />
        </Field>
      </div>
      {error ? (
        <p className="mt-3 text-sm text-clinical-danger-ink" role="alert">
          Não foi possível exportar. Os dados foram mantidos para tentar novamente.
        </p>
      ) : null}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="button" variant="danger" disabled={!valid || pending} onClick={onConfirm}>
          {pending ? (
            <>
              <ActivityIcon kind="upload" size={16} className="text-current" />
              <span>Exportando...</span>
            </>
          ) : format === "bundle" ? (
            "Baixar pacote ZIP"
          ) : (
            "Baixar JSON v2"
          )}
        </Button>
      </div>
    </dialog>
  );
}

function SafetyChip({
  category,
  label,
  entries,
  compact = false,
  overviewLink = false,
}: {
  category: PatientSafetyEntry["category"];
  label: string;
  entries: PatientSafetyEntry[];
  compact?: boolean;
  overviewLink?: boolean;
}) {
  const appearance = safetyChipAppearance(category, entries.length);
  const color =
    appearance === "alert"
      ? category === "allergy"
        ? "border-clinical-danger/35 bg-clinical-danger-surface text-clinical-danger-ink"
        : "border-clinical-warning/35 bg-clinical-warning-surface text-clinical-warning-ink"
      : "border-clinical-border bg-clinical-surface-subtle text-clinical-text";
  const text = entries.length ? entries.map((entry) => entry.label).join(", ") : "sem registro";
  if (appearance === "plain")
    return (
      <span className="min-w-0 max-w-full whitespace-normal break-words [overflow-wrap:anywhere] px-1.5 py-0.5 text-clinical-muted">
        <strong>{label}:</strong> {text}
      </span>
    );
  if (compact && entries.length > 3 && overviewLink)
    return (
      <a
        href="#overview-safety"
        className={`rounded-md border px-1.5 py-0.5 underline decoration-dotted focus-visible:outline-2 focus-visible:outline-clinical-primary ${color}`}
      >
        <strong>{label}:</strong> {entries.length} registros ativos
      </a>
    );
  if (compact && entries.length > 3)
    return (
      <details className={`min-w-0 max-w-full rounded-md border px-1.5 py-0.5 ${color}`}>
        <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-clinical-primary">
          <strong>{label}:</strong> {entries.length} registros ativos
        </summary>
        <ul className="mt-1 grid gap-1 border-t border-current/20 pt-1 text-xs">
          {entries.map((entry) => (
            <li key={entry.id} className="break-words [overflow-wrap:anywhere]">
              {entry.label}
              {entry.details ? " — " + entry.details : ""}
            </li>
          ))}
        </ul>
      </details>
    );
  return (
    <span
      className={`min-w-0 max-w-full whitespace-normal break-words [overflow-wrap:anywhere] rounded-md border px-1.5 py-0.5 ${color}`}
    >
      <strong>{label}:</strong> {text}
    </span>
  );
}

function SafetyQuickAdd({
  patient,
  onClose,
  onSaved,
}: {
  patient: Patient;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [label, setLabel] = useState("");
  const [details, setDetails] = useState("");
  const [category, setCategory] = useState<PatientSafetyEntry["category"]>("allergy");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const mutation = useMutation({
    mutationFn: () =>
      createPatientSafetyEntry({
        requestId,
        patientId: patient.id,
        category,
        label,
        details,
        status: "active",
        onsetDate: null,
      }),
    onSuccess: async () => {
      setRequestId(crypto.randomUUID());
      setLabel("");
      setDetails("");
      onClose();
      await onSaved();
    },
  });

  return (
    <Dialog
      open
      title="Adicionar alergia/alerta"
      description={`${patient.fullName} · ${formatCpf(patient.documentId)}`}
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
    >
      <fieldset className="grid min-w-0 gap-3 p-5" disabled={mutation.isPending}>
        <Field label="Tipo">
          <Select
            value={category}
            onChange={(event) =>
              setCategory(
                Schema.decodeUnknownSync(patientSafetyEntrySchema.fields.category)(
                  event.target.value,
                ),
              )
            }
          >
            <option value="allergy">Alergia</option>
            <option value="problem">Problema</option>
            <option value="medication">Medicamento</option>
            <option value="alert">Alerta</option>
          </Select>
        </Field>
        <Field label="Nome">
          <Input
            data-dialog-initial-focus
            value={label}
            placeholder="Dipirona, HAS, anticoagulado..."
            onChange={(event) => setLabel(event.target.value)}
          />
        </Field>
        <Field label="Detalhes">
          <Input
            value={details}
            placeholder="Reação, dose, observação"
            onChange={(event) => setDetails(event.target.value)}
          />
        </Field>
        {mutation.error && (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {mutation.error.message}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={!label.trim() || mutation.isPending} onClick={() => mutation.mutate()}>
            {mutation.isPending
              ? "Adicionando…"
              : `Adicionar ${{ allergy: "alergia", problem: "problema", medication: "medicamento", alert: "alerta" }[category]}`}
          </Button>
        </div>
      </fieldset>
    </Dialog>
  );
}
