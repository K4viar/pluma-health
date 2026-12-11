import { focusCalculatorInput } from "../../../../../shared/components/calculator/calculatorFocus";
import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorField,
  CalculatorGrid,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorPanel,
  CalculatorResult,
  CalculatorScoreScale,
  CalculatorStack,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useCalculatorCaseState,
  useLeanScoreBands,
} from "../../../../../shared/components/calculator/index";

import { GROUPED_ITEMS } from "./content";
import { evaluateHasBled } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/calculate";
import {
  buildHasBledInput,
  confirmAbsentHasBledFactors,
  createEmptyHasBledDraft,
  type HasBledDraft,
} from "./draft";
import type { HasBledResult } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/schema";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { hasBledCopy, hasBledInputs, hasBledReview } from "./presentation";
import { CalculatorBooleanChoice } from "../../../../../shared/components/calculator/CalculatorBooleanChoice";
import { useFocusAfterConfirmation } from "../../../../../shared/components/calculator/calculatorFocus";

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const caseState = useCalculatorCaseState();
  const [hasConfirmedDefaults, setHasConfirmedDefaults] = useState(false);
  const [draft, setDraft] = useState<HasBledDraft>(() =>
    confirmAbsentHasBledFactors(createEmptyHasBledDraft()),
  );
  const input = useMemo(() => buildHasBledInput(draft), [draft]);
  const confirmedInput = hasConfirmedDefaults ? input : null;
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateHasBled, confirmedInput);
  const focusAfterConfirmation = useFocusAfterConfirmation(confirmedInput, evaluation !== null);
  const result: HasBledResult | null = evaluation?.ok ? evaluation.value : null;
  const scoreBands = useLeanScoreBands(meta.id);
  const firstBand = scoreBands[0];
  const highBand = scoreBands.at(-1);
  const scaleMaximum = highBand?.max;
  const activeBand = scoreBands.find((band) => band.key === result?.riskLevel);
  const riskBadge =
    activeBand && highBand ? (
      activeBand === firstBand ? (
        `${activeBand.min} fatores`
      ) : activeBand === highBand ? (
        <>
          {highBand.label} (≥{highBand.min})
        </>
      ) : (
        `Abaixo de ${highBand.min}`
      )
    ) : undefined;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;
  const reviewItems = hasBledReview(draft);
  const reviewState = result
    ? "current"
    : failureReason
      ? "invalid"
      : confirmedInput !== null
        ? "calculating"
        : input === null
          ? "incomplete"
          : "awaiting-confirmation";
  const copyText = result ? hasBledCopy(meta, draft, result) : "";

  return (
    <CalculatorCanvas data-local-calculator>
      <CalculatorGrid variant="two">
        <section>
          <CalculatorStack>
            <CalculatorFormStatus
              state={reviewState}
              items={reviewItems}
              message={failureReason ?? undefined}
            />
            <CalculatorResultNavigation state={reviewState} resultId="has-bled-result" />
            <CalculatorPanel
              title="Fatores de Risco"
              badge={
                !hasConfirmedDefaults
                  ? "Rascunho não confirmado"
                  : `${Object.values(draft).filter((value) => value !== null).length} de ${Object.keys(draft).length} fatores confirmados`
              }
              subtitle="Revise as respostas e confirme os fatores para estimar risco hemorrágico."
            >
              <CalculatorStack>
                {GROUPED_ITEMS.map((group) => (
                  <CalculatorField key={group.title} legend={group.title} as="fieldset">
                    <CalculatorStack>
                      {group.items.map((item) => (
                        <CalculatorBooleanChoice
                          key={item.key}
                          id={`has-bled-${item.key}`}
                          value={draft[item.key]}
                          onChange={(value) =>
                            setDraft((previous) => ({ ...previous, [item.key]: value }))
                          }
                          label={item.label}
                          description={item.detail}
                          tone="rose"
                        />
                      ))}
                    </CalculatorStack>
                  </CalculatorField>
                ))}

                {!hasConfirmedDefaults ? (
                  <>
                    <CalculatorNote tone="neutral">
                      As respostas “Não” são um rascunho. Revise os critérios e confirme para ver o
                      resultado.
                    </CalculatorNote>
                    <CalculatorActionButton
                      fullWidth
                      disabled={input === null}
                      onClick={(event) => {
                        if (input === null) return;
                        focusAfterConfirmation(
                          event.currentTarget.closest("[data-calculator-instance]"),
                          input,
                        );
                        setHasConfirmedDefaults(true);
                      }}
                    >
                      Confirmar respostas
                    </CalculatorActionButton>
                  </>
                ) : null}

                <CalculatorActionButton
                  fullWidth
                  onClick={(event) => {
                    setDraft(createEmptyHasBledDraft());
                    setHasConfirmedDefaults(true);
                    caseState?.clearEdited();
                    const canvas =
                      event.currentTarget.closest<HTMLElement>("[data-local-calculator]");
                    requestAnimationFrame(() => focusCalculatorInput(canvas));
                  }}
                >
                  Limpar
                </CalculatorActionButton>
              </CalculatorStack>
            </CalculatorPanel>
          </CalculatorStack>
        </section>

        <section className="lg:sticky lg:top-4">
          <CalculatorStack>
            {result ? (
              <>
                <div id="has-bled-result" tabIndex={-1}>
                  <CalculatorResult
                    actions={
                      <CopyButton text={copyText} feedbackKey={copyText} label="Copiar resultado" />
                    }
                    title="HAS-BLED"
                    tone={activeBand?.tone ?? "neutral"}
                    value={<span data-testid="has-bled-score">{result.score}</span>}
                    inputs={hasBledInputs(draft)}
                    summary={result.interpretation.summary}
                    recommendations={result.interpretation.recommendations}
                    badge={riskBadge}
                  >
                    {firstBand && scaleMaximum != null && (
                      <CalculatorScoreScale
                        ariaLabel="Escala visual do HAS-BLED"
                        value={result.score}
                        min={firstBand.min}
                        max={scaleMaximum}
                        bands={scoreBands.map((band) =>
                          band === highBand ? { ...band, max: null } : band,
                        )}
                        valueLabel={`${result.score}/${scaleMaximum}`}
                      />
                    )}
                  </CalculatorResult>
                </div>

                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  <CalculatorMetricCard label="Faixa" value={result.interpretation.summary} />
                  <CalculatorMetricCard
                    label="Risco anual estimado"
                    value={result.annualBleedingRisk}
                    tone="rose"
                  />
                </div>

                <CalculatorPanel title="Fatores positivos">
                  <div>
                    {result.contributingFactors.length > 0 ? (
                      <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-clinical-muted">
                        {result.contributingFactors.map((factor) => (
                          <li key={factor}>{factor}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-sm text-clinical-muted">Nenhum fator selecionado.</p>
                    )}
                  </div>
                </CalculatorPanel>

                {result.interpretation.warnings.map((warning) => (
                  <CalculatorNote
                    key={warning.message}
                    title="Nota clínica"
                    tone={
                      warning.level === "danger"
                        ? "danger"
                        : warning.level === "caution"
                          ? "warning"
                          : "info"
                    }
                  >
                    {warning.message}
                  </CalculatorNote>
                ))}
              </>
            ) : failureReason ? (
              <CalculatorNote role="alert" aria-label="Entradas inválidas" tone="danger">
                {failureReason}
              </CalculatorNote>
            ) : reviewState === "calculating" ? (
              isLoading && (
                <CalculatorNote tone="neutral">
                  <output aria-label="Calculando resultado" aria-busy="true">
                    Calculando no núcleo clínico local…
                  </output>
                </CalculatorNote>
              )
            ) : (
              <CalculatorNote aria-label="Dados incompletos" tone="neutral">
                Confirme explicitamente os fatores ausentes antes de calcular.
              </CalculatorNote>
            )}
          </CalculatorStack>
        </section>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;
