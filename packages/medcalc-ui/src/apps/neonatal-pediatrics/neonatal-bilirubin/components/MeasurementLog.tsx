import * as React from "react";
import { useEffect, useRef, useState } from "react";
import { ActivitySquare, List, Plus, Trash2 } from "lucide-react";

import {
  CalculatorActionButton,
  CalculatorBadge,
  CalculatorField,
  CalculatorNumberInput,
  useFormFieldErrors,
  CalculatorSegmentedControl,
  calculatorInsetClassName,
  calculatorToneStyles,
  calculatorLegendClassName,
  cx,
} from "../../../../shared/components/calculator/index";
import { ageHours as toAgeHours } from "@pluma/medcalc-core/shared/lib/units";
import {
  BILIRUBIN_MAX_AGE_HOURS,
  BILIRUBIN_MAX_MG_DL,
  parseBilirubinAgeHours,
  parseBilirubinValue,
} from "@pluma/medcalc-presentation/instruments/neonatal-bilirubin";

import { createMeasurement, getLatestMeasurement, sortMeasurementsByAge } from "../lib/sharedState";
import {
  type BilirubinMeasurement,
  type MeasureType,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";

interface MeasurementLogProps {
  ageHours: number | null;
  days: number | string;
  hours: number | string;
  birthDateTime: string;
  measurements: BilirubinMeasurement[];
  selectedSampleId?: string | null;
  setMeasurements: React.Dispatch<React.SetStateAction<BilirubinMeasurement[]>>;
  measurementAgeDrafts: Record<string, string>;
  setMeasurementAgeDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  measureType: MeasureType;
  setMeasureType: React.Dispatch<React.SetStateAction<MeasureType>>;
}

export default function MeasurementLog({
  ageHours,
  days,
  hours,
  birthDateTime,
  measurements,
  selectedSampleId,
  setMeasurements,
  measurementAgeDrafts,
  setMeasurementAgeDrafts,
  measureType,
  setMeasureType,
}: MeasurementLogProps) {
  const [currentValue, setCurrentValue] = useState<string>("");
  const pendingAgeFocusRef = useRef<string | null>(null);

  useEffect(() => {
    const id = pendingAgeFocusRef.current;
    if (
      !id ||
      !measurements.some((measurement) => measurement.id === id) ||
      measurementAgeDrafts[id] !== undefined
    )
      return;
    pendingAgeFocusRef.current = null;
    document.getElementById(`measurement-age-${id}`)?.focus();
  }, [measurements, measurementAgeDrafts]);
  const parsedBilirubin = parseBilirubinValue(currentValue);
  const { fieldProps, resetTouchedFields } = useFormFieldErrors({
    bilirubin: parsedBilirubin.error,
  });
  const hasExplicitAge = Boolean(birthDateTime) || (days !== "" && hours !== "");
  const canAddMeasurement =
    parsedBilirubin.value !== null &&
    ageHours !== null &&
    ageHours >= 0 &&
    ageHours <= BILIRUBIN_MAX_AGE_HOURS &&
    hasExplicitAge;

  const handleAddMeasurement = () => {
    const newMeasurement = createMeasurement({
      rawValue: currentValue,
      ageHours,
      measureType,
      birthDateTime,
      days,
      hours,
    });
    if (!newMeasurement) return;

    setMeasurements([...measurements, newMeasurement]);
    setCurrentValue("");
    resetTouchedFields();
  };

  const clearAgeDraft = (id: string) => {
    setMeasurementAgeDrafts((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  };

  const handleDiscardAgeDraft = (id: string) => {
    pendingAgeFocusRef.current = id;
    clearAgeDraft(id);
  };

  const handleRemoveMeasurement = (id: string) => {
    setMeasurements(measurements.filter((measurement) => measurement.id !== id));
    clearAgeDraft(id);
  };

  const handleUpdateMeasurementAge = (id: string, newAge: number) => {
    setMeasurements((prev) =>
      prev.map((measurement) =>
        measurement.id === id ? { ...measurement, ageHours: toAgeHours(newAge) } : measurement,
      ),
    );
  };

  const handleApplyMeasurementAge = (id: string) => {
    const rawValue = measurementAgeDrafts[id];
    if (rawValue === undefined) return;
    const nextAge = parseBilirubinAgeHours(rawValue).value;
    if (nextAge === null) return;

    pendingAgeFocusRef.current = id;
    handleUpdateMeasurementAge(id, nextAge);
    clearAgeDraft(id);
  };

  const highlightedId =
    selectedSampleId === undefined ? getLatestMeasurement(measurements)?.id : selectedSampleId;

  return (
    <fieldset>
      <legend className={calculatorLegendClassName}>
        <ActivitySquare className="mr-1 inline-block h-3 w-3 opacity-60" />
        Registro de Medições
      </legend>

      <div className="mt-2 space-y-3">
        <CalculatorSegmentedControl
          aria-label="Tipo de medição"
          value={measureType}
          onChange={setMeasureType}
          tone="periwinkle"
          items={calculatorSegmentedControlItems}
        />

        <div className="flex gap-2">
          <CalculatorField className="flex-1" htmlFor="value-input" {...fieldProps("bilirubin")}>
            <div className="relative">
              <label htmlFor="value-input" className="sr-only">
                Valor da bilirrubina em miligramas por decilitro
              </label>
              <CalculatorNumberInput
                id="value-input"
                aria-label="Valor da bilirrubina em miligramas por decilitro"
                data-testid="bilirubin-value-input"
                inputMode="decimal"
                min={0}
                max={BILIRUBIN_MAX_MG_DL}
                step="0.1"
                placeholder="Ex: 8.5"
                value={currentValue}
                onChange={setCurrentValue}
                unit="mg/dL"
                unitInLabel
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddMeasurement();
                  }
                }}
              />
            </div>
          </CalculatorField>

          <CalculatorActionButton
            aria-label="Adicionar medição de bilirrubina"
            onClick={handleAddMeasurement}
            disabled={!canAddMeasurement}
            data-testid="add-measurement-button"
            variant="primary"
            tone="sage"
            size="sm"
            className="shrink-0"
            icon={calculatorActionButtonIcon}
          >
            Adicionar
          </CalculatorActionButton>
        </div>

        {measurements.length > 0 ? (
          <div>
            <div className="mb-2 flex items-center gap-1.5">
              <List className="h-3 w-3 text-clinical-muted opacity-60" />
              <span className={calculatorLegendClassName}>
                Medições Registradas ({measurements.length})
              </span>
            </div>

            <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
              {sortMeasurementsByAge(measurements).map((measurement) => {
                const isSelected = highlightedId === measurement.id;
                const ageDraft = measurementAgeDrafts[measurement.id];
                const hasAgeDraft = ageDraft !== undefined;
                const parsedAgeDraft =
                  ageDraft === undefined ? null : parseBilirubinAgeHours(ageDraft);
                const parsedDraftAge = parsedAgeDraft?.value ?? null;
                const canApplyAgeDraft = parsedDraftAge !== null;
                const ageStatusId = `measurement-age-status-${measurement.id}`;

                return (
                  <div
                    key={measurement.id}
                    data-testid={`measurement-row-${measurement.id}`}
                    data-selected={isSelected ? "true" : "false"}
                    className={cx(
                      calculatorInsetClassName,
                      "flex items-center justify-between gap-2 px-2.5 py-2",
                      isSelected ? calculatorToneStyles.periwinkle.metric : "",
                    )}
                  >
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
                      <span className="inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap">
                        <span className="font-black text-clinical-text">
                          {measurement.value.toFixed(1)}
                        </span>
                        <span className="text-clinical-muted">mg/dL</span>
                      </span>
                      <CalculatorBadge
                        className="shrink-0 whitespace-nowrap"
                        tone="periwinkle"
                        size="sm"
                      >
                        {measurement.type}
                      </CalculatorBadge>
                      <div className="flex shrink-0 items-center gap-1">
                        <CalculatorNumberInput
                          id={`measurement-age-${measurement.id}`}
                          aria-label={`Idade em horas da medição ${measurement.value.toFixed(1)} mg/dL`}
                          inputMode="decimal"
                          min={0}
                          max={BILIRUBIN_MAX_AGE_HOURS}
                          step="any"
                          size="compact"
                          value={ageDraft ?? String(measurement.ageHours)}
                          aria-invalid={hasAgeDraft && !canApplyAgeDraft}
                          aria-describedby={hasAgeDraft ? ageStatusId : undefined}
                          onChange={(value) =>
                            setMeasurementAgeDrafts((previous) => ({
                              ...previous,
                              [measurement.id]: value,
                            }))
                          }
                          className="w-14 text-center"
                        />
                        <span aria-hidden="true" className="text-xs text-clinical-muted">
                          h
                        </span>
                      </div>
                      {hasAgeDraft ? (
                        <div className="flex basis-full flex-wrap items-center gap-2">
                          <output
                            id={ageStatusId}
                            aria-live="polite"
                            className="basis-full text-xs text-clinical-muted"
                          >
                            {canApplyAgeDraft
                              ? `Rascunho pendente: ${parsedDraftAge} h. Idade vigente: ${measurement.ageHours} h.`
                              : `Edição não aplicada. Idade vigente: ${measurement.ageHours} h. ${parsedAgeDraft?.error ?? `Informe um número entre 0 e ${BILIRUBIN_MAX_AGE_HOURS} horas.`}`}
                          </output>
                          <CalculatorActionButton
                            size="sm"
                            disabled={!canApplyAgeDraft}
                            onClick={() => handleApplyMeasurementAge(measurement.id)}
                          >
                            Aplicar idade
                          </CalculatorActionButton>
                          <CalculatorActionButton
                            size="sm"
                            onClick={() => handleDiscardAgeDraft(measurement.id)}
                          >
                            Descartar edição
                          </CalculatorActionButton>
                        </div>
                      ) : null}
                    </div>

                    <CalculatorActionButton
                      onClick={() => handleRemoveMeasurement(measurement.id)}
                      aria-label={`Remover medição ${measurement.value.toFixed(1)} mg/dL em ${measurement.ageHours} horas`}
                      size="icon"
                      variant="ghost"
                      className="min-h-11 min-w-11 shrink-0"
                      icon={calculatorActionButtonIcon2}
                      title="Remover medição"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </fieldset>
  );
}

const calculatorSegmentedControlItems = [
  { value: "bst", label: "BST (Bilirrubina Sérica Total)" },
  { value: "btc", label: "BTc (Bilirrubina Transcutânea)" },
] as const;
const calculatorActionButtonIcon = <Plus className="h-3.5 w-3.5" />;
const calculatorActionButtonIcon2 = <Trash2 className="h-4 w-4" />;
