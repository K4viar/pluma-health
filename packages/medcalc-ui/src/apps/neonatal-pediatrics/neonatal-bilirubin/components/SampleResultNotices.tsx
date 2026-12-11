import type { ClinicalWarning } from "@pluma/medcalc-core/shared/clinical/index";
import { CalculatorNote } from "../../../../shared/components/calculator/index";

import type { BilirubinMeasurement } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";

const warningDisplay = {
  danger: { tone: "danger", label: "Perigo" },
  caution: { tone: "warning", label: "Atenção" },
  info: { tone: "info", label: "Informação" },
} as const;

export default function SampleResultNotices({
  sample,
  hasPendingAgeEdit,
  warnings,
}: {
  sample: Pick<BilirubinMeasurement, "type"> & { value: number; ageHours: number };
  hasPendingAgeEdit: boolean;
  warnings: readonly ClinicalWarning[];
}) {
  return (
    <>
      {hasPendingAgeEdit ? (
        <CalculatorNote tone="warning" title="Correção de idade pendente">
          <output>
            O resultado usa a amostra registrada de {sample.value.toFixed(1)} mg/dL (
            {sample.type === "bst" ? "sérica" : "transcutânea"}) às {sample.ageHours} h de vida.
            Aplique ou descarte a correção de idade para copiar.
          </output>
        </CalculatorNote>
      ) : null}
      {warnings.map((warning) => {
        const { tone, label } = warningDisplay[warning.level];
        return (
          <CalculatorNote
            key={warning.message}
            tone={tone}
            title={label}
            role={warning.level === "danger" ? "alert" : undefined}
          >
            {warning.message}
          </CalculatorNote>
        );
      })}
    </>
  );
}
