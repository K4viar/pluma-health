import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ExamRequest } from "@pluma/contracts/exam-request";
import type {
  ExamOrderList,
  ExamOrderItemView,
} from "@pluma/contracts/clinical/exam-order-tracking";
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
} from "@pluma/client-runtime/exam-tracking-editor";
import { Action, Section, Message, Field, SelectField } from "../../ui";
import { Load, Save } from "../controls";
import type { PatientPanelProps } from "./types";

export function ExamTrackingPanel({
  patient,
  hub,
  canWrite,
  orders,
}: PatientPanelProps & { orders: readonly ExamRequest[] }) {
  const [expanded, setExpanded] = useState(false);
  const list = useQuery({
    queryKey: ["chart", patient.id, "exam-tracking"],
    queryFn: () => hub.documents.listExamTracking(patient.id),
    enabled: expanded,
  });
  return (
    <Section title="Acompanhamento de exames">
      <Action
        secondary
        label={expanded ? "Recolher acompanhamento" : "Ver acompanhamento"}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded && (
        <Load query={list}>
          {(data) => (
            <>
              {!data.items.length && <Message muted>Nenhum exame em acompanhamento.</Message>}
              {orders.map((o) => (
                <Section key={o.id} title={o.requestedExams.join(", ")}>
                  <Message>
                    {new Date(o.createdAt).toLocaleString("pt-BR")} · {o.id.slice(0, 8)}
                  </Message>
                  {o.sourceHead &&
                    canWrite &&
                    !data.items.some(
                      (i) => i.orderId === o.id && i.issuedSourceHead === o.sourceHead,
                    ) &&
                    (startTrackingNotice(data, o.sourceHead) ? (
                      <Message muted>{startTrackingNotice(data, o.sourceHead)}</Message>
                    ) : (
                      <Save
                        label="Iniciar acompanhamento desta versão"
                        run={() =>
                          hub.documents.enableExamTracking(patient.id, o.id, {
                            expectedSourceHead: o.sourceHead!,
                            requestId: hub.newRequestId(),
                          })
                        }
                      />
                    ))}
                  {data.items
                    .filter((i) => i.orderId === o.id)
                    .map((i) => (
                      <Item
                        key={i.id + ":" + i.sourceHead}
                        i={i}
                        data={data}
                        canWrite={canWrite}
                        hub={hub}
                      />
                    ))}
                </Section>
              ))}
            </>
          )}
        </Load>
      )}
    </Section>
  );
}
function Item({
  i,
  data,
  canWrite,
  hub,
}: {
  i: ExamOrderItemView;
  data: ExamOrderList;
  canWrite: boolean;
  hub: PatientPanelProps["hub"];
}) {
  const [editing, setEditing] = useState(false),
    [form, setForm] = useState(() => initialTrackingForm(i));
  const [showHistory, setHistory] = useState(false);
  const history = useQuery({
    queryKey: ["chart", i.patientId, "exam-order-history", i.id, i.sourceHead],
    queryFn: () => hub.records.listClinicalRevisions("examOrderItem", i.id),
    enabled: showHistory,
  });
  const returnVisit = trackingReturnSelection(i, data);
  const selected = new Set(form.evidence.map(evidenceKey)),
    live = new Set(data.candidates.map(evidenceKey));
  return (
    <Section title={i.occurrence + 1 + ". " + i.label}>
      <Message>{itemStatus(i)}</Message>
      <Message>
        {data.assignees.find((a) => a.id === i.assigneeUserId)?.name ??
          "Sem responsável disponível"}{" "}
        · {i.dueAt ? new Date(i.dueAt).toLocaleString("pt-BR") : "Sem prazo"}
      </Message>
      <Action
        secondary
        size="sm"
        label={showHistory ? "Fechar histórico" : "Ver histórico do acompanhamento"}
        onPress={() => setHistory(!showHistory)}
      />
      {showHistory && (
        <Load query={history}>
          {(result) => (
            <>
              {result.revisions.map((r) => (
                <Message key={r.id}>
                  {new Date(r.createdAt).toLocaleString("pt-BR")} · {r.reason}
                </Message>
              ))}
            </>
          )}
        </Load>
      )}
      {i.evidence.map((e) => (
        <Message key={evidenceKey(e)}>
          Vinculado:{" "}
          {data.candidates
            .filter((c) => evidenceKey(c) === evidenceKey(e))
            .map(candidateLabel)[0] ?? "Versão anterior ou indisponível de " + e.id}
        </Message>
      ))}
      {returnVisit.recorded && <Message>Retorno vinculado: {returnVisit.recorded}</Message>}
      {i.review && <Message>Revisão: {i.review.note}</Message>}
      {i.cancellation && <Message>Motivo: {i.cancellation.reason}</Message>}
      {canWrite && !i.conflict && !i.cancellation && (
        <Action
          secondary
          label={editing ? "Recolher" : "Atualizar acompanhamento"}
          onPress={() => setEditing(!editing)}
        />
      )}
      {canWrite && editing && !i.conflict && !i.cancellation && (
        <>
          <SelectField
            label="Responsável"
            value={form.assignee}
            options={[
              ["", "Sem responsável"],
              ...data.assignees.map((a) => [a.id, a.name] as const),
            ]}
            onChange={(assignee) => setForm({ ...form, assignee })}
          />
          <Field
            label="Prazo (data e hora com fuso)"
            placeholder="2027-01-15T15:00:00-03:00"
            value={form.due}
            onChangeText={(due) => setForm({ ...form, due })}
          />
          <Message>Resultados e laudos deste paciente</Message>
          {data.candidates.map((c) => (
            <Action
              secondary
              key={evidenceKey(c)}
              label={
                (selected.has(evidenceKey(c)) ? "Retirar: " : "Selecionar: ") +
                candidateLabel(c) +
                (c.archivedOriginId ? " · laudo de origem " + c.archivedOriginId.slice(0, 8) : "")
              }
              onPress={() => setForm(switchEvidence(form, c))}
            />
          ))}
          {form.evidence
            .filter((e) => !live.has(evidenceKey(e)))
            .map((e) => (
              <Action
                secondary
                key={evidenceKey(e)}
                label={"Retirar versão anterior: " + e.id}
                onPress={() => setForm(switchEvidence(form, e))}
              />
            ))}
          <SelectField
            label="Retorno vinculado"
            value={form.visit}
            options={returnVisit.options}
            onChange={(visit) => setForm({ ...form, visit })}
          />
          <Field
            label="Nota clínica ou motivo"
            multiline
            maxLength={1000}
            value={form.note}
            onChangeText={(note) => setForm({ ...form, note })}
          />
          {trackingActions(i, form, data).map(([action, label, allowed]) => (
            <Save
              key={action}
              label={label}
              confirm={
                action === "cancelled" || action === "superseded"
                  ? "O item sairá das pendências abertas. As evidências e o histórico serão preservados."
                  : undefined
              }
              disabled={!allowed}
              run={() =>
                hub.documents.updateExamTracking(
                  i.patientId,
                  i.id,
                  makeTrackingCommand(i, form, action, hub.newRequestId()),
                )
              }
            />
          ))}
        </>
      )}
    </Section>
  );
}
