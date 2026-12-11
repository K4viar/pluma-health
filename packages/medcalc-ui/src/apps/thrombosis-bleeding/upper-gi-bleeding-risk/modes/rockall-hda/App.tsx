import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorField,
  CalculatorGrid,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorPanel,
  CalculatorResult,
  CalculatorSegmentedControl,
  CalculatorStack,
  calculatorSelectClassName,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
} from "../../../../../shared/components/calculator/index";

import { evaluateRockall } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/rockall-hda/calculate";
import {
  buildRockallInput,
  INITIAL_ROCKALL_FORM,
  ROCKALL_OPTIONS,
  type RockallFormInput,
} from "./form";
import type * as React from "react";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { getRockallReview } from "./resultCopy";

interface RockallSelectProps<T extends string> {
  id: string;
  label: string;
  value: T | "";
  options: readonly { value: T; label: string }[];
  onChange: (value: T | "") => void;
}

function RockallSelect<T extends string>({
  id,
  label,
  onChange,
  options,
  value,
}: RockallSelectProps<T>) {
  return (
    <CalculatorField label={label} htmlFor={id}>
      <select
        id={id}
        className={calculatorSelectClassName}
        value={value}
        onChange={(event) => {
          const selected = event.target.value;
          if (selected === "") onChange("");
          else {
            const option = options.find((entry) => entry.value === selected);
            if (option) onChange(option.value);
          }
        }}
      >
        <option value="">Selecione...</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </CalculatorField>
  );
}

