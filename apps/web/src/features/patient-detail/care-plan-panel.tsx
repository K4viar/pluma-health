import { listPatientSafetyEntries, queryKeys } from "../../lib/api";
import { keyedJsonItems } from "@pluma/ui";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  careCommand,
  careDraft,
  careFields,
  careKindLabel,
  courseSourceOptions,
  careStatuses,
  careStatusLabel,
  returnSections,
  type CareDraft,
  type CareKind,
} from "@pluma/client-runtime/care-plan";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";
import {
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
} from "../../components/ui/primitives";
import { PanelSkeleton } from "../../components/page-skeleton";

export function CarePlanPanel({ patientId, canWrite }: { patientId: string; canWrite: boolean }) {
  const queries = useQueryClient(),
    key = workspaceKey("profile", patientId, "care-plan");
  const { data, error, isPending, refetch } = useQuery({
    queryKey: key,
    queryFn: () => workspaceApi.carePlan(patientId),
  });
  const [draft, setDraft] = useState<CareDraft | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const safety = useQuery({
    queryKey: queryKeys.patientSafety(patientId),
    queryFn: () => listPatientSafetyEntries(patientId),
    enabled: draft?.kind === "intervention",
  });
  const save = useMutation({
    mutationFn: (d: CareDraft) => workspaceApi.confirmCarePlan(patientId, careCommand(d)),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: workspaceKey("profile", patientId) });
      await queries.invalidateQueries({ queryKey: workspaceKey("return-review", patientId) });
      setDraft(null);
      setConfirmingDiscard(false);
    },
    onError: () => queries.invalidateQueries({ queryKey: key }),
  });
  function edit(kind: CareKind, id: string | null) {
    if (data && !data.conflicted && !save.isPending) {
      save.reset();
      setDraft(careDraft(data, kind, id, () => crypto.randomUUID()));
    }
  }
  const stale = draft && data && draft.expectedProfileHead !== data.profileHead;
  return (
    <Panel>
      <SectionHeader title="Plano longitudinal" />
      {isPending && <PanelSkeleton rows={3} label="Carregando plano" />}
      {error && (
        <div className="grid justify-items-start gap-2">
          <p role="alert" className="text-sm text-clinical-danger-ink">
            Não foi possível carregar o plano longitudinal. {error.message}
          </p>
          <Button type="button" variant="secondary" onClick={() => void refetch()}>
            Tentar novamente
          </Button>
        </div>
      )}
      {data?.conflicted ? (
        <p role="alert" className="text-sm text-clinical-warning-ink">
          Há versões divergentes do plano longitudinal. A edição está bloqueada até o conflito ser
          resolvido na revisão de conflitos de sincronização (Configurações › Backup e dados);
          nenhuma versão foi escolhida automaticamente.
        </p>
      ) : (
        data && (
          <>
            {(["goal", "intervention"] as const).map((kind) => (
              <section className="mb-4 grid gap-2" key={kind}>
                <h3 className="text-sm font-semibold">
                  {kind === "goal" ? "Metas de cuidado" : "Intervenções"}
                </h3>
                {(kind === "goal" ? data.goals : data.interventions).length === 0 && (
                  <EmptyState>
                    {kind === "goal"
                      ? "Nenhuma meta de cuidado registrada."
                      : "Nenhuma intervenção registrada."}
                  </EmptyState>
                )}
                {(kind === "goal" ? data.goals : data.interventions).map((row) => (
                  <div key={row.id}>
                    {row.title} · {careStatusLabel(row.status)} {row.course?.purpose}{" "}
                    {row.course?.plan}
                    {canWrite && (
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Revisar ${careKindLabel(kind).toLowerCase()}: ${row.title}`}
                        disabled={!!draft || save.isPending}
                        onClick={() => edit(kind, row.id)}
                      >
                        Revisar {careKindLabel(kind).toLowerCase()}
                      </Button>
                    )}
                  </div>
                ))}
                {canWrite && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={!!draft || save.isPending}
                    onClick={() => edit(kind, null)}
                  >
                    Adicionar {careKindLabel(kind).toLowerCase()}
                  </Button>
                )}
              </section>
            ))}
            {draft && canWrite && (
              <form
                className="grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!stale && !save.isPending) save.mutate(draft);
                }}
              >
                <h3>Revisar {careKindLabel(draft.kind).toLowerCase()}</h3>
                {careFields.map(([k, label, maxLength]) => (
                  <Field key={k} label={label}>
                    <Input
                      disabled={save.isPending}
                      required={k === "title" || k === "reason"}
                      type={["start", "end", "target"].includes(k) ? "date" : "text"}
                      lang="pt-BR"
                      maxLength={maxLength}
                      value={draft[k]}
                      onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                    />
                  </Field>
                ))}
                <Field label="Situação">
                  <Select
                    disabled={save.isPending}
                    value={draft.status}
                    onChange={(e) => {
                      const status = careStatuses[draft.kind].find((s) => s === e.target.value);
                      if (status) setDraft({ ...draft, status });
                    }}
                  >
                    {careStatuses[draft.kind].map((value) => (
                      <option key={value} value={value}>
                        {careStatusLabel(value)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Origem">
                  <Select
                    disabled={save.isPending}
                    aria-label="Origem da revisão"
                    value={draft.source.kind === "manual" ? draft.source.basis : "encounter"}
                    onChange={(e) => {
                      const selected = courseSourceOptions.find(([v]) => v === e.target.value);
                      if (selected)
                        setDraft({ ...draft, source: { kind: "manual", basis: selected[0] } });
                    }}
                  >
                    {draft.source.kind === "encounter" && (
                      <option value="encounter">Atendimento vinculado</option>
                    )}
                    {courseSourceOptions.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </Select>
                </Field>
                {draft.kind === "intervention" && (
                  <Field label="Meta vinculada">
                    <Select
                      disabled={save.isPending}
                      aria-label="Meta vinculada"
                      value={draft.goalId ?? ""}
                      onChange={(e) => setDraft({ ...draft, goalId: e.target.value || null })}
                    >
                      <option value="">Sem vínculo</option>
                      {data.goals.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.title}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                {draft.kind === "intervention" && (
                  <Field label="Problema vinculado">
                    <Select
                      aria-label="Problema vinculado"
                      disabled={save.isPending || !safety.data || !!safety.error}
                      value={draft.problemId ?? ""}
                      onChange={(e) => setDraft({ ...draft, problemId: e.target.value || null })}
                    >
                      <option value="">Sem vínculo</option>
                      {safety.data?.entries
                        .filter((e) => e.category === "problem" && !e.conflicted)
                        .map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.label}
                          </option>
                        ))}
                    </Select>
                    {safety.isPending && (
                      <span className="text-xs text-clinical-muted">
                        Carregando problemas para vincular…
                      </span>
                    )}
                    {safety.error && <span role="alert">{safety.error.message}</span>}
                  </Field>
                )}
                {stale && (
                  <p role="alert">
                    O plano mudou. Confira a versão atual antes de tentar novamente.
                  </p>
                )}
                {save.error && <p role="alert">{save.error.message}</p>}
                <Button type="submit" disabled={!!stale || save.isPending}>
                  Confirmar alteração
                </Button>
                {confirmingDiscard ? (
                  <span className="flex flex-wrap items-center gap-2 text-sm">
                    Descartar esta edição do plano?
                    <Button
                      variant="danger"
                      type="button"
                      disabled={save.isPending}
                      onClick={() => {
                        setDraft(null);
                        setConfirmingDiscard(false);
                      }}
                    >
                      Descartar edição
                    </Button>
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() => setConfirmingDiscard(false)}
                    >
                      Continuar editando
                    </Button>
                  </span>
                ) : (
                  <Button
                    variant="ghost"
                    type="button"
                    disabled={save.isPending}
                    onClick={() => setConfirmingDiscard(true)}
                  >
                    Descartar edição
                  </Button>
                )}
              </form>
            )}
          </>
        )
      )}
    </Panel>
  );
}
export function ReturnReviewPanel({
  patientId,
  consultationId,
}: {
  patientId: string;
  consultationId: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const review = useQuery({
    enabled: expanded,
    queryKey: workspaceKey("return-review", patientId, consultationId),
    queryFn: () => workspaceApi.returnReview(patientId, consultationId),
  });
  return (
    <details
      onToggle={(e) => setExpanded(e.currentTarget.open)}
      className="rounded-lg border border-clinical-border p-3"
    >
      <summary className="min-h-10 cursor-pointer py-2 font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary">
        Desde o último atendimento concluído
      </summary>
      {review.error ? (
        <p role="alert">{review.error.message}</p>
      ) : review.data ? (
        returnSections(review.data).map((section) => (
          <section key={section.title}>
            <h4>{section.title}</h4>
            {section.rows.length ? (
              <ul>
                {keyedJsonItems(section.rows).map(({ item: line, key }) => (
                  <li key={key}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-clinical-muted">
                Nenhum registro nesta seção desde o último atendimento concluído.
              </p>
            )}
          </section>
        ))
      ) : (
        <PanelSkeleton rows={2} label="Carregando retorno" />
      )}
    </details>
  );
}
