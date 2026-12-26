import { useConfirmDialog } from "../../components/confirm-dialog";
import { PanelSkeleton } from "../../components/page-skeleton";
import { RevisionHistory } from "./revision-history";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  candidateLabel,
  evidenceKey,
  initialTrackingForm,
  startTrackingNotice,
  itemStatus,
  makeTrackingCommand,
  switchEvidence,
  trackingActions,
  trackingReturnSelection,
  type TrackingAction,
} from "@pluma/client-runtime/exam-tracking-editor";
import type {
  ExamOrderItemView,
  ExamOrderList,
} from "@pluma/contracts/clinical/exam-order-tracking";
import type { ExamRequest } from "@pluma/contracts/exam-request";
import { parseLocalDateTime } from "@pluma/medcalc-ui/shared/utils/dateInputMask";
import { CalculatorDateTimeInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateTimeInput.tsx";
import { Button, Field, Select, Textarea } from "../../components/ui/primitives";
import { listExamTracking, updateExamTracking, enableExamTracking, queryKeys } from "../../lib/api";
import { formatUserError } from "@pluma/shared/errors";

const pad = (value: number) => String(value).padStart(2, "0");

function localDateTimeValue(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function ExamTrackingPanel({
  patientId,
  orders,
  canWrite,
}: {
  patientId: string;
  orders: readonly ExamRequest[];
  canWrite: boolean;
}) {
  const client = useQueryClient(),
    key = queryKeys.examTracking(patientId);
  const list = useQuery({ queryKey: key, queryFn: () => listExamTracking(patientId) });
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const enable = useMutation({
    mutationFn: (o: ExamRequest) => {
      if (!o.sourceHead) throw new Error("Revisão indisponível.");
      return enableExamTracking(patientId, o.id, {
        expectedSourceHead: o.sourceHead,
        requestId: crypto.randomUUID(),
      });
    },
    onSuccess: refresh,
  });
  return (
    <section aria-label="Acompanhamento de exames" className="grid gap-3">
      <h3 className="font-semibold">Acompanhamento de exames</h3>
      {list.isPending ? (
        <PanelSkeleton rows={2} label="Carregando acompanhamento" />
      ) : list.error ? (
        <p role="alert">{formatUserError(list.error)}</p>
      ) : list.data.items.length === 0 ? (
        <p className="text-sm text-clinical-muted">
          Nenhum exame em acompanhamento ainda. Abra um pedido abaixo para iniciar o acompanhamento
          desta versão.
        </p>
      ) : null}
      {enable.error && <p role="alert">{formatUserError(enable.error)}</p>}
      {list.isSuccess &&
        orders.map((o) => (
          <details key={o.id} className="rounded-md border border-clinical-border p-3">
            <summary className="min-h-10 cursor-pointer py-2 focus-visible:outline-2 focus-visible:outline-clinical-primary">
              {o.requestedExams.join(", ")} · {new Date(o.createdAt).toLocaleString("pt-BR")}
            </summary>
            {canWrite &&
              o.sourceHead &&
              !list.data.items.some(
                (i) => i.orderId === o.id && i.issuedSourceHead === o.sourceHead,
              ) &&
              (startTrackingNotice(list.data, o.sourceHead) ? (
                <p className="text-sm text-clinical-muted">
                  {startTrackingNotice(list.data, o.sourceHead)}
                </p>
              ) : (
                <Button disabled={enable.isPending} onClick={() => enable.mutate(o)}>
                  Iniciar acompanhamento desta versão
                </Button>
              ))}
            {list.data.items
              .filter((i) => i.orderId === o.id)
              .map((i) => (
                <TrackingItem
                  key={i.id + ":" + i.sourceHead}
                  item={i}
                  data={list.data}
                  canWrite={canWrite}
                  refresh={refresh}
                />
              ))}
          </details>
        ))}
    </section>
  );
}
function TrackingItem({
  item: i,
  data,
  canWrite,
  refresh,
}: {
  item: ExamOrderItemView;
  data: ExamOrderList;
  canWrite: boolean;
  refresh: () => Promise<void>;
}) {
  const { confirm, dialog } = useConfirmDialog();
  const [history, setHistory] = useState(false);
  const returnVisit = trackingReturnSelection(i, data);
  const initialDue = localDateTimeValue(i.dueAt ?? "");
  const [form, setForm] = useState(() => ({ ...initialTrackingForm(i), due: initialDue }));
  // Preserve seconds and the original offset if only the assignee changed.
  const due = form.due === initialDue ? i.dueAt : parseLocalDateTime(form.due)?.toISOString();
  const invalidDeadline = Boolean(form.due && !due);
  const save = useMutation({
    mutationFn: (action: TrackingAction) =>
      updateExamTracking(
        i.patientId,
        i.id,
        makeTrackingCommand(i, { ...form, due: due ?? form.due }, action, crypto.randomUUID()),
      ),
    onSuccess: refresh,
  });
  const live = new Set(data.candidates.map(evidenceKey)),
    selected = new Set(form.evidence.map(evidenceKey));
  return (
    <details className="my-2 rounded-md border border-clinical-border p-2">
      <summary className="min-h-10 cursor-pointer py-2 focus-visible:outline-2 focus-visible:outline-clinical-primary">
        {i.occurrence + 1}. {i.label} · {itemStatus(i)}
      </summary>
      {i.conflict && (
        <p role="alert" className="text-sm text-clinical-warning-ink">
          Há versões divergentes deste acompanhamento. A atualização está bloqueada até o conflito
          ser resolvido na revisão de conflitos de sincronização (Configurações › Backup e dados);
          nenhuma versão foi escolhida automaticamente.
        </p>
      )}
      <p>
        {data.assignees.find((a) => a.id === i.assigneeUserId)?.name ??
          "Sem responsável disponível"}{" "}
        · {i.dueAt ? new Date(i.dueAt).toLocaleString("pt-BR") : "Sem prazo"}
      </p>
      {dialog}
      <Button
        variant="secondary"
        size="sm"
        aria-expanded={history}
        onClick={() => setHistory(!history)}
      >
        {history ? "Fechar histórico" : "Ver histórico do acompanhamento"}
      </Button>
      {history && (
        <RevisionHistory
          entityType="examOrderItem"
          entityId={i.id}
          title="Histórico do acompanhamento"
          sourceHead={i.sourceHead}
        />
      )}
      {returnVisit.recorded && <p>Retorno vinculado: {returnVisit.recorded}</p>}
      {i.review && (
        <p>
          Revisão registrada em{" "}
          {new Date(i.review.reviewedAt).toLocaleString("pt-BR", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })}
          : {i.review.note}
        </p>
      )}
      {i.cancellation && <p>Motivo: {i.cancellation.reason}</p>}
      {i.evidence.map((e) => (
        <p key={evidenceKey(e)}>
          Vinculado:{" "}
          {data.candidates
            .filter((c) => evidenceKey(c) === evidenceKey(e))
            .map(candidateLabel)[0] ?? "Versão anterior ou indisponível do resultado vinculado"}
        </p>
      ))}
      {canWrite && !i.conflict && !i.cancellation && (
        <fieldset disabled={save.isPending} className="grid gap-2">
          <legend>Atualizar acompanhamento</legend>
          <Field label="Responsável">
            <Select
              value={form.assignee}
              onChange={(e) => setForm({ ...form, assignee: e.target.value })}
            >
              <option value="">Sem responsável</option>
              {data.assignees.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
          <CalculatorDateTimeInput
            label="Prazo"
            value={form.due}
            onChange={(value) => setForm({ ...form, due: value })}
            error={
              invalidDeadline
                ? "Informe uma data e hora válidas ou deixe o prazo em branco."
                : undefined
            }
          />
          <fieldset>
            <legend>Resultados e laudos deste paciente</legend>
            {data.candidates.map((c) => (
              <label key={evidenceKey(c)} className="flex min-h-10 items-center gap-2">
                <input
                  type="checkbox"
                  checked={selected.has(evidenceKey(c))}
                  onChange={() => setForm(switchEvidence(form, c))}
                />{" "}
                {candidateLabel(c)}
                {c.archivedOriginId ? " · com laudo de origem arquivado" : ""}
              </label>
            ))}
            {form.evidence
              .filter((e) => !live.has(evidenceKey(e)))
              .map((e) => (
                <label key={evidenceKey(e)} className="flex min-h-10 items-center gap-2">
                  <input
                    type="checkbox"
                    checked
                    onChange={() => setForm(switchEvidence(form, e))}
                  />{" "}
                  Versão anterior do resultado vinculado; desmarque para retirar.
                </label>
              ))}
          </fieldset>
          <Field label="Retorno vinculado à revisão">
            <Select
              value={form.visit}
              onChange={(e) => setForm({ ...form, visit: e.target.value })}
            >
              {returnVisit.options.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Nota clínica ou motivo">
            <Textarea
              value={form.note}
              maxLength={1000}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            {trackingActions(i, form, data).map(([action, label, enabled]) => (
              <Button
                variant="secondary"
                key={action}
                disabled={!enabled || (action === "assign" && invalidDeadline)}
                onClick={async () => {
                  if (
                    (action === "cancelled" || action === "superseded") &&
                    !(await confirm({
                      title: label + "?",
                      description:
                        "O item deixará de aparecer nas pendências abertas. As evidências e o histórico serão preservados.",
                      confirmLabel: label,
                      cancelLabel: "Voltar",
                      tone: "danger",
                    }))
                  )
                    return;
                  save.mutate(action);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          {save.error && <p role="alert">{formatUserError(save.error)}</p>}
        </fieldset>
      )}
    </details>
  );
}
