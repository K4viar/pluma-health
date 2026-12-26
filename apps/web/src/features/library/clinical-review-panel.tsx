import {
  clinicalLibraryReviewStatusSchema,
  resolveVersionedLibraryReview,
  type ClinicalLibraryItemKind,
  type ClinicalLibraryReviewStatus,
} from "@pluma/contracts/clinical/library";
import { Option, Schema } from "effect";
import { calculatorRegistry, getCalculator } from "@pluma/medcalc-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Skeleton, useToast } from "@pluma/ui";
import { Badge, Button, Field, Input, Select, Textarea } from "../../components/ui/primitives";
import { listClinicalLibraryReviews, recordClinicalLibraryReview } from "../../lib/api/library";
import { formatDateTime } from "@pluma/shared/patient-display";
import { ErrorNotice } from "../ui-feedback";
import { useLibraryAccess, useLibraryKey } from "./library-controls";

const statusLabels: Record<ClinicalLibraryReviewStatus, string> = {
  pending: "Revisão pendente",
  approved: "Revisão humana registrada",
  limited: "Uso limitado",
};

const calculatorOptions = [...calculatorRegistry].toSorted((a, b) =>
  a.name.localeCompare(b.name, "pt-BR"),
);

export interface ClinicalReviewPanelProps {
  readonly itemKind: ClinicalLibraryItemKind;
  readonly itemId: string;
  readonly currentVersion: string;
  readonly variantId?: string | undefined;
  readonly consultativeOnly?: boolean;
  readonly defaultSourceReference?: string | undefined;
  readonly defaultAssociatedCalculatorId?: string | undefined;
}

