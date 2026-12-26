import { Option, Schema, Struct } from "effect";
import { useProposalInputs } from "../../../../../shared/components/calculator/proposalInputContext";
import * as React from "react";
import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorActionButton,
  CalculatorField,
  CalculatorGrid,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorOptionButton,
  CalculatorPanel,
  CalculatorResult,
  CalculatorScoreScale,
  CalculatorStack,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useCalculatorCaseState,
  useLeanDescriptor,
  CalculatorLoadingInline,
} from "../../../../../shared/components/calculator/index";

import { CURRENT_GUIDELINE_NOTE, getHeartPresentation, LIMITATIONS, SCORE_GROUPS } from "./content";
import { evaluateHeartScore } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/calculate";
import { buildHeartScoreInput, createEmptyHeartScoreDraft, type HeartScoreDraft } from "./draft";
import {
  heartScoreInputSchema,
  type HeartScoreInput,
} from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/schema";
import { focusCalculatorInput } from "../../../../../shared/components/calculator/calculatorFocus";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { formatHeartResultCopy } from "./resultCopy";
import { heartReviewItems } from "./formStatus";

type ScoreField = keyof HeartScoreInput;

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const caseState = useCalculatorCaseState();
  const proposalInputs = useProposalInputs(meta.id);
  const [draft, setDraft] = useState<HeartScoreDraft>(() => {
    const parsed = Schema.decodeUnknownOption(
      heartScoreInputSchema.mapFields(Struct.map(Schema.optional)),
    )(proposalInputs);
    if (!Option.isSome(parsed)) return createEmptyHeartScoreDraft();
    const { value: data } = parsed;
    return {
      history: data.history ?? null,
      ecg: data.ecg ?? null,
      age: data.age ?? null,
      riskFactors: data.riskFactors ?? null,
      troponin: data.troponin ?? null,
    };
  });
  const input = useMemo(() => buildHeartScoreInput(draft), [draft]);
  const presentationDescriptor = useLeanDescriptor(getHeartPresentation, meta.id);
  const presentation = presentationDescriptor.data;
  const isPresentationFailed = presentationDescriptor.status === "failed";

  const {
    evaluation,
    isLoading,
    isRuntimeError: isEvaluationRuntimeError,
    retry: retryEvaluation,
  } = useAsyncClinicalEvaluation(evaluateHeartScore, input);
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;
  const band = result && presentation?.bands.find((candidate) => candidate.key === result.riskBand);
  const reviewItems = heartReviewItems(draft);
  const reviewState = result
    ? "current"
    : failureReason
      ? "invalid"
      : input
        ? "calculating"
        : "incomplete";
  const selectedInputs =
    presentation?.groups.map((group) => ({
      label: group.title,
      value: group.options.find((option) => option.value === draft[group.key])?.label ?? "",
    })) ?? [];
  const copyText =
    result && band
      ? formatHeartResultCopy({
          name: meta.name,
          version: meta.version,
          results: [
            { label: "HEART Score", value: String(result.score) },
            { label: "Faixa", value: band.range },
            { label: "Risco de MACE", value: band.maceRisk },
            { label: "Interpretação", value: band.label },
          ],
          inputs: selectedInputs,
          interpretation: result.interpretation,
          references: meta.references,
        })
      : null;

  const updateField = (field: ScoreField, value: HeartScoreInput[ScoreField]) => {
    setDraft((previous) => ({ ...previous, [field]: value }));
  };

  return (
    <CalculatorCanvas>
      <CalculatorGrid variant="aside-main-balanced">
        <section>
          <CalculatorStack>
            <CalculatorPanel
              title="Componentes do HEART Score"
              badge={`${SCORE_GROUPS.filter((group) => draft[group.key] !== null).length} de ${SCORE_GROUPS.length} domínios respondidos`}
              subtitle="Selecione exatamente uma opção de 0, 1 ou 2 pontos para cada domínio clínico."
            />

            {presentation?.groups.map((group) => (
              <div key={group.key} id={`heart-${group.key}`}>
                <CalculatorPanel
                  title={group.title}
                  subtitle={group.subtitle}
                  badge={draft[group.key] === null ? "Pendente" : String(draft[group.key])}
                >
                  {group.helper ? (
                    <p className="mb-3 rounded-xl border border-clinical-border bg-clinical-bg px-3 py-2.5 text-xs leading-relaxed text-clinical-muted">
                      {group.helper}
                    </p>
                  ) : null}

                  <CalculatorField
                    legend={`Pontuação de ${group.shortLabel}`}
                    as="fieldset"
                    action={
                      draft[group.key] !== null ? (
                        <CalculatorActionButton
                          size="sm"
                          aria-label={`Limpar ${group.shortLabel}`}
                          onClick={(event) => {
                            setDraft((previous) => ({ ...previous, [group.key]: null }));
                            focusCalculatorInput(event.currentTarget.closest("fieldset"));
                          }}
                        >
                          Limpar resposta
                        </CalculatorActionButton>
                      ) : undefined
                    }
                  >
                    <div className="grid gap-2 sm:grid-cols-3">
                      {group.options.map((option) => (
                        <CalculatorOptionButton
                          key={`${group.key}-${option.value}`}
                          title={option.label}
                          description={option.detail}
                          badge={`+${option.value}`}
                          tone="sage"
                          selected={draft[group.key] === option.value}
                          onClick={() => updateField(group.key, option.value)}
                        />
                      ))}
                    </div>
                  </CalculatorField>
                </CalculatorPanel>
              </div>
            ))}

            {presentation ? (
              <CalculatorActionButton
                fullWidth
                onClick={() => {
                  setDraft(createEmptyHeartScoreDraft());
                  caseState?.clearEdited();
                }}
              >
                Limpar
              </CalculatorActionButton>
            ) : isPresentationFailed ? (
              <CalculatorNote tone="danger">
                <CalculatorStack space="compact">
                  <span role="alert">Não foi possível carregar as opções do HEART Score.</span>
                  <CalculatorActionButton onClick={presentationDescriptor.retry}>
                    Tentar novamente
                  </CalculatorActionButton>
                </CalculatorStack>
              </CalculatorNote>
            ) : (
              <CalculatorNote tone="neutral">
                <CalculatorLoadingInline>Carregando opções…</CalculatorLoadingInline>
              </CalculatorNote>
            )}
          </CalculatorStack>
        </section>

        <section id="heart-result" tabIndex={-1}>
          <CalculatorStack>
            {presentation && (
              <CalculatorFormStatus
                state={reviewState}
                items={reviewItems}
                message={failureReason ?? undefined}
              />
            )}
            <CalculatorResultNavigation
              state={reviewState}
              resultId="heart-result"
              onReview={() =>
                document
                  .getElementById("heart-history")
                  ?.querySelector<HTMLElement>("button")
                  ?.focus()
              }
            />
            {result && presentation && band ? (
              <>
                <CalculatorResult
                  actions={
                    copyText ? (
                      <CopyButton text={copyText} feedbackKey={copyText} label="Copiar resultado" />
                    ) : undefined
                  }
                  title="HEART Score"
                  tone={band.tone}
                  value={<span data-testid="heart-score-total">{result.score}</span>}
                  inputs={selectedInputs}
                  recommendations={result.interpretation.recommendations}
                  badge={<span data-testid="heart-score-risk">{band.label}</span>}
                >
                  <CalculatorScoreScale
                    ariaLabel="Escala visual do HEART Score"
                    value={result.score}
                    min={presentation.min}
                    max={presentation.max}
                    bands={presentation.bands}
                    valueLabel={`${result.score}/${presentation.max}`}
                  />
                </CalculatorResult>

                <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                  <CalculatorMetricCard label="Faixa" value={band.range} />
                  <CalculatorMetricCard label="Risco de MACE" value={band.maceRisk} tone="rose" />
                  <CalculatorMetricCard label="Interpretação" value={band.label} />
                </div>

                <CalculatorPanel
                  title="Breakdown por componente"
                  subtitle="Contribuição de cada domínio para o score final."
                >
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
                    {SCORE_GROUPS.map((group) => (
                      <CalculatorMetricCard
                        key={group.key}
                        label={group.shortLabel}
                        value={result.components[group.key]}
                      />
                    ))}
                  </div>
                </CalculatorPanel>

                <CalculatorNote title="Notas clínicas" tone="warning">
                  <ul className="list-inside list-disc space-y-1">
                    {result.interpretation.warnings.map((warning) => (
                      <li key={warning.message}>{warning.message}</li>
                    ))}
                  </ul>
                </CalculatorNote>
              </>
            ) : failureReason ? (
              <CalculatorNote
                role="alert"
                aria-label={isEvaluationRuntimeError ? "Erro ao calcular" : "Entradas inválidas"}
                tone="danger"
              >
                <CalculatorStack space="compact">
                  <span>{failureReason}</span>
                  {isEvaluationRuntimeError ? (
                    <CalculatorActionButton onClick={retryEvaluation}>
                      Tentar novamente
                    </CalculatorActionButton>
                  ) : null}
                </CalculatorStack>
              </CalculatorNote>
            ) : isLoading ? (
              <CalculatorNote tone="neutral">
                <output>Calculando HEART Score…</output>
              </CalculatorNote>
            ) : input === null && !isPresentationFailed ? (
              <CalculatorNote aria-label="Dados incompletos" tone="neutral">
                Selecione explicitamente uma opção para cada domínio antes de calcular.
              </CalculatorNote>
            ) : null}

            <CalculatorNote title="Limitações" tone="danger">
              <details>
                <summary className="min-h-10 cursor-pointer py-1 font-medium">
                  Ver limitações ({LIMITATIONS.length})
                </summary>
                <ul className="list-inside list-disc space-y-1">
                  {LIMITATIONS.map((limitation) => (
                    <li key={limitation}>{limitation}</li>
                  ))}
                </ul>
              </details>
            </CalculatorNote>

            <CalculatorNote title="SBC 2025: aplicação do escore" tone="info">
              {CURRENT_GUIDELINE_NOTE}
            </CalculatorNote>
          </CalculatorStack>
        </section>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;
