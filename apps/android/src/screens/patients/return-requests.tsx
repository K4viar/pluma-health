import { useLayoutEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import type {
  ReturnRequestStatus,
  ReturnRequestView,
} from "@pluma/contracts/clinical/return-request";
import { scheduleConflictSchema } from "@pluma/contracts/clinical/schedule";
import {
  clinicTimeZone,
  localCalendarDay,
  parseClinicDateTime,
} from "@pluma/shared/agenda-calendar";
import { formatUserError } from "@pluma/shared/errors";
import { formatDate, formatDateTime } from "@pluma/shared/patient-display";
import { useClinicalAlert } from "../../clinical-alert";
import { DateField } from "../../date-field";
import type { Hub } from "../../hub";
import type { Route } from "../../navigation";
import { Skeleton } from "../../skeleton";
import { useTheme } from "../../theme";
import {
  Action,
  ActionRow,
  Badge,
  Dialog,
  EmptyState,
  Field,
  Message,
  Section,
  type BadgeTone,
} from "../../ui";
import { Choices } from "../controls";

const conflictResultSchema = Schema.Struct({
  conflicts: Schema.Array(scheduleConflictSchema),
  reviewKey: Schema.NullOr(Schema.String),
});
type ScheduleConflictItem = typeof scheduleConflictSchema.Type;

const statusMeta: Record<ReturnRequestStatus, { label: string; tone: BadgeTone }> = {
  requested: { label: "Pendente de agendamento", tone: "amber" },
  scheduled: { label: "Agendado", tone: "blue" },
  completed: { label: "Realizado", tone: "green" },
  cancelled: { label: "Cancelado", tone: "slate" },
};

function nextDefaultReturnDay() {
  const target = new Date();
  target.setDate(target.getDate() + 30);
  return localCalendarDay(target);
}

export function ReturnRequestsSection({
  hub,
  open,
  canWrite,
  patientId,
  patientName,
  consultationId,
}: {
  hub: Hub;
  open?: (route: Route) => void;
  canWrite: boolean;
  patientId?: string;
  patientName?: string;
  consultationId?: string | null;
}) {
  const { colors } = useTheme();
  const showAlert = useClinicalAlert();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<ReturnRequestStatus | "all">(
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
    queryKey: ["return-requests", patientId ?? "all", filter],
    queryFn: ({ signal }) =>
      hub.agenda.listReturnRequests(
        {
          ...(patientId ? { patientId } : {}),
          ...(filter !== "all" ? { status: filter } : {}),
        },
        signal,
      ),
  });

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["return-requests"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      queryClient.invalidateQueries({ queryKey: ["agenda"] }),
    ]);

  const isCurrent = (epoch: number | null, expectedScope: string) =>
    epoch !== null && epoch === hub.http.accessEpoch() && scopeRef.current === expectedScope;

  return (
    <Section
      title="Retornos solicitados"
      icon="calendar-clock"
      action={
        canWrite && patientId ? (
          <Action
            size="sm"
            icon="plus"
            label="Solicitar retorno"
            onPress={() => setCreating(true)}
          />
        ) : undefined
      }
    >
      <Choices
        label="Situação do retorno"
        variant="segmented"
        value={filter}
        values={[
          ["requested", "Pendentes"],
          ["scheduled", "Agendados"],
          ["all", "Todos"],
        ]}
        change={setFilter}
      />

      {query.isError ? (
        <>
          <Message error>
            Não foi possível carregar as solicitações de retorno. Nenhuma contagem foi considerada
            vazia.
          </Message>
          <Action
            size="sm"
            variant="secondary"
            label="Tentar novamente"
            onPress={() => {
              void query.refetch();
            }}
          />
        </>
      ) : query.isPending ? (
        <Skeleton format="list" rows={2} />
      ) : query.data.returnRequests.length === 0 ? (
        <EmptyState
          icon="calendar-days"
          title={
            filter === "requested"
              ? "Nenhum retorno pendente"
              : "Nenhuma solicitação de retorno neste filtro"
          }
        >
          Solicitações de retorno são registradas de forma estruturada e independentes do texto da
          conduta.
        </EmptyState>
      ) : (
        <View style={{ gap: 10 }}>
          {query.data.returnRequests.map((item) => {
            const meta = statusMeta[item.effectiveStatus];
            return (
              <Section key={item.id} subtle>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                  {item.targetDate ? (
                    <Badge tone="slate">Alvo: {formatDate(item.targetDate)}</Badge>
                  ) : null}
                  {item.windowDays ? <Badge tone="slate">{item.windowDays} dias</Badge> : null}
                </View>
                {!patientId ? (
                  <View style={{ gap: 2 }}>
                    <Text style={{ color: colors.text, fontSize: 15, fontWeight: "700" }}>
                      {item.patientName}
                    </Text>
                    <Text style={{ color: colors.muted, fontSize: 12 }}>
                      Nasc. {formatDate(item.patientDateOfBirth)} · CPF {item.patientCpfMasked}
                    </Text>
                  </View>
                ) : null}
                <Text style={{ color: colors.text, fontSize: 14, fontWeight: "600" }}>
                  {item.reason}
                </Text>
                {item.notes ? <Message muted>{item.notes}</Message> : null}
                {item.appointment &&
                (item.appointmentLinkState === "scheduled" ||
                  item.appointmentLinkState === "in_progress" ||
                  item.appointmentLinkState === "completed") ? (
                  <Message muted>
                    Agendamento vinculado: {formatDateTime(item.appointment.startsAt)} (
                    {item.appointment.durationMinutes} min)
                  </Message>
                ) : null}
                {item.appointmentLinkState === "cancelled" ||
                item.appointmentLinkState === "no_show" ||
                item.appointmentLinkState === "trashed" ||
                item.appointmentLinkState === "missing" ? (
                  <Message error>
                    Agendamento anterior não mantido — solicitação pendente de novo agendamento.
                  </Message>
                ) : null}
                {item.cancellationReason ? (
                  <Message muted>Cancelado: {item.cancellationReason}</Message>
                ) : null}
                <ActionRow>
                  {!patientId && open ? (
                    <Action
                      size="sm"
                      variant="secondary"
                      label="Abrir prontuário"
                      onPress={() => open({ name: "chart", patientId: item.patientId })}
                    />
                  ) : null}
                  {canWrite && item.effectiveStatus === "requested" ? (
                    <Action
                      size="sm"
                      icon="calendar-plus"
                      label="Agendar retorno"
                      onPress={() => setScheduling(item)}
                    />
                  ) : null}
                  {canWrite &&
                  (item.effectiveStatus === "requested" || item.effectiveStatus === "scheduled") ? (
                    <>
                      <Action
                        size="sm"
                        variant="secondary"
                        label="Revisar"
                        onPress={() => setEditing(item)}
                      />
                      <Action
                        size="sm"
                        variant="ghost"
                        label="Cancelar"
                        onPress={() => setCancelling(item)}
                      />
                    </>
                  ) : null}
                </ActionRow>
              </Section>
            );
          })}
        </View>
      )}

      {canWrite && creating && patientId ? (
        <CreateReturnDialog
          key={`create:${patientId}:${consultationId ?? ""}`}
          hub={hub}
          patientId={patientId}
          patientName={patientName ?? "Paciente"}
          consultationId={consultationId ?? null}
          scopeKey={scopeKey}
          isCurrent={isCurrent}
          onClose={() => setCreating(false)}
          onSaved={async () => {
            setCreating(false);
            await invalidate();
          }}
        />
      ) : null}

      {canWrite && editing ? (
        <EditReturnDialog
          key={`edit:${editing.id}:${editing.updatedAt}`}
          hub={hub}
          item={editing}
          scopeKey={scopeKey}
          isCurrent={isCurrent}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await invalidate();
          }}
        />
      ) : null}

      {canWrite && scheduling ? (
        <ScheduleReturnDialog
          key={`schedule:${scheduling.id}:${scheduling.updatedAt}`}
          hub={hub}
          item={scheduling}
          scopeKey={scopeKey}
          isCurrent={isCurrent}
          confirmConflicts={(warnings, overlapReason) =>
            new Promise<boolean>((resolve) =>
              showAlert(
                "Conflito de agenda",
                warnings.map((w) => w.message).join("\n") + "\nMotivo: " + overlapReason,
                [
                  { text: "Voltar", style: "cancel", onPress: () => resolve(false) },
                  { text: "Confirmar agendamento", onPress: () => resolve(true) },
                ],
                { cancelable: true, onDismiss: () => resolve(false) },
              ),
            )
          }
          onClose={() => setScheduling(null)}
          onSaved={async () => {
            setScheduling(null);
            await invalidate();
          }}
        />
      ) : null}

      {canWrite && cancelling ? (
        <CancelReturnDialog
          key={`cancel:${cancelling.id}:${cancelling.updatedAt}`}
          hub={hub}
          item={cancelling}
          scopeKey={scopeKey}
          isCurrent={isCurrent}
          onClose={() => setCancelling(null)}
          onSaved={async () => {
            setCancelling(null);
            await invalidate();
          }}
        />
      ) : null}
    </Section>
  );
}

