import { Option, Schema, Struct } from "effect";
import { useProposalInputs } from "../../../../../shared/components/calculator/proposalInputContext";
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
  CalculatorSegmentedControl,
  CalculatorStack,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useCalculatorCaseState,
  useLeanDescriptor,
} from "../../../../../shared/components/calculator/index";

import {
  AGE_GROUP_OPTIONS,
  getChadsDisplay,
  FACTOR_LABELS,
  HISTORICAL_CONTEXT_NOTE,
  RISK_FACTOR_ITEMS,
  RISK_LEVEL_LABELS,
  SEX_OPTIONS,
} from "./content";
import { evaluateChadsVasc } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/calculate";
import {
  buildChadsVascInput,
  confirmAbsentChadsVascFactors,
  createEmptyChadsVascDraft,
  type ChadsVascDraft,
} from "./draft";
import {
  chadsVascInputSchema,
  type ChadsVascInput,
  type ChadsVascResult,
} from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/schema";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { chadsCopy, chadsReview } from "./presentation";
import { CalculatorBooleanChoice } from "../../../../../shared/components/calculator/CalculatorBooleanChoice";
import { useFocusAfterConfirmation } from "../../../../../shared/components/calculator/calculatorFocus";

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const caseState = useCalculatorCaseState();
  const proposalInputs = useProposalInputs(meta.id);
  const [hasConfirmedDefaults, setHasConfirmedDefaults] = useState(false);
  const [draft, setDraft] = useState<ChadsVascDraft>(() => {
    const draftLocal = createEmptyChadsVascDraft();
    if (!proposalInputs) return confirmAbsentChadsVascFactors(draftLocal);
    const parsed = Schema.decodeUnknownOption(
      chadsVascInputSchema.mapFields(Struct.map(Schema.optional)),
    )(proposalInputs);
    if (!Option.isSome(parsed)) return draftLocal;
    const { value: data } = parsed;
    return {
      congestiveHeartFailure: data.congestiveHeartFailure ?? null,
      hypertension: data.hypertension ?? null,
      ageGroup: data.ageGroup ?? null,
      diabetes: data.diabetes ?? null,
      vascularDisease: data.vascularDisease ?? null,
      strokeTia: data.strokeTia ?? null,
      sex: data.sex ?? null,
    };
  });
  const input = useMemo(() => buildChadsVascInput(draft), [draft]);
  const confirmedInput = hasConfirmedDefaults ? input : null;
  const {
    evaluation,
    isLoading,
    isRuntimeError: isEvaluationRuntimeError,
    retry: retryEvaluation,
  } = useAsyncClinicalEvaluation(evaluateChadsVasc, confirmedInput);
  const focusAfterConfirmation = useFocusAfterConfirmation(confirmedInput, evaluation !== null);
  const result: ChadsVascResult | null = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;

  const updateField = <TKey extends keyof ChadsVascInput>(
    field: TKey,
    value: ChadsVascInput[TKey],
  ) => {
    setDraft((previous) => ({ ...previous, [field]: value }));
  };
  const displayDescriptor = useLeanDescriptor(getChadsDisplay, meta.id);
  const display = displayDescriptor.data;
  const resultTone =
    display?.bands.find((band) => band.key === result?.riskLevel)?.tone ?? "neutral";

  const reviewItems = chadsReview(draft);
  const reviewState = result
    ? "current"
    : failureReason
      ? "invalid"
      : confirmedInput !== null
        ? "calculating"
        : input === null
          ? "incomplete"
          : "awaiting-confirmation";
  const copyText = result ? chadsCopy(meta, draft, result) : "";

  return (
    <CalculatorCanvas data-local-calculator>
      <CalculatorGrid variant="two">
        <CalculatorStack>
          <CalculatorFormStatus
            state={reviewState}
            items={reviewItems}
            message={failureReason ?? undefined}
          />

          <CalculatorResultNavigation state={reviewState} resultId="chads-result" />
          <CalculatorPanel
            title="Fatores do CHA₂DS₂-VA"
            badge={
              !hasConfirmedDefaults
                ? "Rascunho não confirmado"
                : `${RISK_FACTOR_ITEMS.filter((item) => draft[item.key] !== null).length} de ${RISK_FACTOR_ITEMS.length} fatores confirmados`
            }
            subtitle="A recomendação segue a Diretriz Brasileira de Fibrilação Atrial 2025; o CHA₂DS₂-VASc é apenas histórico."
          >
            <CalculatorStack space="comfortable">
              <CalculatorField legend="Faixa Etária" as="fieldset">
                <CalculatorSegmentedControl
                  tone="periwinkle"
                  id="chads-age"
                  value={draft.ageGroup}
                  onChange={(value) => updateField("ageGroup", value)}
                  items={AGE_GROUP_OPTIONS.map((option) => ({
                    value: option.value,
                    label: (
                      <span className="flex items-center justify-between gap-2">
                        <span>{option.label}</span>
                        <span className="text-[10px] opacity-80">
                          {display?.ageBadges[option.value]}
                        </span>
                      </span>
                    ),
                  }))}
                />
              </CalculatorField>

              <CalculatorField legend="Sexo (somente para VASc histórico)" as="fieldset">
                <CalculatorSegmentedControl
                  tone="periwinkle"
                  id="chads-sex"
                  value={draft.sex}
                  onChange={(value) => updateField("sex", value)}
                  items={SEX_OPTIONS.map((option) => ({
                    value: option.value,
                    label: (
                      <span className="flex items-center justify-between gap-2">
                        <span>{option.label}</span>
                        <span className="text-[10px] opacity-80">
                          {display?.sexBadges[option.value]}
                        </span>
                      </span>
                    ),
                  }))}
                />
              </CalculatorField>

              <CalculatorField legend="Fatores adicionais" as="fieldset">
                <CalculatorStack>
                  {RISK_FACTOR_ITEMS.map((item) => (
                    <CalculatorBooleanChoice
                      key={item.key}
                      id={`chads-${item.key}`}
                      value={draft[item.key]}
                      onChange={(value) =>
                        setDraft((previous) => ({ ...previous, [item.key]: value }))
                      }
                      label={item.label}
                      description={item.detail}
                      tone="periwinkle"
                    />
                  ))}
                </CalculatorStack>
              </CalculatorField>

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
                  setDraft(createEmptyChadsVascDraft());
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

        <CalculatorStack>
          {displayDescriptor.status === "failed" ? (
            <CalculatorNote tone="warning">
              <CalculatorStack space="compact">
                <span role="alert">Não foi possível carregar as faixas visuais do CHA₂DS₂-VA.</span>
                <CalculatorActionButton size="sm" onClick={displayDescriptor.retry}>
                  Tentar novamente
                </CalculatorActionButton>
              </CalculatorStack>
            </CalculatorNote>
          ) : null}
          {result ? (
            <>
              <div id="chads-result" tabIndex={-1}>
                <CalculatorResult
                  actions={
                    <CopyButton text={copyText} feedbackKey={copyText} label="Copiar resultado" />
                  }
                  title="CHA₂DS₂-VA • SBC 2025"
                  tone={resultTone}
                  inputs={[
                    {
                      label: "Idade",
                      value:
                        AGE_GROUP_OPTIONS.find((option) => option.value === draft.ageGroup)
                          ?.label ?? "",
                    },
                    {
                      label: "Sexo",
                      value: SEX_OPTIONS.find((option) => option.value === draft.sex)?.label ?? "",
                    },
                    ...RISK_FACTOR_ITEMS.map((item) => ({
                      label: item.label,
                      value: draft[item.key] ? "Sim" : "Não",
                    })),
                  ]}
                  value={<span data-testid="chads-va-score">{result.cha2ds2VaScore}</span>}
                  summary={result.interpretation.summary}
                  recommendations={result.interpretation.recommendations}
                  badge={
                    <span data-testid="chads-vasc-risk">{RISK_LEVEL_LABELS[result.riskLevel]}</span>
                  }
                >
                  {display && (
                    <CalculatorScoreScale
                      ariaLabel="Escala visual do CHA2DS2-VA"
                      value={result.cha2ds2VaScore}
                      min={display.min}
                      max={display.max}
                      bands={display.bands}
                      valueLabel={`${result.cha2ds2VaScore}/${display.max}`}
                    />
                  )}
                </CalculatorResult>
              </div>

              <CalculatorPanel
                title="Contexto histórico CHA₂DS₂-VASc"
                subtitle={HISTORICAL_CONTEXT_NOTE}
              >
                <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                  <CalculatorMetricCard
                    label="VASc histórico"
                    value={`${result.score}/9`}
                    tone="neutral"
                  />

                  <CalculatorMetricCard
                    label="AVC isquêmico (coorte histórica)"
                    value={`${result.strokeRisk}%`}
                    tone="periwinkle"
                  />

                  <CalculatorMetricCard
                    label="AVC/TIA/Embolia (coorte histórica)"
                    value={`${result.thromboembolismRisk}%`}
                    tone="periwinkle"
                  />
                </div>
              </CalculatorPanel>

              <CalculatorPanel
                title="Fatores positivos no CHA₂DS₂-VA"
                subtitle="Sexo não integra o escore usado para a decisão atual."
              >
                {result.cha2ds2VaActiveFactorKeys.length > 0 ? (
                  <ul className="list-inside list-disc space-y-1 text-sm text-clinical-muted">
                    {result.cha2ds2VaActiveFactorKeys.map((factorKey) => (
                      <li key={factorKey}>{FACTOR_LABELS[factorKey]}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-clinical-muted">Nenhum fator pontuante presente.</p>
                )}
                {display && (
                  <p className="mt-3 rounded-xl border border-clinical-border bg-clinical-bg px-3 py-2.5 text-xs leading-relaxed text-clinical-muted">
                    {display.guide.map((item, index) => (
                      <React.Fragment key={item.key}>
                        {index > 0 ? " " : ""}
                        <strong>{item.range}:</strong> {item.advice}
                      </React.Fragment>
                    ))}
                  </p>
                )}
              </CalculatorPanel>

              <CalculatorNote title="Nota clínica" tone="warning">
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
              Selecione faixa etária e sexo e confirme explicitamente os fatores ausentes.
            </CalculatorNote>
          )}
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
};

export default App;
