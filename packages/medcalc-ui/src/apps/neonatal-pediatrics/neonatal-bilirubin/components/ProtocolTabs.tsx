import { CalculatorSegmentedControl } from "../../../../shared/components/calculator/index";

import { type ProtocolMode } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";

interface ProtocolTabsProps {
  mode: ProtocolMode;
  onChange: (mode: ProtocolMode) => void;
}

const PROTOCOL_ITEMS = [
  { value: "aap", label: "AAP 2022" },
  { value: "bhutani", label: "Bhutani 1999" },
  { value: "sbp", label: "SBP / MS 2021" },
] as const;

export default function ProtocolTabs({ mode, onChange }: ProtocolTabsProps) {
  return (
    <CalculatorSegmentedControl
      aria-label="Protocolo de avaliação"
      value={mode}
      onChange={onChange}
      tone="sage"
      items={PROTOCOL_ITEMS}
    />
  );
}
