import type { CalculatorComponent } from "../../../registry/contracts";
import { useContext, useState } from "react";

import { PatientTransferNavigation } from "../../../components/calculatorCase";
import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  collectSuiteTools,
  type CalculatorSuiteMode,
} from "@medsuite/medcalc-core/shared/clinical/index";

import { CalculatorEmptyState } from "./CalculatorEmptyState";
import { CalculatorInstrumentSelect } from "./CalculatorInstrumentSelect";
import { CalculatorStack } from "./CalculatorStack";
import { useCancelPatientTransfer } from "./patientTransferContext";
import { PatientTransferSuite } from "./patientTransferUI";
import type { SimpleCalculatorField } from "@medsuite/medcalc-presentation";

interface SuiteCalculatorAppProps extends Pick<CalculatorAppProps, "tool" | "onToolChange"> {
  modes: readonly CalculatorSuiteMode<CalculatorComponent>[];
  notice?: string;
  transferTargets?: Readonly<Record<string, readonly SimpleCalculatorField[]>>;
}

export function SuiteCalculatorApp({
  modes,
  tool,
  onToolChange,
  notice,
  transferTargets,
}: SuiteCalculatorAppProps) {
  const transferNavigate = useContext(PatientTransferNavigation);
  const cancelTransfer = useCancelPatientTransfer();
  const [navigationError, setNavigationError] = useState("");
  const instruments = collectSuiteTools(modes.map((mode) => mode.metadata));
  const [localToolId, setLocalToolId] = useState(instruments[0]?.id ?? "");
  const selectedTool = tool ?? instruments.find((instrument) => instrument.id === localToolId);
  const selectedMode = modes.find((mode) => mode.id === selectedTool?.mode);
  if (!selectedMode || !selectedTool)
    return (
      <CalculatorEmptyState
        title="Calculadora indisponível"
        description="Nenhum instrumento foi configurado."
      />
    );
  const SelectedComponent = selectedMode.Component;
  const navigate = onToolChange ?? setLocalToolId;
  const selectTool = async (value: string) => {
    cancelTransfer?.();
    setNavigationError("");
    try {
      if ((await navigate(value)) === false)
        setNavigationError("Não foi possível abrir a ferramenta. Tente novamente.");
    } catch {
      setNavigationError("Não foi possível abrir a ferramenta. Tente novamente.");
    }
  };
  const content = (
    <CalculatorStack space="loose" className="mx-auto max-w-6xl">
      <CalculatorInstrumentSelect
        value={selectedTool.id}
        options={instruments.map((instrument) => ({
          value: instrument.id,
          label: instrument.name,
        }))}
        description={selectedTool.description}
        {...(notice ? { notice } : {})}
        onChange={selectTool}
      />
      <output
        aria-live="polite"
        className={navigationError ? "block text-sm text-clinical-danger-ink" : "sr-only"}
      >
        {navigationError}
      </output>
      <SelectedComponent
        key={selectedTool.id}
        meta={selectedMode.metadata}
        tool={selectedTool}
        onToolChange={selectTool}
      />
    </CalculatorStack>
  );
  return transferTargets ? (
    <PatientTransferSuite
      target={selectedTool.id}
      tools={instruments}
      targets={transferTargets}
      navigate={transferNavigate ?? navigate}
    >
      {content}
    </PatientTransferSuite>
  ) : (
    content
  );
}
