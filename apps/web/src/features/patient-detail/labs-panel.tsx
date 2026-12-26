import { useChartCommitGuard } from "./chart-commit-guard";
import { buildLabChartGroups } from "@pluma/client-runtime/clinical-trends";
import {
  labCollectionDateLabel,
  labOutsideReferenceRange,
  labValueLabel,
} from "@pluma/client-runtime/lab-review";
import { labAnalyteLabel } from "@pluma/contracts/clinical/lab-measurement";
import type { VersionedEncounterLabResult } from "@pluma/contracts/realtime/encounter-api";
import {
  censorOperators,
  dateKinds,
  labFormChanges,
  manualLabForm,
  manualLabPresets,
  needsUnitChoice,
  readLabForm,
  selectLabDateKind,
  valueKinds,
  type LabForm,
} from "@pluma/client-runtime/lab-measurement";
import { useAccessScope } from "../../lib/access-scope";
import { LabImport } from "./lab-import";
import { OverviewTrends } from "./overview-trends";
import { CalculatorDateInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateInput.tsx";
import { CalculatorDateTimeInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateTimeInput.tsx";
import { DropdownMenu, DropdownMenuItem } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { useState } from "react";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { clinicalApi, queryKeys } from "../../lib/api";

function normalizeLabSearch(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR")
    .trim();
}

type LabCorrection = LabForm & {
  original: typeof VersionedEncounterLabResult.Type;
  labId: string;
  requestId: string;
  reason: string;
};

function LabFields({ form, update }: { form: LabForm; update: (patch: Partial<LabForm>) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Analito">
        <Input
          required
          value={form.analyte}
          onChange={(e) => update({ analyte: e.target.value, unit: "", value: "", noUnit: false })}
        />
      </Field>
      <Field label="Tipo de valor">
        <Select
          aria-label="Tipo de valor"
          value={form.kind}
          onChange={(e) => {
            const next = valueKinds.find(([kind]) => kind === e.target.value);
            if (next) update({ kind: next[0], value: "" });
          }}
        >
          {valueKinds.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      {form.kind === "censored" && (
        <Field label="Comparador">
          <Select
            aria-label="Comparador"
            value={form.operator}
            onChange={(e) => {
              const next = censorOperators.find(([id]) => id === e.target.value);
              if (next) update({ operator: next[0] });
            }}
          >
            {censorOperators.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Valor">
        <Input
          required
          inputMode={form.kind === "qualitative" ? "text" : "decimal"}
          value={form.value}
          onChange={(e) => update({ value: e.target.value })}
        />
      </Field>
      <Field label="Unidade">
        <Input
          value={form.unit}
          onChange={(e) => update({ unit: e.target.value, noUnit: false })}
        />
      </Field>
      {needsUnitChoice(form) && (
        <label>
          <input
            type="checkbox"
            checked={form.noUnit}
            onChange={(e) => update({ noUnit: e.target.checked })}
          />{" "}
          Sem unidade, conforme o laudo
        </label>
      )}
      <Field label="Precisão da coleta">
        <Select
          aria-label="Precisão da coleta"
          value={form.dateKind}
          onChange={(e) => {
            const next = dateKinds.find(([id]) => id === e.target.value);
            if (next) update(selectLabDateKind(form, next[0]));
          }}
        >
          {dateKinds.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      {form.dateKind === "date" ? (
        <CalculatorDateInput
          label="Data da coleta"
          required
          value={form.measuredAt}
          onChange={(measuredAt) => update({ measuredAt })}
        />
      ) : (
        <CalculatorDateTimeInput
          label="Data e hora da medição (São Paulo)"
          required
          value={form.measuredAt}
          onChange={(measuredAt) => update({ measuredAt })}
        />
      )}
    </div>
  );
}
export function LabsPanel(props: Parameters<typeof ScopedLabsPanel>[0]) {
  const { epoch } = useAccessScope();
  return (
    <ScopedLabsPanel
      key={JSON.stringify([epoch, props.patientId, props.consultationId ?? null])}
      {...props}
    />
  );
}
function ScopedLabsPanel({
  patientId,
  consultationId = null,
  allowOcr = true,
  canWrite,
  showTrends = false,
  consultations,
  onSaved,
}: {
  patientId: string;
  consultationId?: string | null;
  allowOcr?: boolean;
  canWrite: boolean;
  showTrends?: boolean;
  consultations?: readonly {
    readonly id: string;
    readonly title: string;
    readonly consultationDate: string;
  }[];
  onSaved: () => Promise<void>;
}) {
  const { epoch } = useAccessScope();
  const queryClient = useQueryClient();
  const context = useQuery({
    queryKey: queryKeys.patientLongitudinal(patientId),
    queryFn: () => clinicalApi.getPatientLongitudinalContext(patientId),
  });
  const labs = context.data?.labs ?? [];
  const labGroups = showTrends ? buildLabChartGroups(labs) : [];
  const latestCreatinine = context.data?.latestCreatinine;
  const [form, setForm] = useState(() => manualLabForm());
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [correction, setCorrection] = useState<LabCorrection | null>(null);
  const [labSearch, setLabSearch] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(20);
  const normalizedLabSearch = normalizeLabSearch(labSearch);
  const filteredLabs = labs
    .toReversed()
    .filter(
      (lab) =>
        normalizeLabSearch(
          [
            labAnalyteLabel(lab.analyte),
            labValueLabel(lab.value, lab.unit),
            labCollectionDateLabel(lab.measuredAt),
          ].join(" "),
        ).includes(normalizedLabSearch) || lab.id === correction?.labId,
    );
  const visibleLabs = filteredLabs.slice(0, visibleLimit);
  const editingLab = correction
    ? filteredLabs.find((lab) => lab.id === correction.labId)
    : undefined;
  if (editingLab && !visibleLabs.includes(editingLab)) visibleLabs.push(editingLab);
  const measurement = readLabForm(form);
  const changes = correction ? labFormChanges(correction, correction.original) : null;
  const hasChanges = changes !== null;
  const updateCorrection = (patch: Partial<LabForm & { reason: string }>) => {
    setCorrection((current) => (current ? { ...current, ...patch } : current));
  };

  const guard = useChartCommitGuard();
  const save = useMutation({
    mutationFn: (input: Parameters<typeof clinicalApi.createLabResult>[1]) => {
      guard({ patientId, consultationId: input.consultationId });
      return clinicalApi.createLabResult(patientId, input);
    },
    onSuccess: async () => {
      setRequestId(crypto.randomUUID());
      setForm(manualLabForm());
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
    }) => {
      guard();
      return clinicalApi.correctLabResult(patientId, labId, input);
    },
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
          canWrite && allowOcr ? (
            <LabImport
              key={`${epoch}:${patientId}`}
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
              {manualLabPresets.map(({ label: analyte, unit }) => (
                <Button
                  key={analyte}
                  type="button"
                  variant="secondary"
                  onClick={() => setForm({ ...form, analyte, unit, value: "", noUnit: false })}
                >
                  {analyte}
                </Button>
              ))}
            </div>
            <LabFields form={form} update={(patch) => setForm({ ...form, ...patch })} />
            {form.value && !measurement && (
              <output className="text-sm">
                Confira o tipo de valor, a unidade e a data da coleta.
              </output>
            )}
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
      {showTrends && labGroups.length ? (
        <section className="mt-4 border-t border-clinical-border pt-3">
          <h3 className="mb-2 text-sm font-semibold">Evolução dos exames laboratoriais</h3>
          <OverviewTrends
            groups={labGroups}
            patientId={patientId}
            {...(consultations ? { consultations } : {})}
          />
        </section>
      ) : null}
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
        <section className="mt-4 border-t border-clinical-border pt-3">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">Histórico laboratorial</h3>
            <span className="text-xs tabular-nums text-clinical-muted">
              {filteredLabs.length} de {labs.length} resultados
            </span>
          </div>
          <Field label="Buscar resultado laboratorial">
            <Input
              value={labSearch}
              disabled={!!correction}
              onChange={(event) => {
                setLabSearch(event.target.value);
                setVisibleLimit(20);
              }}
              placeholder="Analito, valor, unidade ou data"
            />
          </Field>
          {correction ? (
            <p className="mt-1 text-xs text-clinical-muted">
              Salve ou cancele a correção antes de alterar a busca.
            </p>
          ) : null}
          {labSearch ? (
            <Button
              className="mt-1"
              size="sm"
              variant="ghost"
              disabled={!!correction}
              onClick={() => {
                setLabSearch("");
                setVisibleLimit(20);
              }}
            >
              Limpar busca de exames
            </Button>
          ) : null}
          {visibleLabs.length ? (
            <ul className="mt-2 grid gap-2 text-sm">
              {visibleLabs.map((lab) => {
                const editForm = correction?.labId === lab.id ? correction : null;
                const outsideRange = labOutsideReferenceRange(
                  lab.value,
                  lab.ocrSource?.referenceRange,
                  lab.unit,
                );
                return (
                  <li key={lab.id} className="rounded-md border border-clinical-border p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <strong>{labAnalyteLabel(lab.analyte)}</strong>
                          <span
                            className={
                              outsideRange ? "font-semibold text-clinical-danger-ink" : undefined
                            }
                          >
                            {labValueLabel(lab.value, lab.unit)}
                          </span>
                          {outsideRange ? (
                            <span className="text-xs font-medium text-clinical-danger-ink">
                              Fora da faixa de referência do laudo
                            </span>
                          ) : null}
                          {lab.pendingConflict && (
                            <output>
                              Versão comum anterior; há correções divergentes. Consulte as versões
                              em Revisões.
                            </output>
                          )}
                          {lab.id === latestCreatinine?.id ? (
                            <Badge tone="blue">Creatinina mais recente</Badge>
                          ) : null}
                        </div>
                        <time className="text-clinical-muted" dateTime={lab.measuredAt}>
                          {labCollectionDateLabel(lab.measuredAt)}
                        </time>
                        {lab.ocrSource?.referenceRange ? (
                          <span className="ml-2 text-xs text-clinical-muted">
                            Ref.: {lab.ocrSource.referenceRange}
                          </span>
                        ) : null}
                      </div>
                      {canWrite && !editForm ? (
                        <DropdownMenu
                          label={`Ações do resultado de ${labAnalyteLabel(lab.analyte)}`}
                          align="end"
                          triggerClassName="grid size-10 place-items-center hover:bg-clinical-surface-subtle lg:size-9"
                          trigger={<Ellipsis size={19} aria-hidden="true" />}
                        >
                          <DropdownMenuItem
                            disabled={!!correction || !lab.sourceHead || !!lab.pendingConflict}
                            onClick={() => {
                              correct.reset();
                              setCorrection({
                                ...manualLabForm(lab),
                                original: lab,
                                labId: lab.id,
                                requestId: crypto.randomUUID(),
                                reason: "",
                              });
                            }}
                          >
                            Corrigir resultado
                          </DropdownMenuItem>
                        </DropdownMenu>
                      ) : null}
                    </div>
                    {canWrite && !editForm && !lab.sourceHead && !lab.pendingConflict ? (
                      <p className="mt-1 text-xs text-clinical-muted">
                        Correção indisponível: a revisão de origem deste resultado não foi
                        confirmada.{" "}
                        <button
                          type="button"
                          className="min-h-10 font-medium text-clinical-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-clinical-primary"
                          onClick={() => void context.refetch()}
                        >
                          Atualizar histórico
                        </button>
                      </p>
                    ) : null}
                    {canWrite && editForm ? (
                      <form
                        className="mt-3 grid gap-3 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const reason = editForm.reason.trim();
                          if (
                            changes &&
                            editForm.original.sourceHead &&
                            reason.length >= 3 &&
                            !correct.isPending
                          ) {
                            correct.mutate({
                              labId: editForm.labId,
                              input: {
                                ...changes,
                                requestId: editForm.requestId,
                                expectedRevision: editForm.original.revision,
                                expectedSourceHead: editForm.original.sourceHead,
                                reason,
                              },
                            });
                          }
                        }}
                      >
                        <fieldset disabled={correct.isPending} className="grid gap-3">
                          <LabFields form={editForm} update={updateCorrection} />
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
            <div className="mt-3">
              <EmptyState>Nenhum resultado corresponde à busca.</EmptyState>
            </div>
          )}
          {filteredLabs.length > visibleLimit ? (
            <Button
              size="sm"
              variant="ghost"
              className="mt-2"
              onClick={() => setVisibleLimit(visibleLimit + 20)}
            >
              Mostrar mais resultados ({filteredLabs.length - visibleLimit})
            </Button>
          ) : null}
        </section>
      ) : (
        <EmptyState>Nenhum resultado laboratorial registrado.</EmptyState>
      )}
    </Panel>
  );
}
