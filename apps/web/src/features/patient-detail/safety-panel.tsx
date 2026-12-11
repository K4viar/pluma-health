import { useMutation } from "@tanstack/react-query";
import { Schema } from "effect";
import { patientSafetyEntrySchema } from "@pluma/contracts/patient-safety";
import type {
  PatientSafetyEntry,
  UpdatePatientSafetyEntryInput,
} from "@pluma/contracts/patient-safety";
import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  Select,
  SectionHeader,
} from "../../components/ui/primitives";
import { createPatientSafetyEntry, updatePatientSafetyEntry } from "../../lib/api";
import { safetyCategoryLabel, safetyStatusLabel } from "./helpers";

export function SafetyEntriesPanel({
  canWrite,
  patientId,
  entries,
  onSaved,
}: {
  canWrite: boolean;
  patientId: string;
  entries: PatientSafetyEntry[];
  onSaved: () => Promise<void>;
}) {
  const [form, setForm] = useState({
    category: "allergy" as PatientSafetyEntry["category"],
    label: "",
    details: "",
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [statusChange, setStatusChange] = useState<{
    id: string;
    status: PatientSafetyEntry["status"];
  } | null>(null);
  const [statusChangeReason, setStatusChangeReason] = useState("");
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
    onSuccess: async () => {
      setEditingId(null);
      setForm({ category: "allergy", label: "", details: "" });
      await onSaved();
    },
  });
  const statusMutation = useMutation({
    mutationFn: ({
      id,
      status,
      reason,
    }: {
      id: string;
      status: PatientSafetyEntry["status"];
      reason: string;
    }) => updatePatientSafetyEntry(id, { status, statusChangeReason: reason }),
    onSuccess: async () => {
      setStatusChange(null);
      setStatusChangeReason("");
      await onSaved();
    },
  });

  return (
    <Panel>
      <SectionHeader
        title="Segurança longitudinal"
        description="Listas estruturadas para alergias, problemas, medicamentos e alertas."
      />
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
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!form.label || createMutation.isPending || editMutation.isPending}
                onClick={() => {
                  if (editingId) {
                    editMutation.mutate({
                      id: editingId,
                      input: {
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
                {editingId ? "Salvar edição" : "Adicionar à segurança"}
              </Button>
              {editingId ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setEditingId(null);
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
                <Badge tone={entry.status === "active" ? "amber" : "slate"}>
                  {safetyCategoryLabel(entry.category)} · {safetyStatusLabel(entry.status)}
                </Badge>
                <div className="mt-1 font-medium text-clinical-text">{entry.label}</div>
                {entry.details ? <div className="text-clinical-muted">{entry.details}</div> : null}
              </div>
              {canWrite ? (
                <>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      className="h-8"
                      onClick={() => {
                        setEditingId(entry.id);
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
                        onClick={() => setStatusChange({ id: entry.id, status: "resolved" })}
                      >
                        Resolver
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        className="h-8"
                        onClick={() => setStatusChange({ id: entry.id, status: "active" })}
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
    </Panel>
  );
}
