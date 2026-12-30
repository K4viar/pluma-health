import { useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import type { ClinicalEvaluateOptions } from "@pluma/medcalc-core/shared/clinical/index";
import { readFormInteger, type SimpleFormState, readFormString } from "@pluma/medcalc-presentation";
import {
  CalculatorCanvas,
  CalculatorActionButton,
  CalculatorField,
  useFormFieldErrors,
  CalculatorGrid,
  CalculatorNote,
  CalculatorNumberInput,
  CalculatorPanel,
  CalculatorResult,
  CalculatorStack,
  calculatorSelectClassName,
  CalculatorFormStatus,
  CalculatorResultNavigation,
  useAsyncClinicalEvaluation,
  useLeanDescriptor,
  type CalculatorReviewState,
  CalculatorLoadingInline,
} from "../../../../../shared/components/calculator/index";

import {
  getPediatricGcsDescriptorSet,
  loadPediatricGcsConfiguration,
} from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/age";
import { evaluatePediatricGcs } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/calculate";
import { PEDIATRIC_GCS_MAX_AGE_MONTHS } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/schema";
import {
  buildPediatricGcsInput,
  changePediatricGcsAge,
  PEDIATRIC_GCS_EYE_OPTIONS,
  PEDIATRIC_GCS_OPTIONS_BY_AGE,
} from "./form";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import CopyButton from "../../../../../shared/components/ui/CopyButton";
import { getPediatricGcsReviewItems } from "./presentation";

const INITIAL_FORM: SimpleFormState = {
  ageMonths: "",
  eye: "",
  verbal: "",
  motor: "",
};

function loadPediatricGcsDescriptor(_calculatorId: string, options?: ClinicalEvaluateOptions) {
  return loadPediatricGcsConfiguration(options);
}

interface SelectFieldProps {
  label: string;
  name: string;
  value: string;
  options: readonly { value: string | number; label: string }[];
  onChange: (name: string, value: string) => void;
}

function SelectField({ label, name, onChange, options, value }: SelectFieldProps) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-bold text-clinical-muted">{label}</span>
      <select
        id={`pediatric-gcs-${name}`}
        name={name}
        value={value}
        onChange={(event) => onChange(name, event.target.value)}
        className={calculatorSelectClassName}
      >
        <option value="" disabled>
          Selecione...
        </option>
        {options.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function App({ meta }: CalculatorAppProps) {
  const [form, setForm] = useState<SimpleFormState>(INITIAL_FORM);
  const configurationDescriptor = useLeanDescriptor(loadPediatricGcsDescriptor, meta.id);
  const loaded = configurationDescriptor.data;
  const classificationNote =
    loaded?.classificationNote ??
    "As faixas de TCE deste modo seguem o protocolo pediátrico HINSG/SESA-ES (2026).";
  const ageMonths = readFormInteger(form, "ageMonths");
  const isAgeValid =
    ageMonths !== null && ageMonths >= 0 && ageMonths <= PEDIATRIC_GCS_MAX_AGE_MONTHS;
  const descriptorSet =
    isAgeValid && loaded ? getPediatricGcsDescriptorSet(ageMonths, loaded.ageGroups) : null;
  const ageOptions = descriptorSet ? PEDIATRIC_GCS_OPTIONS_BY_AGE[descriptorSet] : null;
  const hasInvalidAgeValue =
    typeof form["ageMonths"] === "string" && form["ageMonths"] !== "" && !isAgeValid;
  const { fieldProps, showAllFieldErrors } = useFormFieldErrors({
    ageMonths: hasInvalidAgeValue
      ? `Idade: informe idade inteira entre 0 e ${PEDIATRIC_GCS_MAX_AGE_MONTHS} meses.`
      : undefined,
  });
  const input = useMemo(
    () => (descriptorSet ? buildPediatricGcsInput(form) : null),
    [form, descriptorSet],
  );
  const {
    evaluation,
    isLoading,
    isRuntimeError: isEvaluationRuntimeError,
    retry: retryEvaluation,
  } = useAsyncClinicalEvaluation(evaluatePediatricGcs, input);
  const result = evaluation?.ok ? evaluation.value : null;
  const reviewState: CalculatorReviewState = result
    ? "current"
    : evaluation || hasInvalidAgeValue
      ? "invalid"
      : input
        ? "calculating"
        : "incomplete";

  const reviewItems =
    isAgeValid && !descriptorSet
      ? []
      : getPediatricGcsReviewItems(form, isAgeValid, hasInvalidAgeValue);
  const copyText = result
    ? formatClinicalResultCopy({
        name: "Glasgow Pediátrica",
        version: meta.version,
        results: [
          { label: "Notação", value: result.notation },
          {
            label: "Total",
            value:
              result.score === null
                ? "Não emitido — componente não testável"
                : String(result.score),
          },
          {
            label: "Limitação",
            value:
              "Para menores de 5 anos; a idade seleciona os descritores brasileiros de lactente ou criança.",
          },
          {
            label: "Limitação",
            value: "Não substitui julgamento clínico e avaliação neurológica completa.",
          },
          { label: "Classificação de TCE", value: classificationNote },
        ],
        inputs: [
          { label: "Idade", value: readFormString(form, "ageMonths"), unit: "meses" },
          {
            label: "Abertura ocular",
            value:
              PEDIATRIC_GCS_EYE_OPTIONS.find(
                (option) => String(option.value) === readFormString(form, "eye"),
              )?.label ?? "",
          },
          {
            label: "Resposta verbal pediátrica",
            value:
              ageOptions?.verbal.find(
                (option) => String(option.value) === readFormString(form, "verbal"),
              )?.label ?? "",
          },
          {
            label: "Resposta motora pediátrica",
            value:
              ageOptions?.motor.find(
                (option) => String(option.value) === readFormString(form, "motor"),
              )?.label ?? "",
          },
        ],
        interpretation: result.interpretation,
        references: meta.references,
      })
    : "";

  const updateField = (name: string, value: string) => {
    setForm((previous) => ({ ...previous, [name]: value }));
  };

  const updateAge = (value: string) =>
    setForm((previous) => changePediatricGcsAge(previous, value, loaded?.ageGroups ?? []));

  return (
    <CalculatorCanvas onValidate={showAllFieldErrors}>
      <CalculatorGrid variant="aside-main">
        <CalculatorStack>
          <CalculatorFormStatus state={reviewState} items={reviewItems} />
          <CalculatorResultNavigation state={reviewState} resultId="pediatric-gcs-result" />
          <CalculatorPanel
            title="Componentes pediátricos"
            subtitle="Para menores de 5 anos; a idade seleciona os descritores brasileiros de lactente ou criança."
          >
            <CalculatorStack space="compact">
              <CalculatorField
                label="Idade"
                htmlFor="pediatric-gcs-age-months"
                {...fieldProps("ageMonths")}
              >
                <CalculatorNumberInput
                  id="pediatric-gcs-age-months"
                  aria-label="Idade em meses"
                  name="ageMonths"
                  inputMode="numeric"
                  min={0}
                  max={PEDIATRIC_GCS_MAX_AGE_MONTHS}
                  step={1}
                  unit="meses"
                  value={typeof form["ageMonths"] === "string" ? form["ageMonths"] : ""}
                  onChange={updateAge}
                />
              </CalculatorField>
              <CalculatorNote tone="neutral">{classificationNote}</CalculatorNote>
              {ageOptions ? (
                <>
                  <SelectField
                    label="Abertura ocular"
                    name="eye"
                    value={typeof form["eye"] === "string" ? form["eye"] : ""}
                    options={PEDIATRIC_GCS_EYE_OPTIONS}
                    onChange={updateField}
                  />
                  <SelectField
                    label="Resposta verbal pediátrica"
                    name="verbal"
                    value={typeof form["verbal"] === "string" ? form["verbal"] : ""}
                    options={ageOptions.verbal}
                    onChange={updateField}
                  />
                  <SelectField
                    label="Resposta motora pediátrica"
                    name="motor"
                    value={typeof form["motor"] === "string" ? form["motor"] : ""}
                    options={ageOptions.motor}
                    onChange={updateField}
                  />
                </>
              ) : configurationDescriptor.status === "failed" ? (
                <CalculatorNote tone="warning">
                  <CalculatorStack space="compact">
                    <span role="alert">Não foi possível carregar os descritores pediátricos.</span>
                    <CalculatorActionButton onClick={configurationDescriptor.retry}>
                      Tentar novamente
                    </CalculatorActionButton>
                  </CalculatorStack>
                </CalculatorNote>
              ) : isAgeValid ? (
                <CalculatorNote tone="neutral">
                  <CalculatorLoadingInline>
                    Carregando os descritores pediátricos…
                  </CalculatorLoadingInline>
                </CalculatorNote>
              ) : (
                <CalculatorNote tone="neutral">
                  Informe a idade para exibir os descritores apropriados.
                </CalculatorNote>
              )}
            </CalculatorStack>
          </CalculatorPanel>
        </CalculatorStack>

        <CalculatorStack className="lg:sticky lg:top-4">
          {result ? (
            <div id="pediatric-gcs-result" tabIndex={-1}>
              <CalculatorResult
                actions={
                  <CopyButton
                    text={copyText}
                    feedbackKey={copyText}
                    label="Copiar Glasgow Pediátrica"
                  />
                }
                status="current"
                inputs={[
                  { label: "Idade", value: readFormString(form, "ageMonths"), unit: "meses" },
                  {
                    label: "Abertura ocular",
                    value:
                      PEDIATRIC_GCS_EYE_OPTIONS.find(
                        (option) => String(option.value) === readFormString(form, "eye"),
                      )?.label ?? "",
                  },
                  {
                    label: "Resposta verbal pediátrica",
                    value:
                      ageOptions?.verbal.find(
                        (option) => String(option.value) === readFormString(form, "verbal"),
                      )?.label ?? "",
                  },
                  {
                    label: "Resposta motora pediátrica",
                    value:
                      ageOptions?.motor.find(
                        (option) => String(option.value) === readFormString(form, "motor"),
                      )?.label ?? "",
                  },
                ]}
                title={result.title}
                value={result.value}
                unit={result.unit}
                tone={result.tone}
                summary={result.interpretation.summary}
                recommendations={result.interpretation.recommendations}
              >
                <div className="overflow-hidden rounded-md border border-clinical-border">
                  <table className="w-full text-left text-xs">
                    <caption className="sr-only">
                      Componentes da Escala de Glasgow Pediátrica
                    </caption>
                    <tbody className="divide-y divide-clinical-border">
                      {result.breakdown?.map((item) => (
                        <tr key={item.label}>
                          <th className="px-3 py-2 font-semibold text-clinical-text">
                            {item.label}
                          </th>
                          <td className="px-3 py-2 text-clinical-muted">{item.value}</td>
                          <td className="px-3 py-2 text-right font-bold text-clinical-text">
                            {item.points ?? ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {result.interpretation.warnings.map((warning) => (
                  <CalculatorNote
                    key={warning.message}
                    tone={warning.level === "danger" ? "danger" : "warning"}
                  >
                    {warning.message}
                  </CalculatorNote>
                ))}
              </CalculatorResult>
            </div>
          ) : evaluation && !evaluation.ok ? (
            <CalculatorNote tone="warning">
              <CalculatorStack space="compact">
                <span role="alert">{evaluation.reason}</span>
                {isEvaluationRuntimeError ? (
                  <CalculatorActionButton onClick={retryEvaluation}>
                    Tentar novamente
                  </CalculatorActionButton>
                ) : null}
              </CalculatorStack>
            </CalculatorNote>
          ) : input ? (
            isLoading ? (
              <CalculatorNote tone="neutral">
                <output>Calculando…</output>
              </CalculatorNote>
            ) : null
          ) : (
            <CalculatorNote aria-label="Dados incompletos" tone="neutral">
              Informe uma idade pediátrica válida e selecione explicitamente os três componentes.
            </CalculatorNote>
          )}
        </CalculatorStack>
      </CalculatorGrid>
    </CalculatorCanvas>
  );
}
