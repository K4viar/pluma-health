import * as React from "react";
import { useMemo, useRef, useState } from "react";
import { AlertCircle, Eye, ImageIcon, Type } from "lucide-react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  useFormFieldErrors,
  CalculatorField,
  CalculatorGrid,
  CalculatorNote,
  CalculatorOptionButton,
  CalculatorPanel,
  CalculatorResult,
  CalculatorScoreScale,
  CalculatorStack,
  calculatorInputClassName,
  calculatorInsetClassName,
  cx,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useCalculatorCaseState,
  useLeanScoreBands,
} from "../../../shared/components/calculator/index";

import {
  NIHSS_SECTIONS,
  type NihssAssessment,
} from "@pluma/medcalc-presentation/instruments/nihss";
import { NIHSS_STIMULUS_ACTIONS } from "./content";
import { evaluateNihss } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/calculate";
import { parseNihssForm, INITIAL_NIHSS_FORM, type NihssFormAssessment } from "./form";
import PatientMode, { type StimulusType } from "./PatientMode";
import type { NihssResult } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/schema";
import { NIHSS_SCORE_ITEM_IDS } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/schema";
import type { NihssScore } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/types";
import { CalculatorClearSelectionButton } from "../../../shared/components/calculator/CalculatorClearSelectionButton";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../shared/components/ui/CopyButton";
import { getNihssReviewItems } from "./presentation";

function getItemOptionTestId(itemId: keyof NihssAssessment, value: NihssScore): string | undefined {
  if (itemId === "item5a" || itemId === "item5b" || itemId === "item6a" || itemId === "item6b") {
    return `nihss-${itemId}-score-${typeof value === "number" ? value : "untestable"}`;
  }

  return undefined;
}

