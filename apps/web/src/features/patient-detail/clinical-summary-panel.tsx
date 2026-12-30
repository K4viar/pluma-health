import {
  summaryFields,
  editSummaryField,
  rebaseSummary,
  summaryConflicts,
  type SummaryDraft,
} from "@pluma/client-runtime/summary-draft";
import { useToast } from "@pluma/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { getClinicalSummary } from "../../lib/api";
import { useState } from "react";
import { Save } from "lucide-react";
import { Button, Field, Input, LoadingNotice, Textarea } from "../../components/ui/primitives";
import { queryKeys, searchCidReferences, updateClinicalSummary } from "../../lib/api";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { RevisionHistory } from "./revision-history";

function ClinicalSummaryForm({
  canWrite,
  patientId,
  summary,
  onSaved,
}: {
  canWrite: boolean;
  patientId: string;
  summary: Awaited<ReturnType<typeof getClinicalSummary>>["clinicalSummary"];
  onSaved: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [draft, setDraft] = useState<SummaryDraft | null>(null);
  const form = draft ? { ...draft.base, ...draft.fields } : summary;
  const stale = draft !== null && draft.base.updatedAt !== summary.updatedAt;
  const setField = (key: (typeof summaryFields)[number][0], value: string) =>
    setDraft((old) => editSummaryField(old, summary, key, value));
  const [cidSearch, setCidSearch] = useState("");
  const debouncedCidSearch = useDebouncedValue(cidSearch);
  const cidQuery = useQuery({
    queryKey: queryKeys.cidReferences(debouncedCidSearch),
    queryFn: () => searchCidReferences(debouncedCidSearch),
    enabled: canWrite && debouncedCidSearch.trim().length >= 2,
  });

  const mutation = useMutation({
    mutationFn: (change: NonNullable<typeof draft>) =>
      updateClinicalSummary(patientId, {
        expectedUpdatedAt: change.base.updatedAt,
        ...change.fields,
      }),
    onSuccess: async () => {
      toast({ title: "Resumo clínico salvo.", tone: "success" });
      await onSaved();
      setDraft(null);
    },
    onError: onSaved,
  });

  return (
    <div className="grid gap-3">
      {!canWrite ? <p className="text-sm text-clinical-muted">Modo somente leitura.</p> : null}
      <fieldset className="grid gap-3" disabled={!canWrite || mutation.isPending}>
        {canWrite ? (
          <>
            <div className="rounded-md border border-clinical-border bg-clinical-surface-subtle p-3">
              <Field label="Buscar no catálogo CID local">
                <Input
                  value={cidSearch}
                  placeholder="Código ou descrição"
                  onChange={(event) => setCidSearch(event.target.value)}
                />
              </Field>
              {cidQuery.isPending && debouncedCidSearch.trim().length >= 2 ? (
                <LoadingNotice kind="search" className="mt-2 text-sm text-clinical-muted">
                  Buscando referências...
                </LoadingNotice>
              ) : null}
              {cidQuery.isError ? (
                <p className="mt-2 text-sm text-clinical-danger-ink" role="alert">
                  Catálogo local indisponível. O resumo continua editável manualmente.
                </p>
              ) : null}
              {cidQuery.data ? (
                <div className="mt-2 grid gap-2">
                  {cidQuery.data.items.map((item) => (
                    <Button
                      key={item.code}
                      type="button"
                      variant="secondary"
                      className="h-auto min-h-11 justify-start py-2 text-left"
                      onClick={() => {
                        const entry = `${item.code} — ${item.description}`;
                        if (!form.activeProblems.includes(entry)) {
                          setField(
                            "activeProblems",
                            [form.activeProblems.trim(), entry].filter(Boolean).join("\n"),
                          );
                        }
                        setCidSearch("");
                      }}
                    >
                      <strong>{item.code}</strong> — {item.description}
                    </Button>
                  ))}
                  {cidQuery.data.items.length === 0 ? (
                    <p className="text-sm text-clinical-muted">
                      Nenhuma referência do catálogo local corresponde à busca. O resumo continua
                      editável manualmente.
                    </p>
                  ) : null}
                  <p className="text-xs text-clinical-muted">{cidQuery.data.source}</p>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
        <SummaryField
          label="Problemas ativos"
          value={form.activeProblems}
          onChange={(value) => setField("activeProblems", value)}
        />
        <SummaryField
          label="Alergias"
          value={form.allergies}
          onChange={(value) => setField("allergies", value)}
        />
        <SummaryField
          label="Medicamentos em uso"
          value={form.currentMedications}
          onChange={(value) => setField("currentMedications", value)}
        />
        <SummaryField
          label="História relevante"
          value={form.relevantHistory}
          onChange={(value) => setField("relevantHistory", value)}
        />
        <SummaryField
          label="Notas importantes"
          value={form.importantNotes}
          onChange={(value) => setField("importantNotes", value)}
        />
      </fieldset>
      {canWrite && draft && !stale ? (
        <output className="mt-2 block text-sm text-clinical-warning-ink">
          Alterações ainda não salvas.
        </output>
      ) : null}
      {canWrite ? (
        <Button
          className="mt-4"
          disabled={!draft || stale || mutation.isPending}
          onClick={() => {
            if (draft) mutation.mutate(draft);
          }}
        >
          <Save size={16} />
          Salvar resumo
        </Button>
      ) : null}
      {stale && !mutation.isPending ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="text-sm text-clinical-danger-ink" role="alert">
            Outra sessão alterou o resumo clínico. Revise suas alterações antes de recarregar.
          </p>
          {summaryConflicts(draft, summary).map((line) => (
            <p key={line}>{line}</p>
          ))}
          <Button
            variant="secondary"
            onClick={() => {
              mutation.reset();
              setDraft(rebaseSummary(draft, summary));
            }}
          >
            Comparar e manter minhas alterações
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              mutation.reset();
              setDraft(null);
            }}
          >
            Descartar edição e carregar resumo atual
          </Button>
        </div>
      ) : null}
      {mutation.error ? (
        <p className="mt-2 text-sm text-clinical-danger-ink" role="alert">
          {mutation.error.message}
        </p>
      ) : null}
      <RevisionHistory
        entityType="clinicalSummary"
        entityId={patientId}
        title="Revisões do resumo"
      />
    </div>
  );
}

function SummaryField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label}>
      <Textarea
        className="min-h-16"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
export function ClinicalSummaryPanel(props: Parameters<typeof ClinicalSummaryForm>[0]) {
  return <ClinicalSummaryForm key={props.patientId} {...props} />;
}
