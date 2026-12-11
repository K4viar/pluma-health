import { useToolNavigation } from "../../../shared/components/calculator/useToolNavigation";
import * as React from "react";
import { useState } from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, CalculatorStack } from "../../../shared/components/calculator/index";

import { useBilirubinSharedState } from "./hooks/useBilirubinSharedState";
import ProtocolTabs from "./components/ProtocolTabs";
import AapMode from "./components/AapMode";
import BhutaniMode from "./components/BhutaniMode";
import SbpMode from "./components/SbpMode";
import { type ProtocolMode } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";

const App: React.FC<CalculatorAppProps> = ({ tool, onToolChange }) => {
  const { selectTool, navigationError } = useToolNavigation(onToolChange);
  const [localMode, setLocalMode] = useState<ProtocolMode>("sbp");
  const selection = tool?.selection;
  const mode =
    selection === "aap" || selection === "bhutani" || selection === "sbp" ? selection : localMode;
  const setMode = (value: ProtocolMode) => {
    if (onToolChange) void selectTool(value);
    else setLocalMode(value);
  };

  return (
    <CalculatorCanvas density="compact">
      <CalculatorStack>
        <output aria-live="polite">{navigationError}</output>
        <div data-calculator-instrument>
          <ProtocolTabs mode={mode} onChange={setMode} />
        </div>
        <BilirubinCase key={mode} mode={mode} />
      </CalculatorStack>
    </CalculatorCanvas>
  );
};

function BilirubinCase({ mode }: { mode: ProtocolMode }) {
  const shared = useBilirubinSharedState();
  return (
    <>
      {mode === "aap" ? <AapMode shared={shared} /> : null}
      {mode === "bhutani" ? <BhutaniMode shared={shared} /> : null}
      {mode === "sbp" ? <SbpMode shared={shared} /> : null}
    </>
  );
}

export default App;
