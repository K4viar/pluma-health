import {
  absoluteRenalAnalytes,
  editedLabValue,
  labAnalyteLabel,
  labCollectionDateLabel,
  labValueLabel,
  labValueText,
} from "@medsuite/client-runtime/lab-review";
import { useAccessScope } from "../../lib/access-scope";
import { LabImport } from "./lab-import";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import { clinicalApi, queryKeys } from "../../lib/api";

const creatinineLabel = "Creatinina sérica";
const presets = [
  [creatinineLabel, "mg/dL"],
  ["TFGe", "mL/min/1.73 m²"],
  ...absoluteRenalAnalytes.map(([, label]) => [label, "mL/min"] as const),
  ["Ureia", "mg/dL"],
  ["Potássio (K+)", "mEq/L"],
  ["Sódio (Na+)", "mEq/L"],
  ["HbA1c", "%"],
  ["Hemoglobina", "g/dL"],
  ["Glicemia", "mg/dL"],
] as const;

function normalizeLabAnalyte(input: string): string {
  const trimmed = input.trim();
  const absolute = absoluteRenalAnalytes.find(([, label]) => label === trimmed);
  if (absolute) return absolute[0];
  if (/^(?:tfge|egfr)$/iu.test(trimmed)) return "egfr";
  return trimmed.toLocaleLowerCase("pt-BR") === creatinineLabel.toLocaleLowerCase("pt-BR")
    ? "creatinine"
    : trimmed;
}

