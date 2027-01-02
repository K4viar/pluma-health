import type { AppointmentConflictReview } from "@pluma/contracts/appointment";
import type {
  ReturnRequestStatus,
  ReturnRequestView,
} from "@pluma/contracts/clinical/return-request";
import { CalculatorDateTimeInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateTimeInput.tsx";
import { clinicTimeZone } from "@pluma/shared/agenda-calendar";
import { Dialog, useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarPlus, FilePenLine, Plus, XCircle } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { clientRuntime } from "../../connection/runtime";
import {
  cancelReturnRequest,
  createReturnRequest,
  listReturnRequests,
  queryKeys,
  scheduleReturnRequest,
  updateReturnRequest,
} from "../../lib/api";
import { localDateTimeInput, parseAppointmentStart } from "../agenda/appointment-editor";
import { ScheduleReviewField, useScheduleReview } from "../agenda/schedule-review";
import { formatDate, formatDateTime, nextReturnStartAt } from "../patient-detail/helpers";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";

const statusMeta: Record<
  ReturnRequestStatus,
  { label: string; tone: "amber" | "blue" | "green" | "slate" }
> = {
  requested: { label: "Pendente de agendamento", tone: "amber" },
  scheduled: { label: "Agendado", tone: "blue" },
  completed: { label: "Realizado", tone: "green" },
  cancelled: { label: "Cancelado", tone: "slate" },
};

function appointmentLinkNotice(item: ReturnRequestView): string | null {
  if (item.appointmentLinkState === "cancelled") {
    return "Agendamento anterior cancelado — retorno pendente de novo agendamento.";
  }
  if (item.appointmentLinkState === "no_show") {
    return "Paciente faltou ao agendamento anterior — retorno pendente de novo agendamento.";
  }
  if (item.appointmentLinkState === "trashed" || item.appointmentLinkState === "missing") {
    return "Agendamento anterior removido — retorno pendente de novo agendamento.";
  }
  return null;
}

export function ReturnRequestsPanel({
  patientId,
  patientName,
  consultationId,
  canWrite,
  compact = false,
}: {
  patientId?: string | undefined;
  patientName?: string | undefined;
  consultationId?: string | null | undefined;
  canWrite: boolean;
  compact?: boolean;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<ReturnRequestStatus | "all">(
    patientId ? "all" : "requested",
  );
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ReturnRequestView | null>(null);
  const [scheduling, setScheduling] = useState<ReturnRequestView | null>(null);
  const [cancelling, setCancelling] = useState<ReturnRequestView | null>(null);
  const scopeKey = `${patientId ?? "all"}:${consultationId ?? ""}`;
  const scopeRef = useRef(scopeKey);
  useLayoutEffect(() => {
    scopeRef.current = scopeKey;
  }, [scopeKey]);

  const query = useQuery({
    queryKey: [
      ...queryKeys.returnRequests(patientId),
      statusFilter === "all" ? "all" : statusFilter,
    ],
    queryFn: ({ signal }) =>
      listReturnRequests(
        {
          ...(patientId ? { patientId } : {}),
          ...(statusFilter !== "all" ? { status: statusFilter } : {}),
        },
        signal,
      ),
  });

  const invalidateAll = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.returnRequestsRoot }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
      queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
    ]);

  const isContextCurrent = (epoch: number | null, expectedScope: string) =>
    epoch !== null &&
    epoch === clientRuntime.http.accessEpoch() &&
    scopeRef.current === expectedScope;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Filtrar retornos por situação"
            value={statusFilter}
            onChange={(event) => {
              const value = event.target.value;
              setStatusFilter(
                value === "requested" ||
                  value === "scheduled" ||
                  value === "completed" ||
                  value === "cancelled"
                  ? value
                  : "all",
              );
            }}
          >
            <option value="requested">Pendentes de agendamento</option>
            <option value="scheduled">Agendados</option>
            <option value="completed">Realizados</option>
            <option value="cancelled">Cancelados</option>
            <option value="all">Todos os retornos</option>
          </Select>
        </div>
        {canWrite && patientId ? (
          <Button type="button" size="sm" onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden="true" />
            Solicitar retorno
          </Button>
        ) : null}
      </div>

      <ErrorNotice
        error={query.error}
        message="Não foi possível carregar as solicitações de retorno. Nenhuma contagem foi considerada vazia."
        onRetry={() => void query.refetch()}
      />

      {query.isPending && !query.data ? (
        <RowsSkeleton
          label="Carregando solicitações de retorno"
          rows={compact ? 2 : 4}
          rowClassName="min-h-20"
        />
      ) : !query.error && !query.data?.returnRequests.length ? (
        <EmptyState>
          {statusFilter === "requested"
            ? "Nenhuma solicitação de retorno pendente."
            : "Nenhuma solicitação de retorno registrada neste filtro."}
        </EmptyState>
      ) : null}

      {query.data && query.data.returnRequests.length > 0 ? (
        <ul className="grid gap-2">
          {query.data.returnRequests.map((item) => {
            const meta = statusMeta[item.effectiveStatus];
            const linkNotice = appointmentLinkNotice(item);
            return (
              <li
                key={item.id}
                className="grid gap-2 rounded-xl border border-clinical-border bg-clinical-surface p-3 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 grid gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                      {item.targetDate ? (
                        <span className="text-xs tabular-nums text-clinical-muted">
                          Alvo: {formatDate(item.targetDate)}
                        </span>
                      ) : null}
                      {item.windowDays ? (
                        <span className="text-xs tabular-nums text-clinical-muted">
                          Prazo: {item.windowDays} {item.windowDays === 1 ? "dia" : "dias"}
                        </span>
                      ) : null}
                    </div>
                    {!patientId ? (
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <strong className="text-clinical-text">{item.patientName}</strong>
                        <span className="font-mono text-xs tabular-nums text-clinical-muted">
                          Nasc. {formatDate(item.patientDateOfBirth)} · CPF {item.patientCpfMasked}
                        </span>
                      </div>
                    ) : null}
                    <p className="break-words font-medium text-clinical-text [overflow-wrap:anywhere]">
                      {item.reason}
                    </p>
                    {item.notes ? (
                      <p className="whitespace-pre-wrap break-words text-xs text-clinical-muted [overflow-wrap:anywhere]">
                        {item.notes}
                      </p>
                    ) : null}
                    {item.appointment &&
                    (item.appointmentLinkState === "scheduled" ||
                      item.appointmentLinkState === "in_progress" ||
                      item.appointmentLinkState === "completed") ? (
                      <p className="text-xs font-medium text-clinical-primary">
                        Agendamento vinculado: {formatDateTime(item.appointment.startsAt)} (
                        {item.appointment.durationMinutes} min)
                      </p>
                    ) : null}
                    {linkNotice ? (
                      <p className="text-xs font-medium text-clinical-warning-ink">{linkNotice}</p>
                    ) : null}
                    {item.cancellationReason ? (
                      <p className="text-xs text-clinical-muted">
                        Motivo do cancelamento: {item.cancellationReason}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!patientId ? (
                      <Link
                        to="/patients/$patientId"
                        params={{ patientId: item.patientId }}
                        className="inline-flex min-h-8 items-center rounded-md border border-clinical-border-strong bg-clinical-surface px-2.5 text-xs font-medium text-clinical-primary hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
                      >
                        Abrir prontuário
                      </Link>
                    ) : null}
                    {canWrite && item.effectiveStatus === "requested" ? (
                      <Button type="button" size="sm" onClick={() => setScheduling(item)}>
                        <CalendarPlus size={14} aria-hidden="true" />
                        Agendar retorno
                      </Button>
                    ) : null}
                    {canWrite &&
                    (item.effectiveStatus === "requested" ||
                      item.effectiveStatus === "scheduled") ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => setEditing(item)}
                        >
                          <FilePenLine size={14} aria-hidden="true" />
                          Revisar
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setCancelling(item)}
                        >
                          <XCircle size={14} aria-hidden="true" />
                          Cancelar
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      {canWrite && creating && patientId ? (
        <CreateReturnRequestDialog
          key={`create:${patientId}:${consultationId ?? ""}`}
          patientId={patientId}
          patientName={patientName ?? "Paciente"}
          consultationId={consultationId ?? null}
          scopeKey={scopeKey}
          isContextCurrent={isContextCurrent}
          onClose={() => setCreating(false)}
          onSaved={async () => {
            setCreating(false);
            toast({ title: "Solicitação de retorno registrada.", tone: "success" });
            await invalidateAll();
          }}
        />
      ) : null}

      {canWrite && editing ? (
        <EditReturnRequestDialog
          key={`edit:${editing.id}:${editing.updatedAt}`}
          item={editing}
          scopeKey={scopeKey}
          isContextCurrent={isContextCurrent}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            toast({ title: "Solicitação de retorno atualizada.", tone: "success" });
            await invalidateAll();
          }}
        />
      ) : null}

      {canWrite && scheduling ? (
        <ScheduleReturnDialog
          key={`schedule:${scheduling.id}:${scheduling.updatedAt}`}
          item={scheduling}
          scopeKey={scopeKey}
          isContextCurrent={isContextCurrent}
          onClose={() => setScheduling(null)}
          onSaved={async () => {
            setScheduling(null);
            toast({ title: "Retorno agendado e vinculado à solicitação.", tone: "success" });
            await invalidateAll();
          }}
        />
      ) : null}

      {canWrite && cancelling ? (
        <CancelReturnRequestDialog
          key={`cancel:${cancelling.id}:${cancelling.updatedAt}`}
          item={cancelling}
          scopeKey={scopeKey}
          isContextCurrent={isContextCurrent}
          onClose={() => setCancelling(null)}
          onSaved={async () => {
            setCancelling(null);
            toast({ title: "Solicitação de retorno cancelada.", tone: "success" });
            await invalidateAll();
          }}
        />
      ) : null}
    </div>
  );
}