export function ClinicalReviewPanel({
  itemKind,
  itemId,
  currentVersion,
  variantId,
  consultativeOnly = false,
  defaultSourceReference,
  defaultAssociatedCalculatorId,
}: ClinicalReviewPanelProps) {
  const { canWrite } = useLibraryAccess();
  const libraryKey = useLibraryKey();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const queryKey = [...libraryKey, "clinical-reviews", itemKind, itemId] as const;

  const reviewsQuery = useQuery({
    queryKey,
    queryFn: () => listClinicalLibraryReviews({ itemKind, itemId }),
  });

  const resolved = resolveVersionedLibraryReview(reviewsQuery.data ?? [], {
    itemKind,
    itemId,
    currentVersion,
    variantId,
  });

  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<ClinicalLibraryReviewStatus>("pending");
  const [humanReviewConfirmed, setHumanReviewConfirmed] = useState(false);
  const [divergenceReason, setDivergenceReason] = useState("");
  const [sourceCheckedAt, setSourceCheckedAt] = useState("");
  const [sourceReference, setSourceReference] = useState(defaultSourceReference ?? "");
  const [validUntil, setValidUntil] = useState("");
  const [associatedCalculatorId, setAssociatedCalculatorId] = useState(
    defaultAssociatedCalculatorId ?? "",
  );
  const [notes, setNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const openEditor = () => {
    const current = resolved.currentReview;
    setStatus(current?.status ?? "pending");
    setHumanReviewConfirmed(current?.humanReviewConfirmed ?? false);
    setDivergenceReason(current?.divergenceReason ?? "");
    setSourceCheckedAt(current?.temporalProvenance.sourceCheckedAt ?? "");
    setSourceReference(current?.temporalProvenance.sourceReference ?? defaultSourceReference ?? "");
    setValidUntil(current?.temporalProvenance.validUntil ?? "");
    setAssociatedCalculatorId(
      current?.associatedCalculation?.calculatorId ?? defaultAssociatedCalculatorId ?? "",
    );
    setNotes(current?.notes ?? "");
    setFormError(null);
    setEditing(true);
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (status === "approved" && !humanReviewConfirmed) {
        throw new Error("Confirme explicitamente a revisão clínica humana desta versão.");
      }
      if (status === "limited" && !divergenceReason.trim()) {
        throw new Error("Informe o motivo da divergência ou limitação.");
      }
      if (
        sourceCheckedAt.trim() &&
        validUntil.trim() &&
        validUntil.trim() < sourceCheckedAt.trim()
      ) {
        throw new Error(
          "A data de reavaliação deve ser igual ou posterior à conferência da fonte.",
        );
      }
      const trimmedCalcId = associatedCalculatorId.trim();
      const associatedCalc = trimmedCalcId ? getCalculator(trimmedCalcId) : undefined;
      if (trimmedCalcId && !associatedCalc) {
        throw new Error("Identificador de calculadora associada não encontrado no MedCalc.");
      }
      const existingAssociated = resolved.currentReview?.associatedCalculation;
      const preservedVerificationStatus =
        associatedCalc && existingAssociated?.calculatorId === associatedCalc.id
          ? existingAssociated.verificationStatus
          : undefined;
      return recordClinicalLibraryReview({
        itemKind,
        itemId,
        itemVersion: currentVersion,
        ...(variantId ? { variantId } : {}),
        status,
        humanReviewConfirmed: status === "pending" ? false : humanReviewConfirmed,
        ...(divergenceReason.trim() ? { divergenceReason: divergenceReason.trim() } : {}),
        ...(associatedCalc
          ? {
              associatedCalculation: {
                calculatorId: associatedCalc.id,
                calculatorVersion: associatedCalc.version,
                ...(preservedVerificationStatus !== undefined
                  ? { verificationStatus: preservedVerificationStatus }
                  : {}),
              },
            }
          : {}),
        ...(sourceCheckedAt.trim() ? { sourceCheckedAt: sourceCheckedAt.trim() } : {}),
        ...(sourceReference.trim() ? { sourceReference: sourceReference.trim() } : {}),
        ...(validUntil.trim() ? { validUntil: validUntil.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
    },
    onSuccess: async () => {
      setEditing(false);
      setFormError(null);
      toast({ title: "Revisão clínica da versão registrada.", tone: "success" });
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (error: unknown) => {
      setFormError(
        error instanceof Error ? error.message : "Não foi possível registrar a revisão.",
      );
    },
  });

  return (
    <section
      aria-label="Revisão clínica versionada"
      data-testid="clinical-library-review-panel"
      className="grid gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-3 text-sm text-clinical-text"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold">Revisão clínica por versão</h3>
            {!reviewsQuery.isPending && !reviewsQuery.error ? (
              resolved.effectiveStatus === "approved" ? (
                <span className="text-xs font-medium text-clinical-muted">
                  {statusLabels[resolved.effectiveStatus]}
                </span>
              ) : (
                <Badge tone={resolved.effectiveStatus === "limited" ? "red" : "amber"}>
                  {statusLabels[resolved.effectiveStatus]}
                </Badge>
              )
            ) : null}
            <span className="font-mono text-xs text-clinical-muted">
              v{currentVersion}
              {variantId ? ` · ${variantId}` : ""}
            </span>
          </div>
          {reviewsQuery.isPending ? (
            <div className="grid gap-1.5" aria-busy="true">
              <Skeleton className="h-3.5 w-52" />
            </div>
          ) : !reviewsQuery.error ? (
            <p className="text-xs text-clinical-muted">
              {resolved.currentReview
                ? `Registrada em ${formatDateTime(resolved.currentReview.temporalProvenance.reviewedAt)} por ${resolved.currentReview.reviewedByName}.`
                : "Sem ato de revisão clínica humana registrado para esta versão."}
            </p>
          ) : null}
        </div>
        {canWrite && !editing && !reviewsQuery.isPending && !reviewsQuery.error ? (
          <Button type="button" variant="secondary" size="sm" onClick={openEditor}>
            {resolved.currentReview ? "Atualizar revisão" : "Registrar revisão"}
          </Button>
        ) : null}
      </div>

      {consultativeOnly ? (
        <p className="rounded-lg border border-clinical-warning/35 bg-clinical-warning-surface px-3 py-2 text-xs text-clinical-warning-ink">
          Referência consultiva: permanece inelegível para emissão automática de prescrição mesmo
          após revisão local.
        </p>
      ) : null}

      {reviewsQuery.error ? (
        <ErrorNotice
          error={reviewsQuery.error}
          message="Não foi possível carregar o estado de revisão desta versão."
          onRetry={() => void reviewsQuery.refetch()}
        />
      ) : null}

      {!reviewsQuery.isPending && !reviewsQuery.error && resolved.currentReview ? (
        <dl className="grid gap-1.5 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3 text-xs">
          <div>
            <dt className="inline font-semibold">Revisão humana confirmada: </dt>
            <dd className="inline">{resolved.humanReviewConfirmed ? "Sim" : "Não"}</dd>
          </div>
          {resolved.currentReview.divergenceReason ? (
            <div>
              <dt className="inline font-semibold">Motivo de divergência / limitação: </dt>
              <dd className="inline">{resolved.currentReview.divergenceReason}</dd>
            </div>
          ) : null}
          {resolved.currentReview.associatedCalculation ? (
            <div>
              <dt className="inline font-semibold">Cálculo associado: </dt>
              <dd className="inline font-mono">
                {resolved.currentReview.associatedCalculation.calculatorId} v
                {resolved.currentReview.associatedCalculation.calculatorVersion}
              </dd>
            </div>
          ) : null}
          {resolved.currentReview.temporalProvenance.sourceCheckedAt ? (
            <div>
              <dt className="inline font-semibold">Conferência da fonte: </dt>
              <dd className="inline">
                {resolved.currentReview.temporalProvenance.sourceCheckedAt}
              </dd>
            </div>
          ) : null}
          {resolved.currentReview.temporalProvenance.sourceReference ? (
            <div>
              <dt className="inline font-semibold">Fonte conferida: </dt>
              <dd className="inline break-words">
                {resolved.currentReview.temporalProvenance.sourceReference}
              </dd>
            </div>
          ) : null}
          {resolved.currentReview.temporalProvenance.validUntil ? (
            <div>
              <dt className="inline font-semibold">Reavaliar até: </dt>
              <dd className="inline">{resolved.currentReview.temporalProvenance.validUntil}</dd>
            </div>
          ) : null}
          {resolved.currentReview.notes ? (
            <div>
              <dt className="inline font-semibold">Observações: </dt>
              <dd className="inline whitespace-pre-wrap">{resolved.currentReview.notes}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {!reviewsQuery.isPending && !reviewsQuery.error && resolved.priorVersions.length > 0 ? (
        <details className="rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3 text-xs">
          <summary className="cursor-pointer font-medium text-clinical-text">
            Versões anteriores preservadas ({resolved.priorVersions.length})
          </summary>
          <ul className="mt-2 grid gap-2 text-clinical-muted">
            {resolved.priorVersions.map((prior) => (
              <li key={prior.id} className="grid gap-0.5">
                <span className="font-medium text-clinical-text">
                  v{prior.itemVersion} · {statusLabels[prior.status]} ·{" "}
                  {formatDateTime(prior.temporalProvenance.reviewedAt)} ({prior.reviewedByName})
                </span>
                {prior.divergenceReason ? <span>Motivo: {prior.divergenceReason}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {editing ? (
        <form
          className="grid gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3"
          onSubmit={(event) => {
            event.preventDefault();
            saveMutation.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Estado da revisão">
              <Select
                aria-label="Estado da revisão"
                value={status}
                onChange={(event) => {
                  const decoded = Schema.decodeUnknownOption(clinicalLibraryReviewStatusSchema)(
                    event.target.value,
                  );
                  if (!Option.isSome(decoded)) return;
                  setStatus(decoded.value);
                  if (decoded.value === "pending") setHumanReviewConfirmed(false);
                }}
              >
                <option value="pending">Pendente</option>
                <option value="approved">Aprovado (com revisão humana)</option>
                <option value="limited">Limitado / divergência registrada</option>
              </Select>
            </Field>
            <Field label="Cálculo associado (MedCalc, opcional)">
              <Select
                aria-label="Cálculo associado"
                value={associatedCalculatorId}
                onChange={(event) => setAssociatedCalculatorId(event.target.value)}
              >
                <option value="">Nenhum cálculo associado</option>
                {calculatorOptions.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} (v{entry.version})
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <Field
            label={
              status === "limited"
                ? "Motivo da divergência ou limitação (obrigatório)"
                : "Motivo da divergência ou limitação (opcional)"
            }
          >
            <Textarea
              rows={2}
              value={divergenceReason}
              onChange={(event) => setDivergenceReason(event.target.value)}
            />
          </Field>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Data da conferência da fonte">
              <Input
                type="date"
                value={sourceCheckedAt}
                onChange={(event) => setSourceCheckedAt(event.target.value)}
              />
            </Field>
            <Field label="Reavaliar até (opcional)">
              <Input
                type="date"
                value={validUntil}
                onChange={(event) => setValidUntil(event.target.value)}
              />
            </Field>
            <Field label="Referência conferida (opcional)">
              <Input
                value={sourceReference}
                onChange={(event) => setSourceReference(event.target.value)}
              />
            </Field>
          </div>

          <Field label="Observações da revisão (opcional)">
            <Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} />
          </Field>

          {status !== "pending" ? (
            <label className="flex items-start gap-2 text-xs text-clinical-text">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={humanReviewConfirmed}
                onChange={(event) => setHumanReviewConfirmed(event.target.checked)}
              />
              <span>
                Confirmo que realizei revisão clínica humana desta versão ({currentVersion}) frente
                às fontes registradas.
              </span>
            </label>
          ) : null}

          {formError ? (
            <p role="alert" className="text-xs text-clinical-danger-ink">
              {formError}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={saveMutation.isPending}>
              {saveMutation.isPending ? "Salvando revisão…" : "Salvar revisão da versão"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={saveMutation.isPending}
              onClick={() => {
                setEditing(false);
                setFormError(null);
              }}
            >
              Cancelar
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