function toLocalDateTimeInput(value: Date): string {
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function initialForm() {
  return { analyte: "", value: "", unit: "", measuredAt: toLocalDateTimeInput(new Date()) };
}

type LabForm = ReturnType<typeof initialForm>;
type LabCorrection = LabForm & {
  labId: string;
  requestId: string;
  reason: string;
  revision: number;
  original: LabForm;
  qualitative: boolean;
};

function parseMeasurement(form: LabForm) {
  const analyte = normalizeLabAnalyte(form.analyte);
  const unit = form.unit.trim();
  const value = Number(form.value);
  const measuredAt = new Date(form.measuredAt);
  if (
    !analyte ||
    !unit ||
    !Number.isFinite(value) ||
    value <= 0 ||
    !Number.isFinite(measuredAt.getTime())
  ) {
    return null;
  }
  return { analyte, unit, value, measuredAt: measuredAt.toISOString() };
}

export function LabsPanel({
  patientId,
  consultationId = null,
  canWrite,
  onSaved,
  onDirtyChange,
}: {
  patientId: string;
  consultationId?: string | null;
  canWrite: boolean;
  onSaved: () => Promise<void>;
  /** Chamado quando o formulário manual (efêmero) passa a ter — ou deixa de ter — entrada não salva. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { epoch } = useAccessScope();
  const queryClient = useQueryClient();
  const context = useQuery({
    queryKey: queryKeys.patientLongitudinal(patientId),
    queryFn: () => clinicalApi.getPatientLongitudinalContext(patientId),
  });
  const labs = context.data?.labs ?? [];
  const latestCreatinine = context.data?.latestCreatinine;
  const [form, setForm] = useState(initialForm);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [correction, setCorrection] = useState<LabCorrection | null>(null);
  const measurement = parseMeasurement(form);
  const correctedValue = correction && editedLabValue(correction.value, correction.qualitative);
  const correctedDate =
    correction &&
    (correction.measuredAt.length === 10
      ? correction.measuredAt
      : Number.isFinite(Date.parse(correction.measuredAt))
        ? new Date(correction.measuredAt).toISOString()
        : null);
  const changes =
    correction &&
    correctedDate &&
    correction.value.trim() &&
    correction.analyte.trim() &&
    (correction.qualitative || (correction.unit.trim() && Number.isFinite(correctedValue)))
      ? {
          ...(correction.analyte !== correction.original.analyte && {
            analyte: normalizeLabAnalyte(correction.analyte),
          }),
          ...(correction.value !== correction.original.value && {
            value: editedLabValue(correction.value, correction.qualitative),
          }),
          ...(correction.unit !== correction.original.unit && {
            unit: correction.unit.trim() || null,
          }),
          ...(correction.measuredAt !== correction.original.measuredAt && {
            measuredAt: correctedDate,
          }),
        }
      : null;
  const hasChanges = changes !== null && Object.keys(changes).length > 0;
  // O formulário manual não tem rascunho persistido: qualquer entrada (ou
  // correção em andamento) se perde se o painel desmontar. A data/hora sozinha
  // não conta — sem analito/valor não há nada a salvar.
  const manualDirty =
    form.analyte.trim() !== "" || form.value.trim() !== "" || form.unit.trim() !== "";
  const dirty = manualDirty || hasChanges;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const updateCorrection = (patch: Partial<LabForm & { reason: string }>) => {
    setCorrection((current) => (current ? { ...current, ...patch } : current));
  };

  const save = useMutation({
    mutationFn: (input: Parameters<typeof clinicalApi.createLabResult>[1]) =>
      clinicalApi.createLabResult(patientId, input),
    onSuccess: async () => {
      setRequestId(crypto.randomUUID());
      setForm(initialForm());
      await onSaved();
    },
  });

  const correct = useMutation({
    mutationFn: ({
      labId,
      input,
    }: {
      labId: string;
      input: Parameters<typeof clinicalApi.correctLabResult>[2];
    }) => clinicalApi.correctLabResult(patientId, labId, input),
    onError: () => context.refetch(),
    onSuccess: async (_result, { labId, input }) => {
      setCorrection((current) => (current?.requestId === input.requestId ? null : current));
      await Promise.all([
        onSaved(),
        queryClient.invalidateQueries({ queryKey: queryKeys.revisions("labResult", labId) }),
      ]);
    },
  });

  return (
    <Panel>
      <SectionHeader
        title="Exames laboratoriais"
        action={
          canWrite ? (
            <LabImport
              key={`${epoch}:${patientId}:${consultationId}`}
              patientId={patientId}
              consultationId={consultationId}
              onSaved={onSaved}
            />
          ) : undefined
        }
      />
      {canWrite ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (measurement && !save.isPending) {
              save.mutate({ ...measurement, requestId, consultationId });
            }
          }}
        >
          <fieldset disabled={save.isPending} className="grid gap-3">
            <div className="flex flex-wrap gap-2">
              {presets.map(([analyte, unit]) => (
                <Button
                  key={analyte}
                  type="button"
                  variant="secondary"
                  onClick={() => setForm({ ...form, analyte, unit })}
                >
                  {analyte}
                </Button>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Analito">
                <Input
                  required
                  value={form.analyte}
                  onChange={(event) => setForm({ ...form, analyte: event.target.value })}
                />
              </Field>
              <Field label="Unidade">
                <Input
                  required
                  value={form.unit}
                  onChange={(event) => setForm({ ...form, unit: event.target.value })}
                />
              </Field>
              <Field label="Valor">
                <Input
                  required
                  type="number"
                  step="any"
                  min="0"
                  value={form.value}
                  onChange={(event) => setForm({ ...form, value: event.target.value })}
                />
              </Field>
              <Field label="Data e hora da medição">
                <Input
                  required
                  type="datetime-local"
                  value={form.measuredAt}
                  onChange={(event) => setForm({ ...form, measuredAt: event.target.value })}
                />
              </Field>
            </div>
            <Button className="justify-self-start" type="submit" disabled={!measurement}>
              {save.isPending ? "Salvando…" : "Registrar resultado"}
            </Button>
          </fieldset>
          {save.error ? (
            <p className="text-sm text-clinical-danger-ink" role="alert">
              {save.error.message}
            </p>
          ) : null}
        </form>
      ) : (
        <p className="text-sm text-clinical-muted">Modo somente leitura.</p>
      )}
      {context.isError ? (
        <div className="mt-3 grid justify-items-start gap-2">
          <p className="text-sm text-clinical-danger-ink" role="alert">
            Não foi possível carregar os exames laboratoriais.
          </p>
          <Button variant="secondary" onClick={() => void context.refetch()}>
            Tentar novamente
          </Button>
        </div>
      ) : context.isPending ? (
        <LoadingNotice kind="load" className="mt-3 text-sm text-clinical-muted">
          Carregando exames laboratoriais…
        </LoadingNotice>
      ) : labs.length ? (
        <ul className="mt-4 grid gap-2 text-sm">
          {labs
            .toSorted((a, b) => Date.parse(b.measuredAt) - Date.parse(a.measuredAt))
            .map((lab) => {
              const editForm = correction?.labId === lab.id ? correction : null;
              return (
                <li key={lab.id} className="rounded-md border border-clinical-border p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <strong>{labAnalyteLabel(lab.analyte)}</strong>
                        <span>{labValueLabel(lab.value, lab.unit)}</span>
                        {lab.id === latestCreatinine?.id ? (
                          <Badge tone="blue">Creatinina mais recente</Badge>
                        ) : null}
                      </div>
                      <time className="text-clinical-muted" dateTime={lab.measuredAt}>
                        {labCollectionDateLabel(lab.measuredAt)}
                      </time>
                    </div>
                    {canWrite && !editForm ? (
                      <Button
                        type="button"
                        variant="secondary"
                        className="h-8"
                        onClick={() => {
                          correct.reset();
                          const original = {
                            analyte: labAnalyteLabel(lab.analyte),
                            value: labValueText(lab.value),
                            unit: lab.unit ?? "",
                            measuredAt:
                              lab.measuredAt.length === 10
                                ? lab.measuredAt
                                : toLocalDateTimeInput(new Date(lab.measuredAt)),
                          };
                          setCorrection({
                            ...original,
                            original,
                            labId: lab.id,
                            requestId: crypto.randomUUID(),
                            revision: lab.revision,
                            qualitative: typeof lab.value !== "number",
                            reason: "",
                          });
                        }}
                      >
                        Corrigir
                      </Button>
                    ) : null}
                  </div>
                  {canWrite && editForm ? (
                    <form
                      className="mt-3 grid gap-3 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const reason = editForm.reason.trim();
                        if (hasChanges && reason.length >= 3 && !correct.isPending) {
                          correct.mutate({
                            labId: editForm.labId,
                            input: {
                              ...changes,
                              requestId: editForm.requestId,
                              expectedRevision: editForm.revision,
                              reason,
                            },
                          });
                        }
                      }}
                    >
                      <fieldset disabled={correct.isPending} className="grid gap-3">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Field label="Analito">
                            <Input
                              required
                              value={editForm.analyte}
                              onChange={(event) =>
                                updateCorrection({ analyte: event.target.value })
                              }
                            />
                          </Field>
                          <Field label="Unidade">
                            <Input
                              required={!editForm.qualitative}
                              value={editForm.unit}
                              onChange={(event) => updateCorrection({ unit: event.target.value })}
                            />
                          </Field>
                          <Field label="Valor">
                            <Input
                              required
                              type={editForm.qualitative ? "text" : "number"}
                              step="any"
                              min="0"
                              value={editForm.value}
                              onChange={(event) => updateCorrection({ value: event.target.value })}
                            />
                          </Field>
                          <Field
                            label={
                              editForm.original.measuredAt.length === 10
                                ? "Data da coleta"
                                : "Data e hora da medição"
                            }
                          >
                            <Input
                              required
                              type={
                                editForm.original.measuredAt.length === 10
                                  ? "date"
                                  : "datetime-local"
                              }
                              value={editForm.measuredAt}
                              onChange={(event) =>
                                updateCorrection({ measuredAt: event.target.value })
                              }
                            />
                          </Field>
                        </div>
                        <Field label="Motivo da correção">
                          <Textarea
                            className="min-h-16"
                            required
                            minLength={3}
                            maxLength={500}
                            placeholder="Ex.: retificação conforme laudo oficial do laboratório"
                            value={editForm.reason}
                            onChange={(event) => updateCorrection({ reason: event.target.value })}
                          />
                        </Field>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="submit"
                            disabled={!hasChanges || editForm.reason.trim().length < 3}
                          >
                            {correct.isPending ? "Salvando…" : "Salvar correção"}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                              correct.reset();
                              setCorrection(null);
                            }}
                          >
                            Cancelar
                          </Button>
                        </div>
                      </fieldset>
                      {correct.error ? (
                        <p className="text-sm text-clinical-danger-ink" role="alert">
                          {correct.error.message}
                        </p>
                      ) : null}
                    </form>
                  ) : null}
                </li>
              );
            })}
        </ul>
      ) : (
        <EmptyState>Nenhum resultado laboratorial registrado.</EmptyState>
      )}
    </Panel>
  );
}
