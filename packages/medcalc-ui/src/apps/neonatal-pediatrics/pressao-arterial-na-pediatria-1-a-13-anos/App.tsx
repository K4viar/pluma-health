import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluatePediatricBloodPressure } from "@pluma/medcalc-core/apps/neonatal-pediatrics/pressao-arterial-na-pediatria-1-a-13-anos/calculate";
import {
  parsePatientInput,
  patientFields,
} from "@pluma/medcalc-presentation/forms/pressao-arterial-na-pediatria-1-a-13-anos";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={patientFields}
        parseInput={parsePatientInput}
        evaluateAsync={evaluatePediatricBloodPressure}
        inputTitle="Pressão arterial medida"
        inputSubtitle="De 1 a 12 anos, use os percentis DBHA 2025/AAP por idade, sexo e altura. Aos 13 anos, a classificação usa limiares absolutos."
      />
    </CalculatorCanvas>
  );
}