function CreateReturnDialog({
  hub,
  patientId,
  patientName,
  consultationId,
  scopeKey,
  isCurrent,
  onClose,
  onSaved,
}: {
  hub: Hub;
  patientId: string;
  patientName: string;
  consultationId: string | null;
  scopeKey: string;
  isCurrent: (epoch: number | null, expectedScope: string) => boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [windowDays, setWindowDays] = useState("");
  const [notes, setNotes] = useState("");
  const [requestId] = useState(() => hub.newRequestId());

  const mutation = useMutation({
    mutationFn: async () => {
      const epoch = hub.http.accessEpoch();
      if (!isCurrent(epoch, scopeKey)) {
        throw new Error("O contexto do prontuário mudou.");
      }
      const parsedDays = windowDays.trim() ? Number(windowDays.trim()) : null;
      await hub.agenda.createReturnRequest({
        requestId,
        patientId,
        consultationId,
        reason: reason.trim(),
        notes: notes.trim(),
        targetDate: targetDate.trim() || null,
        windowDays: parsedDays,
      });
      return { stale: !isCurrent(epoch, scopeKey) };
    },
    onSuccess: async ({ stale }) => {
      if (stale) return;
      await onSaved();
    },
  });

  const parsedDays = windowDays.trim() ? Number(windowDays.trim()) : null;
  const daysValid =
    parsedDays === null || (Number.isInteger(parsedDays) && parsedDays >= 1 && parsedDays <= 730);

  return (
    <Dialog title="Solicitar retorno clínico" subtitle={patientName} onClose={onClose}>
      <Field label="Motivo clínico" value={reason} onChangeText={setReason} />
      <DateField label="Data-alvo (opcional)" value={targetDate} onChangeText={setTargetDate} />
      <Field
        label="Prazo em dias (opcional)"
        value={windowDays}
        keyboardType="number-pad"
        onChangeText={setWindowDays}
      />
      <Field label="Orientações (opcional)" value={notes} onChangeText={setNotes} multiline />
      {mutation.error ? <Message error>{formatUserError(mutation.error)}</Message> : null}
      <ActionRow>
        <Action
          label={mutation.isPending ? "Salvando…" : "Registrar solicitação"}
          loading={mutation.isPending}
          disabled={mutation.isPending || reason.trim().length < 3 || !daysValid}
          onPress={() => mutation.mutate()}
        />
        <Action label="Cancelar" secondary disabled={mutation.isPending} onPress={onClose} />
      </ActionRow>
    </Dialog>
  );
}

function EditReturnDialog({
  hub,
  item,
  scopeKey,
  isCurrent,
  onClose,
  onSaved,
}: {
  hub: Hub;
  item: ReturnRequestView;
  scopeKey: string;
  isCurrent: (epoch: number | null, expectedScope: string) => boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [reason, setReason] = useState(item.reason);
  const [targetDate, setTargetDate] = useState(item.targetDate ?? "");
  const [windowDays, setWindowDays] = useState(item.windowDays ? String(item.windowDays) : "");
  const [notes, setNotes] = useState(item.notes);
  const [requestId] = useState(() => hub.newRequestId());

  const mutation = useMutation({
    mutationFn: async () => {
      const epoch = hub.http.accessEpoch();
      if (!isCurrent(epoch, scopeKey)) {
        throw new Error("O contexto do prontuário mudou.");
      }
      const parsedDays = windowDays.trim() ? Number(windowDays.trim()) : null;
      await hub.agenda.updateReturnRequest(item.id, {
        requestId,
        expectedUpdatedAt: item.updatedAt,
        reason: reason.trim(),
        notes: notes.trim(),
        targetDate: targetDate.trim() || null,
        windowDays: parsedDays,
      });
      return { stale: !isCurrent(epoch, scopeKey) };
    },
    onSuccess: async ({ stale }) => {
      if (stale) return;
      await onSaved();
    },
  });

  const parsedDays = windowDays.trim() ? Number(windowDays.trim()) : null;
  const daysValid =
    parsedDays === null || (Number.isInteger(parsedDays) && parsedDays >= 1 && parsedDays <= 730);

  return (
    <Dialog
      title="Revisar solicitação de retorno"
      subtitle={`${item.patientName} · CPF ${item.patientCpfMasked}`}
      onClose={onClose}
    >
      <Field label="Motivo clínico" value={reason} onChangeText={setReason} />
      <DateField label="Data-alvo (opcional)" value={targetDate} onChangeText={setTargetDate} />
      <Field
        label="Prazo em dias (opcional)"
        value={windowDays}
        keyboardType="number-pad"
        onChangeText={setWindowDays}
      />
      <Field label="Orientações (opcional)" value={notes} onChangeText={setNotes} multiline />
      {mutation.error ? <Message error>{formatUserError(mutation.error)}</Message> : null}
      <ActionRow>
        <Action
          label={mutation.isPending ? "Salvando…" : "Salvar revisão"}
          loading={mutation.isPending}
          disabled={mutation.isPending || reason.trim().length < 3 || !daysValid}
          onPress={() => mutation.mutate()}
        />
        <Action label="Cancelar" secondary disabled={mutation.isPending} onPress={onClose} />
      </ActionRow>
    </Dialog>
  );
}

function ScheduleReturnDialog({
  hub,
  item,
  scopeKey,
  isCurrent,
  confirmConflicts,
  onClose,
  onSaved,
}: {
  hub: Hub;
  item: ReturnRequestView;
  scopeKey: string;
  isCurrent: (epoch: number | null, expectedScope: string) => boolean;
  confirmConflicts: (
    warnings: readonly ScheduleConflictItem[],
    overlapReason: string,
  ) => Promise<boolean>;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [day, setDay] = useState(item.targetDate ?? nextDefaultReturnDay());
  const [time, setTime] = useState("09:00");
  const [duration, setDuration] = useState("30");
  const [overlapReason, setOverlapReason] = useState("");
  const [requestId] = useState(() => hub.newRequestId());

  const mutation = useMutation({
    mutationFn: async () => {
      const epoch = hub.http.accessEpoch();
      if (!isCurrent(epoch, scopeKey)) {
        throw new Error("O contexto do prontuário mudou.");
      }
      const start = parseClinicDateTime(`${day}T${time}`);
      const mins = Number(duration);
      if (
        !/^\d{4}-\d{2}-\d{2}$/u.test(day) ||
        !/^\d{2}:\d{2}$/u.test(time) ||
        !start ||
        localCalendarDay(start) !== day
      ) {
        throw new Error("Confira a data e o horário local.");
      }
      if (!Number.isInteger(mins) || mins < 5 || mins > 480) {
        throw new Error("A duração deve ser de 5 a 480 minutos.");
      }
      const check = await hub.request("/api/schedule/conflicts", conflictResultSchema, {
        method: "POST",
        body: {
          startsAt: start.toISOString(),
          durationMinutes: mins,
          ...(item.clinicianUserId ? { clinicianUserId: item.clinicianUserId } : {}),
        },
      });
      let conflictReview: { reviewKey: string; reason: string } | undefined;
      if (check.conflicts.length > 0) {
        if (!check.reviewKey) {
          throw new Error(check.conflicts.map((c) => c.message).join(" "));
        }
        if (overlapReason.trim().length < 3) {
          throw new Error(
            "Há conflito na agenda. Informe o motivo do encaixe (mínimo 3 caracteres).",
          );
        }
        const ok = await confirmConflicts(check.conflicts, overlapReason.trim());
        if (!ok) throw new Error("Agendamento cancelado pelo usuário.");
        if (!isCurrent(epoch, scopeKey)) {
          throw new Error("O contexto do prontuário mudou.");
        }
        conflictReview = { reviewKey: check.reviewKey, reason: overlapReason.trim() };
      }
      await hub.agenda.scheduleReturnRequest(item.id, {
        requestId,
        expectedUpdatedAt: item.updatedAt,
        startsAt: start.toISOString(),
        durationMinutes: mins,
        ...(item.clinicianUserId ? { clinicianUserId: item.clinicianUserId } : {}),
        ...(conflictReview ? { conflictReview } : {}),
      });
      return { stale: !isCurrent(epoch, scopeKey) };
    },
    onSuccess: async ({ stale }) => {
      if (stale) return;
      await onSaved();
    },
  });

  return (
    <Dialog
      title="Agendar retorno solicitado"
      subtitle={`${item.patientName} · Nasc. ${formatDate(item.patientDateOfBirth)} · CPF ${item.patientCpfMasked}`}
      onClose={onClose}
    >
      <Message muted>Solicitação: {item.reason}</Message>
      <Message muted>Horário da clínica: {clinicTimeZone}.</Message>
      <DateField label="Data" value={day} onChangeText={setDay} clearable={false} />
      <DateField
        label="Horário"
        format="time"
        value={time}
        onChangeText={setTime}
        clearable={false}
      />
      <Field
        label="Duração (minutos)"
        value={duration}
        keyboardType="number-pad"
        onChangeText={setDuration}
      />
      <Field
        label="Motivo do encaixe (se houver conflito)"
        value={overlapReason}
        onChangeText={setOverlapReason}
      />
      {mutation.error ? <Message error>{formatUserError(mutation.error)}</Message> : null}
      <ActionRow>
        <Action
          label={mutation.isPending ? "Agendando…" : "Confirmar agendamento"}
          loading={mutation.isPending}
          disabled={mutation.isPending || !day || !time}
          onPress={() => mutation.mutate()}
        />
        <Action label="Cancelar" secondary disabled={mutation.isPending} onPress={onClose} />
      </ActionRow>
    </Dialog>
  );
}

function CancelReturnDialog({
  hub,
  item,
  scopeKey,
  isCurrent,
  onClose,
  onSaved,
}: {
  hub: Hub;
  item: ReturnRequestView;
  scopeKey: string;
  isCurrent: (epoch: number | null, expectedScope: string) => boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [requestId] = useState(() => hub.newRequestId());

  const mutation = useMutation({
    mutationFn: async () => {
      const epoch = hub.http.accessEpoch();
      if (!isCurrent(epoch, scopeKey)) {
        throw new Error("O contexto do prontuário mudou.");
      }
      await hub.agenda.cancelReturnRequest(item.id, {
        requestId,
        expectedUpdatedAt: item.updatedAt,
        reason: reason.trim(),
      });
      return { stale: !isCurrent(epoch, scopeKey) };
    },
    onSuccess: async ({ stale }) => {
      if (stale) return;
      await onSaved();
    },
  });

  return (
    <Dialog
      title="Cancelar solicitação de retorno"
      subtitle={`${item.patientName} · CPF ${item.patientCpfMasked}`}
      onClose={onClose}
    >
      <Field
        label="Motivo do cancelamento"
        placeholder="Mínimo 3 caracteres"
        value={reason}
        onChangeText={setReason}
      />
      {mutation.error ? <Message error>{formatUserError(mutation.error)}</Message> : null}
      <ActionRow>
        <Action
          label={mutation.isPending ? "Cancelando…" : "Confirmar cancelamento"}
          loading={mutation.isPending}
          disabled={mutation.isPending || reason.trim().length < 3}
          onPress={() => mutation.mutate()}
        />
        <Action label="Voltar" secondary disabled={mutation.isPending} onPress={onClose} />
      </ActionRow>
    </Dialog>
  );
}