const App: React.FC<CalculatorAppProps> = ({ meta }) => {
  const caseState = useCalculatorCaseState();
  const [assessment, setAssessment] = useState<NihssFormAssessment>(INITIAL_NIHSS_FORM);
  const [isLimitationsExpanded, setIsLimitationsExpanded] = useState(false);
  const [activeStimulus, setActiveStimulus] = useState<StimulusType | null>(null);
  const patientModeTriggerRef = useRef<HTMLButtonElement | null>(null);

  const parsed = useMemo(() => parseNihssForm(assessment), [assessment]);
  const { fieldProps, resetTouchedFields, showAllFieldErrors } = useFormFieldErrors(
    parsed.fieldErrors,
  );
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateNihss, parsed.input);
  const result: NihssResult | null = evaluation?.ok ? evaluation.value : null;
  const failureReason =
    evaluation && !evaluation.ok
      ? evaluation.reason
      : parsed.input
        ? null
        : (parsed.fieldErrors["untestableJustification"] ??
          "Pontue todos os itens do NIHSS para calcular o total.");
  const scoreBands = useLeanScoreBands(meta.id);
  const scaleMaximum = scoreBands.at(-1)?.max;
  const reviewState = result
    ? "current"
    : isLoading
      ? "calculating"
      : parsed.status === "invalid" || evaluation?.ok === false
        ? "invalid"
        : "incomplete";
  const hasUntestableItems = NIHSS_SCORE_ITEM_IDS.some((item) => assessment[item] === "UNTESTABLE");
  const inputReviewItems =
    result && parsed.input
      ? [
          ...NIHSS_SECTIONS.flatMap((section) =>
            section.items.map((item) => {
              const value = parsed.input?.[item.id];
              const option = item.options.find((candidate) => candidate.value === value);
              return {
                label: item.label,
                value: typeof option?.label === "string" ? option.label : String(value),
              };
            }),
          ),
          ...(hasUntestableItems && assessment.untestableJustification.trim()
            ? [
                {
                  label: "Justificativa clínica para item não testável",
                  value: assessment.untestableJustification,
                },
              ]
            : []),
        ]
      : undefined;

  const reviewItems = getNihssReviewItems(assessment);
  const copyText = result
    ? formatClinicalResultCopy({
        name: "NIH Stroke Scale",
        version: meta.version,
        results: [
          {
            label: "Total",
            value:
              result.totalScore === null
                ? "Não emitido — item não testável"
                : String(result.totalScore),
          },
          { label: "Classificação", value: result.severity },
          {
            label: "Treinamento",
            value:
              "a aplicação requer treinamento específico para garantir a reprodutibilidade dos resultados.",
          },
          {
            label: "Circulação posterior",
            value:
              "o NIHSS pode subestimar a gravidade de AVCs vertebrobasilares ou de circulação posterior.",
          },
          {
            label: "Decisão clínica",
            value:
              "o NIHSS isolado não é o único critério para trombólise, trombectomia ou outras condutas.",
          },
          ...result.guidanceNotes.map((note) => ({ label: "Orientação", value: note })),
        ],
        inputs: inputReviewItems ?? [],
        interpretation: result.interpretation,
        references: meta.references,
      })
    : "";

  const updateItem = (itemId: keyof NihssAssessment, value: NihssScore) => {
    setAssessment((prev) => ({ ...prev, [itemId]: value }));
  };

  const severityTone = result?.severityBand
    ? (scoreBands.find((band) => band.key === result.severityBand)?.tone ?? "neutral")
    : result
      ? "warning"
      : "neutral";

  const infoPanels = (
    <CalculatorStack>
      <CalculatorPanel
        title="Limitações e Cautelas"
        subtitle="Use o escore como apoio estruturado, nunca como decisão isolada."
        tone="warning"
        actions={
          <CalculatorActionButton
            size="sm"
            tone="warning"
            variant="primary"
            onClick={() => setIsLimitationsExpanded((current) => !current)}
            aria-expanded={isLimitationsExpanded}
          >
            {isLimitationsExpanded ? "Ocultar" : "Expandir"}
          </CalculatorActionButton>
        }
      >
        {isLimitationsExpanded ? (
          <div className="space-y-3 text-sm leading-relaxed text-clinical-text">
            <p>
              <strong>Treinamento:</strong> a aplicação requer treinamento específico para garantir
              a reprodutibilidade dos resultados.
            </p>
            <p>
              Circulação posterior: o NIHSS pode subestimar a gravidade de AVCs vertebrobasilares ou
              de circulação posterior.
            </p>
            <p>
              <strong>Não testável:</strong> use NT apenas nas circunstâncias previstas pelo
              instrumento e documente a justificativa. Qualquer NT impede a emissão de total ou
              faixa clínica.
            </p>
            <p>
              Estímulos digitais: confirme que o paciente consegue visualizar adequadamente os
              estímulos do Item 9.
            </p>
            <p>
              <strong>Decisão clínica:</strong> o NIHSS isolado não é o único critério para
              trombólise, trombectomia ou outras condutas.
            </p>
          </div>
        ) : (
          <p className="text-sm text-clinical-muted">
            Expanda para revisar limitações, contexto de uso e cautelas de interpretação.
          </p>
        )}
      </CalculatorPanel>
    </CalculatorStack>
  );

  return (
    <>
      <CalculatorCanvas onValidate={showAllFieldErrors} density="compact">
        <CalculatorGrid variant="sidebar-right">
          <CalculatorStack>
            <CalculatorFormStatus
              state={reviewState}
              items={reviewItems}
              message={reviewState === "invalid" ? (failureReason ?? undefined) : undefined}
            />
            <CalculatorResultNavigation state={reviewState} resultId="nihss-result" />
            {NIHSS_SECTIONS.map((section) => (
              <CalculatorPanel
                key={section.title}
                title={section.title}
                subtitle="Selecione uma única resposta por item."
              >
                <CalculatorStack space="comfortable">
                  {section.items.map((item) => (
                    <CalculatorField
                      key={item.id}
                      as="fieldset"
                      legend={item.label}
                      action={
                        assessment[item.id] !== null ? (
                          <CalculatorClearSelectionButton
                            label={item.label}
                            onClear={() =>
                              setAssessment((previous) => ({ ...previous, [item.id]: null }))
                            }
                          />
                        ) : undefined
                      }
                    >
                      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                        {item.options.map((option) => (
                          <CalculatorOptionButton
                            key={`${item.id}-${option.value}`}
                            id={option.value === 0 ? `nihss-${item.id}` : undefined}
                            onClick={() => updateItem(item.id, option.value)}
                            selected={assessment[item.id] === option.value}
                            data-testid={getItemOptionTestId(item.id, option.value)}
                            tone={assessment[item.id] === option.value ? severityTone : "neutral"}
                            title={option.label}
                            className="min-h-11"
                          />
                        ))}
                      </div>

                      {item.id === "item9" ? (
                        <div className={cx(calculatorInsetClassName, "mt-3")}>
                          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end sm:justify-between">
                            <div>
                              <p className="text-[10px] font-black uppercase tracking-[0.18em] text-clinical-muted">
                                Modo paciente
                              </p>
                              <p className="text-sm text-clinical-text">
                                Abra um estímulo por vez. A pontuação permanece visível apenas no
                                modo examinador.
                              </p>
                            </div>
                            <p className="text-xs text-clinical-muted">
                              Use tela cheia para leitura e nomeação.
                            </p>
                          </div>

                          <div className="mt-3 grid gap-2 sm:grid-cols-3">
                            {NIHSS_STIMULUS_ACTIONS.map(({ stimulus, title, caption, icon }) => {
                              const Icon =
                                icon === "eye" ? Eye : icon === "type" ? Type : ImageIcon;
                              return (
                                <CalculatorOptionButton
                                  key={stimulus}
                                  onClick={(event) => {
                                    patientModeTriggerRef.current = event.currentTarget;
                                    setActiveStimulus(stimulus);
                                  }}
                                  tone="info"
                                  title={title}
                                  description={caption}
                                  leading={
                                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-200 bg-white/80 text-cyan-700 dark:border-cyan-900/70 dark:bg-cyan-950/50 dark:text-cyan-200">
                                      <Icon className="h-4 w-4" />
                                    </span>
                                  }
                                  stacked
                                />
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                    </CalculatorField>
                  ))}
                </CalculatorStack>
              </CalculatorPanel>
            ))}

            {hasUntestableItems ? (
              <CalculatorPanel
                title="Justificativa para item não testável"
                subtitle="Obrigatória; descreva a barreira física prevista pelo NIHSS e o item afetado."
                tone="warning"
              >
                <CalculatorField
                  label="Justificativa clínica"
                  htmlFor="nihss-untestable-justification"
                  {...fieldProps("untestableJustification")}
                >
                  <textarea
                    id="nihss-untestable-justification"
                    aria-label="Justificativa clínica para item NIHSS não testável"
                    rows={3}
                    className={calculatorInputClassName}
                    value={assessment.untestableJustification}
                    onChange={(event) =>
                      setAssessment((previous) => ({
                        ...previous,
                        untestableJustification: event.target.value,
                      }))
                    }
                  />
                </CalculatorField>
              </CalculatorPanel>
            ) : null}

            <div className="lg:hidden">{infoPanels}</div>
          </CalculatorStack>

          <CalculatorStack className="lg:sticky lg:top-2">
            <div id="nihss-result" tabIndex={-1}>
              <CalculatorResult
                status={result ? "current" : "incomplete"}
                inputs={inputReviewItems}
                tone={severityTone}
                title="NIH Stroke Scale"
                subtitle={result?.severity ?? "Seleção incompleta"}
                badge={result ? "Atualização imediata" : isLoading ? "Calculando…" : "Pendente"}
                value={result?.totalScore ?? "—"}
                summary={result?.interpretation.summary ?? failureReason}
                {...(result ? { recommendations: result.interpretation.recommendations } : {})}
                actions={
                  result ? (
                    <CopyButton text={copyText} feedbackKey={copyText} label="Copiar NIHSS" />
                  ) : undefined
                }
                footer={
                  result ? (
                    <div>
                      <p className="text-sm font-bold text-clinical-text">
                        {result.scoreCompleteness === "complete"
                          ? `Classificação: ${result.severity}`
                          : "Escore incompleto — total não emitido"}
                      </p>
                    </div>
                  ) : undefined
                }
              >
                {scaleMaximum != null ? (
                  <CalculatorScoreScale
                    ariaLabel="Escala visual do NIH Stroke Scale"
                    value={result?.totalScore ?? null}
                    min={0}
                    max={scaleMaximum}
                    bands={scoreBands}
                    valueLabel={
                      result?.totalScore === null || result?.totalScore === undefined
                        ? undefined
                        : `${result.totalScore}/${scaleMaximum}`
                    }
                    emptyLabel="Total pendente"
                  />
                ) : null}

                {result && result.untestableItems.length > 0 ? (
                  <div className={cx(calculatorInsetClassName, "mt-3")}>
                    <h3 className="text-[10px] font-black uppercase tracking-[0.18em] text-clinical-muted">
                      Itens Não Testáveis
                    </h3>
                    <ul className="mt-2 space-y-1 text-sm text-clinical-text">
                      {result.untestableItems.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {result && result.guidanceNotes.length > 0 ? (
                  <CalculatorStack className="mt-3">
                    {result.guidanceNotes.map((note) => (
                      <CalculatorNote key={note} tone="warning">
                        {note}
                      </CalculatorNote>
                    ))}
                  </CalculatorStack>
                ) : null}

                {result?.interpretation.warnings.map((warning) => (
                  <CalculatorNote
                    key={warning.message}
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
              </CalculatorResult>
            </div>

            <CalculatorPanel
              title="Ações"
              eyebrow="Fluxo"
              tone="neutral"
              actions={calculatorPanelActions}
            >
              <CalculatorActionButton
                fullWidth
                onClick={() => {
                  setAssessment(INITIAL_NIHSS_FORM);
                  resetTouchedFields();
                  caseState?.clearEdited();
                }}
              >
                Limpar Tudo
              </CalculatorActionButton>
            </CalculatorPanel>

            <div className="hidden lg:block">{infoPanels}</div>
          </CalculatorStack>
        </CalculatorGrid>
      </CalculatorCanvas>

      {activeStimulus ? (
        <PatientMode
          stimulus={activeStimulus}
          onClose={() => setActiveStimulus(null)}
          returnFocusTo={patientModeTriggerRef}
        />
      ) : null}
    </>
  );
};

export default App;

const calculatorPanelActions = (
  <AlertCircle className="h-4 w-4 text-clinical-muted" aria-hidden="true" />
);
