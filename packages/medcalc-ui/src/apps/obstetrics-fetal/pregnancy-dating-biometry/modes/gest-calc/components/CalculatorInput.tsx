import * as React from "react";
import { Calendar, Activity, Baby } from "lucide-react";
import {
  CalculatorDateInput,
  CalculatorNumberInput,
  useFormFieldErrors,
  CalculatorField,
  CalculatorPanel,
  CalculatorSegmentedControl,
  calculatorToneFocusClassName,
  cx,
  type CalculatorTone,
} from "../../../../../../shared/components/calculator/index";
import { MODE_OPTIONS } from "../content";
import type { CalculationMode } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/schema";

interface CalculatorInputProps {
  fieldErrors: Record<string, string>;
  mode: CalculationMode;
  setMode: (mode: CalculationMode) => void;
  dumDate: string;
  setDumDate: (d: string) => void;
  usgDate: string;
  setUsgDate: (d: string) => void;
  usgWeeks: string;
  setUsgWeeks: (w: string) => void;
  usgDays: string;
  setUsgDays: (d: string) => void;
  manualWeeks: string;
  setManualWeeks: (w: string) => void;
  manualDays: string;
  setManualDays: (d: string) => void;
  isFirstUltrasound: boolean | null;
  setIsFirstUltrasound: (value: boolean | null) => void;
}

interface GestationalAgeNumberFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
  onBlur: () => void;
  tone: CalculatorTone;
}

function GestationalAgeNumberField({
  id,
  label,
  onChange,
  onBlur,
  error,
  tone,
  value,
}: GestationalAgeNumberFieldProps) {
  return (
    <CalculatorField label={label} htmlFor={id} error={error} onBlur={onBlur}>
      <CalculatorNumberInput
        id={id}
        aria-label={label}
        inputMode="numeric"
        value={value}
        onChange={onChange}
        placeholder="0"
        min="0"
        max={label === "Dias" ? "6" : "45"}
        step="1"
        className={cx("text-base font-bold", calculatorToneFocusClassName[tone])}
      />
    </CalculatorField>
  );
}

const CalculatorInput: React.FC<CalculatorInputProps> = ({
  fieldErrors,
  mode,
  setMode,
  dumDate,
  setDumDate,
  usgDate,
  setUsgDate,
  usgWeeks,
  setUsgWeeks,
  usgDays,
  setUsgDays,
  manualWeeks,
  setManualWeeks,
  manualDays,
  setManualDays,
  isFirstUltrasound,
  setIsFirstUltrasound,
}) => {
  const { fieldProps } = useFormFieldErrors(fieldErrors);

  return (
    <div className="flex flex-col gap-1 animate-reveal">
      <CalculatorPanel
        title="Base do cálculo"
        subtitle="Escolha a fonte clínica que deve governar a estimativa."
        tone="sage"
      >
        <CalculatorSegmentedControl
          aria-label="Base do cálculo gestacional"
          value={mode}
          onChange={setMode}
          tone="sage"
          items={MODE_OPTIONS}
        />
      </CalculatorPanel>

      {mode === "DUM" ? (
        <CalculatorPanel id="gest-calc-dumDate" title="DUM" icon={calculatorPanelIcon} tone="sage">
          <CalculatorDateInput
            label="Data da Última Menstruação"
            {...fieldProps("dumDate")}
            value={dumDate}
            onChange={setDumDate}
            tone="sage"
            pickerLabel="Abrir seletor de data para Data da Última Menstruação"
          />
        </CalculatorPanel>
      ) : null}

      {mode === "USG" ? (
        <>
          <CalculatorPanel
            id="gest-calc-dumDate"
            title="DUM para comparação"
            subtitle="Opcional; informe somente se conhecida e clinicamente confiável."
            icon={calculatorPanelIcon}
            tone="sage"
          >
            <CalculatorDateInput
              label="Data da Última Menstruação"
              {...fieldProps("dumDate")}
              value={dumDate}
              onChange={setDumDate}
              tone="sage"
              pickerLabel="Abrir seletor de data para Data da Última Menstruação"
            />
          </CalculatorPanel>

          <CalculatorPanel
            id="gest-calc-usgDate"
            title="Ultrassom"
            icon={calculatorPanelIcon2}
            tone="periwinkle"
          >
            <div className="space-y-3">
              <CalculatorDateInput
                label="Data do Exame"
                {...fieldProps("usgDate")}
                value={usgDate}
                onChange={setUsgDate}
                tone="periwinkle"
                pickerLabel="Abrir seletor de data para Data do Exame"
              />
              <div className="grid grid-cols-2 gap-2">
                <GestationalAgeNumberField
                  id="gest-calc-usgWeeks"
                  {...fieldProps("usgWeeks")}
                  label="Semanas"
                  value={usgWeeks}
                  onChange={setUsgWeeks}
                  tone="periwinkle"
                />
                <GestationalAgeNumberField
                  id="gest-calc-usgDays"
                  {...fieldProps("usgDays")}
                  label="Dias"
                  value={usgDays}
                  onChange={setUsgDays}
                  tone="periwinkle"
                />
              </div>
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-clinical-text">
                  Este é o primeiro USG da gestação?
                </p>
                <CalculatorSegmentedControl
                  aria-label="Primeiro ultrassom da gestação"
                  value={isFirstUltrasound === null ? "unknown" : isFirstUltrasound ? "yes" : "no"}
                  onChange={(value) =>
                    setIsFirstUltrasound(value === "unknown" ? null : value === "yes")
                  }
                  tone="periwinkle"
                  items={calculatorSegmentedControlItems}
                />
                <p className="text-[11px] leading-relaxed text-clinical-muted">
                  Só o exame mais precoce deve orientar redatação. USG subsequente serve para
                  crescimento, não para redefinir automaticamente a DPP.
                </p>
              </div>
            </div>
          </CalculatorPanel>
        </>
      ) : null}

      {mode === "IG_MANUAL" ? (
        <CalculatorPanel title="IG Atual" icon={calculatorPanelIcon3} tone="rose">
          <div className="grid grid-cols-2 gap-2">
            <GestationalAgeNumberField
              id="gest-calc-manualWeeks"
              {...fieldProps("manualWeeks")}
              label="Semanas"
              value={manualWeeks}
              onChange={setManualWeeks}
              tone="rose"
            />
            <GestationalAgeNumberField
              id="gest-calc-manualDays"
              {...fieldProps("manualDays")}
              label="Dias"
              value={manualDays}
              onChange={setManualDays}
              tone="rose"
            />
          </div>
        </CalculatorPanel>
      ) : null}
    </div>
  );
};

export default CalculatorInput;

const calculatorPanelIcon = <Calendar className="h-4 w-4" />;
const calculatorPanelIcon2 = <Activity className="h-4 w-4" />;
const calculatorSegmentedControlItems = [
  { value: "unknown", label: "Não sei" },
  { value: "yes", label: "Sim" },
  { value: "no", label: "Não" },
] as const;
const calculatorPanelIcon3 = <Baby className="h-4 w-4" />;
