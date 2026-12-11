import { useId } from "react";

import {
  CalculatorBadge,
  CalculatorCheckItem,
  CalculatorField,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorNumberInput,
  CalculatorOptionButton,
  CalculatorPanel,
  CalculatorStack,
  calculatorHelperClassName,
  calculatorInsetClassName,
  calculatorSelectClassName,
  cx,
} from "../../../shared/components/calculator/index";

import {
  CARDIOVASCULAR_INPUT_HELPER,
  CARDIOVASCULAR_RESULT_HELPER,
  DOBUTAMINE_INPUT_HELPER,
  QSOFA_FIELDS,
  RENAL_INPUT_HELPER,
  RENAL_RESULT_HELPER,
  SOFA_GLASGOW_INPUT_HELPER,
  SOFA_INPUT_WINDOW_HELPER,
  SYSTEM_FIELDS,
} from "./content";
import type { FieldErrors, RawQSofaFormState, RawSofaFormState } from "./formState";
import type {
  QSofaResult,
  SofaClassicResult,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/sofa/schema";

type SystemKey = (typeof SYSTEM_FIELDS)[number]["key"];

function ScoreBadge({ score }: { score: number | null }) {
  return (
    <CalculatorBadge tone={score == null ? "neutral" : "sage"} emphasis="outline">
      {score == null ? "Não avaliado" : `${score} ponto${score === 1 ? "" : "s"}`}
    </CalculatorBadge>
  );
}

function formatSystemHelper(systemKey: SystemKey, result: SofaClassicResult): string | null {
  if (systemKey === "cardiovascular") {
    const cardiovascular = result.systems.cardiovascular;
    if (cardiovascular.appliedRule == null) {
      return CARDIOVASCULAR_RESULT_HELPER;
    }

    return `${cardiovascular.appliedRule}. ${CARDIOVASCULAR_RESULT_HELPER}`;
  }

  if (systemKey === "renal") {
    const renal = result.systems.renal;
    if (renal.creatinineScore != null && renal.urineOutputScore != null) {
      return `Creatinina ${renal.creatinineScore} e diurese ${renal.urineOutputScore}. ${RENAL_RESULT_HELPER}`;
    }

    return RENAL_RESULT_HELPER;
  }

  return null;
}

function CriteriaToggle({
  helper,
  label,
  onChange,
  selected,
}: {
  helper: string;
  label: string;
  onChange: (value: boolean | null) => void;
  selected: boolean | null;
}) {
  return (
    <CalculatorPanel
      title={label}
      subtitle={helper}
      tone={selected === true ? "sage" : "neutral"}
      actions={selected === null ? undefined : <ScoreBadge score={selected ? 1 : 0} />}
    >
      <div className="grid grid-cols-2 gap-2">
        <CalculatorOptionButton
          aria-label={`${label}: Não`}
          selected={selected === false}
          onClick={() => onChange(selected === false ? null : false)}
          title="Não"
          tone={selected === false ? "sage" : "neutral"}
        />
        <CalculatorOptionButton
          aria-label={`${label}: Sim`}
          selected={selected === true}
          onClick={() => onChange(selected === true ? null : true)}
          title="Sim"
          tone={selected === true ? "sage" : "neutral"}
        />
      </div>
    </CalculatorPanel>
  );
}

function DoseToggleField({
  checked,
  error,
  helper,
  label,
  onCheckedChange,
  onDoseChange,
  value,
}: {
  checked: boolean;
  error?: string | undefined;
  helper?: string | undefined;
  label: string;
  onCheckedChange: (checked: boolean) => void;
  onDoseChange?: ((value: string) => void) | undefined;
  value?: string | undefined;
}) {
  const instanceId = useId();
  const inputId = `sofa-dose-${label.split(" ")[0]?.toLowerCase()}-${instanceId}`;
  const doseLabel = `Dose de ${label.replace(/ em uso$/i, "")}`;

  return (
    <div className={cx(calculatorInsetClassName, "block")}>
      <CalculatorCheckItem
        checked={checked}
        onCheckedChange={onCheckedChange}
        label={label}
        tone="info"
        className="border-0 bg-transparent p-0"
      />
      {onDoseChange && checked ? (
        <CalculatorField label={doseLabel} htmlFor={inputId} error={error} className="mt-2">
          <CalculatorNumberInput
            id={inputId}
            value={value ?? ""}
            onChange={onDoseChange}
            unit="µg/kg/min"
            inputMode="decimal"
            className="bg-white/80 dark:bg-slate-900/70"
          />
        </CalculatorField>
      ) : helper && checked ? (
        <span className={cx(calculatorHelperClassName, "mt-2 block")}>{helper}</span>
      ) : null}
    </div>
  );
}

export function ClassicResultPanel({ result }: { result: SofaClassicResult }) {
  return (
    <CalculatorStack>
      {result.isComplete && result.totalScore != null && result.interpretation ? (
        <div className="grid gap-2 md:grid-cols-2">
          <CalculatorMetricCard
            label="SOFA-1 total"
            value={<span data-testid="sofa-total">{result.totalScore}</span>}
            helper="6 sistemas avaliados; faixa possível de 0 a 24 pontos."
            tone="info"
          />
          <CalculatorPanel title="Interpretação" padding="compact" tone="neutral">
            <p className="text-sm font-semibold text-clinical-text">
              {result.interpretation.summary}
            </p>
          </CalculatorPanel>
        </div>
      ) : (
        <CalculatorNote tone="warning">
          <strong>Avaliação incompleta:</strong> {result.evaluatedSystems} de 6 sistemas avaliados.
          Os pontos por domínio abaixo não formam um total SOFA-1 nem uma classificação clínica.
        </CalculatorNote>
      )}

      <div className="grid gap-2 md:grid-cols-2">
        {SYSTEM_FIELDS.map((system) => {
          const value = result.systems[system.key];
          const helper = formatSystemHelper(system.key, result);

          return (
            <CalculatorPanel
              key={system.key}
              title={system.title}
              subtitle={system.description}
              padding="compact"
              actions={<ScoreBadge score={value.score} />}
            >
              {helper ? (
                <p className="text-[11px] leading-relaxed text-clinical-muted">{helper}</p>
              ) : null}
            </CalculatorPanel>
          );
        })}
      </div>
    </CalculatorStack>
  );
}

export function QSofaResultPanel({ result }: { result: QSofaResult }) {
  return (
    <CalculatorStack>
      <div className="grid gap-2 md:grid-cols-[160px_1fr]">
        <CalculatorMetricCard
          label="Pontuação qSOFA"
          value={<span data-testid="qsofa-total">{result.score}</span>}
          helper="0 a 3 pontos"
          tone="neutral"
        />
        <CalculatorPanel
          title="Ponto de corte"
          padding="compact"
          tone={result.highRisk ? "warning" : "neutral"}
        >
          <p className="text-sm font-semibold text-clinical-text">
            {result.highRisk ? "qSOFA ≥ 2: maior risco" : "qSOFA < 2: abaixo do ponto de corte"}
          </p>
          <p className="mt-1 text-sm text-clinical-muted">{result.interpretation.summary}</p>
        </CalculatorPanel>
      </div>

      <div className="grid gap-2 md:grid-cols-3">
        {QSOFA_FIELDS.map((field) => (
          <CalculatorPanel
            key={field.key}
            title={field.resultLabel}
            subtitle={field.helper}
            padding="compact"
          >
            <p className="text-sm font-semibold text-clinical-text">
              {result.criteria[field.key] ? "1 ponto" : "0 ponto"}
            </p>
          </CalculatorPanel>
        ))}
      </div>
    </CalculatorStack>
  );
}

export function SofaClassicForm({
  errors,
  form,
  onFieldChange,
  result,
}: {
  errors: FieldErrors;
  form: RawSofaFormState;
  onFieldChange: (path: string, value: string | boolean) => void;
  result: SofaClassicResult | null;
}) {
  return (
    <CalculatorStack>
      <CalculatorNote tone="info">{SOFA_INPUT_WINDOW_HELPER}</CalculatorNote>

      <CalculatorPanel
        title="Respiratório"
        subtitle="PaO2, FiO2 e suporte respiratório."
        actions={<ScoreBadge score={result?.systems.respiratory.score ?? null} />}
      >
        <div className="grid gap-2 md:grid-cols-2">
          <CalculatorField label="PaO2 (mmHg)" error={errors["respiratory.pao2"]}>
            <CalculatorNumberInput
              id="sofa-pao2"
              aria-label="PaO2 em milímetros de mercúrio"
              value={form.respiratory.pao2}
              onChange={(value) => onFieldChange("respiratory.pao2", value)}
            />
          </CalculatorField>

          <CalculatorField label="FiO2 (fração ou %)" error={errors["respiratory.fio2"]}>
            <CalculatorNumberInput
              id="sofa-fio2"
              aria-label="FiO2 em fração ou porcentagem"
              value={form.respiratory.fio2}
              onChange={(value) => onFieldChange("respiratory.fio2", value)}
            />
          </CalculatorField>

          <CalculatorField label="Suporte respiratório">
            <select
              id="sofa-respiratory-support"
              value={form.respiratory.respiratorySupport}
              onChange={(event) =>
                onFieldChange("respiratory.respiratorySupport", event.target.value)
              }
              className={calculatorSelectClassName}
            >
              <option value="">Não informado</option>
              <option value="yes">Sim</option>
              <option value="no">Não</option>
            </select>
          </CalculatorField>

          <div className={calculatorInsetClassName}>
            <p className="text-[11px] text-clinical-muted">PaO2/FiO2 calculado</p>
            <p className="text-lg font-bold text-clinical-text" data-testid="sofa-pf-ratio">
              {result?.systems.respiratory.pao2Fio2Ratio != null
                ? result.systems.respiratory.pao2Fio2Ratio.toFixed(1)
                : "—"}
            </p>
          </div>
        </div>
      </CalculatorPanel>

      <CalculatorPanel
        title="Coagulação"
        subtitle="Plaquetas em x10³/µL."
        actions={<ScoreBadge score={result?.systems.coagulation.score ?? null} />}
      >
        <CalculatorField label="Plaquetas (x10³/µL)" error={errors["coagulation.platelets"]}>
          <CalculatorNumberInput
            id="sofa-platelets"
            aria-label="Plaquetas em x10³ por microlitro"
            value={form.coagulation.platelets}
            onChange={(value) => onFieldChange("coagulation.platelets", value)}
          />
        </CalculatorField>
      </CalculatorPanel>

      <CalculatorPanel
        title="Hepático"
        subtitle="Bilirrubina total em mg/dL."
        actions={<ScoreBadge score={result?.systems.hepatic.score ?? null} />}
      >
        <CalculatorField label="Bilirrubina (mg/dL)" error={errors["hepatic.bilirubin"]}>
          <CalculatorNumberInput
            id="sofa-bilirubin"
            aria-label="Bilirrubina em miligramas por decilitro"
            value={form.hepatic.bilirubin}
            onChange={(value) => onFieldChange("hepatic.bilirubin", value)}
          />
        </CalculatorField>
      </CalculatorPanel>

      <CalculatorPanel
        title="Cardiovascular"
        subtitle="PAM e vasopressores/inotrópicos em infusão contínua relevante."
        actions={<ScoreBadge score={result?.systems.cardiovascular.score ?? null} />}
      >
        <p className={calculatorHelperClassName}>{CARDIOVASCULAR_INPUT_HELPER}</p>

        <div className="mt-2">
          <CalculatorField
            legend="Há algum vasoativo ou inotrópico do SOFA em uso?"
            as="fieldset"
            error={errors["cardiovascular.vasoactiveStatus"]}
          >
            <div className="grid grid-cols-2 gap-2">
              <CalculatorOptionButton
                aria-label="Vasoativos ou inotrópicos: nenhum em uso"
                selected={form.cardiovascular.vasoactiveStatus === "none"}
                onClick={() => onFieldChange("cardiovascular.vasoactiveStatus", "none")}
                title="Não, nenhum"
                tone={form.cardiovascular.vasoactiveStatus === "none" ? "sage" : "neutral"}
              />
              <CalculatorOptionButton
                id="sofa-vasoactive"
                aria-label="Vasoativos ou inotrópicos: há agente em uso"
                selected={form.cardiovascular.vasoactiveStatus === "present"}
                onClick={() => onFieldChange("cardiovascular.vasoactiveStatus", "present")}
                title="Sim"
                tone={form.cardiovascular.vasoactiveStatus === "present" ? "sage" : "neutral"}
              />
            </div>
          </CalculatorField>
        </div>

        <div className="mt-2 grid gap-2 md:grid-cols-2">
          <CalculatorField label="PAM (mmHg)" error={errors["cardiovascular.map"]}>
            <CalculatorNumberInput
              id="sofa-map"
              aria-label="Pressão arterial média em milímetros de mercúrio"
              value={form.cardiovascular.map}
              onChange={(value) => onFieldChange("cardiovascular.map", value)}
            />
          </CalculatorField>

          <div className={calculatorInsetClassName}>
            <p className="text-[11px] text-clinical-muted">Critério aplicado</p>
            <p className="text-sm font-semibold text-clinical-text">
              {result?.systems.cardiovascular.appliedRule ?? "Não avaliado"}
            </p>
          </div>
        </div>

        {form.cardiovascular.vasoactiveStatus === "present" ? (
          <div id="sofa-agent-selection" className="mt-2 grid gap-2 md:grid-cols-2">
            <DoseToggleField
              label="Dopamina em uso"
              checked={form.cardiovascular.dopamineInUse}
              value={form.cardiovascular.dopamineDose}
              onCheckedChange={(value) => onFieldChange("cardiovascular.dopamineInUse", value)}
              onDoseChange={(value) => onFieldChange("cardiovascular.dopamineDose", value)}
              error={errors["cardiovascular.dopamineDose"]}
            />
            <DoseToggleField
              label="Dobutamina em uso"
              checked={form.cardiovascular.dobutamineInUse}
              onCheckedChange={(value) => onFieldChange("cardiovascular.dobutamineInUse", value)}
              helper={DOBUTAMINE_INPUT_HELPER}
            />
            <DoseToggleField
              label="Adrenalina em uso"
              checked={form.cardiovascular.epinephrineInUse}
              value={form.cardiovascular.epinephrineDose}
              onCheckedChange={(value) => onFieldChange("cardiovascular.epinephrineInUse", value)}
              onDoseChange={(value) => onFieldChange("cardiovascular.epinephrineDose", value)}
              error={errors["cardiovascular.epinephrineDose"]}
            />
            <DoseToggleField
              label="Noradrenalina em uso"
              checked={form.cardiovascular.norepinephrineInUse}
              value={form.cardiovascular.norepinephrineDose}
              onCheckedChange={(value) =>
                onFieldChange("cardiovascular.norepinephrineInUse", value)
              }
              onDoseChange={(value) => onFieldChange("cardiovascular.norepinephrineDose", value)}
              error={errors["cardiovascular.norepinephrineDose"]}
            />
          </div>
        ) : null}
      </CalculatorPanel>

      <CalculatorPanel
        title="Neurológico"
        subtitle="Escala de Coma de Glasgow (3 a 15)."
        actions={<ScoreBadge score={result?.systems.neurologic.score ?? null} />}
      >
        <CalculatorField
          label="Glasgow"
          helper={SOFA_GLASGOW_INPUT_HELPER}
          error={errors["neurologic.glasgow"]}
        >
          <CalculatorNumberInput
            id="sofa-glasgow"
            aria-label="Escala de Coma de Glasgow"
            value={form.neurologic.glasgow}
            onChange={(value) => onFieldChange("neurologic.glasgow", value)}
          />
        </CalculatorField>
      </CalculatorPanel>

      <CalculatorPanel
        title="Renal"
        subtitle="Creatinina e diurese de 24 horas."
        actions={<ScoreBadge score={result?.systems.renal.score ?? null} />}
      >
        <p className={calculatorHelperClassName}>{RENAL_INPUT_HELPER}</p>
        <div className="mt-2 grid gap-2 md:grid-cols-2">
          <CalculatorField label="Creatinina (mg/dL)" error={errors["renal.creatinine"]}>
            <CalculatorNumberInput
              id="sofa-creatinine"
              aria-label="Creatinina em miligramas por decilitro"
              value={form.renal.creatinine}
              onChange={(value) => onFieldChange("renal.creatinine", value)}
            />
          </CalculatorField>

          <CalculatorField label="Diurese (mL/dia)" error={errors["renal.urineOutput"]}>
            <CalculatorNumberInput
              id="sofa-urine"
              aria-label="Diurese em mililitros por dia"
              value={form.renal.urineOutput}
              onChange={(value) => onFieldChange("renal.urineOutput", value)}
            />
          </CalculatorField>
        </div>
      </CalculatorPanel>
    </CalculatorStack>
  );
}

export function QSofaForm({
  form,
  onCriterionChange,
}: {
  form: RawQSofaFormState;
  onCriterionChange: (key: keyof RawQSofaFormState, value: boolean | null) => void;
}) {
  return (
    <CalculatorStack>
      {QSOFA_FIELDS.map((field) => (
        <CriteriaToggle
          key={field.key}
          label={field.label}
          helper={field.helper}
          selected={form[field.key]}
          onChange={(value) => onCriterionChange(field.key, value)}
        />
      ))}
    </CalculatorStack>
  );
}