export default function App({ meta }: CalculatorAppProps) {
  const [form, setForm] = useState<RockallFormInput>(INITIAL_ROCKALL_FORM);
  const input = useMemo(() => buildRockallInput(form), [form]);
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateRockall, input);
  const result = evaluation?.ok ? evaluation.value : null;
  const failureReason = evaluation && !evaluation.ok ? evaluation.reason : null;

  const fields: [keyof RockallFormInput, string, string][] = [
    ["age", "Idade", "rockall-age"],
    ["shock", "Choque", "rockall-shock"],
    ["comorbidity", "Comorbidades", "rockall-comorbidity"],
  ];
  if (form.phase === "complete")
    fields.push(
      ["diagnosis", "Diagnóstico endoscópico", "rockall-diagnosis"],
      ["stigmata", "Estigmas de sangramento recente", "rockall-stigmata"],
    );
  const items: React.ComponentProps<typeof CalculatorFormStatus>["items"] = [
    ...(form.adultStatus === ""
      ? [
          {
            controlId: "rockall-adult",
            label: "Confirmação de paciente adulto",
            kind: "missing" as const,
          },
        ]
      : form.adultStatus === "no"
        ? [{ controlId: "rockall-adult", label: "Paciente adulto", kind: "invalid" as const }]
        : []),
    ...fields
      .filter(([field]) => !form[field])
      .map(([, label, controlId]) => ({ controlId, label, kind: "missing" as const })),
  ];
  const state = result
    ? "current"
    : form.adultStatus === "no" || failureReason
      ? "invalid"
      : input
        ? "calculating"
        : "incomplete";
  const review = getRockallReview(form);
  const copyText = result
    ? formatClinicalResultCopy({
        name: `Rockall ${result.phase === "pre-endoscopy" ? "pré-endoscópico" : "completo"}`,
        version: meta.version,
        results: [
          {
            label: result.title,
            value: String(result.value),
            ...(result.unit ? { unit: result.unit } : {}),
          },
          ...(result.metrics ?? []).map((metric) => ({
            label: metric.label,
            value: String(metric.value),
            ...(metric.unit ? { unit: metric.unit } : {}),
          })),
        ],
        inputs: review,
        interpretation: result.interpretation,
        references: meta.references,
      })
    : "";

  return (
    <CalculatorCanvas>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus
            state={state}
            items={items}
            message={
              failureReason ??
              (form.adultStatus === "no"
                ? "Esta implementação não se aplica a pacientes pediátricos."
                : undefined)
            }
          />
          <CalculatorResultNavigation state={state} resultId="rockall-result" />
          <CalculatorPanel
            title="Domínios Rockall"
            subtitle="Escolha a etapa para não completar dados endoscópicos ainda desconhecidos."
          >
            <CalculatorStack space="compact">
              <CalculatorField label="Etapa da avaliação">
                <CalculatorSegmentedControl
                  aria-label="Etapa do Rockall"
                  tone="info"
                  value={form.phase}
                  onChange={(phase) => setForm((previous) => ({ ...previous, phase }))}
                  items={calculatorSegmentedControlItems}
                />
              </CalculatorField>
              <CalculatorField
                label="Paciente com 18 anos ou mais?"
                helper="Esta implementação é restrita à população adulta."
              >
                <CalculatorSegmentedControl
                  id="rockall-adult"
                  aria-label="Confirmação de paciente adulto"
                  tone="info"
                  allowDeselect
                  optionAlignment="center"
                  value={form.adultStatus}
                  onChange={(adultStatus) =>
                    setForm((previous) => ({ ...previous, adultStatus: adultStatus ?? "" }))
                  }
                  items={calculatorSegmentedControlItems2}
                />
              </CalculatorField>
              <RockallSelect
                id="rockall-age"
                label="Idade"
                value={form.age}
                options={ROCKALL_OPTIONS.age}
                onChange={(age) => setForm((previous) => ({ ...previous, age }))}
              />
              <RockallSelect
                id="rockall-shock"
                label="Choque"
                value={form.shock}
                options={ROCKALL_OPTIONS.shock}
                onChange={(shock) =>
                  setForm((previous) => ({
                    ...previous,
                    shock,
                  }))
                }
              />
              <RockallSelect
                id="rockall-comorbidity"
                label="Comorbidades"
                value={form.comorbidity}
                options={ROCKALL_OPTIONS.comorbidity}
                onChange={(comorbidity) =>
                  setForm((previous) => ({
                    ...previous,
                    comorbidity,
                  }))
                }
              />
              {form.phase === "complete" ? (
                <>
                  <RockallSelect
                    id="rockall-diagnosis"
                    label="Diagnóstico endoscópico"
                    value={form.diagnosis}
                    options={ROCKALL_OPTIONS.diagnosis}
                    onChange={(diagnosis) =>
                      setForm((previous) => ({
                        ...previous,
                        diagnosis,
                      }))
                    }
                  />
                  <RockallSelect
                    id="rockall-stigmata"
                    label="Estigmas de sangramento recente"
                    value={form.stigmata}
                    options={ROCKALL_OPTIONS.stigmata}
                    onChange={(stigmata) =>
                      setForm((previous) => ({
                        ...previous,
                        stigmata,
                      }))
                    }
                  />
                </>
              ) : null}
            </CalculatorStack>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4">
          {result ? (
            <CalculatorResult
              id="rockall-result"
              actions={
                <CopyButton text={copyText} feedbackKey={copyText} label="Copiar resultado" />
              }
              title={result.title}
              value={result.value}
              unit={result.unit}
              tone={result.tone}
              badge={result.phase === "pre-endoscopy" ? "Pré-endoscópico" : "Completo"}
              summary={result.interpretation.summary}
              recommendations={result.interpretation.recommendations}
              inputs={review}
            >
              {result.metrics?.length ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {result.metrics.map((metric) => (
                    <CalculatorMetricCard
                      key={`${metric.label}-${metric.value}`}
                      label={metric.label}
                      value={`${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`}
                    />
                  ))}
                </div>
              ) : null}
              {result.breakdown?.length ? (
                <>
                  <dl className="mt-3 grid gap-2 sm:hidden">
                    {result.breakdown.map((item) => (
                      <div
                        key={item.label}
                        className="rounded-lg border border-clinical-border px-3 py-2"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <dt className="font-semibold text-clinical-text">{item.label}</dt>
                          <dd className="shrink-0 font-bold text-clinical-text">
                            {item.points} pt
                          </dd>
                        </div>
                        <dd className="mt-1 text-clinical-muted">{item.value}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="mt-3 hidden overflow-hidden rounded-md border border-clinical-border sm:block">
                    <table className="w-full text-left text-xs">
                      <tbody className="divide-y divide-clinical-border">
                        {result.breakdown.map((item) => (
                          <tr key={item.label}>
                            <th className="px-3 py-2 font-semibold text-clinical-text">
                              {item.label}
                            </th>
                            <td className="px-3 py-2 text-clinical-muted">{item.value}</td>
                            <td className="px-3 py-2 text-right font-bold text-clinical-text">
                              {item.points}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
              {result.interpretation.warnings.map((warning) => (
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
          ) : form.adultStatus === "no" ? (
            <CalculatorNote tone="warning">
              Esta implementação do Rockall não se aplica a pacientes pediátricos.
            </CalculatorNote>
          ) : failureReason ? (
            <CalculatorNote tone="danger">{failureReason}</CalculatorNote>
          ) : state === "calculating" ? (
            isLoading && (
              <CalculatorNote tone="neutral">
                <output aria-label="Calculando resultado" aria-busy="true">
                  Calculando no núcleo clínico local…
                </output>
              </CalculatorNote>
            )
          ) : (
            <CalculatorNote tone="neutral">
              Preencha os domínios disponíveis para calcular a etapa selecionada.
            </CalculatorNote>
          )}
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
}

const calculatorSegmentedControlItems = [
  { value: "pre-endoscopy", label: "Antes da endoscopia" },
  { value: "complete", label: "Após endoscopia" },
] as const;
const calculatorSegmentedControlItems2 = [
  { value: "yes", label: "Sim" },
  { value: "no", label: "Não" },
] as const;
