import { SafetyCourse } from "./safety-course";
import {
  reviewPresentation,
  createReviewCommands,
  rebaseSafetyDraft,
} from "@pluma/client-runtime/safety-review";
import { useMutation } from "@tanstack/react-query";
import { Schema } from "effect";
import { patientSafetyEntrySchema } from "@pluma/contracts/patient-safety";
import type {
  PatientSafetyEntry,
  PatientSafetyEntryView,
  SafetyReviewState,
  UpdatePatientSafetyEntryInput,
} from "@pluma/contracts/patient-safety";
import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Badge, Button, EmptyState, Field, Input, Select } from "../../components/ui/primitives";
import {
  createPatientSafetyEntry,
  updatePatientSafetyEntry,
  reviewPatientSafety,
} from "../../lib/api";
import { safetyCategoryLabel, safetyStatusLabel } from "./helpers";

export function SafetyEntriesPanel({
  canWrite,
  patientId,
  entries,
  reviews,
  onSaved,
}: {
  canWrite: boolean;
  patientId: string;
  entries: PatientSafetyEntryView[];
  reviews: readonly SafetyReviewState[];
  onSaved: () => Promise<void>;
}) {
  const [form, setForm] = useState({
    category: "allergy" as PatientSafetyEntry["category"],
    label: "",
    details: "",
  });
  const [editing, setEditing] = useState<PatientSafetyEntry | null>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [statusChange, setStatusChange] = useState<{
    id: string;
    expectedUpdatedAt: string;
    requestId: string;
    status: PatientSafetyEntry["status"];
  } | null>(null);
  const [statusChangeReason, setStatusChangeReason] = useState("");
  const latestEdit = entries.find((entry) => entry.id === editing?.id);
  const staleEdit =
    editing && latestEdit && editing.updatedAt !== latestEdit.updatedAt ? latestEdit : null;
  const [reviewCommand] = useState(() => createReviewCommands(() => crypto.randomUUID()));
  const reviewMutation = useMutation({
    mutationFn: (review: SafetyReviewState) =>
      reviewPatientSafety(patientId, reviewCommand(review)),
    onSuccess: onSaved,
    onError: onSaved,
  });
  const createMutation = useMutation({
    mutationFn: () =>
      createPatientSafetyEntry({
        requestId,
        patientId,
        category: form.category,
        label: form.label,
        details: form.details,
        status: "active",
        onsetDate: null,
      }),
    onSuccess: async () => {
      setRequestId(crypto.randomUUID());
      setForm({ ...form, label: "", details: "" });
      await onSaved();
    },
  });
  const editMutation = useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdatePatientSafetyEntryInput }) =>
      updatePatientSafetyEntry(id, input),
    onError: onSaved,
    onSuccess: async () => {
      setEditing(null);
      setRequestId(crypto.randomUUID());
      setForm({ category: "allergy", label: "", details: "" });
      await onSaved();
    },
  });
  const statusMutation = useMutation({
    mutationFn: ({
      id,
      status,
      reason,
      expectedUpdatedAt,
      requestId: statusRequestId,
    }: {
      id: string;
      expectedUpdatedAt: string;
      requestId: string;
      status: PatientSafetyEntry["status"];
      reason: string;
    }) =>
      updatePatientSafetyEntry(id, {
        status,
        statusChangeReason: reason,
        expectedUpdatedAt,
        requestId: statusRequestId,
      }),
    onError: onSaved,
    onSuccess: async () => {
      setStatusChange(null);
      setStatusChangeReason("");
      await onSaved();
    },
  });

  return (
    <div className="grid gap-3">
      {reviews.map((review) => {
        const display = reviewPresentation(review);
        return (
          <section
            key={review.category}
            className="mb-3 grid gap-1"
            aria-label={"Conciliação: " + display.category}
          >
            <h4>
              {display.category}: {display.status}
            </h4>
            <p>Relato no resumo: {review.narrative || "Não informado."}</p>
            <p>
              Itens ativos:{" "}
              {entries
                .filter((entry) => entry.category === review.category && entry.status === "active")
                .map((entry) => entry.label)
                .join("; ") || "Nenhum registrado."}
            </p>
            {review.conflicted && (
              <p role="alert">Há versões divergentes. Resolva o conflito antes de conciliar.</p>
            )}
            {canWrite &&
              !review.conflicted &&
              review.state !== "none_known" &&
              review.state !== "active_list" && (
                <Button
                  variant="secondary"
                  disabled={
                    reviewMutation.isPending ||
                    !!editing ||
                    !!statusChange ||
                    !!form.label.trim() ||
                    !!form.details.trim()
                  }
                  onClick={() => reviewMutation.mutate(review)}
                >
                  {display.action}
                </Button>
              )}
          </section>
        );
      })}
      {reviewMutation.error && <p role="alert">{reviewMutation.error.message}</p>}
      {canWrite ? (
        <>
          <div className="grid gap-3">
            <div className="grid gap-2 md:grid-cols-[150px_1fr]">
              <Field label="Tipo">
                <Select
                  value={form.category}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      category: Schema.decodeUnknownSync(patientSafetyEntrySchema.fields.category)(
                        event.target.value,
                      ),
                    })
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
                  value={form.label}
                  onChange={(event) => setForm({ ...form, label: event.target.value })}
                />
              </Field>
            </div>
            <Field label="Detalhes">
              <Input
                value={form.details}
                onChange={(event) => setForm({ ...form, details: event.target.value })}
              />
            </Field>
            {staleEdit && editing && (
              <div role="alert">
                Outra sessão alterou este item. Versão salva:{" "}
                {safetyCategoryLabel(staleEdit.category)} · {safetyStatusLabel(staleEdit.status)} ·{" "}
                {staleEdit.label} · {staleEdit.details || "Sem detalhes."}
                <Button
                  variant="secondary"
                  onClick={() => {
                    setForm(rebaseSafetyDraft(editing, form, staleEdit));
                    setEditing(staleEdit);
                    setRequestId(crypto.randomUUID());
                    editMutation.reset();
                  }}
                >
                  Comparar e manter minhas alterações
                </Button>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={
                  !form.label || !!staleEdit || createMutation.isPending || editMutation.isPending
                }
                onClick={() => {
                  if (editing) {
                    editMutation.mutate({
                      id: editing.id,
                      input: {
                        requestId,
                        expectedUpdatedAt: editing.updatedAt,
                        category: form.category,
                        label: form.label,
                        details: form.details,
                      },
                    });
                    return;
                  }
                  createMutation.mutate();
                }}
              >
                <AlertTriangle size={16} />
                {editing ? "Salvar edição" : "Adicionar à segurança"}
              </Button>
              {editing ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setEditing(null);
                    setForm({ category: "allergy", label: "", details: "" });
                  }}
                >
                  Cancelar edição
                </Button>
              ) : null}
            </div>
            {createMutation.error || editMutation.error || statusMutation.error ? (
              <p className="text-sm text-clinical-danger-ink" role="alert">
                {createMutation.error?.message ||
                  editMutation.error?.message ||
                  statusMutation.error?.message}
              </p>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-sm text-clinical-muted">Modo somente leitura.</p>
      )}
      <div className="mt-4 grid gap-2">
        {entries.length > 0 ? (
          entries.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-clinical-border bg-clinical-surface-subtle p-2 text-sm"
            >
              <div>
                {entry.status === "active" &&
                (entry.category === "allergy" || entry.category === "alert") ? (
                  <Badge tone="amber">
                    {safetyCategoryLabel(entry.category)} · {safetyStatusLabel(entry.status)}
                  </Badge>
                ) : (
                  <span className="text-xs font-medium text-clinical-muted">
                    {safetyCategoryLabel(entry.category)} · {safetyStatusLabel(entry.status)}
                  </span>
                )}
                <div className="mt-1 font-medium text-clinical-text">{entry.label}</div>
                {entry.details ? <div className="text-clinical-muted">{entry.details}</div> : null}
              </div>
              {(entry.category === "problem" || entry.category === "medication") && (
                <SafetyCourse entry={entry} canWrite={canWrite} onSaved={onSaved} />
              )}
              {canWrite && !entry.conflicted ? (
                <>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      className="h-8"
                      onClick={() => {
                        setEditing(entry);
                        setRequestId(crypto.randomUUID());
                        setForm({
                          category: entry.category,
                          label: entry.label,
                          details: entry.details,
                        });
                      }}
                    >
                      Editar
                    </Button>
                    {entry.status === "active" ? (
                      <Button
                        variant="secondary"
                        className="h-8"
                        onClick={() =>
                          setStatusChange({
                            id: entry.id,
                            expectedUpdatedAt: entry.updatedAt,
                            requestId: crypto.randomUUID(),
                            status: "resolved",
                          })
                        }
                      >
                        Marcar como resolvido
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        className="h-8"
                        onClick={() =>
                          setStatusChange({
                            id: entry.id,
                            expectedUpdatedAt: entry.updatedAt,
                            requestId: crypto.randomUUID(),
                            status: "active",
                          })
                        }
                      >
                        Reativar
                      </Button>
                    )}
                  </div>
                </>
              ) : null}
              {canWrite && statusChange?.id === entry.id ? (
                <div className="grid basis-full gap-2 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3">
                  <Field
                    label={
                      statusChange.status === "active"
                        ? "Motivo da reativação"
                        : "Motivo da resolução"
                    }
                  >
                    <Input
                      value={statusChangeReason}
                      onChange={(event) => setStatusChangeReason(event.target.value)}
                    />
                  </Field>
                  <div className="flex gap-2">
                    <Button
                      disabled={statusChangeReason.trim().length < 5 || statusMutation.isPending}
                      onClick={() =>
                        statusMutation.mutate({
                          ...statusChange,
                          reason: statusChangeReason.trim(),
                        })
                      }
                    >
                      Confirmar alteração
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setStatusChange(null);
                        setStatusChangeReason("");
                      }}
                    >
                      Cancelar
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ))
        ) : (
          <EmptyState>Nenhum item estruturado de segurança.</EmptyState>
        )}
      </div>
    </div>
  );
}
