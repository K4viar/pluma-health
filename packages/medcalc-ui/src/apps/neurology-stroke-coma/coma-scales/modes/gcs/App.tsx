import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorField,
  CalculatorGrid,
  CalculatorNote,
  CalculatorOptionButton,
  CalculatorPanel,
  CalculatorResult,
  CalculatorScoreScale,
  CalculatorStack,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useLeanScoreBands,
  type CalculatorReviewState,
} from "../../../../../shared/components/calculator/index";
import CopyButton from "../../../../../shared/components/ui/CopyButton";

import { GCS_GROUPS } from "@pluma/medcalc-presentation/instruments/gcs";
import { evaluateGcs } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/gcs/calculate";
import { buildGcsInput, INITIAL_GCS_FORM_INPUT, type GcsFormInput } from "./form";
import { CalculatorClearSelectionButton } from "../../../../../shared/components/calculator/CalculatorClearSelectionButton";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import { getGcsReviewItems } from "./presentation";

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const [input, setInput] = useState<GcsFormInput>(INITIAL_GCS_FORM_INPUT);

  const clinicalInput = useMemo(() => buildGcsInput(input), [input]);
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateGcs, clinicalInput);
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = !clinicalInput
    ? "Selecione os três componentes da escala."
    : evaluation && !evaluation.ok
      ? evaluation.reason
      : undefined;
  const reviewState: CalculatorReviewState = result
    ? "current"
    : evaluation
      ? "invalid"
      : clinicalInput
        ? "calculating"
        : "incomplete";
  const bands = useLeanScoreBands(meta.id);
  const scaleMinimum = bands.at(0)?.min;
  const scaleMaximum = bands.at(-1)?.max;
  const resultTone = result
    ? result.interpretation.severity === "low"
      ? "success"
      : result.interpretation.severity === "high"
        ? "danger"
        : "warning"
    : "warning";

  const reviewItems = getGcsReviewItems(input);
  const copyText = result
    ? formatClinicalResultCopy({
        name: "Escala de Coma de Glasgow (adulto)",
        version: meta.version,
        results: [
          { label: "Notação", value: result.notation },
          {
            label: "Total",
            value:
              result.totalScore === null
                ? "Não emitido — componente não testável"
                : String(result.totalScore),
          },
          {
            label: "Limitação",
            value: "Para crianças menores de 5 anos, use o modo Glasgow Pediátrica.",
          },
          {
            label: "Limitação",
            value: "Não substitui julgamento clínico e avaliação neurológica completa.",
          },
        ],
        inputs: GCS_GROUPS.map((group) => {
          const option = group.options.find((item) => item.value === input[group.field]);
          return {
            label: group.title,
            value: option ? `${option.shortLabel} ${option.label}` : "",
          };
        }),
        interpretation: result.interpretation,
        references: meta.references,
      })
    : "";

  return (
    <CalculatorCanvas>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus state={reviewState} items={reviewItems} />
          <CalculatorResultNavigation state={reviewState} resultId="gcs-result" />
          <CalculatorPanel
            title="Escala de Coma de Glasgow (adulto)"
            subtitle="Registre a melhor resposta ocular, verbal e motora. Use NT quando um fator impedir o exame."
            tone="periwinkle"
          />

          {GCS_GROUPS.map((group) => (
            <CalculatorPanel
              key={group.field}
              title={group.title}
              subtitle={group.subtitle}
              badge={
                group.options.find((option) => option.value === input[group.field])?.shortLabel ??
                "Pendente"
              }
            >
              <CalculatorField
                legend={group.title}
                as="fieldset"
                action={
                  input[group.field] !== undefined ? (
                    <CalculatorClearSelectionButton
                      label={group.title}
                      onClear={() =>
                        setInput((previous) => {
                          const next = { ...previous };
                          delete next[group.field];
                          return next;
                        })
                      }
                    />
                  ) : undefined
                }
              >
                <CalculatorStack space="tight">
                  {group.options.map((option) => {
                    const isActive = input[group.field] === option.value;
                    return (
                      <CalculatorOptionButton
                        key={String(option.value)}
                        id={option === group.options[0] ? `gcs-${group.field}` : undefined}
                        title={`${option.shortLabel} ${option.label}`}
                        description={option.description}
                        tone="periwinkle"
                        selected={isActive}
                        onClick={() =>
                          setInput((prev) => ({ ...prev, [group.field]: option.value }))
                        }
                      />
                    );
                  })}
                </CalculatorStack>
              </CalculatorField>
            </CalculatorPanel>
          ))}
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4">
          <div id="gcs-result" tabIndex={-1}>
            <CalculatorResult
              title="Escala de Coma de Glasgow"
              tone={resultTone}
              status={result ? "current" : "incomplete"}
              aria-busy={isLoading}
              inputs={
                result
                  ? GCS_GROUPS.map((group) => {
                      const option = group.options.find(
                        (item) => item.value === input[group.field],
                      );
                      return {
                        label: group.title,
                        value: option ? `${option.shortLabel} ${option.label}` : "NT",
                      };
                    })
                  : undefined
              }
              value={
                result ? (
                  result.totalScore !== null ? (
                    <span data-testid="gcs-total-score">{result.totalScore}</span>
                  ) : (
                    "NT"
                  )
                ) : (
                  "—"
                )
              }
              badge={
                result?.totalScore === null
                  ? "Sem total"
                  : scaleMinimum !== undefined && scaleMaximum != null
                    ? `${scaleMinimum}–${scaleMaximum}`
                    : undefined
              }
              summary={
                result?.interpretation.summary ??
                failureReason ??
                (isLoading ? "Calculando…" : undefined)
              }
              {...(result ? { recommendations: result.interpretation.recommendations } : {})}
              actions={
                result ? (
                  <CopyButton text={copyText} feedbackKey={copyText} label="Copiar GCS" />
                ) : undefined
              }
              footer={
                result ? (
                  <div className="flex flex-col gap-2 rounded-xl border border-clinical-border bg-clinical-surface px-3 py-2 text-sm font-semibold text-clinical-text sm:flex-row sm:items-center sm:justify-between">
                    <span>{result.notation}</span>
                  </div>
                ) : undefined
              }
            >
              {scaleMinimum !== undefined && scaleMaximum != null ? (
                <CalculatorScoreScale
                  ariaLabel="Escala visual da Escala de Coma de Glasgow"
                  value={result?.totalScore ?? null}
                  min={scaleMinimum}
                  max={scaleMaximum}
                  bands={bands}
                  valueLabel={
                    result?.totalScore != null ? `${result.totalScore}/${scaleMaximum}` : undefined
                  }
                  emptyLabel="Total indisponível"
                />
              ) : null}
              {result?.interpretation.warnings.map((warning) => (
                <CalculatorNote
                  key={warning.message}
                  tone={warning.level === "danger" ? "danger" : "warning"}
                >
                  {warning.message}
                </CalculatorNote>
              ))}
            </CalculatorResult>
          </div>

          {result?.totalScore === null ? (
            <CalculatorNote tone="warning">
              O total não é calculado quando qualquer componente for marcado como não testável.
              Sempre registre a notação completa (E/V/M).
            </CalculatorNote>
          ) : null}

          <CalculatorPanel
            title="Boas práticas de registro"
            subtitle="A escala complementa a avaliação neurológica; não a substitui."
          >
            <ul className="list-inside list-disc space-y-1 text-sm text-clinical-muted">
              <li>Documente sempre os componentes além do total (ex.: E2 VNT [intubado] M5).</li>
              <li>Use reavaliações seriadas para identificar tendência clínica.</li>
              <li>Para crianças menores de 5 anos, use o modo Glasgow Pediátrica.</li>
              <li>Não substitui julgamento clínico e avaliação neurológica completa.</li>
            </ul>
          </CalculatorPanel>
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;