function CreateReturnRequestDialog({
  patientId,
  patientName,
  consultationId,
  scopeKey,
  isContextCurrent,
  onClose,
  onSaved,
}: {
  patientId: string;
  patientName: string;
  consultationId: string | null;
  scopeKey: string;
  isContextCurrent: (epoch: number | null, expectedScope: string) => boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [windowDays, setWindowDays] = useState("");
  const [notes, setNotes] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());

  const mutation = useMutation({
    mutationFn: async () => {
      const epoch = clientRuntime.http.accessEpoch();
      if (!isContextCurrent(epoch, scopeKey)) {
        throw new Error("O contexto do prontuário mudou. Reabra o formulário.");
      }
      const parsedDays = windowDays.trim() ? Number(windowDays.trim()) : null;
      const result = await createReturnRequest({
        requestId,
        patientId,
        consultationId,
        reason: reason.trim(),
        notes: notes.trim(),
        targetDate: targetDate.trim() || null,
        windowDays: parsedDays,
      });
      return { result, stale: !isContextCurrent(epoch, scopeKey) };
    },
    onSuccess: async ({ stale }) => {
      if (stale) return;
      await onSaved();
    },
  });

  const parsedDays = windowDays.trim() ? Number(windowDays.trim()) : null;
  const daysValid =
    parsedDays === null || (Number.isInteger(parsedDays) && parsedDays >= 1 && parsedDays <= 730);
  const valid = reason.trim().length >= 3 && daysValid;

  return (
    <Dialog
      open
      title="Solicitar retorno clínico"
      description={patientName}
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
    >
      <fieldset className="grid gap-3 p-5" disabled={mutation.isPending}>
        <Field label="Motivo clínico do retorno">
          <Input
            data-dialog-initial-focus
            value={reason}
            maxLength={500}
            placeholder="Ex.: reavaliação de controle pressórico e exames"
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Data-alvo (opcional)">
            <Input
              type="date"
              value={targetDate}
              onChange={(event) => setTargetDate(event.target.value)}
            />
          </Field>
          <Field label="Prazo em dias (opcional)">
            <Input
              type="number"
              min={1}
              max={730}
              value={windowDays}
              placeholder="Ex.: 30"
              onChange={(event) => setWindowDays(event.target.value)}
            />
          </Field>
        </div>
        <Field label="Orientações operacionais (opcional)">
          <Textarea
            value={notes}
            maxLength={1000}
            placeholder="Ex.: trazer resultados laboratoriais recentes"
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>
        {mutation.error ? (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {mutation.error.message}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            type="button"
            disabled={!valid || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? "Salvando…" : "Registrar solicitação"}
          </Button>
        </div>
      </fieldset>
    </Dialog>
  );
}

function EditReturnRequestDialog({
  item,
  scopeKey,
  isContextCurrent,
  onClose,
  onSaved,
}: {
  item: ReturnRequestView;
  scopeKey: string;
  isContextCurrent: (epoch: number | null, expectedScope: string) => boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [reason, setReason] = useState(item.reason);
  const [targetDate, setTargetDate] = useState(item.targetDate ?? "");
  const [windowDays, setWindowDays] = useState(item.windowDays ? String(item.windowDays) : "");
  const [notes, setNotes] = useState(item.notes);
  const [requestId] = useState(() => crypto.randomUUID());

  const mutation = useMutation({
    mutationFn: async () => {
      const epoch = clientRuntime.http.accessEpoch();
      if (!isContextCurrent(epoch, scopeKey)) {
        throw new Error("O contexto do prontuário mudou. Atualize antes de salvar.");
      }
      const parsedDays = windowDays.trim() ? Number(windowDays.trim()) : null;
      const result = await updateReturnRequest(item.id, {
        requestId,
        expectedUpdatedAt: item.updatedAt,
        reason: reason.trim(),
        notes: notes.trim(),
        targetDate: targetDate.trim() || null,
        windowDays: parsedDays,
      });
      return { result, stale: !isContextCurrent(epoch, scopeKey) };
    },
    onSuccess: async ({ stale }) => {
      if (stale) return;
      await onSaved();
    },
  });

  const parsedDays = windowDays.trim() ? Number(windowDays.trim()) : null;
  const daysValid =
    parsedDays === null || (Number.isInteger(parsedDays) && parsedDays >= 1 && parsedDays <= 730);
  const valid = reason.trim().length >= 3 && daysValid;

  return (
    <Dialog
      open
      title="Revisar solicitação de retorno"
      description={`${item.patientName} · Nasc. ${formatDate(item.patientDateOfBirth)} · CPF ${item.patientCpfMasked}`}
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
    >
      <fieldset className="grid gap-3 p-5" disabled={mutation.isPending}>
        <Field label="Motivo clínico do retorno">
          <Input
            data-dialog-initial-focus
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Data-alvo (opcional)">
            <Input
              type="date"
              value={targetDate}
              onChange={(event) => setTargetDate(event.target.value)}
            />
          </Field>
          <Field label="Prazo em dias (opcional)">
            <Input
              type="number"
              min={1}
              max={730}
              value={windowDays}
              onChange={(event) => setWindowDays(event.target.value)}
            />
          </Field>
        </div>
        <Field label="Orientações operacionais (opcional)">
          <Textarea
            value={notes}
            maxLength={1000}
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>
        {mutation.error ? (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {mutation.error.message}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            type="button"
            disabled={!valid || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? "Salvando…" : "Salvar revisão"}
          </Button>
        </div>
      </fieldset>
    </Dialog>
  );
}

function ScheduleReturnDialog({
  item,
  scopeKey,
  isContextCurrent,
  onClose,
  onSaved,
}: {
  item: ReturnRequestView;
  scopeKey: string;
  isContextCurrent: (epoch: number | null, expectedScope: string) => boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [startsAt, setStartsAt] = useState(() =>
    item.targetDate ? `${item.targetDate}T09:00` : localDateTimeInput(nextReturnStartAt()),
  );
  const [duration, setDuration] = useState(30);
  const [requestId] = useState(() => crypto.randomUUID());
  const parsedStart = parseAppointmentStart(startsAt);
  const review = useScheduleReview(
    {
      startsAt: parsedStart?.toISOString() ?? "",
      durationMinutes: duration,
      ...(item.clinicianUserId ? { clinicianUserId: item.clinicianUserId } : {}),
    },
    Boolean(parsedStart && duration >= 10 && duration <= 240),
  );

  const mutation = useMutation({
    mutationFn: async (input: { startsAt: Date; conflictReview?: AppointmentConflictReview }) => {
      const epoch = clientRuntime.http.accessEpoch();
      if (!isContextCurrent(epoch, scopeKey)) {
        throw new Error("O contexto do prontuário mudou. Atualize antes de agendar.");
      }
      const result = await scheduleReturnRequest(item.id, {
        requestId,
        expectedUpdatedAt: item.updatedAt,
        startsAt: input.startsAt.toISOString(),
        durationMinutes: duration,
        ...(item.clinicianUserId ? { clinicianUserId: item.clinicianUserId } : {}),
        ...(input.conflictReview ? { conflictReview: input.conflictReview } : {}),
      });
      return { result, stale: !isContextCurrent(epoch, scopeKey) };
    },
    onSuccess: async ({ stale }) => {
      if (stale) return;
      await onSaved();
    },
  });

  return (
    <Dialog
      open
      title="Agendar retorno solicitado"
      description={`${item.patientName} · Nasc. ${formatDate(item.patientDateOfBirth)} · CPF ${item.patientCpfMasked}`}
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
    >
      <fieldset className="grid gap-3 p-5" disabled={mutation.isPending}>
        <p className="rounded-md border border-clinical-info/35 bg-clinical-info-surface p-2.5 text-xs text-clinical-info-ink">
          Solicitação: <strong>{item.reason}</strong>
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <CalculatorDateTimeInput label="Data e hora" value={startsAt} onChange={setStartsAt} />
          <Field label="Duração em minutos">
            <Input
              type="number"
              min={10}
              max={240}
              step={5}
              value={duration}
              onChange={(event) => setDuration(Number(event.target.value))}
            />
          </Field>
        </div>
        <p className="text-xs text-clinical-muted">Horário da clínica: {clinicTimeZone}.</p>
        {!parsedStart ? (
          <p className="text-sm text-clinical-danger-ink">Informe a data e a hora completas.</p>
        ) : null}
        <ScheduleReviewField review={review} />
        {mutation.error ? (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {mutation.error.message}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            type="button"
            disabled={
              !parsedStart || duration < 10 || duration > 240 || !review.ready || mutation.isPending
            }
            onClick={() => {
              if (parsedStart) {
                mutation.mutate({
                  startsAt: parsedStart,
                  ...(review.conflictReview ? { conflictReview: review.conflictReview } : {}),
                });
              }
            }}
          >
            {mutation.isPending ? "Agendando…" : "Confirmar agendamento"}
          </Button>
        </div>
      </fieldset>
    </Dialog>
  );
}

function CancelReturnRequestDialog({
  item,
  scopeKey,
  isContextCurrent,
  onClose,
  onSaved,
}: {
  item: ReturnRequestView;
  scopeKey: string;
  isContextCurrent: (epoch: number | null, expectedScope: string) => boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());

  const mutation = useMutation({
    mutationFn: async () => {
      const epoch = clientRuntime.http.accessEpoch();
      if (!isContextCurrent(epoch, scopeKey)) {
        throw new Error("O contexto do prontuário mudou. Atualize antes de cancelar.");
      }
      const result = await cancelReturnRequest(item.id, {
        requestId,
        expectedUpdatedAt: item.updatedAt,
        reason: reason.trim(),
      });
      return { result, stale: !isContextCurrent(epoch, scopeKey) };
    },
    onSuccess: async ({ stale }) => {
      if (stale) return;
      await onSaved();
    },
  });

  return (
    <Dialog
      open
      title="Cancelar solicitação de retorno"
      description={`${item.patientName} · Nasc. ${formatDate(item.patientDateOfBirth)} · CPF ${item.patientCpfMasked}`}
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
    >
      <fieldset className="grid gap-3 p-5" disabled={mutation.isPending}>
        <p className="text-sm text-clinical-muted">
          O registro anterior é preservado no histórico clínico.
        </p>
        <Field label="Motivo do cancelamento">
          <Input
            data-dialog-initial-focus
            value={reason}
            maxLength={500}
            placeholder="Mínimo 3 caracteres"
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {mutation.error ? (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {mutation.error.message}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Voltar
          </Button>
          <Button
            type="button"
            variant="danger"
            disabled={reason.trim().length < 3 || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? "Cancelando…" : "Confirmar cancelamento"}
          </Button>
        </div>
      </fieldset>
    </Dialog>
  );
}
